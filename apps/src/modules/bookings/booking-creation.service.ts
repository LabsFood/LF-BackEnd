import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../common/audit/audit.service';
import { stackOf } from '../../common/logging/app-logger';
import { currentRequest } from '../../common/logging/request-context';
import { parisToday } from '../../common/paris-time';
import { Prisma } from '../../generated/prisma/client';
import { CARD_ONLY_OUTSIDE_FRANCE } from '../../common/commune.rules';
import { cardOnlyForClient } from '../users/french-tax-resident';
import { GeoService } from '../../integrations/geo.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AvailabilityService } from '../calendar/availability.service';
import { OFFERED_METHODS_SELECT, offeredMethods } from '../payments/chef-cesu-info';
import { BookingCodesService } from '../codes/booking-codes.service';
import { chefCommissionInForce } from '../platform-settings/chef-tier-grid';
import { assertNoCommissionBlock } from '../payments/commission-standing';
import { passMemosOn } from '../household/pass-memos';
import { NotificationsService } from '../notifications/notifications.service';
import { ShoppingListsService } from '../shopping-lists/shopping-lists.service';
import { takePlanOver } from '../meal-plans/plan-booking';
import { Audience } from './bookings.views';
import { contractConsentRequired } from './domain/contract.errors';
import { overlapAs } from './domain/booking-overlap';
import { proposalAcceptBy as proposalDeadline } from './domain/proposal.rules';
import {
  acceptedConsents,
  chefShops,
  contractGaps,
  mandateProof,
  type ContractState,
} from './domain/contract.rules';
import {
  ACCEPT_WINDOW_MS,
  CARD_WAIT_MS,
  methodProblem,
  type ChosenMethod,
  type MethodProblem,
} from './domain/booking-request.rules';
import {
  bookingAmounts,
  coveredPortions,
  OFFER_SUPPLEMENTS_SELECT,
  offerRules,
  shoppingFee,
  supplementRulesInForce,
  supplementsFor,
} from './domain/pricing';
import { NewBookingDto } from './dto/bookings.dto';
import { BookingAccessService } from './booking-access.service';
import { BookingMenuService } from './booking-menu.service';
import {
  type CreateOptions,
  DEFAULT_PORTIONS,
  Caller,
  HOLD_MS,
  invalid,
  assertMealCount,
  schedule,
} from './bookings.shared';

/** Addressed to the client, in French: the screen shows them as written. */
const METHOD_PROBLEM_MESSAGES: Record<MethodProblem, string> = {
  METHOD_NOT_OFFERED: 'Ce batch cooker n’accepte pas ce moyen de paiement.',
  CARD_NOT_AVAILABLE:
    'Ce batch cooker ne peut pas encore recevoir de paiement : réservation impossible pour le moment.',
  URSSAF_LINK_REFUSED: 'L’URSSAF a refusé le rattachement à ce batch cooker.',
  URSSAF_LINK_NONE:
    'L’avance immédiate demande un rattachement à ce batch cooker, à faire une fois avant de réserver.',
  URSSAF_DOSSIER_MISSING:
    'L’avance immédiate demande d’abord votre dossier URSSAF (identité, coordonnées bancaires).',
};

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
/**
 * A new booking: the checks, the price, the slot, the reference.
 */
@Injectable()
export class BookingCreationService {
  private readonly logger = new Logger(BookingCreationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly lists: ShoppingListsService,
    private readonly availability: AvailabilityService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    private readonly geo: GeoService,
    private readonly notifications: NotificationsService,
    private readonly bookingCodes: BookingCodesService,
    private readonly access: BookingAccessService,
    private readonly menu: BookingMenuService,
  ) {}

  /**
   * A `pending` booking, priced here from the service offer. A batch cooker books for a client they already know;
   * the client accepts by paying.
   *
   * Sent twice with the same `requestId` (the answer was lost on the way), it answers the
   * booking already created: otherwise the first one refuses the second its own slot.
   */
  async create(
    role: Audience,
    clerkUserId: string,
    dto: NewBookingDto & { clientId?: string },
    opts: CreateOptions = {},
  ) {
    const caller = await this.access.caller(role, clerkUserId);
    const already = await this.alreadyCreated(caller, dto.requestId);
    if (already) return already;
    try {
      return await this.createOnce(caller, dto, opts);
    } catch (error) {
      // The two sent at the same time: the second is refused once the first is written.
      const first = await this.alreadyCreated(caller, dto.requestId);
      if (first) return first;
      throw error;
    }
  }

  private async alreadyCreated(caller: Caller, requestId: string | undefined) {
    if (!requestId) return null;
    const booking = await this.prisma.booking.findFirst({
      where: { requestId, ...this.access.scope(caller) },
      select: { id: true },
    });
    return booking && this.access.view(caller, booking.id);
  }

  private async createOnce(
    caller: Caller,
    dto: NewBookingDto & { clientId?: string },
    opts: CreateOptions,
  ) {
    const now = new Date();
    if (dto.startsAt.getTime() <= now.getTime()) {
      throw invalid('`startsAt` must be in the future.');
    }

    const offer = await this.prisma.serviceOffer.findFirst({
      where: {
        id: dto.serviceOfferId,
        isActive: true,
        chefProfile: { isActive: true, isVerified: true },
        ...(caller.role === 'chef' && { chefProfileId: caller.chefProfileId }),
      },
      select: {
        id: true,
        chefProfileId: true,
        durationMinutes: true,
        priceCents: true,
        currency: true,
        shoppingIncluded: true,
        shoppingFeeCents: true,
        mealsIncluded: true,
        ...OFFER_SUPPLEMENTS_SELECT,
        chefProfile: { select: { userId: true } },
      },
    });
    if (!offer) {
      throw new NotFoundException({
        code: 'OFFER_NOT_FOUND',
        message: 'Offer not found.',
      });
    }

    const clientId = caller.role === 'client' ? caller.userId : dto.clientId!;
    if (caller.role !== 'client') {
      await this.assertClient(
        clientId,
        caller.role === 'chef' ? offer.chefProfileId : null,
      );
    }
    if (offer.chefProfile.userId === clientId) {
      throw new ConflictException({
        code: 'SAME_PERSON',
        message: 'A batch cooker cannot book themselves.',
      });
    }
    // An uncollected commission stops a batch cooker taking on new work.
    await assertNoCommissionBlock(
      this.prisma,
      offer.chefProfileId,
      this.config.get<number>('payments.commissionDebitMaxAttempts', 3),
    );
    assertMealCount(offer.mealsIncluded, dto.meals?.length ?? 0, dto.extraMeals ?? 0);
    const rules = offerRules(offer, await supplementRulesInForce(this.prisma));
    // An offer without the shopping leaves it to the client, whatever the caller sent:
    // otherwise neither side would do it, and the client's list would wait for a send.
    const shoppingByClient = (dto.shoppingByClient ?? false) || !offer.shoppingIncluded;
    let portions = DEFAULT_PORTIONS;
    let acks = new Map<string, Date>();
    if (dto.meals?.length) {
      await this.menu.assertMeals(offer.chefProfileId, dto.meals);
      acks = await this.menu.assertAllergies(
        clientId,
        dto.meals.map((meal) => meal.mealId),
        [],
        { fresh: caller.role === 'client' ? dto.acknowledgedMealIds : undefined, now },
      );
      portions =
        coveredPortions(dto.persons, rules) ??
        (await this.menu.householdPortions(clientId, dto.meals));
    }
    await this.geo.assertCommune(dto.addressPostalCode, dto.addressCity, 'addressCity');
    await this.geo.checkStreet(dto.addressLine, dto.addressPostalCode, 'addressLine');
    const address = await this.bookingAddress(clientId, dto);

    // CGV V1 5.1 (decision of 2026-11-19): a client who names the method makes a
    // request the batch cooker accepts; nothing is charged before the session.
    const paymentMethod = caller.role === 'client' ? (dto.paymentMethod ?? null) : null;
    if (paymentMethod) {
      // Monaco (98000): card only (MajorD, 2026-12-02), unless the client declared
      // being fiscally attached to France (06/12).
      if (
        paymentMethod !== 'cb' &&
        (await cardOnlyForClient(this.prisma, address.addressPostalCode, clientId))
      ) {
        throw new UnprocessableEntityException(CARD_ONLY_OUTSIDE_FRANCE);
      }
      await this.assertPaymentMethod(offer.chefProfileId, clientId, paymentMethod);
    }

    // CGV art. 5.1: the client's boxes come with the booking. A batch cooker or an
    // admin cannot tick them: the client does, before paying (`assertPayable`).
    const consents: ContractState = acceptedConsents(
      caller.role === 'client' ? dto.consents : undefined,
      now,
    );
    if (caller.role === 'client') {
      const missing = contractGaps(consents, {
        chefShops: chefShops(offer, { shoppingByClient }),
        startsAt: dto.startsAt,
        // Concluded at the latest when the hold ends (paid) or the batch cooker's delay
        // runs out (request): the 14 days start no later.
        latestConclusion: new Date(
          now.getTime() + (paymentMethod ? CARD_WAIT_MS + ACCEPT_WINDOW_MS : HOLD_MS),
        ),
        bookedAt: now,
      });
      if (missing.length) throw contractConsentRequired(missing, 'booking');
    }

    const endsAt = new Date(dto.startsAt.getTime() + offer.durationMinutes * 60_000);
    // A batch cooker proposes (MajorD, 15/12): the client accepts before it is confirmed.
    const proposalAcceptBy =
      caller.role === 'chef' && !paymentMethod
        ? proposalDeadline(now, dto.startsAt)
        : null;
    if (caller.role === 'chef' && !paymentMethod && !proposalAcceptBy) {
      throw new UnprocessableEntityException({
        code: 'PROPOSAL_TOO_LATE',
        message: 'A proposal is made 24 hours before the start at least.',
      });
    }
    // An admin books on support's word: the override is audited below.
    if (caller.role !== 'admin') {
      await this.availability.assertBookable(offer.chefProfileId, dto.startsAt, endsAt, {
        seriesDateId: opts.seriesDateId,
      });
    }

    // The offer's price, then each supplement on its own line.
    const amounts = bookingAmounts(
      offer.priceCents,
      supplementsFor(
        {
          persons: dto.persons,
          portions: (dto.meals ?? []).map((meal) => meal.portions ?? portions),
          extraMeals: dto.extraMeals ?? 0,
          shoppingFeeCents: shoppingFee(offer, shoppingByClient),
          formule: false,
        },
        rules,
      ),
    );
    // The rate of the batch cooker's tier, kept on the booking so the net they are shown
    // is the net they get. Null outside the grid: the platform commission, as before.
    const commission = await chefCommissionInForce(this.prisma, offer.chefProfileId, {
      clientId,
      now,
    });
    // A wrong code is counted here; the transaction reads it again before using it.
    if (caller.role === 'client') {
      await this.bookingCodes.check(
        {
          clientId,
          chefProfileId: offer.chefProfileId,
          addressCity: address.addressCity ?? null,
          grossTtcCents: amounts.amountTtc,
        },
        dto.promoCode,
      );
    }
    // The database refuses an overlap the check above could not see (same instant).
    const { id } = await this.withReference(now, (reference) =>
      this.prisma.$transaction(async (tx) => {
        const created = await tx.booking.create({
          data: {
            reference,
            requestId: dto.requestId ?? null,
            clientId,
            chefProfileId: offer.chefProfileId,
            serviceOfferId: offer.id,
            ...schedule(dto.startsAt, endsAt),
            persons: dto.persons ?? null,
            ...address,
            notes: dto.notes ?? null,
            shoppingByClient,
            status: 'pending',
            paymentMethod,
            proposalAcceptBy,
            extraMeals: dto.extraMeals ?? 0,
            ...amounts,
            commissionBps: commission.fromGrid ? commission.commissionBps : null,
            currency: offer.currency,
            ...consents,
            ...mandateProof(consents.deboursMandateAcceptedAt !== null, currentRequest()),
            ...(dto.meals?.length && {
              bookingMeals: {
                create: dto.meals.map((meal) => ({
                  mealId: meal.mealId,
                  portions: meal.portions ?? portions,
                  ...(acks.has(meal.mealId) && { allergyAckAt: acks.get(meal.mealId) }),
                })),
              },
            }),
          },
          select: { id: true },
        });
        // Recettes lot 3 (LF-0268): the menu is written, so each dish is pinned now,
        // version and allergens, in the same transaction.
        if (dto.meals?.length) await this.lists.pinRecipes(created.id, { db: tx });
        // Promo code, gift card, and what the batch cooker is let off (MajorD, 23/12).
        await this.bookingCodes.onCreated(
          tx,
          created.id,
          caller.role === 'client'
            ? {
                promoCode: dto.promoCode,
                skipWaiting: dto.skipReduction,
                // Without a method the booking waits for its payment to be confirmed: a
                // gift card, which settles after the session, would leave it waiting.
                useGiftCard: dto.useGiftCard && paymentMethod !== null,
              }
            : null,
        );
        if (caller.role === 'client') await passMemosOn(tx, clientId, created.id);
        if (dto.mealPlanId && caller.role === 'client') {
          await takePlanOver(
            tx,
            { id: created.id, clientId, chefProfileId: offer.chefProfileId },
            dto.mealPlanId,
          );
        }
        await opts.onCreated?.(tx, {
          id: created.id,
          clientId,
          chefProfileId: offer.chefProfileId,
          serviceOfferId: offer.id,
          startsAt: dto.startsAt,
          endsAt,
        });
        return created;
      }),
    ).catch(overlapAs('SLOT_UNAVAILABLE'));

    this.logger.log({
      event: 'booking.created',
      bookingId: id,
      chefProfileId: offer.chefProfileId,
      by: caller.role,
      meals: dto.meals?.length ?? 0,
      paymentMethod,
      amountTtc: amounts.amountTtc,
      extraPersonsCents: amounts.extraPersonsCents,
      extraMealsCents: amounts.extraMealsCents,
      extraPortionsCents: amounts.extraPortionsCents,
      shoppingFeeCents: amounts.shoppingFeeCents,
      ms: Date.now() - now.getTime(),
    });
    if (consents.contractVersion)
      await this.access.recordConsents(caller.userId, id, consents);
    if (acks.size) await this.menu.recordAllergyAck(caller.userId, id);
    if (proposalAcceptBy) {
      try {
        await this.notifications.notify(clientId, 'booking.proposed', {
          type: 'booking',
          id,
        });
      } catch (error) {
        this.logger.error(
          { event: 'booking.proposal_notice_failed', bookingId: id },
          stackOf(error),
        );
      }
    }
    if (caller.role === 'admin') {
      await this.audit.record({
        actorType: 'admin',
        actorUserId: caller.userId,
        action: 'booking.created',
        subjectType: 'booking',
        subjectId: id,
        metadata: {
          clientId,
          chefProfileId: offer.chefProfileId,
          availabilitySkipped: true,
        },
      });
    }
    return this.access.view(caller, id);
  }

  /**
   * CGV V1 5.1: the method must be one this batch cooker takes, and the card payable
   * with them, since every request saves one (7.2). The advance also needs the client
   * enrolled with this cook at URSSAF, a link under review being enough.
   */
  private async assertPaymentMethod(
    chefProfileId: string,
    clientId: string,
    method: ChosenMethod,
  ) {
    const chef = await this.prisma.chefProfile.findUniqueOrThrow({
      where: { id: chefProfileId },
      select: OFFERED_METHODS_SELECT,
    });
    const urssafMode = this.config.get<string>('urssaf.gateway', 'disabled');
    const offered = offeredMethods(chef, urssafMode);
    const link =
      method === 'avance_immediate'
        ? await this.prisma.urssafLink.findUnique({
            where: { clientId_chefProfileId: { clientId, chefProfileId } },
            select: { status: true },
          })
        : null;
    const dossierMissing =
      method === 'avance_immediate' &&
      urssafMode === 'manual' &&
      link?.status !== 'active' &&
      (await this.prisma.urssafClientDossier.count({ where: { userId: clientId } })) ===
        0;
    const problem = methodProblem(
      method,
      offered,
      (link?.status as 'pending' | 'active' | 'refused' | undefined) ?? null,
      dossierMissing,
    );
    if (problem) {
      this.logger.warn({
        event: 'booking.method_refused',
        chefProfileId,
        method,
        problem,
      });
      throw new UnprocessableEntityException({
        code: problem,
        message: METHOD_PROBLEM_MESSAGES[problem],
      });
    }
  }

  /** A batch cooker books for a client they already know: a booking or a thread. */
  private async assertClient(clientId: string, chefProfileId: string | null) {
    const clientNotFound = () =>
      new NotFoundException({ code: 'CLIENT_NOT_FOUND', message: 'Client not found.' });
    const client = await this.prisma.user.findFirst({
      where: { id: clientId, deletedAt: null },
      select: { id: true },
    });
    if (!client) throw clientNotFound();
    if (!chefProfileId) return;
    const [bookings, threads] = await Promise.all([
      this.prisma.booking.count({
        where: { clientId, chefProfileId, status: { not: 'cancelled' } },
      }),
      this.prisma.conversation.count({ where: { clientId, chefProfileId } }),
    ]);
    if (!bookings && !threads) throw clientNotFound();
  }

  /**
   * Portions for a dish booked without any (Recettes §9.1, BLK-27): the client's
   * household, a child as half a portion. Read only when a dish needs it.
   */
  /**
   * Where the session happens: the address given, or else the client's own. A batch
   * cooker booking for a known client no longer types it (2026-11-19).
   */
  private async bookingAddress(
    clientId: string,
    dto: Pick<NewBookingDto, 'addressLine' | 'addressCity' | 'addressPostalCode'>,
  ) {
    if (dto.addressLine || dto.addressCity || dto.addressPostalCode) {
      return {
        addressLine: dto.addressLine ?? null,
        addressCity: dto.addressCity ?? null,
        addressPostalCode: dto.addressPostalCode ?? null,
      };
    }
    const profile = await this.prisma.clientProfile.findUnique({
      where: { userId: clientId },
      select: { addressStreet: true, addressCity: true, addressPostalCode: true },
    });
    return {
      addressLine: profile?.addressStreet ?? null,
      addressCity: profile?.addressCity ?? null,
      addressPostalCode: profile?.addressPostalCode ?? null,
    };
  }

  /**
   * `LF-<year>-NNNN`, the next number of the year. Custom requests number theirs
   * `LF-SM-…` and are not counted.
   *
   * ponytail: count + 1, retried on a collision. Switch to a per-year sequence if
   * bookings ever contend for numbers.
   */
  private async withReference<T>(at: Date, create: (reference: string) => Promise<T>) {
    const prefix = `LF-${parisToday(at).getUTCFullYear()}-`;
    for (let attempt = 0; ; attempt += 1) {
      const taken = await this.prisma.booking.count({
        where: { reference: { startsWith: prefix } },
      });
      try {
        return await create(`${prefix}${String(taken + 1 + attempt).padStart(4, '0')}`);
      } catch (error) {
        if (attempt >= 4 || !isUniqueViolation(error)) throw error;
      }
    }
  }
}
