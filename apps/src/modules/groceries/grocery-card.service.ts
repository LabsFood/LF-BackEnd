import { createHash } from 'node:crypto';
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Stripe from 'stripe';
import { AuditService } from '../../common/audit/audit.service';
import { eachDue } from '../../common/jobs/each-due';
import { stackOf } from '../../common/logging/app-logger';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BookingDocumentsService } from '../bookings/booking-documents.service';
import { assertOwnSiteUrl } from '../payments/own-site-url';
import { groceriesInForce } from '../platform-settings/groceries';
import {
  groceriesBookingClosed,
  groceriesNotApplicable,
  groceryCardMissing,
} from './domain/groceries.errors';
import {
  CLOSED_BOOKING_STATUSES,
  groceriesApply,
  lockAt,
  MANDATE_VERSION,
  mandateRules,
} from './domain/groceries.rules';
import { GroceriesStripe } from './groceries-stripe';
import { GroceriesAccessService } from './groceries-access.service';
import { GroceryHoldsService } from './grocery-holds.service';
import { BOOKING_SELECT, BookingRow, RUN_INCLUDE, RunRow } from './groceries.shared';

/**
 * The client's card for the groceries: the mandate proof written with it, the row of
 * the prestation (`grocery_runs`), and the rows opened by the clock.
 */
@Injectable()
export class GroceryCardService {
  private readonly logger = new Logger(GroceryCardService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: GroceriesStripe,
    private readonly documents: BookingDocumentsService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly groceries: GroceriesAccessService,
    private readonly holds: GroceryHoldsService,
  ) {}

  /**
   * `POST /me/bookings/{id}/groceries/card`: a Stripe Checkout page in setup mode. The
   * first call records the proof of the mandate (decision of 16/11: the booking box is
   * the signature): version and clauses, maximum, the PDF's SHA-256, IP and browser.
   */
  async startCard(
    clerkUserId: string,
    bookingId: string,
    meta: { ip?: string | null; userAgent?: string | null },
    urls: { successUrl: string; cancelUrl: string },
  ) {
    for (const url of [urls.successUrl, urls.cancelUrl]) {
      assertOwnSiteUrl(
        this.config,
        url,
        'successUrl and cancelUrl must point at a Lab’s Food site.',
      );
    }
    const { booking } = await this.groceries.as('client', clerkUserId, bookingId);
    if (!groceriesApply(booking)) throw groceriesNotApplicable();
    if (CLOSED_BOOKING_STATUSES.includes(booking.status)) {
      throw groceriesBookingClosed(booking.status);
    }
    let { run } = await this.ensureRun(booking, meta);
    if (run.status === 'cancelled' || run.receiptsSubmittedAt) {
      throw new ConflictException({
        code: 'GROCERY_CARD_LOCKED',
        message: 'The card of these groceries can no longer be changed.',
      });
    }
    const customerId = run.stripeCustomerId ?? (await this.customerFor(booking));
    if (!run.stripeCustomerId) {
      run = await this.prisma.groceryRun.update({
        where: { id: run.id },
        data: { stripeCustomerId: customerId },
        include: RUN_INCLUDE,
      });
    }
    const session = await this.stripe.createSetupSession({
      customerId,
      runId: run.id,
      successUrl: urls.successUrl,
      cancelUrl: urls.cancelUrl,
    });
    // The page's id until it completes; its SetupIntent's id once the card is saved.
    await this.prisma.groceryRun.update({
      where: { id: run.id },
      data: { stripeSetupIntentId: session.id },
    });
    await this.audit.record({
      actorType: 'client',
      actorUserId: booking.clientId,
      action: 'groceries.card_started',
      subjectType: 'grocery_run',
      subjectId: run.id,
    });
    return { sessionId: session.id, url: session.url ?? '' };
  }

  /** The client's Stripe customer: the one a previous run made, else a new one. */
  private async customerFor(booking: BookingRow): Promise<string> {
    const previous = await this.prisma.groceryRun.findFirst({
      where: { booking: { clientId: booking.clientId }, stripeCustomerId: { not: null } },
      select: { stripeCustomerId: true },
      orderBy: { createdAt: 'desc' },
    });
    if (previous?.stripeCustomerId) return previous.stripeCustomerId;
    return this.stripe.createCustomer({
      email: booking.client.email,
      name: booking.client.fullName,
      userId: booking.clientId,
    });
  }

  /**
   * The run of a booking with groceries, created with its mandate proof. `created` is
   * true for one caller only: it is the one that records the proof and tells the client.
   */
  private async ensureRun(
    booking: BookingRow,
    meta: { ip?: string | null; userAgent?: string | null } = {},
    actor: 'client' | 'system' = 'client',
  ): Promise<{ run: RunRow; created: boolean }> {
    const existing = await this.groceries.run(booking.id);
    if (existing) return { run: existing, created: false };
    const settings = await groceriesInForce(this.prisma);
    const rules = mandateRules(settings.budgetMaxCents);
    try {
      await this.prisma.groceryRun.create({
        data: {
          bookingId: booking.id,
          budgetCents: rules.budgetCents,
          mandateVersion: MANDATE_VERSION,
          mandateRules: rules as unknown as Prisma.InputJsonValue,
          mandateAcceptedAt: booking.deboursMandateAcceptedAt!,
          // The proof of the box, as ticked; a booking from before it was kept falls
          // back on the request that opens the run.
          mandateIp: (booking.deboursMandateIp ?? meta.ip)?.slice(0, 64) ?? null,
          mandateUserAgent:
            (booking.deboursMandateUserAgent ?? meta.userAgent)?.slice(0, 512) ?? null,
        },
      });
    } catch (error) {
      // Two first calls at once: the unique booking id keeps one run.
      if ((error as { code?: string }).code !== 'P2002') throw error;
      return { run: (await this.groceries.run(booking.id))!, created: false };
    }
    // CGV V1 (decision of 2026-11-19): the card saved at booking pays the groceries too,
    // so the client does not fill a second card form.
    const card = await this.prisma.booking.findUnique({
      where: { id: booking.id },
      select: {
        stripeCustomerId: true,
        stripePaymentMethodId: true,
        cardBrand: true,
        cardLast4: true,
        cardSavedAt: true,
      },
    });
    if (card?.stripeCustomerId && card.stripePaymentMethodId) {
      await this.prisma.groceryRun.updateMany({
        where: {
          bookingId: booking.id,
          stripePaymentMethodId: null,
          status: 'awaiting_card',
        },
        data: {
          stripeCustomerId: card.stripeCustomerId,
          stripePaymentMethodId: card.stripePaymentMethodId,
          cardBrand: card.cardBrand,
          cardLast4: card.cardLast4,
          cardSavedAt: card.cardSavedAt,
          status: 'card_saved',
        },
      });
    }
    // The PDF as it reads with its Budget, hashed for the proof.
    try {
      const pdf = await this.documents.mandatePdf(booking.id);
      if (pdf) {
        await this.prisma.groceryRun.updateMany({
          where: { bookingId: booking.id, mandateDocumentSha256: null },
          data: { mandateDocumentSha256: createHash('sha256').update(pdf).digest('hex') },
        });
      }
    } catch (error) {
      this.logger.error(
        { event: 'groceries.mandate_hash_failed', bookingId: booking.id },
        stackOf(error),
      );
    }
    await this.audit.record({
      actorType: actor,
      actorUserId: actor === 'client' ? booking.clientId : null,
      action: 'groceries.mandate_recorded',
      subjectType: 'booking',
      subjectId: booking.id,
      metadata: { version: MANDATE_VERSION, maxCents: rules.budgetCents },
    });
    return { run: (await this.groceries.run(booking.id))!, created: true };
  }

  /**
   * `POST /me/bookings/{id}/groceries/card/confirm`: back from the setup page, the card
   * is saved (ids and display only). Inside the lock, the hold is placed at once, the
   * client present; after a refused hold, it is tried again.
   */
  async confirmCard(clerkUserId: string, bookingId: string, sessionId: string) {
    const { booking, role } = await this.groceries.as('client', clerkUserId, bookingId);
    const run = await this.groceries.runOrThrow(bookingId);
    if (run.stripeSetupIntentId !== sessionId) {
      // Already saved by the webhook: the same answer, nothing to redo.
      if (!run.stripePaymentMethodId) {
        throw new ConflictException({
          code: 'GROCERY_SETUP_MISMATCH',
          message: 'This card setup is not the one of these groceries.',
        });
      }
    } else {
      const intent = await this.stripe.setupIntentOfSession(sessionId);
      if (!intent) throw groceryCardMissing();
      await this.saveCard(run, intent);
    }
    const saved = (await this.groceries.run(bookingId))!;
    if (new Date() >= lockAt(booking.startsAt, this.groceries.rulesOf(saved))) {
      await this.holds.placeHold(saved.id, new Date());
    }
    return this.groceries.toView(booking, await this.groceries.run(bookingId), role);
  }

  /** Webhook `setup_intent.succeeded` for a grocery card: the same save, idempotent. */
  async handleSetupIntentSucceeded(intent: Stripe.SetupIntent): Promise<boolean> {
    // The run id rides on the SetupIntent we asked the setup page to create.
    const runId = intent.metadata?.groceryRunId;
    const run = await this.prisma.groceryRun.findFirst({
      where: runId
        ? { OR: [{ id: runId }, { stripeSetupIntentId: intent.id }] }
        : { stripeSetupIntentId: intent.id },
      include: RUN_INCLUDE,
    });
    if (!run) return false;
    const full =
      typeof intent.payment_method === 'string'
        ? await this.stripe.retrieveSetupIntent(intent.id)
        : intent;
    await this.saveCard(run, full);
    return true;
  }

  private async saveCard(run: RunRow, intent: Stripe.SetupIntent) {
    if (intent.status !== 'succeeded') {
      throw new ConflictException({
        code: 'GROCERY_CARD_NOT_SAVED',
        message: 'The card is not saved yet: finish the step on the card form.',
        stripeStatus: intent.status,
      });
    }
    const method = intent.payment_method as Stripe.PaymentMethod | null;
    if (!method || typeof method === 'string') throw groceryCardMissing();
    if (run.stripePaymentMethodId === method.id) return;
    await this.prisma.groceryRun.update({
      where: { id: run.id },
      data: {
        stripePaymentMethodId: method.id,
        cardBrand: method.card?.brand ?? null,
        cardLast4: method.card?.last4 ?? null,
        cardExpMonth: method.card?.exp_month ?? null,
        cardExpYear: method.card?.exp_year ?? null,
        cardSavedAt: new Date(),
        stripeSetupIntentId: intent.id,
        ...(run.status === 'awaiting_card' ? { status: 'card_saved' } : {}),
      },
    });
    this.logger.log({ event: 'groceries.card_saved', groceryRunId: run.id });
  }

  /** Holds due at the lock, for every run whose card is saved. */
  /**
   * Opens the groceries of every accepted prestation under a mandate (decision of
   * 19/11: the card saved at booking pays them too): the run is created with the
   * mandate's proof and that card, without waiting for the client to visit the page.
   * A client without a card is asked to save one; without one by the shopping
   * deadline, the run is cancelled and the client shops (`closeStaleRuns`).
   */
  async openDueRuns(now: Date) {
    return eachDue(
      ({ after, take }) =>
        this.prisma.booking.findMany({
          where: {
            id: after,
            status: { in: ['confirmed', 'shopping'] },
            shoppingByClient: false,
            deboursMandateAcceptedAt: { not: null },
            serviceOffer: { shoppingIncluded: true },
            groceryRun: { is: null },
            startsAt: { gt: now },
          },
          select: BOOKING_SELECT,
          orderBy: { id: 'asc' },
          take,
        }),
      async (booking) => {
        const { run, created } = await this.ensureRun(booking, {}, 'system');
        // Another replica, or the client, opened it since it was read.
        if (!created) return false;
        if (!run.stripePaymentMethodId) {
          await this.groceries.tell(
            booking.clientId,
            'groceries.card_needed',
            booking.id,
          );
        }
        return true;
      },
      this.groceries.failed('open'),
    );
  }
}
