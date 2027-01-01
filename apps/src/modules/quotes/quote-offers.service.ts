import { trackWork } from '../../common/background';
import { jobFailed, MonitoredCron } from '../../common/jobs/monitored-cron';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';

import { AuditService } from '../../common/audit/audit.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { passMemosOn } from '../household/pass-memos';
import { MessagingService } from '../messaging/services/messaging.service';
import { findCommissionBlock } from '../payments/commission-standing';
import { saleVatRateBps } from '../payments/legacy-invoicing';
import { PlatformSettingsService } from '../platform-settings/platform-settings.service';
import { BookingCodesService } from '../codes/booking-codes.service';
import { ShoppingListsService } from '../shopping-lists/shopping-lists.service';
import {
  ACTIVE_OFFER,
  MAX_DAYS_AHEAD,
  MAX_OFFER_DISHES,
  MIN_NET_CENTS,
  Hours,
  offerDishLines,
  parisToday,
  priceFromClient,
  priceOffer,
  askedTime,
  sessionHours,
  sessionWindow,
} from './domain/quote.rules';
import { CreateChefQuoteDto, CreateQuoteOfferDto } from './dto/quote.dto';
import { LoadedQuote, QuoteView } from './quote.views';
import { QuotesMailer } from './quotes.mailer';
import { ChefIdentity, QuotesService } from './quotes.service';
import { contractConsentRequired } from '../bookings/domain/contract.errors';
import {
  acceptedConsents,
  consentsAuditMetadata,
  contractGaps,
  type ConsentsInput,
} from '../bookings/domain/contract.rules';
import { chefAlreadyBooked, isChefOverlap } from '../bookings/domain/booking-overlap';
import { PushService } from '../push/push.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_VALIDITY_DAYS = 7;

/** The line a custom prestation hangs on in a batch cooker's catalogue. */
export const CUSTOM_OFFER_NAME = 'Prestation sur-mesure';

const offerNotFound = () =>
  new NotFoundException({ code: 'OFFER_NOT_FOUND', message: 'Offer not found.' });

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * Offers on a custom request, and what an accepted one becomes.
 *
 * The batch cooker types what the client pays, or a net; the other one is computed
 * once with the commission of that day, and both are stored. The client answers the one active offer.
 * Accepting it is the agreement on the price: that, and nothing earlier, creates
 * the prestation, opens the conversation and tells both sides.
 */
@Injectable()
export class QuoteOffersService {
  private readonly logger = new Logger(QuoteOffersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly quotes: QuotesService,
    private readonly settings: PlatformSettingsService,
    private readonly messaging: MessagingService,
    private readonly mailer: QuotesMailer,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly shoppingLists: ShoppingListsService,
    private readonly bookingCodes: BookingCodesService,
    private readonly push: PushService,
  ) {}

  // ── Batch cooker ──────────────────────────────────────────────────────────

  async createAsChef(
    clerkUserId: string,
    quoteId: string,
    dto: CreateQuoteOfferDto,
  ): Promise<QuoteView> {
    const chef = await this.quotes.chefIdentity(clerkUserId);
    const quote = await this.quotes.loadAssignedTo(chef, quoteId);
    await this.create(quote, chef, dto, { actorType: 'chef', actorUserId: chef.userId });
    return this.quotes.view(await this.quotes.load(quoteId), 'chef');
  }

  /**
   * A free offer (MajorD, 14/12): the batch cooker proposes a prestation as a
   * client asks for one, and prices it in the same move. It is a request written
   * by the batch cooker (`proposedByChef`) with its offer on it, so the client
   * answers it like any offer and acceptance creates the prestation the usual way.
   * Every rule of an offer applies: net of 10 € at least, commission, dishes,
   * allergies. A refused offer takes its request with it.
   */
  async createFreeAsChef(
    clerkUserId: string,
    dto: CreateChefQuoteDto,
  ): Promise<QuoteView> {
    const chef = await this.quotes.chefIdentity(clerkUserId);
    const quote = await this.quotes.createForClientAsChef(chef, dto);
    try {
      await this.create(
        quote,
        chef,
        {
          netCents: dto.netCents,
          clientPriceCents: dto.clientPriceCents,
          validityDays: dto.validityDays,
          conditions: dto.conditions,
          dishIds: dto.dishIds,
          menuIds: dto.menuIds,
          expressDishes: dto.expressDishes,
        },
        { actorType: 'chef', actorUserId: chef.userId },
      );
    } catch (error) {
      await this.quotes.discardFreeOffer(quote.id);
      throw error;
    }
    return this.quotes.view(await this.quotes.load(quote.id), 'chef');
  }

  /** The batch cooker takes their offer back before the client has answered. */
  async withdrawAsChef(
    clerkUserId: string,
    quoteId: string,
    offerId: string,
  ): Promise<QuoteView> {
    const chef = await this.quotes.chefIdentity(clerkUserId);
    await this.quotes.loadForChef(chef, quoteId);
    const { count } = await this.prisma.quoteOffer.updateMany({
      where: {
        id: offerId,
        quoteId,
        chefProfileId: chef.chefProfileId,
        status: { in: [...ACTIVE_OFFER] },
      },
      data: { status: 'withdrawn', decidedAt: new Date() },
    });
    if (count === 0) throw offerNotFound();
    // Back to the batch cooker: they may send another one. A free offer withdrawn
    // is over: the client never asked, so there is nothing left to answer.
    await this.prisma.quote.updateMany({
      where: { id: quoteId, status: 'quoted', proposedByChef: false },
      data: { status: 'submitted' },
    });
    await this.prisma.quote.updateMany({
      where: { id: quoteId, status: 'quoted', proposedByChef: true },
      data: { status: 'cancelled' },
    });
    return this.quotes.view(await this.quotes.load(quoteId), 'chef');
  }

  // ── Admin ─────────────────────────────────────────────────────────────────

  /**
   * An admin prices the request in the name of the batch cooker it is with, for
   * the day the batch cooker cannot do it themselves. Same offer, same rules.
   */
  async createAsAdmin(
    clerkUserId: string,
    quoteId: string,
    dto: CreateQuoteOfferDto,
    requestId?: string,
  ): Promise<QuoteView> {
    const admin = await this.quotes.me(clerkUserId);
    const quote = await this.quotes.load(quoteId);
    const profile = quote.assignedChefUserId
      ? await this.prisma.chefProfile.findUnique({
          where: { userId: quote.assignedChefUserId },
          select: { id: true, userId: true },
        })
      : null;
    if (!profile) {
      throw new ConflictException({
        code: 'QUOTE_HAS_NO_CHEF',
        message: 'Assign a batch cooker before pricing: the offer is made in their name.',
      });
    }
    await this.create(quote, { userId: profile.userId, chefProfileId: profile.id }, dto, {
      actorType: 'admin',
      actorUserId: admin.id,
      requestId,
    });
    return this.quotes.view(await this.quotes.load(quoteId), 'admin');
  }

  // ── Client ────────────────────────────────────────────────────────────────

  /**
   * The client accepts: the offer is settled and the prestation exists, in one
   * transaction. The conversation and the emails follow, and never undo it.
   */
  async accept(
    clerkUserId: string,
    quoteId: string,
    offerId?: string,
    consentsInput?: ConsentsInput,
  ): Promise<QuoteView> {
    const user = await this.quotes.me(clerkUserId);
    const quote = await this.quotes.loadForClient(user.id, quoteId);
    const offer = this.activeOffer(quote, offerId);
    const now = new Date();

    if (offer.validUntil.getTime() < now.getTime()) {
      await this.expire([offer.id]);
      throw new ConflictException({
        code: 'OFFER_EXPIRED',
        message: 'This offer has expired. The batch cooker can send a new one.',
      });
    }

    const day = offer.proposedDate ?? quote.desiredDate;
    const hours = sessionHours(quote, offer);
    if (!day || !hours) {
      throw new ConflictException({
        code: 'QUOTE_HAS_NO_DATE',
        message: 'This request has no date: it cannot become a prestation.',
      });
    }
    const window = sessionWindow(day, hours);
    // An offer may outlive the day it is for: it is over once the session would have begun.
    if (window.startsAt.getTime() <= now.getTime()) {
      await this.expire([offer.id]);
      throw new ConflictException({
        code: 'OFFER_EXPIRED',
        message: 'The day of this offer has passed. The batch cooker can send a new one.',
      });
    }
    await this.assertChefWorks(offer.chefProfileId);
    // CGV art. 5.1: accepting concludes the contract now, so the boxes come with it.
    // A custom prestation has no shopping by the batch cooker: no débours mandate.
    const consents = acceptedConsents(consentsInput, now);
    const missing = contractGaps(consents, {
      chefShops: false,
      startsAt: window.startsAt,
      latestConclusion: now,
      bookedAt: now,
    });
    if (missing.length) throw contractConsentRequired(missing, 'booking');
    const address = [
      quote.addressLine,
      [quote.addressPostalCode, quote.addressCity].filter(Boolean).join(' '),
    ]
      .filter(Boolean)
      .join(', ');

    let bookingId: string;
    try {
      bookingId = await this.prisma.$transaction(async (tx) => {
        // Settles the offer only if nobody else has: two taps on "accept", or an
        // acceptance racing the expiry job, must not create two prestations.
        const settled = await tx.quoteOffer.updateMany({
          where: { id: offer.id, status: { in: [...ACTIVE_OFFER] } },
          data: { status: 'accepted', decidedAt: now },
        });
        if (settled.count === 0) {
          throw new ConflictException({
            code: 'OFFER_NOT_ACTIVE',
            message: 'This offer is no longer open.',
          });
        }
        const line =
          (await tx.serviceOffer.findFirst({
            where: { chefProfileId: offer.chefProfileId, name: CUSTOM_OFFER_NAME },
            select: { id: true },
          })) ??
          (await tx.serviceOffer.create({
            data: {
              chefProfileId: offer.chefProfileId,
              name: CUSTOM_OFFER_NAME,
              description: 'Prestations issues d’une demande sur-mesure.',
              durationMinutes: 240,
              priceCents: 0,
              // Not something to book from the storefront: each one is priced.
              isActive: false,
            },
            select: { id: true },
          }));
        const booking = await tx.booking.create({
          data: {
            // One prestation per request: unique by construction.
            reference: quote.reference.replace(/^DEM-/, 'LF-SM-'),
            clientId: quote.clientId,
            chefProfileId: offer.chefProfileId,
            serviceOfferId: line.id,
            bookingDate: day,
            timeSlot: window.label,
            persons: quote.persons,
            startsAt: window.startsAt,
            endsAt: window.endsAt,
            status: 'confirmed',
            concludedAt: now,
            ...consents,
            commissionBps: offer.commissionBps,
            priceCents: offer.clientPriceCents,
            amountTtc: offer.clientPriceCents,
            amountAfterTax: offer.afterTaxCreditCents,
            addressLine: address.slice(0, 255) || null,
            addressCity: quote.addressCity,
            addressPostalCode: quote.addressPostalCode,
            notes: quote.brief,
            // Decision of 15/11: on a custom prestation the client does the shopping
            // (no débours mandate), so no list reminder goes to the batch cooker.
            shoppingByClient: true,
          },
          select: { id: true },
        });
        // The offer's dishes become the prestation's, for the persons asked, and
        // their recipe versions and allergens are pinned now (Recettes lot 3).
        if (offer.dishes.length) {
          await tx.bookingMeal.createMany({
            data: offer.dishes.map(({ meal }) => ({
              bookingId: booking.id,
              mealId: meal.id,
              portions: quote.persons,
            })),
          });
          await this.shoppingLists.pinRecipes(booking.id, { db: tx });
        }
        await tx.quote.update({
          where: { id: quote.id },
          data: { status: 'accepted', bookingId: booking.id },
        });
        await passMemosOn(tx, quote.clientId, booking.id);
        // The client's codes are for the catalogue: only the batch cooker's relief here.
        await this.bookingCodes.onCreated(tx, booking.id, null);
        return booking.id;
      });
    } catch (error) {
      // The batch cooker already has a prestation then (MajorD 17/12): no double booking.
      if (isChefOverlap(error)) throw chefAlreadyBooked();
      if (!isUniqueViolation(error)) throw error;
      throw new ConflictException({
        code: 'OFFER_NOT_ACTIVE',
        message: 'This request already became a prestation.',
      });
    }

    await this.audit.record({
      actorType: 'client',
      actorUserId: user.id,
      action: 'quote.offer_accepted',
      subjectType: 'quote',
      subjectId: quote.id,
      metadata: { offerId: offer.id, bookingId },
    });
    if (consents.contractVersion) {
      await this.audit.record({
        actorType: 'client',
        actorUserId: user.id,
        action: 'booking.consents',
        subjectType: 'booking',
        subjectId: bookingId,
        metadata: consentsAuditMetadata(consents),
      });
    }
    void trackWork(
      this.afterAcceptance(quote, offer, {
        bookingId,
        day,
        hours,
        address,
        // The contract email (bookings-contract-mail) is then the client's confirmation.
        contract: consents.contractVersion !== null,
      }),
    );
    return this.quotes.view(await this.quotes.load(quoteId), 'client');
  }

  async decline(
    clerkUserId: string,
    quoteId: string,
    offerId: string,
    reason?: string,
  ): Promise<QuoteView> {
    const user = await this.quotes.me(clerkUserId);
    const quote = await this.quotes.loadForClient(user.id, quoteId);
    const offer = this.activeOffer(quote, offerId);

    const { count } = await this.prisma.quoteOffer.updateMany({
      where: { id: offer.id, status: { in: [...ACTIVE_OFFER] } },
      data: { status: 'declined', decidedAt: new Date(), declineReason: reason || null },
    });
    if (count === 0) throw offerNotFound();
    await this.prisma.quote.updateMany({
      where: { id: quoteId, status: 'quoted' },
      data: { status: 'declined' },
    });
    void trackWork(this.notifyDeclined(quote, offer.chefProfileId, reason ?? null));
    return this.quotes.view(await this.quotes.load(quoteId), 'client');
  }

  // ── Expiry ────────────────────────────────────────────────────────────────

  /**
   * An offer nobody answered in time stops being one. Safe on several replicas:
   * each update only touches rows still in the state it expects.
   */
  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'quote-offers-expiry' })
  @MonitoredCron('quote-offers-expiry', {
    checkinMargin: 5,
    maxRuntime: 5,
    failureIssueThreshold: 3,
  })
  async expireDue(): Promise<number> {
    try {
      const due = await this.prisma.quoteOffer.findMany({
        where: { status: { in: [...ACTIVE_OFFER] }, validUntil: { lt: new Date() } },
        select: { id: true },
      });
      if (due.length === 0) return 0;
      const expired = await this.expire(due.map((offer) => offer.id));
      if (expired > 0) this.logger.log(`Expired ${expired} offer(s).`);
      return expired;
    } catch (error) {
      jobFailed(error);
      this.logger.error(
        'Offer expiry job failed',
        error instanceof Error ? error.stack : String(error),
      );
      return 0;
    }
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private async create(
    quote: LoadedQuote,
    chef: ChefIdentity,
    dto: CreateQuoteOfferDto,
    actor: { actorType: 'chef' | 'admin'; actorUserId: string; requestId?: string },
  ): Promise<void> {
    this.quotes.assertAwaitingChef(quote);
    // The client could not accept it: said now to the one who can act, not to them later.
    await this.assertChefWorks(chef.chefProfileId);

    // A commission Lab's Food could not collect stops a batch cooker taking on new
    // work. An offer is where new work starts here, so this is where it stops.
    const block = await findCommissionBlock(
      this.prisma,
      chef.chefProfileId,
      this.config.get<number>('payments.commissionDebitMaxAttempts', 3),
    );
    if (block) {
      throw new ConflictException({ code: 'COMMISSION_UNPAID', message: block.message });
    }

    const proposedDate = dto.proposedDate
      ? new Date(`${dto.proposedDate}T00:00:00.000Z`)
      : null;
    if (proposedDate && proposedDate.getTime() <= parisToday().getTime()) {
      throw new UnprocessableEntityException({
        code: 'DATE_TOO_SOON',
        message: 'proposedDate must be tomorrow at the earliest.',
      });
    }
    if (
      proposedDate &&
      proposedDate.getTime() > parisToday().getTime() + MAX_DAYS_AHEAD * 86_400_000
    ) {
      throw new UnprocessableEntityException({
        code: 'DATE_TOO_FAR',
        message: `proposedDate must be within ${MAX_DAYS_AHEAD} days.`,
      });
    }

    const day = proposedDate ?? quote.desiredDate;
    const moved = askedTime({
      timeSlot: dto.proposedTimeSlot,
      startTime: dto.proposedStartTime,
    });
    const proposed = {
      proposedTimeSlot: moved.timeSlot,
      proposedStartTime: moved.startTime,
    };
    const hours = sessionHours(quote, proposed);
    const sessionStart = day && hours ? sessionWindow(day, hours).startsAt : null;
    if (sessionStart && sessionStart.getTime() <= Date.now()) {
      throw new UnprocessableEntityException({
        code: 'DATE_TOO_SOON',
        message: 'The day asked for has passed: send another one in proposedDate.',
      });
    }

    const { commissionBps } = await this.settings.chefCommission(
      chef.chefProfileId,
      quote.clientId,
    );
    const { netCents, ...price } = this.priceOf(dto, commissionBps);
    // Never open past the session it is for.
    const validUntil = new Date(
      Math.min(
        Date.now() + (dto.validityDays ?? DEFAULT_VALIDITY_DAYS) * DAY_MS,
        sessionStart?.getTime() ?? Infinity,
      ),
    );
    const chosen = await this.chosenDishes(quote, chef, dto);
    const express = dto.expressDishes ?? [];

    let dishCount = 0;
    try {
      await this.prisma.$transaction(async (tx) => {
        // Express dishes: written for this request, out of the catalogue until the
        // batch cooker keeps or drops them, after the prestation.
        const expressIds: string[] = [];
        for (const dish of express) {
          const row = await tx.meal.create({
            data: {
              name: dish.name,
              description: dish.description || null,
              chefProfileId: chef.chefProfileId,
              createdByUserId: actor.actorUserId,
              status: 'draft',
              prepTime: 0,
              portions: quote.persons,
              allergens: dish.allergens ?? [],
              allergensNone: false,
              expressQuoteId: quote.id,
            },
            select: { id: true },
          });
          expressIds.push(row.id);
        }
        const lines = offerDishLines({ ...chosen, expressIds });
        dishCount = lines.length;
        const offer = await tx.quoteOffer.create({
          data: {
            quoteId: quote.id,
            chefProfileId: chef.chefProfileId,
            netCents,
            commissionBps,
            clientPriceCents: price.clientPriceCents,
            afterTaxCreditCents: price.afterTaxCreditCents,
            vatRateBps: price.vatRateBps,
            vatCents: price.vatCents,
            proposedDate,
            ...proposed,
            conditions: dto.conditions || null,
            validUntil,
          },
          select: { id: true },
        });
        if (lines.length) {
          await tx.quoteOfferDish.createMany({
            data: lines.map((line) => ({ offerId: offer.id, ...line })),
          });
        }
        await tx.quote.update({
          where: { id: quote.id },
          data: { status: 'quoted' },
        });
      });
    } catch (error) {
      // The partial unique index: another offer went in between the check and the write.
      if (!isUniqueViolation(error)) throw error;
      throw new ConflictException({
        code: 'OFFER_ALREADY_ACTIVE',
        message: 'An offer is already waiting for the client. Withdraw it first.',
      });
    }

    await this.audit.record({
      actorType: actor.actorType,
      actorUserId: actor.actorUserId,
      action: 'quote.offer_sent',
      subjectType: 'quote',
      subjectId: quote.id,
      metadata: {
        netCents,
        commissionBps,
        ...price,
        dishes: dishCount,
        expressDishes: express.length,
      },
      requestId: actor.requestId,
    });
    void trackWork(this.notifyOffer(quote, chef.chefProfileId, price, validUntil));
  }

  /** From the price the client pays (MajorD, 22/12), or from the net. */
  private priceOf(dto: CreateQuoteOfferDto, commissionBps: number) {
    const vatRateBps = saleVatRateBps(this.config);
    if (dto.clientPriceCents == null) {
      const netCents = dto.netCents!;
      return { netCents, ...priceOffer(netCents, commissionBps, vatRateBps) };
    }
    if (dto.netCents != null) {
      throw new UnprocessableEntityException({
        code: 'PRICE_GIVEN_TWICE',
        message: 'Give clientPriceCents or netCents, not both.',
      });
    }
    const price = priceFromClient(dto.clientPriceCents, commissionBps, vatRateBps);
    if (price.netCents < MIN_NET_CENTS) {
      throw new UnprocessableEntityException({
        code: 'NET_TOO_LOW',
        message: `The batch cooker must receive at least ${MIN_NET_CENTS / 100} €.`,
        netCents: price.netCents,
      });
    }
    return price;
  }

  /**
   * The dishes the batch cooker named, checked as theirs and on offer: their
   * published dishes and menus, and the express dishes of this request they have
   * not dropped. Every unknown id is reported at once (`OFFER_DISH_INVALID`).
   */
  private async chosenDishes(
    quote: LoadedQuote,
    chef: ChefIdentity,
    dto: CreateQuoteOfferDto,
  ): Promise<{ menus: { id: string; dishIds: string[] }[]; dishIds: string[] }> {
    const menuIds = dto.menuIds ?? [];
    const dishIds = dto.dishIds ?? [];
    const [menus, dishes] = await Promise.all([
      menuIds.length
        ? this.prisma.menu.findMany({
            where: {
              id: { in: menuIds },
              chefProfileId: chef.chefProfileId,
              status: 'published',
            },
            select: {
              id: true,
              dishes: { orderBy: { position: 'asc' }, select: { mealId: true } },
            },
          })
        : [],
      dishIds.length
        ? this.prisma.meal.findMany({
            where: {
              id: { in: dishIds },
              chefProfileId: chef.chefProfileId,
              OR: [
                {
                  status: 'published',
                  OR: [{ expressQuoteId: null }, { expressDecision: 'kept' }],
                },
                { expressQuoteId: quote.id, expressDecision: null },
              ],
            },
            select: { id: true },
          })
        : [],
    ]);
    const found = new Set([...menus.map((m) => m.id), ...dishes.map((d) => d.id)]);
    const invalid = [...menuIds, ...dishIds].filter((id) => !found.has(id));
    if (invalid.length) {
      throw new UnprocessableEntityException({
        code: 'OFFER_DISH_INVALID',
        message:
          'Only your published dishes and menus, and the express dishes of this ' +
          'request you have not dropped, can be put in an offer.',
        ids: invalid,
      });
    }
    // Kept in the order the batch cooker gave them.
    const ordered = menuIds.map((id) => menus.find((m) => m.id === id)!);
    const chosen = {
      menus: ordered.map((m) => ({ id: m.id, dishIds: m.dishes.map((d) => d.mealId) })),
      dishIds,
    };
    const total = offerDishLines({ ...chosen, expressIds: [] }).length;
    if (total + (dto.expressDishes?.length ?? 0) > MAX_OFFER_DISHES) {
      throw new UnprocessableEntityException({
        code: 'OFFER_TOO_MANY_DISHES',
        message: `An offer carries at most ${MAX_OFFER_DISHES} dishes, menus included.`,
      });
    }
    return chosen;
  }

  /** The batch cooker can still cook: verified, not paused, not suspended, not deleted. */
  private async assertChefWorks(chefProfileId: string) {
    const working = await this.prisma.chefProfile.count({
      where: {
        id: chefProfileId,
        isVerified: true,
        pausedAt: null,
        // Suspended and not back since; offline by choice does not stop custom requests.
        OR: [{ autoSuspendedAt: null }, { isActive: true }],
        user: { deletedAt: null },
      },
    });
    if (working === 0) {
      throw new ConflictException({
        code: 'CHEF_NOT_AVAILABLE',
        message: 'This batch cooker does not take prestations at the moment.',
      });
    }
  }

  /** The offer the client is answering: the active one, and the one they named. */
  private activeOffer(quote: LoadedQuote, offerId?: string) {
    const active = quote.offers.find((offer) =>
      (ACTIVE_OFFER as readonly string[]).includes(offer.status),
    );
    if (!active || (offerId && active.id !== offerId)) {
      // Named an offer that exists but is settled: say so rather than "not found".
      if (offerId && quote.offers.some((offer) => offer.id === offerId)) {
        throw new ConflictException({
          code: 'OFFER_NOT_ACTIVE',
          message: 'This offer is no longer open.',
        });
      }
      throw offerNotFound();
    }
    return active;
  }

  /** Expires the given offers, and hands their requests back to the batch cooker. */
  private async expire(offerIds: string[]): Promise<number> {
    const { count } = await this.prisma.quoteOffer.updateMany({
      where: { id: { in: offerIds }, status: { in: [...ACTIVE_OFFER] } },
      data: { status: 'expired', decidedAt: new Date() },
    });
    const settled = { none: { status: { in: [...ACTIVE_OFFER] } } };
    await this.prisma.quote.updateMany({
      where: { status: 'quoted', proposedByChef: false, offers: settled },
      data: { status: 'submitted' },
    });
    // A free offer was the whole request: nobody is waiting for an answer on it.
    await this.prisma.quote.updateMany({
      where: { status: 'quoted', proposedByChef: true, offers: settled },
      data: { status: 'cancelled' },
    });
    return count;
  }

  /** Conversation and emails. Best-effort: the prestation already exists. */
  private async afterAcceptance(
    quote: LoadedQuote,
    offer: LoadedQuote['offers'][number],
    ctx: {
      bookingId: string;
      day: Date;
      hours: Hours;
      address: string;
      contract: boolean;
    },
  ): Promise<void> {
    try {
      await this.messaging.ensurePair(quote.clientId, offer.chefProfileId);
    } catch (error) {
      this.logger.error(
        `Conversation not opened for ${quote.reference}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
    try {
      const [chef, booking] = await Promise.all([
        this.prisma.chefProfile.findUnique({
          where: { id: offer.chefProfileId },
          select: {
            displayName: true,
            user: { select: { email: true, fullName: true } },
          },
        }),
        this.prisma.booking.findUnique({
          where: { id: ctx.bookingId },
          select: { reference: true },
        }),
      ]);
      if (!chef) return;
      await this.mailer.bookingConfirmed({
        client: quote.client,
        chef: { ...chef.user, displayName: chef.displayName },
        bookingReference: booking?.reference ?? null,
        title: quote.title,
        date: ctx.day,
        hours: ctx.hours,
        address: ctx.address,
        persons: quote.persons,
        clientPriceCents: offer.clientPriceCents,
        afterTaxCreditCents: offer.afterTaxCreditCents,
        netCents: offer.netCents,
        conditions: offer.conditions,
        clientCopy: !ctx.contract,
      });
    } catch (error) {
      this.logger.error(
        `Confirmation emails failed for ${quote.reference}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async notifyOffer(
    quote: LoadedQuote,
    chefProfileId: string,
    price: { clientPriceCents: number; afterTaxCreditCents: number },
    validUntil: Date,
  ): Promise<void> {
    await this.push.send(quote.clientId, 'requests', {
      title: 'Offre reçue',
      body: 'Une offre attend votre réponse.',
      url: '/espace-client/personnalisation',
      tag: `quote-${quote.id}`,
    });
    try {
      const chef = await this.prisma.chefProfile.findUnique({
        where: { id: chefProfileId },
        select: { displayName: true },
      });
      await this.mailer.offerForClient({
        client: quote.client,
        chefName: chef?.displayName ?? 'Votre batch cooker',
        title: quote.title,
        ...price,
        validUntil,
      });
    } catch (error) {
      this.logger.error(
        `Offer email failed for ${quote.reference}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async notifyDeclined(
    quote: LoadedQuote,
    chefProfileId: string,
    reason: string | null,
  ): Promise<void> {
    try {
      const chef = await this.prisma.chefProfile.findUnique({
        where: { id: chefProfileId },
        select: { userId: true, user: { select: { email: true, fullName: true } } },
      });
      if (!chef) return;
      await this.push.send(chef.userId, 'requests', {
        title: 'Réponse à votre offre',
        body: 'Le client n’a pas retenu votre offre.',
        url: '/espace-chef/offres',
        tag: `quote-${quote.id}`,
      });
      await this.mailer.offerDeclinedForChef({
        chef: chef.user,
        title: quote.title,
        reason,
      });
    } catch (error) {
      this.logger.error(
        `Decline email failed for ${quote.reference}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
