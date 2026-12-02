import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  bookingAmounts,
  coveredPortions,
  OFFER_SUPPLEMENTS_SELECT,
  offerRules,
  shoppingFee,
  shownSupplements,
  supplementRulesInForce,
  supplementsFor,
  type SupplementRules,
} from '../bookings/domain/pricing';
import { CUSTOM_OFFER_NAME } from '../quotes/quote-offers.service';
import { UsersService } from '../users/users.service';
import {
  CreateServiceOfferDto,
  DEFAULT_OFFER_MINUTES,
  OfferPriceQueryDto,
  UpdateServiceOfferDto,
} from './dto/service-offer.dto';

const SELECT = {
  id: true,
  name: true,
  description: true,
  durationMinutes: true,
  priceCents: true,
  currency: true,
  shoppingIncluded: true,
  shoppingFeeCents: true,
  mealsIncluded: true,
  ...OFFER_SUPPLEMENTS_SELECT,
  isActive: true,
} satisfies Prisma.ServiceOfferSelect;

type Row = Prisma.ServiceOfferGetPayload<{ select: typeof SELECT }>;

/** With what applies to it: its own people and portions, else the platform's. */
function view(row: Row, platform: SupplementRules) {
  const { isActive, ...rest } = row;
  return {
    ...rest,
    active: isActive,
    supplements: shownSupplements(offerRules(row, platform)),
  };
}

function unprocessable(code: string, message: string) {
  return new UnprocessableEntityException({ code, message });
}

/** The prices and durations a batch cooker sells; a client books one of them. */
@Injectable()
export class ServiceOffersService {
  private readonly logger = new Logger(ServiceOffersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
  ) {}

  async list(clerkUserId: string) {
    const chef = await this.users.chefIdentity(clerkUserId);
    const platform = await supplementRulesInForce(this.prisma);
    const rows = await this.prisma.serviceOffer.findMany({
      // The hidden offer behind accepted custom quotes is not the chef's to manage.
      where: { chefProfileId: chef.chefProfileId, name: { not: CUSTOM_OFFER_NAME } },
      orderBy: [{ isActive: 'desc' }, { priceCents: 'asc' }, { createdAt: 'asc' }],
      select: SELECT,
    });
    return rows.map((row) => view(row, platform));
  }

  /**
   * `GET /admin/service-offers`: every batch cooker's offers, for the back office, with
   * the cook and how many bookings each carries. The custom-quote line is left out, as on
   * the chef's own list: it is plumbing, not something the cook sells.
   *
   * ponytail: unpaginated, fine for a few hundred offers. Add `?chefProfileId=` and paging
   * when the catalogue outgrows one page.
   */
  async listAll() {
    const platform = await supplementRulesInForce(this.prisma);
    const rows = await this.prisma.serviceOffer.findMany({
      where: { name: { not: CUSTOM_OFFER_NAME } },
      orderBy: [
        { chefProfile: { displayName: 'asc' } },
        { isActive: 'desc' },
        { priceCents: 'asc' },
      ],
      select: {
        ...SELECT,
        chefProfile: { select: { id: true, displayName: true } },
        _count: { select: { bookings: true } },
      },
    });
    return rows.map(({ chefProfile, _count, ...row }) => ({
      ...view(row, platform),
      chef: chefProfile,
      bookingsCount: _count.bookings,
    }));
  }

  async create(clerkUserId: string, dto: CreateServiceOfferDto) {
    const chef = await this.users.chefIdentity(clerkUserId);
    this.assertName(dto.name);
    this.assertShopping(dto.shoppingIncluded ?? false, dto.shoppingFeeCents ?? 0);
    this.assertPortions(dto.includedPortions, dto.extraPortionCents);
    const row = await this.prisma.serviceOffer.create({
      data: {
        chefProfileId: chef.chefProfileId,
        name: dto.name.trim(),
        description: dto.description ?? null,
        durationMinutes: dto.durationMinutes ?? DEFAULT_OFFER_MINUTES,
        priceCents: dto.priceCents,
        shoppingIncluded: dto.shoppingIncluded ?? false,
        shoppingFeeCents: dto.shoppingFeeCents ?? 0,
        mealsIncluded: dto.mealsIncluded,
        includedPersons: dto.includedPersons ?? null,
        extraPersonCents: dto.extraPersonCents ?? null,
        includedPortions: dto.includedPortions ?? null,
        extraPortionCents: dto.extraPortionCents ?? null,
        isActive: dto.active ?? true,
      },
      select: SELECT,
    });
    this.logger.log({
      event: 'service_offer.created',
      chefProfileId: chef.chefProfileId,
      offerId: row.id,
      durationMinutes: row.durationMinutes,
      priceCents: row.priceCents,
      mealsIncluded: row.mealsIncluded,
    });
    return view(row, await supplementRulesInForce(this.prisma));
  }

  async update(clerkUserId: string, id: string, dto: UpdateServiceOfferDto) {
    const chef = await this.users.chefIdentity(clerkUserId);
    const current = await this.owned(chef.chefProfileId, id);
    if (dto.name !== undefined) this.assertName(dto.name);
    this.assertShopping(
      dto.shoppingIncluded ?? current.shoppingIncluded,
      // Switching shopping off clears a fee the chef did not resend.
      dto.shoppingFeeCents ??
        (dto.shoppingIncluded === false ? 0 : current.shoppingFeeCents),
    );
    const shoppingFeeCents =
      dto.shoppingIncluded === false ? 0 : (dto.shoppingFeeCents ?? undefined);
    // Making the portions free clears the price of one more.
    const extraPortionCents =
      dto.includedPortions === null ? null : dto.extraPortionCents;
    this.assertPortions(
      dto.includedPortions === undefined
        ? current.includedPortions
        : dto.includedPortions,
      extraPortionCents === undefined ? current.extraPortionCents : extraPortionCents,
    );
    const row = await this.prisma.serviceOffer.update({
      where: { id },
      data: {
        name: dto.name?.trim(),
        description: dto.description,
        durationMinutes: dto.durationMinutes,
        priceCents: dto.priceCents,
        shoppingIncluded: dto.shoppingIncluded,
        shoppingFeeCents,
        mealsIncluded: dto.mealsIncluded,
        includedPersons: dto.includedPersons,
        extraPersonCents: dto.extraPersonCents,
        includedPortions: dto.includedPortions,
        extraPortionCents,
        isActive: dto.active,
      },
      select: SELECT,
    });
    this.logger.log({
      event: 'service_offer.updated',
      chefProfileId: chef.chefProfileId,
      offerId: id,
      fields: Object.keys(dto),
    });
    return view(row, await supplementRulesInForce(this.prisma));
  }

  async remove(clerkUserId: string, id: string): Promise<void> {
    const chef = await this.users.chefIdentity(clerkUserId);
    await this.owned(chef.chefProfileId, id);
    // A booking keeps its offer for the duration and price it was made with.
    const bookings = await this.prisma.booking.count({ where: { serviceOfferId: id } });
    if (bookings > 0) {
      this.logger.warn({
        event: 'service_offer.delete_refused',
        chefProfileId: chef.chefProfileId,
        offerId: id,
        bookings,
      });
      throw new ConflictException({
        code: 'OFFER_IN_USE',
        message: 'This offer has bookings: turn it off (`active: false`) instead.',
      });
    }
    await this.prisma.serviceOffer.delete({ where: { id } });
    this.logger.log({
      event: 'service_offer.deleted',
      chefProfileId: chef.chefProfileId,
      offerId: id,
    });
  }

  /**
   * Public: what a booking of this offer would cost, line by line, computed as
   * `POST /me/bookings` will. The front shows these amounts and never adds its own.
   */
  async price(id: string, query: OfferPriceQueryDto) {
    const offer = await this.prisma.serviceOffer.findFirst({
      where: { id, isActive: true, chefProfile: { isActive: true, isVerified: true } },
      select: {
        id: true,
        priceCents: true,
        currency: true,
        shoppingIncluded: true,
        shoppingFeeCents: true,
        mealsIncluded: true,
        ...OFFER_SUPPLEMENTS_SELECT,
      },
    });
    if (!offer) {
      throw new NotFoundException({
        code: 'OFFER_NOT_FOUND',
        message: 'Offer not found.',
      });
    }
    const rules = offerRules(offer, await supplementRulesInForce(this.prisma));
    const covered = coveredPortions(query.persons, rules);
    const dishes = query.meals ?? offer.mealsIncluded ?? 0;
    return {
      serviceOfferId: offer.id,
      currency: offer.currency,
      ...bookingAmounts(
        offer.priceCents,
        supplementsFor(
          {
            persons: query.persons,
            portions: Array<number>(dishes).fill(query.portions ?? covered ?? 0),
            extraMeals: query.extraMeals ?? 0,
            shoppingFeeCents: shoppingFee(offer, query.shoppingByClient ?? false),
            formule: false,
          },
          rules,
        ),
      ),
      /** Portions of each dish at no extra cost, for these people; null: any number. */
      coveredPortions: covered,
      rules,
    };
  }

  /** The caller's own offer; someone else's, or the hidden custom one, is a 404. */
  private async owned(chefProfileId: string, id: string) {
    const row = await this.prisma.serviceOffer.findFirst({
      where: { id, chefProfileId, name: { not: CUSTOM_OFFER_NAME } },
      select: SELECT,
    });
    if (!row) {
      throw new NotFoundException({
        code: 'OFFER_NOT_FOUND',
        message: 'Offer not found.',
      });
    }
    return row;
  }

  private assertName(name: string) {
    if (name.trim() === '' || name.trim() === CUSTOM_OFFER_NAME) {
      throw unprocessable('OFFER_NAME_INVALID', 'Choose another name for this offer.');
    }
  }

  private assertPortions(
    included: number | null | undefined,
    priceCents: number | null | undefined,
  ) {
    if (included == null && priceCents != null) {
      throw unprocessable(
        'PORTION_PRICE_WITHOUT_PORTIONS',
        '`extraPortionCents` needs `includedPortions`.',
      );
    }
  }

  private assertShopping(included: boolean, feeCents: number) {
    if (!included && feeCents > 0) {
      throw unprocessable(
        'SHOPPING_FEE_WITHOUT_SHOPPING',
        '`shoppingFeeCents` needs `shoppingIncluded`.',
      );
    }
  }
}
