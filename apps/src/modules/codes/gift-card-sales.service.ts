import { randomUUID } from 'node:crypto';

import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Stripe from 'stripe';

import { AuditService } from '../../common/audit/audit.service';
import { stackOf } from '../../common/logging/app-logger';
import { formatMoney } from '../payments/payment-invoice-document';
import { DAY_MS, parisMinute, parisToday } from '../../common/paris-time';
import type { GiftCard, Prisma } from '../../generated/prisma/client';
import { BrevoService } from '../../integrations/brevo.service';
import { StripeService } from '../../integrations/stripe.service';
import { PrismaService } from '../../prisma/prisma.service';
import { addMonths } from '../chef-subscriptions/domain/subscription.rules';
import { saleVatRateBps } from '../payments/legacy-invoicing';
import { assertOwnSiteUrl } from '../payments/own-site-url';
import { htOf } from '../payments/payouts/net-price';
import { legalNameMention, sasIdentity } from '../payments/sas-identity';
import { codesOnline } from './domain/codes-online';
import { GIFT_CARD_MONTHS, GIFT_CARD_WITHDRAWAL_DAYS } from './domain/codes.rules';
import type { BuyGiftCardDto, IssueGiftCardDto } from './dto/codes.dto';
import { euros, longDay, renderGiftCardPdf, shortDay } from './gift-card-document';
import { GiftCardLedgerService } from './gift-card-ledger.service';

export const GIFT_CARD_PURPOSE = 'gift_card';
const CHECKOUT_MINUTES = 31;
/** The same form within this delay is the same purchase, while its page is open. */
const SAME_SALE_MS = CHECKOUT_MINUTES * 60_000;
const BATCH = 50;

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : (value?.id ?? null);

const cardNotFound = () =>
  new NotFoundException({ code: 'GIFT_CARD_NOT_FOUND', message: 'No such gift card.' });

/**
 * A gift card from the sale to the inbox. It is worth nothing until Stripe says it is
 * paid (webhook, or the buyer back from the page, whichever comes first); then it is
 * sent on the day chosen. The money goes to the platform account: no batch cooker is
 * known yet. The code leaves in the e-mail and its PDF only.
 */
@Injectable()
export class GiftCardSalesService {
  private readonly logger = new Logger(GiftCardSalesService.name);
  private readonly site: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeService,
    private readonly config: ConfigService,
    private readonly brevo: BrevoService,
    private readonly ledger: GiftCardLedgerService,
    private readonly audit: AuditService,
  ) {
    this.site = config.get<string>('publicSiteUrl', 'https://batchcooking.labsfood.fr');
  }

  // ── Sale ──────────────────────────────────────────────────────────────────

  /** `POST /gift-cards`: Stripe's page for the card just described. */
  async buy(dto: BuyGiftCardDto, now = new Date()): Promise<{ url: string }> {
    if (!(await codesOnline(this.prisma)).giftCards) {
      throw new ConflictException({
        code: 'GIFT_CARDS_NOT_SOLD',
        message: 'Gift cards are not on sale.',
      });
    }
    if (!this.stripe.configured) {
      throw new ServiceUnavailableException({
        code: 'PAYMENTS_UNAVAILABLE',
        message: 'Stripe is not configured (STRIPE_SECRET_KEY missing).',
      });
    }
    assertOwnSiteUrl(
      this.config,
      dto.returnUrl,
      'returnUrl must point at a Lab’s Food site.',
    );
    const sendOn = this.sendDay(dto.sendOn, now);
    const { card, page } = await this.openSale(now, {
      ...this.recipient(dto),
      amountCents: dto.amountCents,
      buyerName: dto.buyerName.trim(),
      buyerEmail: dto.buyerEmail.trim().toLowerCase(),
      vatRateBps: saleVatRateBps(this.config),
      sendOn,
    });
    if (page) return { url: page };
    const back = (outcome: string) => {
      const url = new URL(dto.returnUrl);
      url.searchParams.set('carte', outcome);
      return url.toString();
    };
    const metadata = { purpose: GIFT_CARD_PURPOSE, giftCardId: card.id };
    const session = await this.stripe.getClient().checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      locale: 'fr',
      customer_email: card.buyerEmail ?? undefined,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'eur',
            unit_amount: card.amountCents,
            product_data: { name: 'Carte cadeau Lab’s Food' },
          },
        },
      ],
      payment_intent_data: { metadata },
      metadata,
      expires_at: Math.floor(now.getTime() / 1000) + CHECKOUT_MINUTES * 60,
      // Stripe's placeholder, appended raw, never encoded.
      success_url: `${back('payee')}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: back('annulee'),
    });
    const kept = await this.prisma.giftCard.updateMany({
      where: { id: card.id, checkoutSessionId: null },
      data: { checkoutSessionId: session.id },
    });
    if (kept.count === 1) return { url: session.url ?? '' };
    // A second click opened its page first: that one stays, this one is closed.
    await this.stripe.getClient().checkout.sessions.expire(session.id);
    const { checkoutSessionId } = await this.prisma.giftCard.findUniqueOrThrow({
      where: { id: card.id },
    });
    return { url: (await this.openPage(checkoutSessionId!)) ?? '' };
  }

  /**
   * The card of this sale. The same form sent twice (a double click, a page reloaded, a
   * buyer back from Stripe) gives the card already waiting to be paid and its page, so
   * two pages are never open for one gift.
   */
  private async openSale(
    now: Date,
    data: Parameters<GiftCardSalesService['create']>[0],
  ): Promise<{ card: GiftCard; page: string | null }> {
    const card = await this.prisma.$transaction(async (tx) => {
      const buyer = `gift-card:${data.buyerEmail}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${buyer}))`;
      const same = await tx.giftCard.findFirst({
        where: {
          status: 'pending',
          buyerEmail: data.buyerEmail,
          buyerName: data.buyerName,
          recipientEmail: data.recipientEmail,
          recipientName: data.recipientName,
          message: data.message,
          amountCents: data.amountCents,
          sendOn: data.sendOn,
          createdAt: { gt: new Date(now.getTime() - SAME_SALE_MS) },
        },
        orderBy: { createdAt: 'desc' },
      });
      return same ?? this.create(data, tx);
    });
    if (!card.checkoutSessionId) return { card, page: null };
    const page = await this.openPage(card.checkoutSessionId);
    // Paid, or its page closed since: this is another purchase.
    return page ? { card, page } : { card: await this.create(data), page: null };
  }

  /** Stripe's page, while it can still be paid. */
  private async openPage(sessionId: string): Promise<string | null> {
    const session = await this.stripe.getClient().checkout.sessions.retrieve(sessionId);
    return session.status === 'open' ? session.url : null;
  }

  /** The buyer back from Stripe's page: the card is active without waiting. */
  async confirm(sessionId: string) {
    const card = await this.prisma.giftCard.findUnique({
      where: { checkoutSessionId: sessionId },
    });
    if (!card) throw cardNotFound();
    let paid = card.status === 'active';
    if (!paid && this.stripe.configured) {
      const session = await this.stripe
        .getClient()
        .checkout.sessions.retrieve(sessionId, { expand: ['payment_intent'] });
      const intent = session.payment_intent;
      if (session.payment_status === 'paid' && intent && typeof intent !== 'string') {
        await this.activate(card.id, intent.id);
        paid = true;
      }
    }
    return {
      paid,
      amountCents: card.amountCents,
      recipientName: card.recipientName,
      sendOn: card.sendOn,
    };
  }

  /** `payment_intent.*` of a gift card, told by its metadata: it has no booking. */
  async handleIntent(type: string, intent: Stripe.PaymentIntent): Promise<boolean> {
    if (intent.metadata?.purpose !== GIFT_CARD_PURPOSE) return false;
    if (type === 'payment_intent.succeeded' && intent.metadata.giftCardId) {
      await this.activate(intent.metadata.giftCardId, intent.id);
    }
    return true;
  }

  /** The buyer's bank takes the money back: what is left on the card goes with it. */
  async handleDispute(dispute: Stripe.Dispute): Promise<boolean> {
    const intentId = idOf(dispute.payment_intent);
    const card = intentId
      ? await this.prisma.giftCard.findUnique({
          where: { stripePaymentIntentId: intentId },
        })
      : null;
    if (!card) return false;
    await this.close(card);
    await this.audit.record({
      actorType: 'system',
      action: 'gift_card.disputed',
      subjectType: 'gift_card',
      subjectId: card.id,
      metadata: { disputeId: dispute.id, lostBalanceCents: card.balanceCents },
    });
    return true;
  }

  private async activate(cardId: string, intentId: string, now = new Date()) {
    const card = await this.prisma.giftCard.findUnique({ where: { id: cardId } });
    if (!card) throw cardNotFound();
    // `abandoned` too: a payment that took hours is still a payment.
    const moved = await this.prisma.giftCard.updateMany({
      where: { id: cardId, status: { in: ['pending', 'abandoned'] } },
      data: {
        status: 'active',
        balanceCents: card.amountCents,
        activatedAt: now,
        expiresAt: this.expiry(card.sendOn, now),
        stripePaymentIntentId: intentId,
      },
    });
    if (moved.count !== 1) return;
    this.logger.log({ event: 'gift_card.sold', giftCardId: cardId });
    await this.sendReceipt(cardId);
    await this.send(cardId, now);
  }

  // ── The team ──────────────────────────────────────────────────────────────

  /** A card Lab’s Food gives: nothing sold, so no VAT. */
  async issue(adminUserId: string, dto: IssueGiftCardDto, now = new Date()) {
    const sendOn = this.sendDay(dto.sendOn, now);
    const card = await this.create({
      ...this.recipient(dto),
      amountCents: dto.amountCents,
      buyerName: 'Lab’s Food',
      buyerEmail: null,
      vatRateBps: 0,
      sendOn,
      status: 'active',
      balanceCents: dto.amountCents,
      activatedAt: now,
      expiresAt: this.expiry(sendOn, now),
      issuedByUserId: adminUserId,
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'gift_card.issued',
      subjectType: 'gift_card',
      subjectId: card.id,
      metadata: { amountCents: card.amountCents },
    });
    await this.send(card.id, now);
    return card;
  }

  /** The buyer changed their mind: fourteen days, and nothing spent. */
  async refund(adminUserId: string, cardId: string, now = new Date()): Promise<void> {
    const card = await this.prisma.giftCard.findUnique({ where: { id: cardId } });
    if (!card) throw cardNotFound();
    const deadline =
      (card.activatedAt?.getTime() ?? 0) + GIFT_CARD_WITHDRAWAL_DAYS * DAY_MS;
    if (
      card.status !== 'active' ||
      card.balanceCents !== card.amountCents ||
      !card.stripePaymentIntentId ||
      deadline < now.getTime()
    ) {
      throw new ConflictException({
        code: 'GIFT_CARD_NOT_REFUNDABLE',
        message: 'Only an unused card bought less than 14 days ago is refunded.',
      });
    }
    // Emptied first, so it cannot be spent while Stripe answers.
    if (!(await this.close(card, now))) {
      throw new ConflictException({
        code: 'GIFT_CARD_NOT_REFUNDABLE',
        message: 'This card has just been used.',
      });
    }
    try {
      await this.stripe
        .getClient()
        .refunds.create(
          { payment_intent: card.stripePaymentIntentId },
          { idempotencyKey: `gift-card-refund-${card.id}` },
        );
    } catch (error) {
      await this.prisma.$transaction([
        this.prisma.giftCard.update({
          where: { id: card.id },
          data: { status: 'active', balanceCents: card.balanceCents, refundedAt: null },
        }),
        this.prisma.giftCardMovement.deleteMany({
          where: { giftCardId: card.id, kind: 'refunded' },
        }),
      ]);
      throw error;
    }
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'gift_card.refunded',
      subjectType: 'gift_card',
      subjectId: card.id,
      metadata: { amountCents: card.amountCents },
    });
  }

  private close(card: GiftCard, now = new Date()): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const moved = await tx.giftCard.updateMany({
        where: { id: card.id, status: 'active', balanceCents: card.balanceCents },
        data: { status: 'refunded', balanceCents: 0, refundedAt: now },
      });
      if (moved.count !== 1) return false;
      await tx.giftCardMovement.create({
        data: { giftCardId: card.id, kind: 'refunded', amountCents: card.balanceCents },
      });
      return true;
    });
  }

  // ── E-mails ───────────────────────────────────────────────────────────────

  /** Due and not sent: the day chosen is here, or an e-mail did not leave. */
  async sendDue(now = new Date()): Promise<number> {
    const [cards, receipts] = await Promise.all([
      this.prisma.giftCard.findMany({
        where: {
          status: 'active',
          sentAt: null,
          OR: [{ sendOn: null }, { sendOn: { lte: parisToday(now) } }],
        },
        select: { id: true },
        take: BATCH,
      }),
      this.prisma.giftCard.findMany({
        where: { status: 'active', receiptSentAt: null, buyerEmail: { not: null } },
        select: { id: true },
        take: BATCH,
      }),
    ]);
    for (const { id } of receipts) await this.sendReceipt(id);
    for (const { id } of cards) await this.send(id, now);
    return cards.length + receipts.length;
  }

  /**
   * `GIFT_CARD_SECRET` changed (a leak): every card not yet on an account gets the code
   * the new secret gives, and its e-mail leaves again. The former codes stop working. A
   * card already on an account needs no code any more, so it is left alone. An hour's
   * grace: during a deployment, the instance still on the old secret would undo it.
   */
  async renewCodes(now = new Date()): Promise<number> {
    const settled = new Date(now.getTime() - 3_600_000);
    const cards = await this.prisma.giftCard.findMany({
      where: {
        status: { in: ['pending', 'active'] },
        ownerUserId: null,
        createdAt: { lt: settled },
        OR: [{ codeRenewedAt: null }, { codeRenewedAt: { lt: settled } }],
      },
      select: { id: true, codeHash: true },
    });
    let renewed = 0;
    for (const { id, codeHash } of cards) {
      const fresh = this.codeFields(id);
      if (fresh.codeHash === codeHash) continue;
      const { count } = await this.prisma.giftCard.updateMany({
        where: { id, codeHash, ownerUserId: null },
        data: { ...fresh, codeRenewedAt: now, sentAt: null },
      });
      renewed += count;
    }
    if (renewed > 0) {
      this.logger.warn({ event: 'gift_card.codes_renewed', count: renewed });
      await this.audit.record({
        actorType: 'system',
        action: 'gift_card.codes_renewed',
        subjectType: 'gift_card',
        metadata: { count: renewed },
      });
    }
    return renewed;
  }

  private async send(cardId: string, now = new Date()): Promise<void> {
    const card = await this.prisma.giftCard.findUniqueOrThrow({ where: { id: cardId } });
    if (card.sendOn && card.sendOn > parisToday(now)) return;
    // Eight in the morning at the earliest on a chosen day: a gift is not a night alert.
    if (card.sendOn && now < parisMinute(parisToday(now), 8 * 60)) return;
    await this.once(card, 'sentAt', async () => {
      const code = this.ledger.codeOf(card.id);
      const document = {
        code,
        amountCents: card.amountCents,
        recipientName: card.recipientName,
        buyerName: card.buyerName,
        message: card.message,
        expiresAt: card.expiresAt!,
      };
      const pdf = await renderGiftCardPdf(document);
      return this.brevo.sendTemplate({
        templateId: this.brevo.templates.giftCard,
        to: { email: card.recipientEmail, name: card.recipientName },
        label: 'gift-card',
        params: {
          recipientName: card.recipientName,
          buyerName: card.buyerName,
          message: card.message ?? '',
          amount: euros(card.amountCents),
          code,
          expiresShort: shortDay(card.expiresAt!),
          expiresLong: longDay(card.expiresAt!),
          menuUrl: `${this.site}/menu`,
          renewed: card.codeRenewedAt !== null,
        },
        attachment: [
          { name: 'carte-cadeau-labs-food.pdf', content: pdf.toString('base64') },
        ],
      });
    });
  }

  private async sendReceipt(cardId: string): Promise<void> {
    const card = await this.prisma.giftCard.findUniqueOrThrow({ where: { id: cardId } });
    if (!card.buyerEmail) return;
    const amountHtCents = htOf(card.amountCents, card.vatRateBps);
    const vatNumber = process.env.SAS_VAT_NUMBER?.trim();
    await this.once(card, 'receiptSentAt', () =>
      this.brevo.sendTemplate({
        templateId: this.brevo.templates.giftCardBuyer,
        to: { email: card.buyerEmail!, name: card.buyerName },
        label: 'gift-card-buyer',
        params: {
          buyerName: card.buyerName,
          recipientName: card.recipientName,
          amount: euros(card.amountCents),
          sendOn: card.sendOn ? longDay(card.sendOn) : '',
          expiresLong: longDay(card.expiresAt!),
          // The receipt: VAT is due at the sale (single-purpose voucher).
          reference: `CC-${card.id.slice(0, 8).toUpperCase()}`,
          paidOn: longDay(card.activatedAt!),
          amountHt: formatMoney(amountHtCents, 'EUR'),
          vatRate: (card.vatRateBps / 100).toLocaleString('fr-FR'),
          amountVat: formatMoney(card.amountCents - amountHtCents, 'EUR'),
          amountTtc: formatMoney(card.amountCents, 'EUR'),
          seller: legalNameMention(sasIdentity()).replace(
            /\.$/,
            vatNumber ? `, TVA ${vatNumber}.` : '.',
          ),
        },
      }),
    );
  }

  /** A month before the end, to whoever holds what is left of it. */
  async remindExpiring(now = new Date()): Promise<number> {
    const cards = await this.prisma.giftCard.findMany({
      where: {
        status: 'active',
        balanceCents: { gt: 0 },
        sentAt: { not: null },
        expiryReminderSentAt: null,
        expiresAt: { gt: now, lte: new Date(now.getTime() + 30 * DAY_MS) },
      },
      include: { owner: { select: { email: true, fullName: true, deletedAt: true } } },
      take: BATCH,
    });
    for (const card of cards) {
      const owner = card.owner && !card.owner.deletedAt ? card.owner : null;
      await this.once(card, 'expiryReminderSentAt', () =>
        this.brevo.sendTemplate({
          templateId: this.brevo.templates.giftCardExpiring,
          to: { email: owner?.email ?? card.recipientEmail },
          label: 'gift-card-expiring',
          params: {
            recipientName: owner?.fullName ?? card.recipientName,
            balance: euros(card.balanceCents),
            last4: card.codeLast4,
            expiresLong: longDay(card.expiresAt!),
            menuUrl: `${this.site}/menu`,
          },
        }),
      );
    }
    return cards.length;
  }

  /** Claimed first, given back when the e-mail did not leave: the job tries again. */
  private async once(
    card: GiftCard,
    field: 'sentAt' | 'receiptSentAt' | 'expiryReminderSentAt',
    send: () => Promise<{ sent: boolean }>,
  ): Promise<void> {
    const claimed = await this.prisma.giftCard.updateMany({
      where: { id: card.id, status: 'active', [field]: null },
      data: { [field]: new Date() },
    });
    if (claimed.count !== 1) return;
    let sent = false;
    try {
      ({ sent } = await send());
    } catch (error) {
      this.logger.error(
        { event: 'gift_card.email_failed', giftCardId: card.id, email: field },
        stackOf(error),
      );
    }
    if (!sent) {
      await this.prisma.giftCard.update({
        where: { id: card.id },
        data: { [field]: null },
      });
    }
  }

  /** Two hours without a payment: Stripe's page closed long ago. */
  async abandonStale(now = new Date()): Promise<number> {
    const { count } = await this.prisma.giftCard.updateMany({
      where: {
        status: 'pending',
        createdAt: { lt: new Date(now.getTime() - 2 * 3_600_000) },
      },
      data: { status: 'abandoned' },
    });
    return count;
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private recipient(dto: IssueGiftCardDto) {
    return {
      recipientName: dto.recipientName.trim(),
      recipientEmail: dto.recipientEmail.trim().toLowerCase(),
      message: dto.message?.trim() || null,
    };
  }

  private create(
    data: Omit<Prisma.GiftCardUncheckedCreateInput, 'id' | 'codeHash' | 'codeLast4'>,
    db: Pick<Prisma.TransactionClient, 'giftCard'> = this.prisma,
  ): Promise<GiftCard> {
    const id = randomUUID();
    return db.giftCard.create({ data: { ...data, id, ...this.codeFields(id) } });
  }

  private codeFields(id: string) {
    const code = this.ledger.codeOf(id);
    return { codeHash: this.ledger.hashOf(code), codeLast4: code.slice(-4) };
  }

  private sendDay(day: string | undefined, now: Date): Date | null {
    if (!day) return null;
    const date = new Date(`${day}T00:00:00.000Z`);
    const today = parisToday(now);
    if (Number.isNaN(+date) || date < today || date > addMonths(today, 12)) {
      throw new UnprocessableEntityException({
        code: 'SEND_DATE_INVALID',
        message: '`sendOn` is a day from today to a year from now.',
      });
    }
    return date > today ? date : null;
  }

  /** Six months from the day it is received, the last day included. */
  private expiry(sendOn: Date | null, now: Date): Date {
    const from = sendOn && sendOn > now ? sendOn : parisToday(now);
    const last = addMonths(from, GIFT_CARD_MONTHS);
    return new Date(parisMinute(new Date(last.getTime() + DAY_MS), 0).getTime() - 1);
  }
}
