import { jobFailed, MonitoredCron } from '../../common/jobs/monitored-cron';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';

import { stackOf } from '../../common/logging/app-logger';
import type { Prisma } from '../../generated/prisma/client';
import { BrevoService } from '../../integrations/brevo.service';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { chefTierLabels } from '../platform-settings/chef-tiers';
import {
  addToMonth,
  firstDay,
  monthlyTotals,
  monthOf,
  monthRange,
  type MonthlyTotals,
  type StatementSnapshot,
} from './domain/monthly-statement.rules';
import { monthLabel, renderMonthlyStatementPdf } from './monthly-statement-document';
import { myChefProfileId, PAID_CHARGE } from './subscription-invoices.service';

const PAYOUT_SELECT = {
  paidAt: true,
  amountTtcCents: true,
  amountHtCents: true,
  amountVatCents: true,
  vatRateBps: true,
  commissionRateBps: true,
  commissionCents: true,
  discountHtCents: true,
  cesuFeeCents: true,
  netCents: true,
} satisfies Prisma.ChefPayoutSelect;

/**
 * The monthly statements of the batch cookers: written once for the month that ended,
 * then told in-app and by e-mail. A month without a payout nor a subscription has none.
 */
@Injectable()
export class MonthlyStatementsService {
  private readonly logger = new Logger(MonthlyStatementsService.name);
  private readonly site: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly brevo: BrevoService,
    config: ConfigService,
  ) {
    this.site = config
      .get<string>('chefOnboarding.publicSiteUrl', 'https://batchcooking.labsfood.fr')
      .replace(/\/$/, '');
  }

  /**
   * Every morning, not only on the 1st: a day the job missed, or an e-mail that did not
   * leave, is caught up on the next one.
   */
  @Cron('0 8 * * *', { name: 'chef-monthly-statements', timeZone: 'Europe/Paris' })
  @MonitoredCron('chef-monthly-statements', { checkinMargin: 30, maxRuntime: 30 })
  async run(now: Date = new Date()) {
    const month = addToMonth(monthOf(now), -1);
    const done = {
      written: await this.write(month, now),
      emailed: await this.email(month),
    };
    this.logger.log({ event: 'job.chef_monthly_statements', month, ...done });
    return done;
  }

  /** `GET /me/chef/statements`: newest first, the running month included. */
  async mine(clerkUserId: string) {
    const chefProfileId = await myChefProfileId(this.prisma, clerkUserId);
    const [payouts, charges, statements, labels] = await Promise.all([
      this.prisma.chefPayout.findMany({
        where: { chefProfileId, status: 'paid', paidAt: { not: null } },
        select: PAYOUT_SELECT,
      }),
      this.prisma.chefSubscriptionCharge.findMany({
        where: { chefProfileId, ...PAID_CHARGE },
        orderBy: { paidAt: 'asc' },
      }),
      this.prisma.chefMonthlyStatement.findMany({ where: { chefProfileId } }),
      chefTierLabels(this.prisma),
    ]);
    const frozen = new Map(
      statements.map((s) => {
        const snapshot = s.snapshot as unknown as StatementSnapshot;
        return [snapshot.month, snapshot];
      }),
    );
    const numbers = new Map(charges.map((c) => [c.id, c.invoiceNumber]));
    const months = new Set([
      ...frozen.keys(),
      ...[...payouts, ...charges].map((row) => monthOf(row.paidAt!)),
    ]);
    return [...months]
      .sort()
      .reverse()
      .map((month) => {
        const inMonth = (row: { paidAt: Date | null }) => monthOf(row.paidAt!) === month;
        const totals: MonthlyTotals =
          frozen.get(month) ??
          monthlyTotals(
            payouts.filter(inMonth),
            charges.filter(inMonth).map((c) => ({ ...c, tierLabel: labels[c.tier] })),
          );
        const { sessions, subscription } = totals;
        return {
          month,
          statementReady: frozen.has(month),
          sessionsCount: sessions.count,
          commissionCents: sessions.commissions.reduce(
            (cents, c) => cents + c.commissionCents,
            0,
          ),
          netCents: sessions.netCents,
          subscription: subscription.map((c) => ({
            ...c,
            invoiceNumber: numbers.get(c.id) ?? null,
          })),
        };
      });
  }

  /** `GET /me/chef/statements/{month}/pdf`. */
  async pdf(clerkUserId: string, month: string) {
    const chefProfileId = await myChefProfileId(this.prisma, clerkUserId);
    const row = await this.prisma.chefMonthlyStatement.findUnique({
      where: { chefProfileId_month: { chefProfileId, month: firstDay(month) } },
    });
    if (!row) {
      throw new NotFoundException({
        code: 'STATEMENT_NOT_FOUND',
        message: 'No statement for this month.',
      });
    }
    const snapshot = row.snapshot as unknown as StatementSnapshot;
    const charges = await this.prisma.chefSubscriptionCharge.findMany({
      where: { id: { in: snapshot.subscription.map((c) => c.id) } },
      select: { id: true, invoiceNumber: true },
    });
    return {
      fileName: `releve-${month}.pdf`,
      pdf: await renderMonthlyStatementPdf(
        snapshot,
        new Map(
          charges.flatMap((c) => (c.invoiceNumber ? [[c.id, c.invoiceNumber]] : [])),
        ),
      ),
    };
  }

  private async write(month: string, now: Date): Promise<number> {
    const paidAt = monthRange(month);
    const chefs = await this.prisma.chefProfile.findMany({
      where: {
        user: { deletedAt: null },
        monthlyStatements: { none: { month: firstDay(month) } },
        OR: [
          { chefPayouts: { some: { status: 'paid', paidAt } } },
          { subscriptionCharges: { some: { ...PAID_CHARGE, paidAt } } },
        ],
      },
      select: {
        id: true,
        userId: true,
        displayName: true,
        legalName: true,
        siren: true,
        businessAddress: true,
        user: { select: { fullName: true } },
        chefPayouts: { where: { status: 'paid', paidAt }, select: PAYOUT_SELECT },
        subscriptionCharges: {
          where: { ...PAID_CHARGE, paidAt },
          orderBy: { paidAt: 'asc' },
        },
      },
    });
    if (chefs.length === 0) return 0;
    const labels = await chefTierLabels(this.prisma);
    let written = 0;
    for (const chef of chefs) {
      const snapshot: StatementSnapshot = {
        month,
        issuedAt: now.toISOString(),
        chef: {
          name: chef.legalName ?? chef.user.fullName ?? chef.displayName,
          siren: chef.siren,
          address: chef.businessAddress,
        },
        ...monthlyTotals(
          chef.chefPayouts,
          chef.subscriptionCharges.map((c) => ({ ...c, tierLabel: labels[c.tier] })),
        ),
      };
      try {
        // The statement and its notice land together; the unique month stops a replica.
        await this.prisma.$transaction(async (tx) => {
          const row = await tx.chefMonthlyStatement.create({
            data: {
              chefProfileId: chef.id,
              month: firstDay(month),
              snapshot: snapshot as unknown as Prisma.InputJsonValue,
            },
          });
          await this.notifications.notify(
            chef.userId,
            'chef_statement.ready',
            { type: 'chef_statement', id: row.id },
            tx,
          );
        });
        written += 1;
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002') continue;
        jobFailed(error);
        this.logger.error(
          { event: 'chef_statement.failed', chefProfileId: chef.id, month },
          stackOf(error),
        );
      }
    }
    return written;
  }

  private async email(month: string): Promise<number> {
    const waiting = await this.prisma.chefMonthlyStatement.findMany({
      where: {
        month: firstDay(month),
        emailedAt: null,
        chefProfile: { user: { deletedAt: null } },
      },
      select: {
        id: true,
        chefProfile: { select: { user: { select: { email: true, fullName: true } } } },
      },
    });
    let emailed = 0;
    for (const { id, chefProfile } of waiting) {
      const claimed = await this.prisma.chefMonthlyStatement.updateMany({
        where: { id, emailedAt: null },
        data: { emailedAt: new Date() },
      });
      if (claimed.count !== 1) continue;
      const { email, fullName } = chefProfile.user;
      const { sent } = await this.brevo.sendTemplate({
        templateId: this.brevo.templates.chefMonthlyStatement,
        to: { email, name: fullName ?? undefined },
        label: 'chef-monthly-statement',
        params: {
          firstName: fullName?.trim().split(/\s+/)[0] ?? '',
          month: monthLabel(month),
          statementUrl: `${this.site}/espace-chef/revenus`,
        },
      });
      if (sent) emailed += 1;
      else {
        await this.prisma.chefMonthlyStatement.update({
          where: { id },
          data: { emailedAt: null },
        });
      }
    }
    return emailed;
  }
}
