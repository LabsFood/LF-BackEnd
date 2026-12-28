import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../common/audit/audit.service';
import { parisToday, ymd } from '../../common/paris-time';
import type { Prisma } from '../../generated/prisma/client';
import { SupabaseService } from '../../integrations/supabase.service';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { sessionInvoiceProblems } from '../payments/domain/session-invoice.rules';
import { invoicesUploaded } from '../payments/legacy-invoicing';
import { htOf } from '../payments/payouts/net-price';
import {
  assertInvoicePdf,
  assertInvoicesUploaded,
  assertInvoiceUploaded,
  invoiceNumberTaken,
  invoiceStorageUnavailable,
  signInvoiceUpload,
} from '../payments/uploaded-invoices';
import { chefTierLabels } from '../platform-settings/chef-tiers';
import { UsersService } from '../users/users.service';
import { monthOf, monthRange } from './domain/monthly-statement.rules';
import {
  renderSubscriptionInvoicePdf,
  type SubscriptionInvoiceSnapshot,
} from './subscription-invoice';

/** What calls for an invoice: a month (or an upgrade) paid, not a free resume. */
export const PAID_CHARGE = {
  status: 'paid',
  paidAt: { not: null },
  amountTtcCents: { gt: 0 },
} satisfies Prisma.ChefSubscriptionChargeWhereInput;

/** The numbers this API gives itself (`generated` mode): never typed by an admin. */
const OWN_NUMBERS = /^LF-ABO-/i;

const pathOf = (chargeId: string, uploadId: string) =>
  `subscriptions/${chargeId}/${uploadId}.pdf`;

export interface SubscriptionInvoiceToSave {
  uploadId: string;
  invoiceNumber: string;
  /** `YYYY-MM-DD`. */
  invoiceDate: string;
}

export async function myChefProfileId(
  prisma: Pick<PrismaService, 'chefProfile'>,
  clerkUserId: string,
): Promise<string> {
  const chef = await prisma.chefProfile.findFirst({
    where: { user: { clerkUserId, deletedAt: null } },
    select: { id: true },
  });
  if (!chef) {
    throw new NotFoundException({
      code: 'CHEF_PROFILE_NOT_FOUND',
      message: 'This account has no batch cooker profile.',
    });
  }
  return chef.id;
}

/**
 * The invoices of the subscriptions. `INVOICING_MODE=upload`: an admin uploads each one
 * (MajorD, 22/12/2026, until an approved platform is connected), the file going straight
 * from their browser to the private bucket. `generated`: numbered when the month is paid
 * and drawn here. The batch cooker opens both from the same route.
 */
@Injectable()
export class SubscriptionInvoicesService {
  private readonly logger = new Logger(SubscriptionInvoicesService.name);
  private readonly bucketName: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabase: SupabaseService,
    private readonly users: UsersService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {
    this.bucketName = config.get<string>('supabase.invoicesBucket', 'labsfood-invoices');
  }

  /** `GET /admin/subscription-invoices`: the months paid, and one of them in detail. */
  async list(asked?: string) {
    const months = await this.prisma.$queryRaw<{ month: string; missing: number }[]>`
      SELECT to_char(paid_at AT TIME ZONE 'Europe/Paris', 'YYYY-MM') AS month,
             (count(*) FILTER (WHERE invoice_number IS NULL))::int AS missing
      FROM chef_subscription_charges
      WHERE status = 'paid' AND paid_at IS NOT NULL AND amount_ttc_cents > 0
      GROUP BY 1 ORDER BY 1 DESC`;
    const month = asked ?? months[0]?.month ?? monthOf(new Date());
    const [charges, labels] = await Promise.all([
      this.prisma.chefSubscriptionCharge.findMany({
        where: { ...PAID_CHARGE, paidAt: monthRange(month) },
        orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
        include: {
          chefProfile: {
            select: { id: true, displayName: true, user: { select: { fullName: true } } },
          },
        },
      }),
      chefTierLabels(this.prisma),
    ]);
    return {
      invoicingMode: invoicesUploaded(this.config) ? 'upload' : 'generated',
      month,
      months,
      missing: months.reduce((total, m) => total + m.missing, 0),
      items: charges.map((c) => {
        const amountHtCents = htOf(c.amountTtcCents, c.vatRateBps);
        return {
          id: c.id,
          chefProfileId: c.chefProfile.id,
          chefName: c.chefProfile.user.fullName ?? c.chefProfile.displayName,
          tierLabel: labels[c.tier],
          plan: c.plan,
          paidAt: c.paidAt,
          periodStart: c.periodStart,
          amountHtCents,
          amountVatCents: c.amountTtcCents - amountHtCents,
          vatRateBps: c.vatRateBps,
          amountTtcCents: c.amountTtcCents,
          invoice: c.invoiceNumber
            ? {
                invoiceNumber: c.invoiceNumber,
                invoiceDate: c.invoiceDate ? ymd(c.invoiceDate) : null,
                uploaded: c.invoiceStoragePath !== null,
              }
            : null,
        };
      }),
    };
  }

  async uploadUrl(chargeId: string, contentType: string, sizeBytes: number) {
    assertInvoicesUploaded(this.config);
    await this.toInvoice(chargeId);
    assertInvoicePdf(contentType, sizeBytes);
    return signInvoiceUpload(this.bucket(), (uploadId) => pathOf(chargeId, uploadId));
  }

  /** Records or replaces the invoice; the former file stays, its details in the audit. */
  async save(
    adminClerkUserId: string,
    chargeId: string,
    input: SubscriptionInvoiceToSave,
    requestId?: string,
  ) {
    assertInvoicesUploaded(this.config);
    const charge = await this.toInvoice(chargeId);
    const invoiceNumber = input.invoiceNumber.trim();
    const paidAt = charge.paidAt!;
    const from =
      charge.periodStart && charge.periodStart < paidAt ? charge.periodStart : paidAt;
    const problems: { field: string; code: string }[] = sessionInvoiceProblems({
      invoiceNumber,
      invoiceDate: input.invoiceDate,
      serviceDay: ymd(parisToday(from)),
      today: ymd(parisToday()),
    });
    if (OWN_NUMBERS.test(invoiceNumber)) {
      problems.push({ field: 'invoiceNumber', code: 'RESERVED' });
    }
    if (problems.length > 0) {
      throw new UnprocessableEntityException({
        code: 'SUBSCRIPTION_INVOICE_INVALID',
        message: 'This invoice cannot be recorded as it is.',
        errors: problems,
      });
    }
    const [sessions, payments] = await Promise.all([
      this.prisma.sessionInvoice.count({ where: { invoiceNumber } }),
      this.prisma.paymentInvoice.count({ where: { invoiceNumber } }),
    ]);
    if (sessions + payments > 0) throw invoiceNumberTaken();

    const storagePath = pathOf(chargeId, input.uploadId);
    await assertInvoiceUploaded(this.bucket(), storagePath);

    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    try {
      await this.prisma.chefSubscriptionCharge.update({
        where: { id: chargeId },
        data: {
          invoiceNumber,
          invoiceDate: new Date(`${input.invoiceDate}T00:00:00.000Z`),
          invoiceStoragePath: storagePath,
          invoiceUploadedById: admin.id,
          invoiceUploadedAt: new Date(),
        },
      });
    } catch (error) {
      // `uq_chef_subscription_charges_invoice_number`.
      if ((error as { code?: string }).code === 'P2002') throw invoiceNumberTaken();
      throw error;
    }

    const replaced = charge.invoiceStoragePath !== null;
    const event = `subscription_invoice.${replaced ? 'replaced' : 'uploaded'}`;
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: event,
      subjectType: 'chef_profile',
      subjectId: charge.chefProfileId,
      requestId,
      metadata: {
        chargeId,
        invoiceNumber,
        invoiceDate: input.invoiceDate,
        storagePath,
        ...(replaced
          ? {
              previous: {
                invoiceNumber: charge.invoiceNumber,
                invoiceDate: charge.invoiceDate && ymd(charge.invoiceDate),
                storagePath: charge.invoiceStoragePath,
              },
            }
          : {}),
      },
    });
    this.logger.log({ event, chargeId });
    if (!replaced) {
      await this.notifications
        .notify(charge.chefProfile.userId, 'chef_subscription.invoice_ready', {
          type: 'chef_subscription_charge',
          id: chargeId,
        })
        .catch((error: unknown) =>
          this.logger.error({
            event: 'subscription_invoice.notify_failed',
            chargeId,
            error: String(error),
          }),
        );
    }
    return { id: chargeId, invoiceNumber, invoiceDate: input.invoiceDate, replaced };
  }

  async minePdf(clerkUserId: string, chargeId: string) {
    return this.pdf(chargeId, await myChefProfileId(this.prisma, clerkUserId));
  }

  /** The uploaded file, or the invoice this API issued. */
  async pdf(chargeId: string, chefProfileId?: string) {
    const row = await this.prisma.chefSubscriptionCharge.findFirst({
      where: { id: chargeId, chefProfileId, status: 'paid' },
      select: { invoiceNumber: true, invoiceSnapshot: true, invoiceStoragePath: true },
    });
    if (!row?.invoiceNumber) {
      throw new NotFoundException({
        code: 'INVOICE_NOT_FOUND',
        message: 'No such invoice.',
      });
    }
    return {
      // An uploaded number may hold a `/`.
      fileName: `facture-${row.invoiceNumber.replace(/\//g, '-')}.pdf`,
      pdf: row.invoiceStoragePath
        ? await this.read(row.invoiceStoragePath)
        : await renderSubscriptionInvoicePdf(
            row.invoiceSnapshot as unknown as SubscriptionInvoiceSnapshot,
          ),
    };
  }

  private async read(storagePath: string): Promise<Buffer> {
    const { data, error } = await this.bucket().download(storagePath);
    if (error || !data) {
      this.logger.error({ event: 'subscription_invoice.read_failed', storagePath });
      throw invoiceStorageUnavailable();
    }
    return Buffer.from(await data.arrayBuffer());
  }

  private async toInvoice(chargeId: string) {
    const charge = await this.prisma.chefSubscriptionCharge.findFirst({
      where: { id: chargeId, ...PAID_CHARGE },
      include: { chefProfile: { select: { userId: true } } },
    });
    if (!charge) {
      throw new NotFoundException({
        code: 'SUBSCRIPTION_CHARGE_NOT_FOUND',
        message: 'No subscription payment to invoice under this id.',
      });
    }
    if (charge.invoiceNumber && !charge.invoiceStoragePath) {
      throw new ConflictException({
        code: 'INVOICE_ALREADY_ISSUED',
        message: 'The platform issued the invoice of this payment: it stays as it is.',
      });
    }
    return charge;
  }

  private bucket() {
    if (!this.supabase.configured) throw invoiceStorageUnavailable();
    return this.supabase.getClient().storage.from(this.bucketName);
  }
}
