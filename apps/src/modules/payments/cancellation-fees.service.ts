import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Stripe from 'stripe';

import { Payment, Prisma } from '../../generated/prisma/client';
import { StripeService } from '../../integrations/stripe.service';
import { PrismaService } from '../../prisma/prisma.service';
import { checkoutSessionOf, closeCardAttempts } from './card-attempts';
import { commissionForPayment } from './commission-policy';
import { invoicesUploaded, legacyInvoicingEnabled } from './legacy-invoicing';
import { assertOwnSiteUrl } from './own-site-url';
import {
  intentOfAttempt,
  isStripeRefusal,
  refusalCode,
  UNANSWERED_AFTER_MS,
} from './saved-card-charge';
import { PaymentIncidentsService } from './payment-incidents.service';
import { PaymentInvoicesService } from './payment-invoices.service';
import { ChefPayoutsService } from './payouts/chef-payouts.service';
import { withheldCommission } from './payouts/net-price';

const feeBeingPaid = () =>
  new ConflictException({
    code: 'CANCELLATION_FEE_NOT_DUE',
    message: 'This fee is being paid: wait a moment, then reload.',
  });

/** What a fee charge needs of its row and its booking. */
const CHARGE_SELECT = {
  id: true,
  status: true,
  amountTtcCents: true,
  paymentId: true,
  booking: {
    select: {
      id: true,
      reference: true,
      currency: true,
      commissionBps: true,
      clientId: true,
      chefProfileId: true,
      stripeCustomerId: true,
      stripePaymentMethodId: true,
      client: { select: { email: true } },
    },
  },
} satisfies Prisma.BookingCancellationChargeSelect;

type FeeCharge = Prisma.BookingCancellationChargeGetPayload<{
  select: typeof CHARGE_SELECT;
}>;

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : (value?.id ?? null);

/**
 * The money side of a late cancellation fee (CGV art. 16, MajorD 16/12: « comme une
 * prestation »). The SAS charges the client by card with VAT, invoices it, and pays
 * the batch cooker its net through the usual payout, commission withheld. A fee is
 * `purpose = cancellation_fee`: never part of what is left to pay on the prestation,
 * of the fiscal attestation or of URSSAF (art. 16.6: no tax credit).
 *
 * The rules (who owes what, when) are the bookings module's; this only moves money.
 */
/**
 * `busy`: another call is charging it. `unanswered`: Stripe did not say, the fee stays
 * `processing` until `recover` finds out.
 */
export type FeeChargeOutcome = 'charged' | 'no_card' | 'refused' | 'busy' | 'unanswered';

@Injectable()
export class CancellationFeesService {
  private readonly logger = new Logger(CancellationFeesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeService,
    private readonly config: ConfigService,
    private readonly invoices: PaymentInvoicesService,
    private readonly payouts: ChefPayoutsService,
    private readonly incidents: PaymentIncidentsService,
  ) {}

  /**
   * Charges the card saved at booking (CGV 7.2), off session, once. A refusal or no
   * card leaves the fee `failed` or `due`: the client pays it from their screen.
   */
  async chargeSavedCard(chargeId: string): Promise<FeeChargeOutcome> {
    if (!this.stripe.configured) return 'refused';
    const charge = await this.load(chargeId);
    const { booking } = charge;
    if (!booking.stripeCustomerId || !booking.stripePaymentMethodId) return 'no_card';
    // A page the client left open must not take the same money again.
    if ((await this.closeOpenPages(booking.id)) === 'paid') return 'busy';

    const claimed = await this.prisma.bookingCancellationCharge.updateMany({
      where: { id: chargeId, status: { in: ['due', 'failed'] } },
      data: { status: 'processing' },
    });
    if (claimed.count !== 1) return 'busy';

    const payment = await this.openPayment(charge);
    let intent: Stripe.PaymentIntent | null = null;
    let code = 'card_error';
    try {
      intent = await this.stripe.getClient().paymentIntents.create(
        {
          amount: charge.amountTtcCents,
          currency: booking.currency.toLowerCase(),
          customer: booking.stripeCustomerId,
          payment_method: booking.stripePaymentMethodId,
          payment_method_types: ['card'],
          off_session: true,
          confirm: true,
          description: `Frais d’annulation Lab’s Food ${booking.reference ?? ''}`.trim(),
          transfer_group: booking.id,
          metadata: this.metadata(charge, payment.id),
        },
        { idempotencyKey: `cancellation-fee-${payment.id}` },
      );
      code = intent.status;
    } catch (error) {
      if (!isStripeRefusal(error)) {
        this.logger.error({
          event: 'cancellation_fee.unanswered',
          chargeId,
          paymentId: payment.id,
          reason: error instanceof Error ? error.message : 'unknown error',
        });
        return 'unanswered';
      }
      code = refusalCode(error);
    }
    if (intent) {
      await this.prisma.payment.updateMany({
        where: { id: payment.id, stripePaymentIntentId: null },
        data: { stripePaymentIntentId: intent.id },
      });
    }
    if (intent && (intent.status === 'succeeded' || intent.status === 'processing')) {
      this.logger.log({
        event: 'cancellation_fee.charged',
        chargeId,
        paymentId: payment.id,
      });
      return 'charged';
    }
    if (intent) await this.cancelIntent(intent.id);
    await this.failAttempt(chargeId, payment.id, `Off-session charge refused: ${code}.`);
    this.logger.warn({ event: 'cancellation_fee.refused', chargeId, code });
    return 'refused';
  }

  /**
   * Fees left `processing` by a stop or a silent Stripe, read back from Stripe: paid,
   * refused, or never charged and then charged again. Returns those the client must pay.
   */
  async recover(now: Date): Promise<string[]> {
    if (!this.stripe.configured) return [];
    const stuck = await this.prisma.bookingCancellationCharge.findMany({
      where: {
        status: 'processing',
        updatedAt: { lte: new Date(now.getTime() - UNANSWERED_AFTER_MS) },
      },
      select: {
        id: true,
        paymentId: true,
        booking: { select: { stripeCustomerId: true } },
      },
      orderBy: { updatedAt: 'asc' },
      take: 50,
    });
    const refused: string[] = [];
    for (const { id, paymentId, booking } of stuck) {
      try {
        const payment = paymentId
          ? await this.prisma.payment.findUnique({ where: { id: paymentId } })
          : null;
        const intent =
          payment?.status === 'pending' && booking.stripeCustomerId
            ? await intentOfAttempt(
                this.stripe.getClient(),
                booking.stripeCustomerId,
                payment,
              )
            : null;
        if (intent?.status === 'processing') continue;
        if (payment && intent?.status === 'succeeded') {
          await this.prisma.payment.updateMany({
            where: { id: payment.id, stripePaymentIntentId: null },
            data: { stripePaymentIntentId: intent.id },
          });
          await this.handleSucceeded(payment, intent);
          continue;
        }
        if (intent && intent.status !== 'canceled') await this.cancelIntent(intent.id);
        if (payment?.status === 'pending') {
          await this.failAttempt(
            id,
            payment.id,
            intent
              ? `Off-session charge refused: ${intent.status}.`
              : 'Off-session charge never reached Stripe.',
          );
        } else {
          await this.prisma.bookingCancellationCharge.updateMany({
            where: { id, status: 'processing' },
            data: { status: 'failed' },
          });
        }
        const outcome = intent ? 'refused' : await this.chargeSavedCard(id);
        if (outcome === 'refused' || outcome === 'no_card') refused.push(id);
      } catch (error) {
        this.logger.error({
          event: 'cancellation_fee.recovery_failed',
          chargeId: id,
          reason: error instanceof Error ? error.message : 'unknown error',
        });
      }
    }
    return refused;
  }

  private async cancelIntent(intentId: string): Promise<void> {
    try {
      await this.stripe.getClient().paymentIntents.cancel(intentId);
    } catch (error) {
      this.logger.warn({
        event: 'cancellation_fee.intent_cancel_failed',
        intentId,
        reason: error instanceof Error ? error.message : 'unknown error',
      });
    }
  }

  /** Every page or charge of the fee that could still be paid; `paid`: one was. */
  async closeOpenPages(bookingId: string): Promise<'closed' | 'paid'> {
    if (!this.stripe.configured) return 'closed';
    return closeCardAttempts(
      this.prisma,
      this.stripe.getClient(),
      { bookingId, purpose: 'cancellation_fee' },
      'Card attempt closed: replaced, or nothing is due any more.',
    );
  }

  /** The client pays an unpaid fee on a Stripe Checkout page. */
  async checkout(
    clientId: string,
    bookingId: string,
    urls: { successUrl: string; cancelUrl: string },
  ): Promise<{ sessionId: string; url: string }> {
    const message = 'successUrl and cancelUrl must point at a Lab’s Food site.';
    assertOwnSiteUrl(this.config, urls.successUrl, message);
    assertOwnSiteUrl(this.config, urls.cancelUrl, message);
    if (!this.stripe.configured) {
      throw new ServiceUnavailableException({
        code: 'PAYMENTS_UNAVAILABLE',
        message: 'Stripe is not configured (STRIPE_SECRET_KEY missing).',
      });
    }
    const row = await this.prisma.bookingCancellationCharge.findFirst({
      where: { bookingId, booking: { clientId } },
      select: { id: true },
    });
    if (!row) {
      throw new NotFoundException({
        code: 'CANCELLATION_FEE_NOT_FOUND',
        message: 'No cancellation fee on this booking.',
      });
    }
    const charge = await this.load(row.id);
    if (charge.status !== 'due' && charge.status !== 'failed') {
      throw new ConflictException({
        code: 'CANCELLATION_FEE_NOT_DUE',
        message:
          charge.status === 'processing'
            ? 'This fee is being paid: wait a moment, then reload.'
            : 'Nothing is left to pay on this fee.',
      });
    }
    // A page already open for it is handed back rather than a second one opened.
    const open = await this.openCheckout(charge);
    if (open) return open;
    if ((await this.closeOpenPages(bookingId)) === 'paid') throw feeBeingPaid();

    const payment = await this.openPayment(charge);
    const metadata = this.metadata(charge, payment.id);
    let session: Stripe.Checkout.Session;
    try {
      session = await this.stripe.getClient().checkout.sessions.create(
        {
          mode: 'payment',
          client_reference_id: charge.booking.id,
          customer: charge.booking.stripeCustomerId ?? undefined,
          customer_email: charge.booking.stripeCustomerId
            ? undefined
            : charge.booking.client.email,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: charge.booking.currency.toLowerCase(),
                unit_amount: charge.amountTtcCents,
                product_data: {
                  name: `Frais d’annulation ${charge.booking.reference ?? ''}`.trim(),
                },
              },
            },
          ],
          payment_intent_data: { transfer_group: charge.booking.id, metadata },
          metadata,
          success_url: urls.successUrl,
          cancel_url: urls.cancelUrl,
        },
        { idempotencyKey: `cancellation-fee-checkout:${payment.id}` },
      );
    } catch (error) {
      await this.failAttempt(
        charge.id,
        payment.id,
        `Stripe refused the checkout session: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw error;
    }
    await this.prisma.payment.update({
      where: { id: payment.id },
      data: { metadata: { checkoutSessionId: session.id } },
    });
    return { sessionId: session.id, url: session.url ?? '' };
  }

  /**
   * `payment_intent.succeeded` on a fee: the payment and the fee are paid, the
   * client's invoice is issued, and the batch cooker's net goes out like a card
   * prestation's. Idempotent.
   */
  async handleSucceeded(payment: Payment, intent: Stripe.PaymentIntent): Promise<void> {
    if (payment.status === 'succeeded') return;
    const paidAt = new Date();
    let due = true;
    const invoice = await this.prisma.$transaction(async (tx) => {
      const moved = await tx.payment.updateMany({
        where: { id: payment.id, status: { not: 'succeeded' } },
        data: {
          status: 'succeeded',
          paidAt,
          stripeChargeId: idOf(intent.latest_charge),
          // Art. 16.6: no tax credit on a cancellation fee.
          taxCreditEligibleAmount: 0,
        },
      });
      if (moved.count === 0) return null;
      // By booking: this payment may come from a page another attempt replaced.
      const settled = await tx.bookingCancellationCharge.updateMany({
        where: {
          bookingId: payment.bookingId,
          status: { in: ['due', 'processing', 'failed'] },
        },
        data: { status: 'paid', paymentId: payment.id },
      });
      due = settled.count > 0;
      return invoicesUploaded(this.config)
        ? null
        : this.invoices.issue(tx, payment.id, paidAt);
    });
    // Waived or already paid: the money is to give back.
    if (!due) await this.incidents.reportOverpayment(payment, payment.amountTtc);
    if (invoice) await this.invoices.archive(invoice.id);
    if (!legacyInvoicingEnabled(this.config)) await this.payouts.payCardNow(payment.id);
    this.logger.log({
      event: 'cancellation_fee.paid',
      paymentId: payment.id,
      bookingId: payment.bookingId,
    });
  }

  /** `payment_intent.payment_failed` on a fee: the client pays it from their screen. */
  async handleFailed(payment: Payment, intent: Stripe.PaymentIntent): Promise<void> {
    if (payment.status !== 'pending') return;
    const charge = await this.prisma.bookingCancellationCharge.findFirst({
      where: { paymentId: payment.id },
      select: { id: true },
    });
    await this.failAttempt(
      charge?.id ?? null,
      payment.id,
      intent.last_payment_error?.message ?? 'Stripe reported a failed payment.',
    );
  }

  /**
   * An admin waives a fee already paid (force majeure, art. 16.5): the whole charge
   * goes back to the client. The batch cooker's payout, if already transferred, is
   * the admin's to take back by hand (it shows on the payout line).
   */
  async refund(paymentId: string, reason: string): Promise<void> {
    const payment = await this.prisma.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: { id: true, status: true, stripePaymentIntentId: true, amountTtc: true },
    });
    if (payment.status !== 'succeeded' || !payment.stripePaymentIntentId) return;
    await this.stripe.getClient().refunds.create(
      {
        payment_intent: payment.stripePaymentIntentId,
        reason: 'requested_by_customer',
        metadata: {
          paymentId,
          purpose: 'cancellation_fee',
          reason: reason.slice(0, 450),
        },
      },
      { idempotencyKey: `cancellation-fee-refund-${paymentId}` },
    );
    // `charge.refunded` records the amount; this keeps the row honest meanwhile.
    await this.prisma.payment.update({
      where: { id: paymentId },
      data: { refundedAmount: payment.amountTtc, refundedAt: new Date() },
    });
    this.logger.log({ event: 'cancellation_fee.refunded', paymentId });
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private load(chargeId: string): Promise<FeeCharge> {
    return this.prisma.bookingCancellationCharge.findUniqueOrThrow({
      where: { id: chargeId },
      select: CHARGE_SELECT,
    });
  }

  private metadata(charge: FeeCharge, paymentId: string) {
    return {
      bookingId: charge.booking.id,
      bookingReference: charge.booking.reference ?? '',
      paymentId,
      cancellationChargeId: charge.id,
      purpose: 'cancellation_fee',
    };
  }

  /**
   * The pending card payment of a fee, with the commission withheld at payout like a
   * prestation's (« comme une prestation », MajorD 16/12), and linked to the fee.
   */
  private async openPayment(charge: FeeCharge) {
    const { booking } = charge;
    const commission = await commissionForPayment(
      this.prisma,
      booking,
      charge.amountTtcCents,
      {
        rateBps: this.config.get<number>('payments.commissionRateBps', 1500),
        vatRateBps: this.config.get<number>('payments.commissionVatRateBps', 2000),
      },
    );
    return this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.create({
        data: {
          bookingId: booking.id,
          method: 'cb',
          purpose: 'cancellation_fee',
          status: 'pending',
          amountTtc: charge.amountTtcCents,
          currency: booking.currency,
          taxCreditEligibleAmount: 0,
          commission: {
            create: {
              chefProfileId: booking.chefProfileId,
              status: 'pending',
              ...withheldCommission(charge.amountTtcCents, commission.rateBps),
            },
          },
        },
      });
      await tx.bookingCancellationCharge.update({
        where: { id: charge.id },
        data: { paymentId: payment.id },
      });
      return payment;
    });
  }

  private async openCheckout(charge: FeeCharge) {
    if (!charge.paymentId) return null;
    const pending = await this.prisma.payment.findFirst({
      where: { id: charge.paymentId, status: 'pending', stripePaymentIntentId: null },
    });
    const sessionId = checkoutSessionOf(pending?.metadata ?? null);
    if (!pending || !sessionId) return null;
    try {
      const session = await this.stripe.getClient().checkout.sessions.retrieve(sessionId);
      if (session.payment_status === 'paid') {
        throw feeBeingPaid();
      }
      if (session.status === 'open' && session.url) {
        return { sessionId: session.id, url: session.url };
      }
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      // Not known: `closeOpenPages` asks again, and opens no second page blindly.
    }
    return null;
  }

  /** The attempt failed: the payment is retired, the fee waits for the client. */
  private async failAttempt(chargeId: string | null, paymentId: string, reason: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: paymentId },
        data: { status: 'failed', failureReason: reason },
      });
      await tx.commission.updateMany({
        where: { paymentId },
        data: { status: 'failed' },
      });
      if (chargeId) {
        await tx.bookingCancellationCharge.updateMany({
          where: { id: chargeId, status: { in: ['due', 'processing', 'failed'] } },
          data: { status: 'failed' },
        });
      }
    });
  }
}
