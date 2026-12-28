import { NO_CODES } from '../codes/testing/no-codes';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../common/audit/audit.service';
import { Prisma } from '../../generated/prisma/client';
import { GeoService } from '../../integrations/geo.service';
import { CommunesCatalogService } from '../../integrations/communes-catalog.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AvailabilityService } from '../calendar/availability.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ShoppingListsService } from '../shopping-lists/shopping-lists.service';
import { UsersService } from '../users/users.service';
import type { CancellationFeesService } from '../payments/cancellation-fees.service';
import { BookingAlertsService } from './booking-alerts.service';
import { BookingCancellationsService } from './booking-cancellations.service';
import { BookingsMailer } from './bookings.mailer';
import { DEFAULT_CHEF_TIER_GRID } from '../platform-settings/chef-tier-grid';
import type { BookingHoldsService } from './booking-holds.service';
import type { BookingProposalsService } from './booking-proposals.service';
import { BookingsService } from './bookings.service';
import { HOLD_MS, REMIND_AFTER_MS } from './bookings.shared';
import { bookingsServices } from './testing/bookings-services';

const START = new Date('2030-03-12T08:00:00.000Z'); // 09:00 in Paris

/**
 * These blocks test the booking itself, not the CGV V1 boxes (tested in their own
 * block): the clock is set before the V1 came into force (21/11/2026), so a
 * client booking sent without boxes stays valid. Without it, they broke on that day.
 */
function beforeCgvV1() {
  beforeEach(() => {
    jest.useFakeTimers({
      now: new Date('2026-11-15T09:00:00.000Z'),
      doNotFake: [
        'nextTick',
        'setImmediate',
        'setTimeout',
        'setInterval',
        'queueMicrotask',
      ],
    });
  });
  afterEach(() => jest.useRealTimers());
}
const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError(code, { code, clientVersion: 'test' });

/** A client who answered the allergy question (Recettes lot 1): peanuts. */
const DECLARED = {
  allergies: ['peanuts'],
  customAllergies: [],
  allergiesNone: false,
  allergiesDeclaredAt: new Date('2030-03-01T10:00:00.000Z'),
};

/** A booking as the detail view reads it. */
const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'booking-1',
  reference: 'LF-2030-0001',
  status: 'pending',
  clientId: 'client-1',
  chefProfileId: 'chef-1',
  startsAt: START,
  endsAt: new Date(START.getTime() + 3 * 3_600_000),
  bookingDate: new Date('2030-03-12'),
  timeSlot: '09:00-12:00',
  persons: 4,
  addressLine: null,
  notes: null,
  shoppingByClient: false,
  priceCents: 20_000,
  extraMeals: 0,
  extraPersonsCents: 0,
  extraMealsCents: 0,
  extraPortionsCents: 0,
  shoppingFeeCents: 0,
  amountTtc: 20_000,
  amountAfterTax: 10_000,
  currency: 'EUR',
  arrivedAt: null,
  createdAt: new Date('2030-03-01T10:00:00.000Z'),
  client: {
    id: 'client-1',
    fullName: 'Sophie Martin',
    email: 'sophie@example.com',
    avatarUrl: null,
    clientProfile: {
      ...DECLARED,
      dietaryPreferences: ['halal'],
      kitchenEquipment: ['oven'],
      kitchenEquipmentAt: new Date('2026-12-01T10:00:00.000Z'),
      kitchenNotes: 'Le four chauffe fort.',
    },
  },
  chefProfile: {
    id: 'chef-1',
    userId: 'chef-user',
    displayName: 'Chef Marie',
    sapProfile: null,
  },
  serviceOffer: {
    id: 'offer-1',
    name: 'Session 3 h',
    durationMinutes: 180,
    shoppingIncluded: false,
    shoppingFeeCents: 0,
  },
  payments: [],
  quote: null,
  _count: { bookingMeals: 0 },
  bookingMeals: [],
  photos: [],
  clientMemos: [],
  reschedules: [],
  ...overrides,
});

const OFFER = {
  id: 'offer-1',
  chefProfileId: 'chef-1',
  durationMinutes: 180,
  priceCents: 20_000,
  currency: 'EUR',
  shoppingIncluded: false,
  shoppingFeeCents: 0,
  mealsIncluded: null,
  chefProfile: { userId: 'chef-user' },
};

describe('BookingsService', () => {
  let prisma: Record<string, Record<string, jest.Mock>> & { $transaction: jest.Mock };
  let users: Record<string, jest.Mock>;
  let lists: Record<string, jest.Mock>;
  let availability: { assertBookable: jest.Mock; assertNoOtherBooking: jest.Mock };
  let audit: { record: jest.Mock };
  let notifications: { notify: jest.Mock };
  let alerts: { alert: jest.Mock };
  let fees: { chargeSavedCard: jest.Mock };
  let mailer: { holdReminder: jest.Mock };
  /** The real address check, over a stubbed geo.api.gouv.fr. */
  const geo = Object.assign(new GeoService(CommunesCatalogService.withRows([])), {
    communesByPostcode: jest.fn(async (code: string) =>
      code === '93100'
        ? [{ nom: 'Montreuil', code: '93048', codeDepartement: '93' }]
        : [],
    ),
    // The official address base knows every street but the made-up one.
    bestStreetScore: jest.fn(async (line: string) => (/azerty/i.test(line) ? null : 0.9)),
  });
  let service: BookingsService;
  let holds: BookingHoldsService;
  let proposals: BookingProposalsService;

  beforeEach(() => {
    prisma = {
      booking: {
        findFirst: jest.fn().mockResolvedValue(row()),
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({ id: 'booking-1' }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      serviceOffer: { findFirst: jest.fn().mockResolvedValue(OFFER) },
      user: { findFirst: jest.fn().mockResolvedValue({ id: 'client-1' }) },
      conversation: { count: jest.fn().mockResolvedValue(0) },
      meal: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
      },
      clientProfile: { findUnique: jest.fn().mockResolvedValue(DECLARED) },
      payment: { count: jest.fn().mockResolvedValue(0) },
      platformSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      clientMemo: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      commissionInvoice: { findFirst: jest.fn().mockResolvedValue(null) },
      commission: { findFirst: jest.fn().mockResolvedValue(null) },
      bookingMeal: {
        deleteMany: jest.fn(),
        createMany: jest.fn(),
        delete: jest.fn(),
        create: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      bookingReschedule: {
        create: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      $transaction: jest.fn(),
    } as never;
    prisma.$transaction.mockImplementation((work: unknown) =>
      typeof work === 'function' ? work(prisma) : Promise.all(work as unknown[]),
    );
    users = {
      ensurePersistedFromClerk: jest.fn().mockResolvedValue({ id: 'client-1' }),
      findByClerkId: jest.fn().mockResolvedValue({ id: 'admin-1' }),
      chefIdentity: jest
        .fn()
        .mockResolvedValue({ userId: 'chef-user', chefProfileId: 'chef-1' }),
    };
    lists = {
      pinRecipes: jest.fn().mockResolvedValue([]),
      regenerateForBooking: jest.fn().mockResolvedValue({}),
      refreshAfterMenuChange: jest.fn().mockResolvedValue(null),
    };
    availability = {
      assertBookable: jest.fn().mockResolvedValue(undefined),
      assertNoOtherBooking: jest.fn().mockResolvedValue(undefined),
    };
    audit = { record: jest.fn() };
    notifications = { notify: jest.fn().mockResolvedValue({}) };
    mailer = { holdReminder: jest.fn() };
    const config = {
      get: jest.fn((key: string, fallback?: unknown) =>
        key === 'payments.commissionRateBps'
          ? 1500
          : key === 'payments.commissionVatRateBps'
            ? 2000
            : fallback,
      ),
    };

    alerts = { alert: jest.fn().mockResolvedValue(undefined) };
    fees = { chargeSavedCard: jest.fn().mockResolvedValue('charged') };
    ({
      bookings: service,
      holds,
      proposals,
    } = bookingsServices(
      prisma as unknown as PrismaService,
      users as unknown as UsersService,
      lists as unknown as ShoppingListsService,
      availability as unknown as AvailabilityService,
      audit as unknown as AuditService,
      mailer as unknown as BookingsMailer,
      config as unknown as ConfigService,
      geo,
      notifications as unknown as NotificationsService,
      alerts as unknown as BookingAlertsService,
      new BookingCancellationsService(
        prisma as unknown as PrismaService,
        users as unknown as UsersService,
        fees as unknown as CancellationFeesService,
        notifications as unknown as NotificationsService,
        audit as unknown as AuditService,
        { send: jest.fn() } as never,
      ),
      NO_CODES,
    ));
  });

  describe('listFor', () => {
    it('keeps a client to their own bookings, whatever the query says', async () => {
      await service.listFor('client', 'clerk_1', { clientId: 'someone-else' });

      const { where, orderBy } = prisma.booking.findMany.mock.calls[0][0];
      expect(where.clientId).toBe('client-1');
      expect(orderBy).toEqual([{ startsAt: 'desc' }, { id: 'desc' }]);
    });

    it('gives a batch cooker their prestations in agenda order, with what they earn', async () => {
      prisma.booking.findMany.mockResolvedValue([row()]);

      const page = await service.listFor('chef', 'clerk_1', { clientId: 'client-1' });

      const { where, orderBy } = prisma.booking.findMany.mock.calls[0][0];
      expect(where).toMatchObject({ clientId: 'client-1', chefProfileId: 'chef-1' });
      expect(orderBy).toEqual([{ startsAt: 'asc' }, { id: 'asc' }]);
      expect(page.data[0]).toMatchObject({
        client: { name: 'Sophie M.' },
        // « Prix net »: 200 € TTC, 18,18 € of VAT, 15 % of 181,82 € HT.
        netCents: 15_455,
        commissionCents: 2_727,
        vatCents: 1_818,
        commissionEstimated: true,
      });
    });

    it('combines a status, a request state and a search without one overwriting the other', async () => {
      await service.listFor('client', 'clerk_1', {
        status: 'pending',
        request: 'awaiting_card',
        q: ' LF-2026 ',
      });

      const { where } = prisma.booking.findMany.mock.calls[0][0];
      expect(where.status).toBe('pending');
      expect(where.AND).toEqual([
        expect.objectContaining({ paymentMethod: { not: null }, requestedAt: null }),
        {
          OR: expect.arrayContaining([
            { reference: { contains: 'LF-2026', mode: 'insensitive' } },
            { client: { fullName: { contains: 'LF-2026', mode: 'insensitive' } } },
            {
              chefProfile: { displayName: { contains: 'LF-2026', mode: 'insensitive' } },
            },
          ]),
        },
      ]);
      expect(prisma.booking.count.mock.calls[0][0].where).toBe(where);
    });

    it('counts every status and request state, zero included', async () => {
      prisma.booking.count.mockResolvedValue(3);
      (prisma.booking as Record<string, jest.Mock>).groupBy = jest
        .fn()
        .mockResolvedValue([
          { status: 'confirmed', _count: { _all: 2 } },
          { status: 'cancelled', _count: { _all: 1 } },
        ]);

      const counts = await service.adminCounts();

      expect(counts.total).toBe(3);
      expect(counts.status).toMatchObject({ confirmed: 2, pending: 0, disputed: 0 });
      expect(counts.request).toEqual({
        awaiting_card: 3,
        awaiting_chef: 3,
        accepted: 3,
        refused: 3,
        expired: 3,
      });
    });

    it('says how a booking is paid from money that came in, not an abandoned card', async () => {
      prisma.booking.findMany.mockResolvedValue([
        row({
          payments: [
            { method: 'cb', status: 'pending', amountTtc: 20_000, commission: null },
            { method: 'cesu', status: 'pending', amountTtc: 8_000, commission: null },
            { method: 'cb', status: 'succeeded', amountTtc: 2_000, commission: null },
          ],
        }),
      ]);

      const page = await service.listFor('client', 'clerk_1');

      expect(page.data[0]).toMatchObject({
        paymentMethods: ['cesu', 'cb'],
        paidCents: 2_000,
      });
    });

    it('never shows a client the commission or the diet sheet', async () => {
      const detail = await service.detailFor('client', 'clerk_1', 'booking-1');

      expect(detail).not.toHaveProperty('netCents');
      expect(detail).not.toHaveProperty('allergies');
      expect(detail).toHaveProperty('chefCesu');
    });

    it('shows the batch cooker what the client cannot eat, profile and request merged', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        row({ quote: { allergies: ['arachides', 'sésame'], diet: [], offers: [] } }),
      );

      const detail = await service.detailFor('chef', 'clerk_1', 'booking-1');

      expect(detail).toMatchObject({
        allergies: ['Arachides', 'Graines de sésame'],
        diets: ['halal'],
      });
    });

    it('shows the batch cooker the kitchen and the notes, never the client', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        row({
          clientMemos: [{ id: 'memo-1', body: 'Penser au goûter', createdAt: START }],
        }),
      );

      const chef = await service.detailFor('chef', 'clerk_1', 'booking-1');
      const client = await service.detailFor('client', 'clerk_1', 'booking-1');

      expect(chef).toMatchObject({
        kitchen: { notes: 'Le four chauffe fort.' },
        clientNotes: [{ id: 'memo-1', text: 'Penser au goûter' }],
      });
      expect(client).not.toHaveProperty('clientNotes');
    });
  });

  describe('create', () => {
    beforeCgvV1();

    const dto = { serviceOfferId: 'offer-1', startsAt: START };

    it('keeps the rate of the tier on the booking once the grid is active, else none', async () => {
      const written = () => prisma.booking.create.mock.lastCall![0].data.commissionBps;

      await service.create('client', 'clerk_1', dto);
      expect(written()).toBeNull();

      prisma.platformSetting.findUnique.mockImplementation(
        async ({ where }: { where: { key: string } }) =>
          where.key === 'chef_tier_grid'
            ? { value: { ...DEFAULT_CHEF_TIER_GRID, active: true } }
            : null,
      );
      Object.assign(prisma, {
        chefProfile: {
          findUnique: jest.fn().mockResolvedValue({ tier: 'tier_2', application: null }),
        },
        chefOwnClient: {
          findUnique: jest.fn().mockResolvedValue({ clientId: 'client-1' }),
        },
      });
      await service.create('client', 'clerk_1', dto);
      expect(written()).toBe(800);
    });

    it('takes the client’s open notes along, never when a batch cooker books', async () => {
      await service.create('client', 'clerk_1', dto);

      expect(prisma.clientMemo.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { takenAt: expect.any(Date), bookingId: 'booking-1' },
        }),
      );
      prisma.clientMemo.updateMany.mockClear();
      prisma.booking.count.mockResolvedValue(1);
      await service.create('chef', 'clerk_1', { ...dto, clientId: 'client-1' });
      expect(prisma.clientMemo.updateMany).not.toHaveBeenCalled();
    });

    it('opens a pending booking priced from the offer, ending after its duration', async () => {
      await service.create('client', 'clerk_1', dto);

      expect(availability.assertBookable).toHaveBeenCalledWith(
        'chef-1',
        START,
        new Date('2030-03-12T11:00:00.000Z'),
        { seriesDateId: undefined },
      );
      expect(prisma.booking.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            // Numbered in the year it is made.
            reference: `LF-${new Date().getUTCFullYear()}-0001`,
            clientId: 'client-1',
            status: 'pending',
            priceCents: 20_000,
            amountTtc: 20_000,
            amountAfterTax: 10_000,
            endsAt: new Date('2030-03-12T11:00:00.000Z'),
            timeSlot: '09:00-12:00',
          }),
        }),
      );
    });

    it('keeps a street the postcode has no trace of: only a warning is logged', async () => {
      await service.create('client', 'clerk_1', {
        ...dto,
        addressPostalCode: '93100',
        addressCity: 'Montreuil',
        addressLine: '99 rue Azerty',
      });
      expect(prisma.booking.create).toHaveBeenCalledTimes(1);
    });

    it('refuses a town the postcode does not serve, creating nothing', async () => {
      await expect(
        service.create('client', 'clerk_1', {
          ...dto,
          addressPostalCode: '93100',
          addressCity: 'Marseille',
        }),
      ).rejects.toMatchObject({
        status: 422,
        response: { code: 'ADDRESS_CITY_MISMATCH', communes: ['Montreuil'] },
      });
      expect(prisma.booking.create).not.toHaveBeenCalled();
    });

    it('adds the shopping fee apart when the batch cooker does the shopping', async () => {
      prisma.serviceOffer.findFirst.mockResolvedValue({
        ...OFFER,
        shoppingIncluded: true,
        shoppingFeeCents: 1_500,
      });

      await service.create('client', 'clerk_1', dto);

      expect(prisma.booking.create.mock.calls[0][0].data).toMatchObject({
        priceCents: 20_000,
        shoppingFeeCents: 1_500,
        amountTtc: 21_500,
        amountAfterTax: 10_750,
      });
    });

    it('adds adults beyond what the offer covers and the extra dishes, each apart', async () => {
      await service.create('client', 'clerk_1', { ...dto, persons: 4, extraMeals: 2 });

      expect(prisma.booking.create.mock.calls[0][0].data).toMatchObject({
        priceCents: 20_000,
        extraMeals: 2,
        extraPersonsCents: 1_500,
        extraMealsCents: 1_600,
        amountTtc: 23_100,
        amountAfterTax: 11_550,
      });
    });

    describe('people and portions set by the batch cooker (decision of 29/11)', () => {
      const SAFE = (id: string) => ({
        id,
        allergens: [],
        allergensNone: true,
        allergensVerifiedAt: START,
      });
      const book = (over: Record<string, unknown>) =>
        service.create('client', 'clerk_1', { ...dto, ...over } as never);
      const written = () => prisma.booking.create.mock.calls[0][0].data;

      beforeEach(() => {
        prisma.serviceOffer.findFirst.mockResolvedValue({
          ...OFFER,
          includedPersons: 2,
          extraPersonCents: 1_800,
          includedPortions: 4,
          extraPortionCents: 300,
        });
        prisma.meal.count.mockResolvedValue(2);
        prisma.meal.findMany.mockResolvedValue([SAFE('meal-1'), SAFE('meal-2')]);
      });

      it('charges the extra persons only, never portions (MajorD, 01/12)', async () => {
        await book({
          persons: 3,
          meals: [
            { mealId: 'meal-1', portions: 7 },
            { mealId: 'meal-2', portions: 6 },
          ],
        });

        expect(written()).toMatchObject({
          extraPersonsCents: 1_800,
          extraPortionsCents: 0,
          amountTtc: 21_800,
          amountAfterTax: 10_900,
        });
      });

      it('cooks each dish for the persons booked: 1 person = 1 portion', async () => {
        prisma.clientProfile.findUnique.mockResolvedValue({
          ...DECLARED,
          householdAdults: 6,
          householdKids: 0,
        });

        await book({ persons: 3, meals: [{ mealId: 'meal-1' }, { mealId: 'meal-2' }] });

        expect(written()).toMatchObject({
          extraPortionsCents: 0,
          bookingMeals: {
            create: [
              { mealId: 'meal-1', portions: 3 },
              { mealId: 'meal-2', portions: 3 },
            ],
          },
        });
      });

      it('reprices when the persons change, never on portions', async () => {
        const bookedLine = {
          mealId: 'meal-1',
          portions: 2,
          allergyAckAt: null,
          allergensSnapshot: [],
          meal: { ...SAFE('meal-1'), name: 'Curry' },
        };
        const booked = row({
          persons: 2,
          serviceOffer: {
            ...row().serviceOffer,
            includedPersons: 2,
            extraPersonCents: 1_800,
            includedPortions: 4,
            extraPortionCents: 300,
          },
          bookingMeals: [bookedLine],
        });
        prisma.booking.findFirst.mockResolvedValue(booked);
        prisma.meal.count.mockResolvedValue(1);
        prisma.meal.findMany.mockResolvedValue([SAFE('meal-1')]);

        await service.update('client', 'clerk_1', 'booking-1', { persons: 3 });
        expect(prisma.booking.update.mock.calls[0][0].data).toMatchObject({
          extraPersonsCents: 1_800,
          extraPortionsCents: 0,
        });
      });
    });

    it('leaves the shopping to the client on an offer without it, whatever is sent', async () => {
      await service.create('client', 'clerk_1', { ...dto, shoppingByClient: false });
      expect(prisma.booking.create.mock.calls[0][0].data.shoppingByClient).toBe(true);
    });

    it('charges no shopping fee when the client does the shopping', async () => {
      prisma.serviceOffer.findFirst.mockResolvedValue({
        ...OFFER,
        shoppingIncluded: true,
        shoppingFeeCents: 1_500,
      });

      await service.create('client', 'clerk_1', { ...dto, shoppingByClient: true });

      expect(prisma.booking.create.mock.calls[0][0].data).toMatchObject({
        shoppingFeeCents: 0,
        amountTtc: 20_000,
      });
    });

    it('takes exactly the dishes a fixed-count offer includes, creating nothing else', async () => {
      prisma.serviceOffer.findFirst.mockResolvedValue({ ...OFFER, mealsIncluded: 3 });
      prisma.meal.count.mockResolvedValue(2);

      await expect(
        service.create('client', 'clerk_1', {
          ...dto,
          meals: [{ mealId: 'meal-1' }, { mealId: 'meal-2' }],
        }),
      ).rejects.toMatchObject({
        status: 422,
        response: { code: 'MEAL_COUNT_MISMATCH', mealsIncluded: 3 },
      });
      expect(prisma.booking.create).not.toHaveBeenCalled();
    });

    it('sells no extra dish on a fixed-count offer', async () => {
      prisma.serviceOffer.findFirst.mockResolvedValue({ ...OFFER, mealsIncluded: 3 });

      await expect(
        service.create('client', 'clerk_1', { ...dto, extraMeals: 1 }),
      ).rejects.toMatchObject({ response: { code: 'EXTRA_MEALS_NOT_OFFERED' } });
      expect(prisma.booking.create).not.toHaveBeenCalled();
    });

    it('books the dishes of a fixed-count offer at the portions the client asked', async () => {
      prisma.serviceOffer.findFirst.mockResolvedValue({ ...OFFER, mealsIncluded: 2 });
      prisma.meal.count.mockResolvedValue(2);

      await service.create('client', 'clerk_1', {
        ...dto,
        meals: [
          { mealId: 'meal-1', portions: 6 },
          { mealId: 'meal-2', portions: 6 },
        ],
      });

      expect(prisma.booking.create.mock.calls[0][0].data.bookingMeals).toEqual({
        create: [
          { mealId: 'meal-1', portions: 6 },
          { mealId: 'meal-2', portions: 6 },
        ],
      });
    });

    it('pins the recipes of the dishes booked', async () => {
      prisma.meal.count.mockResolvedValue(1);

      await service.create('client', 'clerk_1', {
        ...dto,
        meals: [{ mealId: 'meal-1' }],
      });

      // Recettes lot 3 (LF-0268): in the transaction that writes the menu.
      expect(lists.pinRecipes).toHaveBeenCalledWith('booking-1', {
        db: expect.anything(),
      });
    });

    it('takes the next reference when another booking got this one first', async () => {
      prisma.booking.create
        .mockRejectedValueOnce(prismaError('P2002'))
        .mockResolvedValueOnce({ id: 'booking-1' });

      await service.create('client', 'clerk_1', dto);

      expect(prisma.booking.create.mock.calls[1][0].data.reference).toMatch(
        /^LF-\d{4}-0002$/,
      );
    });

    it('refuses a batch cooker booking themselves', async () => {
      users.ensurePersistedFromClerk.mockResolvedValue({ id: 'chef-user' });

      await expect(service.create('client', 'clerk_1', dto)).rejects.toMatchObject({
        response: { code: 'SAME_PERSON' },
      });
    });

    it('lets a batch cooker book only for a client they already know', async () => {
      await expect(
        service.create('chef', 'clerk_1', { ...dto, clientId: 'client-1' }),
      ).rejects.toMatchObject({ response: { code: 'CLIENT_NOT_FOUND' } });

      prisma.conversation.count.mockResolvedValue(1);
      await service.create('chef', 'clerk_1', { ...dto, clientId: 'client-1' });
      expect(prisma.serviceOffer.findFirst.mock.calls[1][0].where.chefProfileId).toBe(
        'chef-1',
      );
    });

    it('takes the client’s own address when the batch cooker gives none', async () => {
      prisma.conversation.count.mockResolvedValue(1);
      prisma.clientProfile.findUnique.mockResolvedValue({
        ...DECLARED,
        addressStreet: '12 rue des Lilas',
        addressCity: 'Montreuil',
        addressPostalCode: '93100',
      });

      await service.create('chef', 'clerk_1', { ...dto, clientId: 'client-1' });

      expect(prisma.booking.create.mock.calls[0][0].data).toMatchObject({
        addressLine: '12 rue des Lilas',
        addressCity: 'Montreuil',
        addressPostalCode: '93100',
      });
    });

    it('keeps the address the batch cooker gives over the client’s', async () => {
      prisma.conversation.count.mockResolvedValue(1);
      prisma.clientProfile.findUnique.mockResolvedValue({
        ...DECLARED,
        addressStreet: '12 rue des Lilas',
        addressCity: 'Montreuil',
        addressPostalCode: '93100',
      });

      await service.create('chef', 'clerk_1', {
        ...dto,
        clientId: 'client-1',
        addressLine: '1 rue Neuve',
        addressCity: 'Montreuil',
        addressPostalCode: '93100',
      });

      expect(prisma.booking.create.mock.calls[0][0].data).toMatchObject({
        addressLine: '1 rue Neuve',
      });
    });

    it('stops a batch cooker whose commission could not be collected', async () => {
      prisma.commissionInvoice.findFirst.mockResolvedValue({ invoiceNumber: 'LF-COM-1' });

      const refusal = service.create('client', 'clerk_1', dto);

      await expect(refusal).rejects.toMatchObject({
        response: { code: 'CHEF_UNAVAILABLE' },
      });
      // The client is told the cook is unavailable, never which invoice went unpaid.
      await expect(refusal).rejects.not.toThrow(/LF-COM-1/);
    });

    it('lets an admin book without the availability check, and audits it', async () => {
      await service.create('admin', 'clerk_1', { ...dto, clientId: 'client-1' });

      expect(availability.assertBookable).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'booking.created', actorUserId: 'admin-1' }),
      );
    });
  });

  describe('booking boxes (CGV V1)', () => {
    /** 1 December 2026: the CGV V1 are in force. */
    const V1_NOW = new Date('2026-12-01T09:00:00.000Z');
    const dto = { serviceOfferId: 'offer-1', startsAt: START };
    const boxes = { version: '1.0', cgv: true };

    beforeEach(() => {
      jest.useFakeTimers({
        now: V1_NOW,
        doNotFake: [
          'nextTick',
          'setImmediate',
          'setTimeout',
          'setInterval',
          'queueMicrotask',
        ],
      });
    });
    afterEach(() => jest.useRealTimers());

    it('refuses a client booking sent without them, creating nothing', async () => {
      await expect(service.create('client', 'clerk_1', dto)).rejects.toMatchObject({
        status: 422,
        response: { code: 'CONTRACT_CONSENT_REQUIRED', missing: ['CGV'], version: '1.0' },
      });
      expect(prisma.booking.create).not.toHaveBeenCalled();
    });

    it('asks for the mandate when the batch cooker shops, and for early execution inside 14 days', async () => {
      prisma.serviceOffer.findFirst.mockResolvedValue({
        ...OFFER,
        shoppingIncluded: true,
      });
      const soon = new Date('2026-12-10T09:00:00.000Z');

      await expect(
        service.create('client', 'clerk_1', { ...dto, startsAt: soon, consents: boxes }),
      ).rejects.toMatchObject({
        response: { missing: ['DEBOURS_MANDATE', 'EARLY_EXECUTION'] },
      });
    });

    it('stamps the boxes on the booking and keeps the proof in the audit', async () => {
      await service.create('client', 'clerk_1', { ...dto, consents: boxes });

      expect(prisma.booking.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            contractVersion: '1.0',
            cgvAcceptedAt: V1_NOW,
            deboursMandateAcceptedAt: null,
            earlyExecutionRequestedAt: null,
          }),
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorType: 'client',
          action: 'booking.consents',
          subjectId: 'booking-1',
          metadata: expect.objectContaining({
            version: '1.0',
            texts: { cgv: expect.stringContaining('Conditions Générales de Vente') },
          }),
        }),
      );
    });

    it('lets a batch cooker book for a client: the client ticks the boxes before paying', async () => {
      prisma.conversation.count.mockResolvedValue(1);
      await service.create('chef', 'clerk_1', {
        ...dto,
        clientId: 'client-1',
        consents: boxes,
      });

      expect(prisma.booking.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ contractVersion: null, cgvAcceptedAt: null }),
        }),
      );
    });

    describe('consent', () => {
      const pending = {
        status: 'pending',
        startsAt: START,
        createdAt: V1_NOW,
        shoppingByClient: false,
        contractVersion: null,
        cgvAcceptedAt: null,
        deboursMandateAcceptedAt: null,
        earlyExecutionRequestedAt: null,
        serviceOffer: { shoppingIncluded: true },
      };

      it('stamps the boxes a pending booking still lacks', async () => {
        prisma.booking.findFirst.mockResolvedValueOnce(pending);

        await service.consent('clerk_1', 'booking-1', { ...boxes, deboursMandate: true });

        expect(prisma.booking.update).toHaveBeenCalledWith({
          where: { id: 'booking-1', status: 'pending' },
          data: {
            contractVersion: '1.0',
            cgvAcceptedAt: V1_NOW,
            deboursMandateAcceptedAt: V1_NOW,
            earlyExecutionRequestedAt: null,
            // Outside an HTTP request: no IP or browser to keep.
            deboursMandateIp: null,
            deboursMandateUserAgent: null,
          },
        });
      });

      it('refuses while a box the booking needs is still missing', async () => {
        prisma.booking.findFirst.mockResolvedValueOnce(pending);

        await expect(
          service.consent('clerk_1', 'booking-1', boxes),
        ).rejects.toMatchObject({
          status: 422,
          response: { missing: ['DEBOURS_MANDATE'] },
        });
        expect(prisma.booking.update).not.toHaveBeenCalled();
      });

      it('takes boxes on a pending booking only', async () => {
        prisma.booking.findFirst.mockResolvedValueOnce({
          ...pending,
          status: 'confirmed',
        });

        await expect(
          service.consent('clerk_1', 'booking-1', boxes),
        ).rejects.toMatchObject({
          response: { code: 'BOOKING_LOCKED' },
        });
      });
    });
  });

  describe('update', () => {
    it('lets the team move a confirmed prestation as often as needed, recorded and told', async () => {
      const to = new Date(START.getTime() + 2 * 24 * 3_600_000);
      for (let move = 0; move < 3; move++) {
        prisma.booking.findFirst.mockResolvedValue(
          row({ status: 'confirmed', reschedules: [] }),
        );
        await service.update('admin', 'clerk_1', 'booking-1', {
          startsAt: to,
          rescheduleReason: 'family',
        });
      }

      expect(prisma.bookingReschedule.create).toHaveBeenCalledTimes(3);
      expect(prisma.bookingReschedule.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          proposedByRole: 'admin',
          status: 'accepted',
          fromStartsAt: START,
          toStartsAt: to,
          reason: 'family',
        }),
      });
      expect(prisma.bookingReschedule.updateMany).toHaveBeenCalledWith({
        where: { bookingId: 'booking-1', status: 'pending' },
        data: expect.objectContaining({ status: 'expired' }),
      });
      expect(prisma.booking.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ startsAt: to, listReminderChefAt: null }),
        }),
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        'chef-user',
        'booking.rescheduled_by_team',
        { type: 'booking', id: 'booking-1' },
      );
      expect(availability.assertBookable).not.toHaveBeenCalled();
      expect(availability.assertNoOtherBooking).toHaveBeenCalledWith(
        'chef-1',
        to,
        new Date(to.getTime() + 3 * 3_600_000),
        'booking-1',
      );
    });

    it('answers 409 when the database refuses a double booking made meanwhile', async () => {
      prisma.booking.findFirst.mockResolvedValue(row({ status: 'confirmed' }));
      prisma.booking.update.mockRejectedValueOnce(
        new Error('violates exclusion constraint "ex_bookings_chef_no_overlap"'),
      );

      await expect(
        service.update('admin', 'clerk_1', 'booking-1', {
          startsAt: new Date(START.getTime() + 24 * 3_600_000),
        }),
      ).rejects.toMatchObject({ response: { code: 'CHEF_ALREADY_BOOKED' } });
    });

    it('locks the details once the booking is no longer pending', async () => {
      prisma.booking.findFirst.mockResolvedValue(row({ status: 'confirmed' }));

      await expect(
        service.update('client', 'clerk_1', 'booking-1', { notes: 'Digicode 12' }),
      ).rejects.toMatchObject({ response: { code: 'BOOKING_LOCKED' } });
    });

    it('checks a changed town against the postcode on file', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        row({ addressPostalCode: '93100', addressCity: 'Montreuil' }),
      );

      await expect(
        service.update('client', 'clerk_1', 'booking-1', { addressCity: 'Marseille' }),
      ).rejects.toMatchObject({ response: { code: 'ADDRESS_CITY_MISMATCH' } });
      expect(prisma.booking.update).not.toHaveBeenCalled();
    });

    it('keeps a changed menu to the count of a fixed-count offer', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        row({ serviceOffer: { ...row().serviceOffer, mealsIncluded: 3 } }),
      );

      await expect(
        service.update('client', 'clerk_1', 'booking-1', {
          meals: [{ mealId: 'meal-1' }],
        }),
      ).rejects.toMatchObject({ response: { code: 'MEAL_COUNT_MISMATCH' } });
      expect(prisma.booking.update).not.toHaveBeenCalled();
    });

    it('never lets a client confirm: paying does', async () => {
      await expect(
        service.update('client', 'clerk_1', 'booking-1', { status: 'confirmed' }),
      ).rejects.toMatchObject({ response: { code: 'INVALID_TRANSITION' } });
    });

    it('refuses to cancel what was paid: Lab’s Food does it', async () => {
      prisma.payment.count.mockResolvedValue(1);

      await expect(
        service.update('client', 'clerk_1', 'booking-1', { status: 'cancelled' }),
      ).rejects.toMatchObject({ response: { code: 'BOOKING_PAID' } });
    });

    it('reprices when the client adds adults, keeping the base price', async () => {
      prisma.booking.findFirst.mockResolvedValue(row());

      await service.update('client', 'clerk_1', 'booking-1', { persons: 5 });

      expect(prisma.booking.update.mock.calls[0][0].data).toMatchObject({
        persons: 5,
        extraPersonsCents: 3_000,
        extraMealsCents: 0,
        amountTtc: 23_000,
        amountAfterTax: 11_500,
      });
    });

    it('reprices when the client changes the extra dishes', async () => {
      await service.update('client', 'clerk_1', 'booking-1', { extraMeals: 1 });

      expect(prisma.booking.update.mock.calls[0][0].data).toMatchObject({
        extraMeals: 1,
        extraMealsCents: 800,
        extraPersonsCents: 0,
        amountTtc: 20_800,
        amountAfterTax: 10_400,
      });
    });

    it('drops the shopping fee when the client takes the shopping on', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        row({
          shoppingFeeCents: 1_500,
          amountTtc: 21_500,
          amountAfterTax: 10_750,
          serviceOffer: {
            ...row().serviceOffer,
            shoppingIncluded: true,
            shoppingFeeCents: 1_500,
          },
        }),
      );

      await service.update('client', 'clerk_1', 'booking-1', { shoppingByClient: true });

      expect(prisma.booking.update.mock.calls[0][0].data).toMatchObject({
        shoppingByClient: true,
        shoppingFeeCents: 0,
        amountTtc: 20_000,
        amountAfterTax: 10_000,
      });
    });

    it('never hands the shopping to the batch cooker on an offer without it', async () => {
      prisma.booking.findFirst.mockResolvedValue(row({ shoppingByClient: true }));

      await service.update('client', 'clerk_1', 'booking-1', { shoppingByClient: false });

      expect(prisma.booking.update.mock.calls[0][0].data.shoppingByClient).toBe(true);
    });

    it('cancels an unpaid booking', async () => {
      await service.update('client', 'clerk_1', 'booking-1', { status: 'cancelled' });

      expect(prisma.booking.update).toHaveBeenCalledWith({
        where: { id: 'booking-1', status: 'pending' },
        data: expect.objectContaining({ status: 'cancelled' }),
      });
    });

    it('reports a change made meanwhile instead of overwriting it', async () => {
      prisma.booking.update.mockRejectedValue(prismaError('P2025'));

      await expect(
        service.update('client', 'clerk_1', 'booking-1', { status: 'cancelled' }),
      ).rejects.toMatchObject({ response: { code: 'CHANGED_MEANWHILE' } });
    });

    it('records the arrival on the first move to cooking', async () => {
      jest.useFakeTimers().setSystemTime(new Date(START.getTime() - 60 * 60 * 1000));
      prisma.booking.findFirst.mockResolvedValue(row({ status: 'confirmed' }));

      await service.update('chef', 'clerk_1', 'booking-1', { status: 'cooking' });

      expect(prisma.booking.update.mock.calls[0][0].data).toMatchObject({
        status: 'cooking',
        arrivedAt: new Date(START.getTime() - 60 * 60 * 1000),
      });
      jest.useRealTimers();
    });

    it('refuses an arrival recorded too early', async () => {
      jest.useFakeTimers().setSystemTime(new Date(START.getTime() - 3 * 60 * 60 * 1000));
      prisma.booking.findFirst.mockResolvedValue(row({ status: 'confirmed' }));

      await expect(
        service.update('chef', 'clerk_1', 'booking-1', { status: 'cooking' }),
      ).rejects.toMatchObject({ response: { code: 'TOO_EARLY' } });
      jest.useRealTimers();
    });

    it('checks a new time against the batch cooker’s availability, this booking aside', async () => {
      const later = new Date(START.getTime() + 24 * 3_600_000);

      await service.update('client', 'clerk_1', 'booking-1', { startsAt: later });

      expect(availability.assertBookable).toHaveBeenCalledWith(
        'chef-1',
        later,
        new Date(later.getTime() + 3 * 3_600_000),
        { bookingId: 'booking-1' },
      );
    });
  });

  describe('the menu freezes 72 hours before (Recettes lot 3, LF-0269)', () => {
    // Booked a week ago: the usual 72 h apply (a late booking keeps 24 h, 15/12).
    const soon = () =>
      row({
        startsAt: new Date(Date.now() + 48 * 3_600_000),
        createdAt: new Date(Date.now() - 7 * 24 * 3_600_000),
      });

    beforeEach(() => {
      prisma.meal.count.mockResolvedValue(1);
      prisma.clientProfile.findUnique.mockResolvedValue(DECLARED);
      prisma.meal.findMany.mockResolvedValue([
        { id: 'meal-2', allergens: [], allergensNone: true, allergensVerifiedAt: START },
      ]);
    });

    it('gives a prestation booked late 24 hours to change its dishes', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        row({
          startsAt: new Date(Date.now() + 48 * 3_600_000),
          createdAt: new Date(Date.now() - 3_600_000),
        }),
      );

      await expect(
        service.update('client', 'clerk_1', 'booking-1', {
          meals: [{ mealId: 'meal-2' }],
        }),
      ).resolves.toBeDefined();
    });

    it('refuses the client a change of dishes, and writes nothing', async () => {
      prisma.booking.findFirst.mockResolvedValue(soon());

      await expect(
        service.update('client', 'clerk_1', 'booking-1', {
          meals: [{ mealId: 'meal-2' }],
        }),
      ).rejects.toMatchObject({
        response: { code: 'MENU_FROZEN', frozenSince: expect.any(Date) },
      });
      expect(prisma.bookingMeal.createMany).not.toHaveBeenCalled();
    });

    it('still takes a change that leaves the dishes alone', async () => {
      prisma.booking.findFirst.mockResolvedValue(soon());

      await service.update('client', 'clerk_1', 'booking-1', { notes: 'Digicode 12' });

      expect(prisma.booking.update).toHaveBeenCalled();
    });

    it('lets an admin change a frozen menu, pins it and records the override', async () => {
      prisma.booking.findFirst.mockResolvedValue(soon());

      await service.update('admin', 'clerk_1', 'booking-1', {
        meals: [{ mealId: 'meal-2' }],
      });

      expect(prisma.bookingMeal.createMany).toHaveBeenCalled();
      expect(lists.pinRecipes).toHaveBeenCalledWith('booking-1', {
        db: expect.anything(),
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'booking.updated',
          metadata: expect.objectContaining({ menuFrozenOverride: true }),
        }),
      );
    });
  });

  describe('a pending booking confirmed by hand from the console', () => {
    const force = async (over: object, status: 'confirmed' | 'disputed') => {
      const row = await prisma.booking.findFirst();
      prisma.booking.findFirst.mockResolvedValue({
        ...row,
        status: 'pending',
        paymentMethod: 'avance_immediate',
        acceptedAt: null,
        concludedAt: null,
        ...over,
      });
      await service.update('admin', 'clerk_1', 'booking-1', { status });
      return (
        prisma.booking.update.mock.calls.at(-1) as unknown as [
          { data: Record<string, unknown> },
        ]
      )[0].data;
    };

    it('accepts the request too, so no screen still waits and the price is charged', async () => {
      expect(await force({}, 'confirmed')).toMatchObject({
        status: 'confirmed',
        acceptedAt: expect.any(Date),
        concludedAt: expect.any(Date),
      });
    });

    it('accepts nothing on a pay-to-confirm booking, nor on a dispute', async () => {
      expect(await force({ paymentMethod: null }, 'confirmed')).not.toHaveProperty(
        'acceptedAt',
      );
      expect(await force({}, 'disputed')).not.toHaveProperty('acceptedAt');
    });
  });

  describe('the list follows a change of dishes (Recettes lot 4, LF-0283)', () => {
    beforeEach(() => {
      prisma.meal.count.mockResolvedValue(1);
      prisma.clientProfile.findUnique.mockResolvedValue(DECLARED);
      prisma.meal.findMany.mockResolvedValue([
        { id: 'meal-2', allergens: [], allergensNone: true, allergensVerifiedAt: START },
      ]);
    });

    it('tells the client when a list already sent went out again', async () => {
      lists.refreshAfterMenuChange.mockResolvedValue(2);

      await service.update('client', 'clerk_1', 'booking-1', {
        meals: [{ mealId: 'meal-2' }],
      });

      expect(notifications.notify).toHaveBeenCalledWith(
        'client-1',
        'shopping_list.updated',
        {
          type: 'booking',
          id: 'booking-1',
        },
      );
    });

    it('tells nobody when no list had been sent', async () => {
      await service.update('client', 'clerk_1', 'booking-1', {
        meals: [{ mealId: 'meal-2' }],
      });

      expect(lists.refreshAfterMenuChange).toHaveBeenCalled();
      expect(notifications.notify).not.toHaveBeenCalled();
    });
  });

  describe('the batch cooker sets the dishes (MajorD 17/12)', () => {
    beforeEach(() => {
      prisma.meal.count.mockResolvedValue(2);
      prisma.clientProfile.findUnique.mockResolvedValue(DECLARED);
      prisma.meal.findMany.mockResolvedValue([
        { id: 'meal-1', allergens: [], allergensNone: true, allergensVerifiedAt: START },
        { id: 'meal-2', allergens: [], allergensNone: true, allergensVerifiedAt: START },
      ]);
    });

    it('changes the dishes of a confirmed prestation, tells the client, keeps the price', async () => {
      prisma.booking.findFirst.mockResolvedValueOnce(
        row({
          status: 'confirmed',
          bookingMeals: [
            { mealId: 'meal-1', portions: 7, allergyAckAt: null, allergensSnapshot: [] },
          ],
        }),
      );

      await service.chefSetMeals('clerk_1', 'booking-1', [
        { mealId: 'meal-1', portions: 40 },
        { mealId: 'meal-2' },
      ]);

      // The dish kept keeps the portions set in the shopping list; `portions` sent is ignored.
      const created = prisma.bookingMeal.createMany.mock.calls[0][0].data;
      expect(created[0]).toMatchObject({ mealId: 'meal-1', portions: 7 });
      expect(created[1].mealId).toBe('meal-2');
      expect(created[1].portions).not.toBe(7);
      expect(prisma.booking.update.mock.calls[0][0].data).not.toHaveProperty('amountTtc');
      expect(notifications.notify).toHaveBeenCalledWith(
        'client-1',
        'booking.meals_changed',
        {
          type: 'booking',
          id: 'booking-1',
        },
      );
    });

    it('refuses once the menu is frozen, and writes nothing', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        row({
          status: 'confirmed',
          startsAt: new Date(Date.now() + 48 * 3_600_000),
          createdAt: new Date(Date.now() - 7 * 24 * 3_600_000),
        }),
      );

      await expect(
        service.chefSetMeals('clerk_1', 'booking-1', [{ mealId: 'meal-2' }]),
      ).rejects.toMatchObject({ response: { code: 'MENU_FROZEN' } });
      expect(prisma.bookingMeal.createMany).not.toHaveBeenCalled();
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('refuses a prestation already under way', async () => {
      prisma.booking.findFirst.mockResolvedValue(row({ status: 'shopping' }));

      await expect(
        service.chefSetMeals('clerk_1', 'booking-1', [{ mealId: 'meal-2' }]),
      ).rejects.toMatchObject({ response: { code: 'BOOKING_LOCKED' } });
    });

    it('leaves the client their own rule: a confirmed booking stays locked for them', async () => {
      prisma.booking.findFirst.mockResolvedValue(row({ status: 'confirmed' }));

      await expect(
        service.update('client', 'clerk_1', 'booking-1', {
          meals: [{ mealId: 'meal-2' }],
        }),
      ).rejects.toMatchObject({ response: { code: 'BOOKING_LOCKED' } });
    });
  });

  describe('the shopping step', () => {
    it('is refused to the batch cooker when the client does the shopping', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        row({ status: 'confirmed', shoppingByClient: true }),
      );

      await expect(
        service.update('chef', 'clerk_1', 'booking-1', { status: 'shopping' }),
      ).rejects.toMatchObject({ response: { code: 'SHOPPING_BY_CLIENT' } });
      expect(prisma.booking.update).not.toHaveBeenCalled();
    });

    it('stays open when the batch cooker shops', async () => {
      prisma.booking.findFirst.mockResolvedValue(row({ status: 'confirmed' }));

      await service.update('chef', 'clerk_1', 'booking-1', { status: 'shopping' });

      expect(prisma.booking.update.mock.calls[0][0].data).toMatchObject({
        status: 'shopping',
      });
    });

    it('closes once the session has started (MajorD 06/12)', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        row({ status: 'confirmed', startsAt: new Date(Date.now() - 3_600_000) }),
      );

      await expect(
        service.update('chef', 'clerk_1', 'booking-1', { status: 'shopping' }),
      ).rejects.toMatchObject({ response: { code: 'SESSION_DATE_PASSED' } });
      expect(prisma.booking.update).not.toHaveBeenCalled();
    });
  });

  describe('a cancellation (MajorD 06/12)', () => {
    it('alerts the batch cooker when the client cancels', async () => {
      await service.update('client', 'clerk_1', 'booking-1', { status: 'cancelled' });

      expect(alerts.alert).toHaveBeenCalledTimes(1);
      expect(alerts.alert).toHaveBeenCalledWith(
        'chef',
        'booking.cancelled',
        'booking-1',
        {
          by: 'client',
        },
      );
    });

    it('never undoes the cancellation when the alert fails', async () => {
      alerts.alert.mockRejectedValue(new Error('brevo down'));

      await expect(
        service.update('client', 'clerk_1', 'booking-1', { status: 'cancelled' }),
      ).resolves.toBeDefined();
    });
  });

  describe('a late cancellation (CGV art. 16, MajorD 16/12 and 17/12)', () => {
    const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000);
    // Concluded long ago: the withdrawal period is over.
    const late = (hours: number) =>
      row({
        status: 'confirmed',
        startsAt: inHours(hours),
        endsAt: inHours(hours + 3),
        concludedAt: new Date('2020-01-01T10:00:00.000Z'),
        withdrawnAt: null,
        earlyExecutionRequestedAt: null,
      });
    beforeEach(() => {
      (prisma as unknown as Record<string, unknown>).bookingCancellationCharge = {
        create: jest.fn().mockResolvedValue({ id: 'charge-1' }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          amountTtcCents: 10_000,
          shareBps: 5000,
          booking: { id: 'booking-1', clientId: 'client-1' },
        }),
      };
    });
    const charges = () =>
      (prisma as unknown as { bookingCancellationCharge: { create: jest.Mock } })
        .bookingCancellationCharge;

    it('refuses until the client confirms the fee they were shown', async () => {
      prisma.booking.findFirst.mockResolvedValue(late(30));

      await expect(
        service.update('client', 'clerk_1', 'booking-1', { status: 'cancelled' }),
      ).rejects.toMatchObject({
        response: {
          code: 'CANCELLATION_FEE_NOT_ACKNOWLEDGED',
          terms: { charge: true, shareBps: 5000, amountTtcCents: 10_000 },
        },
      });
      expect(prisma.booking.update).not.toHaveBeenCalled();
    });

    it('records half the price and charges the saved card once confirmed', async () => {
      prisma.booking.findFirst.mockResolvedValue(late(30));

      await service.update('client', 'clerk_1', 'booking-1', {
        status: 'cancelled',
        acknowledgedCancellationCents: 10_000,
      });

      expect(charges().create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            bookingId: 'booking-1',
            shareBps: 5000,
            amountTtcCents: 10_000,
            amountHtCents: 9_091,
            amountVatCents: 909,
          }),
        }),
      );
      expect(fees.chargeSavedCard).toHaveBeenCalledWith('charge-1');
    });

    it('owes nothing when the batch cooker cancels, even under 24 h', async () => {
      prisma.booking.findFirst.mockResolvedValue(late(10));

      await service.update('chef', 'clerk_1', 'booking-1', { status: 'cancelled' });

      expect(prisma.booking.update).toHaveBeenCalled();
      expect(charges().create).not.toHaveBeenCalled();
    });

    it('charges the client’s fee when an admin cancels for the client', async () => {
      prisma.booking.findFirst.mockResolvedValue(late(10));

      await service.update('admin', 'clerk_1', 'booking-1', {
        status: 'cancelled',
        cancelledOnBehalfOf: 'client',
      });

      expect(charges().create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ shareBps: 10_000, amountTtcCents: 20_000 }),
        }),
      );
      expect(fees.chargeSavedCard).toHaveBeenCalledWith('charge-1');
    });

    it('records the fee as waived, never charged, for a legitimate reason', async () => {
      prisma.booking.findFirst.mockResolvedValue(late(10));

      await service.update('admin', 'clerk_1', 'booking-1', {
        status: 'cancelled',
        cancelledOnBehalfOf: 'client',
        cancellationFeeWaivedReason: 'Hospitalisation, certificat reçu',
      });

      expect(charges().create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'waived',
            waivedReason: 'Hospitalisation, certificat reçu',
          }),
        }),
      );
      expect(fees.chargeSavedCard).not.toHaveBeenCalled();
    });

    it('holds the fee 5 days when the client gives a serious reason', async () => {
      prisma.booking.findFirst.mockResolvedValue(late(30));
      const findCharge = (
        prisma as unknown as {
          bookingCancellationCharge: { findUniqueOrThrow: jest.Mock };
        }
      ).bookingCancellationCharge.findUniqueOrThrow;
      findCharge.mockResolvedValue({
        amountTtcCents: 10_000,
        shareBps: 5000,
        holdUntil: new Date(Date.now() + 5 * 86_400_000),
        booking: { id: 'booking-1', clientId: 'client-1' },
      });

      await service.update('client', 'clerk_1', 'booking-1', {
        status: 'cancelled',
        acknowledgedCancellationCents: 10_000,
        seriousReason: 'Hospitalisation de mon fils',
      });

      expect(charges().create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            claimedReason: 'Hospitalisation de mon fils',
            holdUntil: expect.any(Date),
          }),
        }),
      );
      expect(fees.chargeSavedCard).not.toHaveBeenCalled();
      expect(notifications.notify).toHaveBeenCalledWith(
        'client-1',
        'booking.cancellation_fee_on_hold',
        { type: 'booking', id: 'booking-1' },
      );
    });

    it('owes nothing when an admin cancels for the batch cooker', async () => {
      prisma.booking.findFirst.mockResolvedValue(late(10));

      await service.update('admin', 'clerk_1', 'booking-1', {
        status: 'cancelled',
        cancelledOnBehalfOf: 'chef',
      });

      expect(charges().create).not.toHaveBeenCalled();
    });

    it('owes nothing when Lab’s Food cancels on its own call', async () => {
      prisma.booking.findFirst.mockResolvedValue(late(10));

      await service.update('admin', 'clerk_1', 'booking-1', { status: 'cancelled' });

      expect(charges().create).not.toHaveBeenCalled();
    });

    it('costs nothing before the lock', async () => {
      prisma.booking.findFirst.mockResolvedValue(late(60));

      await service.update('client', 'clerk_1', 'booking-1', { status: 'cancelled' });

      expect(charges().create).not.toHaveBeenCalled();
      expect(fees.chargeSavedCard).not.toHaveBeenCalled();
    });
  });

  describe('the conservation sheet (Recettes lot 3, LF-0272)', () => {
    it('tells the client once the chef marks the dishes delivered', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        row({ status: 'cooking', startsAt: new Date(Date.now() - 3 * 3_600_000) }),
      );

      await service.update('chef', 'clerk_1', 'booking-1', { status: 'delivered' });

      expect(notifications.notify).toHaveBeenCalledWith(
        'client-1',
        'conservation.ready',
        {
          type: 'booking',
          id: 'booking-1',
        },
      );
    });

    it('tells nobody for another move', async () => {
      prisma.booking.findFirst.mockResolvedValue(row({ status: 'pending' }));

      await service.update('client', 'clerk_1', 'booking-1', { status: 'cancelled' });

      expect(notifications.notify).not.toHaveBeenCalled();
    });
  });

  describe('express dishes of a custom prestation (15/11)', () => {
    beforeEach(() => {
      prisma.booking.findFirst.mockResolvedValue(
        row({ status: 'cooking', startsAt: new Date(Date.now() - 3 * 3_600_000) }),
      );
    });

    it('asks the batch cooker to keep or drop them once delivered', async () => {
      prisma.bookingMeal.count.mockResolvedValue(1);
      prisma.booking.findUnique.mockResolvedValue({
        chefProfile: { userId: 'chef-user-1' },
      });

      await service.update('chef', 'clerk_1', 'booking-1', { status: 'delivered' });

      expect(prisma.bookingMeal.count).toHaveBeenCalledWith({
        where: {
          bookingId: 'booking-1',
          meal: { expressQuoteId: { not: null }, expressDecision: null },
        },
      });
      expect(notifications.notify).toHaveBeenCalledWith(
        'chef-user-1',
        'express_dish.decide',
        {
          type: 'booking',
          id: 'booking-1',
        },
      );
    });

    it('asks nothing when no express dish waits', async () => {
      await service.update('chef', 'clerk_1', 'booking-1', { status: 'delivered' });

      expect(notifications.notify).not.toHaveBeenCalledWith(
        expect.anything(),
        'express_dish.decide',
        expect.anything(),
      );
    });
  });

  describe('expireUnpaid', () => {
    const NOW = new Date('2030-03-10T12:00:00.000Z');

    it('reminds both sides once at 48 h', async () => {
      prisma.booking.findMany
        .mockResolvedValueOnce([
          {
            ...row(),
            createdAt: new Date(NOW.getTime() - REMIND_AFTER_MS),
            chefProfile: {
              displayName: 'Chef Marie',
              user: { email: 'marie@example.com', fullName: 'Marie D.' },
            },
          },
        ])
        .mockResolvedValueOnce([]);

      const result = await holds.expireUnpaid(NOW);

      expect(result).toEqual({ reminded: 1, expired: 0 });
      expect(mailer.holdReminder).toHaveBeenCalledWith(
        expect.objectContaining({
          freedAt: new Date(NOW.getTime() - REMIND_AFTER_MS + HOLD_MS),
        }),
      );
    });

    it('sends nothing when another instance claimed the reminder', async () => {
      prisma.booking.findMany.mockResolvedValueOnce([row()]).mockResolvedValueOnce([]);
      prisma.booking.updateMany.mockResolvedValue({ count: 0 });

      await holds.expireUnpaid(NOW);

      expect(mailer.holdReminder).not.toHaveBeenCalled();
    });

    it('cancels at 72 h, only what is still unpaid', async () => {
      prisma.booking.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'booking-1' }, { id: 'booking-2' }]);
      // booking-2 was paid between the read and the write.
      prisma.booking.updateMany
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });

      const result = await holds.expireUnpaid(NOW);

      expect(result).toEqual({ reminded: 0, expired: 1 });
      expect(prisma.booking.updateMany.mock.calls[0][0].where).toMatchObject({
        id: 'booking-1',
        status: 'pending',
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'booking.expired', subjectId: 'booking-1' }),
      );
    });
  });

  describe("a batch cooker's proposal (MajorD, 15/12)", () => {
    const NOW = new Date('2026-12-15T09:00:00.000Z');
    const boxes = { version: '1.0', cgv: true };
    const open = {
      status: 'pending',
      startsAt: new Date('2026-12-20T09:00:00.000Z'),
      createdAt: NOW,
      shoppingByClient: true,
      contractVersion: null,
      cgvAcceptedAt: null,
      deboursMandateAcceptedAt: null,
      earlyExecutionRequestedAt: null,
      proposalAcceptBy: new Date('2026-12-18T09:00:00.000Z'),
      proposalAcceptedAt: null,
      serviceOffer: { shoppingIncluded: false },
      chefProfile: { userId: 'chef-user' },
    };

    beforeEach(() => {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'nextTick',
          'setImmediate',
          'setTimeout',
          'setInterval',
          'queueMicrotask',
        ],
      });
    });
    afterEach(() => jest.useRealTimers());

    it('confirms the booking when the client accepts, and tells the batch cooker', async () => {
      prisma.booking.findFirst.mockResolvedValueOnce(open);

      // A session within 14 days: the client asks for it to start before then.
      await service
        .acceptProposal('clerk_1', 'booking-1', { ...boxes, earlyExecution: true })
        .catch(() => undefined);

      expect(prisma.booking.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'booking-1', status: 'pending', proposalAcceptedAt: null },
          data: expect.objectContaining({ status: 'confirmed', proposalAcceptedAt: NOW }),
        }),
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        'chef-user',
        'booking.proposal_accepted',
        { type: 'booking', id: 'booking-1' },
        expect.anything(),
      );
    });

    it('refuses an answer past the deadline', async () => {
      prisma.booking.findFirst.mockResolvedValueOnce({
        ...open,
        proposalAcceptBy: new Date('2026-12-15T08:00:00.000Z'),
      });

      await expect(
        service.acceptProposal('clerk_1', 'booking-1', boxes),
      ).rejects.toMatchObject({
        response: { code: 'PROPOSAL_EXPIRED' },
      });
      expect(prisma.booking.update).not.toHaveBeenCalled();
    });

    it('refuses a booking that is not a proposal', async () => {
      prisma.booking.findFirst.mockResolvedValueOnce({ ...open, proposalAcceptBy: null });

      await expect(service.declineProposal('clerk_1', 'booking-1')).rejects.toMatchObject(
        {
          response: { code: 'NOT_A_PROPOSAL' },
        },
      );
    });

    it('cancels the booking when the client declines', async () => {
      prisma.booking.findFirst.mockResolvedValueOnce(open);

      await service.declineProposal('clerk_1', 'booking-1').catch(() => undefined);

      expect(prisma.booking.updateMany).toHaveBeenCalledWith({
        where: { id: 'booking-1', status: 'pending', proposalAcceptedAt: null },
        data: { status: 'cancelled' },
      });
    });

    it('lets an unanswered proposal fall at its deadline', async () => {
      prisma.booking.findMany.mockResolvedValueOnce([
        { id: 'booking-1', chefProfile: { userId: 'chef-user' } },
      ]);

      expect(await proposals.expireProposals(NOW)).toBe(1);
      expect(prisma.booking.updateMany).toHaveBeenCalledWith({
        where: { id: 'booking-1', status: 'pending', proposalAcceptedAt: null },
        data: { status: 'cancelled' },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'booking.proposal_expired' }),
      );
    });
  });

  describe('allergies (Recettes lot 1)', () => {
    beforeCgvV1();

    const withMeals = {
      serviceOfferId: 'offer-1',
      startsAt: START,
      meals: [{ mealId: 'meal-1' }],
    };
    const dish = (id: string, allergens: string[]) => ({
      id,
      allergens,
      allergensNone: false,
      allergensVerifiedAt: START,
    });
    const line = (id: string, allergens: string[]) => ({
      mealId: id,
      portions: 6,
      recipeVersion: null,
      meal: { ...dish(id, allergens), name: 'Curry' },
    });

    beforeEach(() => prisma.meal.count.mockResolvedValue(1));

    it('refuses a menu while the client never declared their allergies', async () => {
      prisma.clientProfile.findUnique.mockResolvedValue({
        ...DECLARED,
        allergiesDeclaredAt: null,
      });
      prisma.meal.findMany.mockResolvedValue([
        { id: 'meal-1', allergens: [], allergensNone: true, allergensVerifiedAt: START },
      ]);

      await expect(service.create('client', 'clerk_1', withMeals)).rejects.toMatchObject({
        response: { code: 'ALLERGIES_NOT_DECLARED' },
      });
      expect(prisma.booking.create).not.toHaveBeenCalled();
    });

    it('sizes a dish for the household when no portions are given, a child as half', async () => {
      prisma.clientProfile.findUnique.mockResolvedValue({
        ...DECLARED,
        householdAdults: 2,
        householdKids: 1,
      });
      prisma.meal.findMany.mockResolvedValue([dish('meal-1', ['milk'])]);
      prisma.booking.create.mockRejectedValue(new Error('stop after the write'));

      await service.create('client', 'clerk_1', withMeals).catch(() => undefined);

      expect(prisma.booking.create.mock.calls[0][0].data.bookingMeals).toEqual({
        create: [{ mealId: 'meal-1', portions: 2.5 }],
      });
    });

    it('refuses a dish holding a declared allergen, for an admin too', async () => {
      prisma.meal.findMany.mockResolvedValue([dish('meal-1', ['peanuts'])]);

      await expect(
        service.create('admin', 'clerk_1', {
          ...withMeals,
          clientId: 'client-1',
        } as never),
      ).rejects.toMatchObject({
        response: {
          code: 'ALLERGEN_CONFLICT',
          conflicts: [{ mealId: 'meal-1', allergens: ['peanuts'] }],
        },
      });
    });

    describe('a dish the client books knowingly (decision of 29/11)', () => {
      beforeEach(() =>
        prisma.clientProfile.findUnique.mockResolvedValue({
          ...DECLARED,
          allergiesDeclaredAt: new Date('2026-11-01T10:00:00.000Z'),
        }),
      );
      const created = () => prisma.booking.create.mock.calls[0][0].data.bookingMeals;
      const book = (over: Record<string, unknown>, role = 'client') =>
        service.create(role as 'client', 'clerk_1', {
          ...withMeals,
          meals: [{ mealId: 'meal-1', portions: 2 }],
          ...over,
        } as never);

      it('is booked, with the date kept on that dish as proof and audited', async () => {
        prisma.meal.findMany.mockResolvedValue([dish('meal-1', ['peanuts'])]);

        await book({ acknowledgedMealIds: ['meal-1'] });

        expect(created()).toEqual({
          create: [{ mealId: 'meal-1', portions: 2, allergyAckAt: new Date() }],
        });
        expect(audit.record).toHaveBeenCalledWith(
          expect.objectContaining({
            actorType: 'client',
            action: 'booking.allergy_acknowledged',
            subjectId: 'booking-1',
          }),
        );
        // Health data: neither the allergen nor the dish is in the audit.
        expect(JSON.stringify(audit.record.mock.calls)).not.toMatch(/peanuts|meal-1/);
      });

      it('is booked when its allergens are not verified either', async () => {
        prisma.meal.findMany.mockResolvedValue([
          { ...dish('meal-1', []), allergensVerifiedAt: null },
        ]);

        await book({ acknowledgedMealIds: ['meal-1'] });

        expect(created().create[0].allergyAckAt).toEqual(new Date());
      });

      it('keeps no date on a dish that raised no alert', async () => {
        prisma.meal.findMany.mockResolvedValue([dish('meal-1', ['milk'])]);

        await book({ acknowledgedMealIds: ['meal-1'] });

        expect(created()).toEqual({ create: [{ mealId: 'meal-1', portions: 2 }] });
        expect(audit.record).not.toHaveBeenCalled();
      });

      it('must be named: another dish ticked changes nothing', async () => {
        prisma.meal.findMany.mockResolvedValue([dish('meal-1', ['peanuts'])]);

        await expect(book({ acknowledgedMealIds: ['meal-9'] })).rejects.toMatchObject({
          response: { code: 'ALLERGEN_CONFLICT' },
        });
        expect(prisma.booking.create).not.toHaveBeenCalled();
      });

      it('cannot be accepted by a batch cooker or an admin for the client', async () => {
        prisma.meal.findMany.mockResolvedValue([dish('meal-1', ['peanuts'])]);
        prisma.conversation.count.mockResolvedValue(1);

        for (const role of ['chef', 'admin']) {
          await expect(
            book({ acknowledgedMealIds: ['meal-1'], clientId: 'client-1' }, role),
          ).rejects.toMatchObject({ response: { code: 'ALLERGEN_CONFLICT' } });
        }
      });

      it('stays accepted when the client changes the rest of the menu', async () => {
        const at = new Date('2030-03-05T10:00:00.000Z');
        prisma.meal.count.mockResolvedValue(2);
        prisma.booking.findFirst.mockResolvedValue(
          row({
            startsAt: START,
            bookingMeals: [
              {
                ...line('meal-1', ['peanuts']),
                allergyAckAt: at,
                allergensSnapshot: ['peanuts'],
              },
            ],
          }),
        );
        prisma.meal.findMany.mockResolvedValue([
          dish('meal-1', ['peanuts']),
          dish('meal-2', ['milk']),
        ]);

        await service.update('client', 'clerk_1', 'booking-1', {
          meals: [
            { mealId: 'meal-1', portions: 2 },
            { mealId: 'meal-2', portions: 2 },
          ],
        });

        expect(prisma.bookingMeal.createMany).toHaveBeenCalledWith({
          data: [
            { bookingId: 'booking-1', mealId: 'meal-1', portions: 2, allergyAckAt: at },
            { bookingId: 'booking-1', mealId: 'meal-2', portions: 2 },
          ],
        });
      });

      it('is accepted on a change of menu too, never written on the booking itself', async () => {
        prisma.booking.findFirst.mockResolvedValue(row());
        prisma.meal.findMany.mockResolvedValue([dish('meal-1', ['peanuts'])]);

        await service.update('client', 'clerk_1', 'booking-1', {
          meals: [{ mealId: 'meal-1', portions: 2 }],
          acknowledgedMealIds: ['meal-1'],
        });

        expect(prisma.bookingMeal.createMany).toHaveBeenCalledWith({
          data: [
            {
              bookingId: 'booking-1',
              mealId: 'meal-1',
              portions: 2,
              allergyAckAt: new Date(),
            },
          ],
        });
        expect(prisma.booking.update.mock.calls[0][0].data).not.toHaveProperty(
          'acknowledgedMealIds',
        );
      });
    });

    it('flags a dish in conflict on the detail, and only the reason on a row', async () => {
      prisma.booking.findFirst.mockResolvedValue(
        row({ bookingMeals: [line('meal-1', ['peanuts'])] }),
      );
      prisma.booking.findMany.mockResolvedValue([
        row({ bookingMeals: [line('meal-1', ['peanuts'])] }),
      ]);

      const detail = await service.detailFor('client', 'clerk_1', 'booking-1');
      const page = await service.listFor('client', 'clerk_1');

      expect(detail).toMatchObject({
        allergyCheck: 'unverified',
        allergyCheckReasons: ['ALLERGEN_CONFLICT'],
        allergyConflicts: [{ mealId: 'meal-1', allergens: ['peanuts'] }],
      });
      expect(page.data[0]).toMatchObject({ allergyCheckReasons: ['ALLERGEN_CONFLICT'] });
      expect(JSON.stringify(page.data[0])).not.toContain('peanuts');
    });

    it('swaps a dish in conflict for a safe one, on a confirmed booking', async () => {
      prisma.booking.findFirst
        .mockResolvedValueOnce({
          status: 'confirmed',
          clientId: 'client-1',
          chefProfileId: 'chef-1',
          quote: null,
          bookingMeals: [
            { portions: 6, meal: { ...dish('meal-1', ['peanuts']), name: 'Curry' } },
          ],
        })
        .mockResolvedValue(row({ status: 'confirmed' }));
      prisma.meal.findMany.mockResolvedValue([dish('meal-2', ['milk'])]);
      prisma.meal.findUnique.mockResolvedValue({ name: 'Gratin' });

      await service.replaceConflictingMeal('client', 'clerk_1', 'booking-1', {
        from: 'meal-1',
        to: 'meal-2',
      });

      expect(prisma.bookingMeal.delete).toHaveBeenCalledWith({
        where: { bookingId_mealId: { bookingId: 'booking-1', mealId: 'meal-1' } },
      });
      expect(prisma.bookingMeal.create).toHaveBeenCalledWith({
        data: { bookingId: 'booking-1', mealId: 'meal-2', portions: 6 },
      });
      expect(lists.refreshAfterMenuChange).toHaveBeenCalledWith(
        'booking-1',
        expect.any(Date),
      );
      // The batch cooker shops and cooks this menu: alerted at once (MajorD 06/12).
      expect(alerts.alert).toHaveBeenCalledWith(
        'chef',
        'booking.meal_replaced',
        'booking-1',
        {
          by: 'client',
          mealFrom: 'Curry',
          mealTo: 'Gratin',
        },
      );
    });

    it('leaves the choice of the replacing dish to the client (MajorD 06/12)', async () => {
      await expect(
        service.replaceConflictingMeal('chef', 'clerk_1', 'booking-1', {
          from: 'meal-1',
          to: 'meal-2',
        }),
      ).rejects.toMatchObject({ response: { code: 'CLIENT_CHOOSES_DISH' } });
      expect(prisma.booking.findFirst).not.toHaveBeenCalled();
      expect(prisma.bookingMeal.delete).not.toHaveBeenCalled();
    });

    it('refuses to swap a dish that is not in conflict, or for an unsafe one', async () => {
      const booking = {
        status: 'confirmed',
        clientId: 'client-1',
        chefProfileId: 'chef-1',
        quote: null,
        bookingMeals: [
          { portions: 4, meal: dish('meal-1', ['milk']) },
          { portions: 4, meal: dish('meal-3', ['peanuts']) },
        ],
      };
      prisma.booking.findFirst.mockResolvedValue(booking);
      prisma.meal.findMany.mockResolvedValue([dish('meal-2', ['peanuts'])]);

      await expect(
        service.replaceConflictingMeal('client', 'clerk_1', 'booking-1', {
          from: 'meal-1',
          to: 'meal-2',
        }),
      ).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
      await expect(
        service.replaceConflictingMeal('client', 'clerk_1', 'booking-1', {
          from: 'meal-3',
          to: 'meal-2',
        }),
      ).rejects.toMatchObject({ response: { code: 'ALLERGEN_CONFLICT' } });
      expect(prisma.bookingMeal.delete).not.toHaveBeenCalled();
    });
  });

  describe('logs', () => {
    beforeCgvV1();

    const PERSONAL = [
      'sophie@example.com',
      'marie@example.com',
      'Marie D.',
      '12 rue des Lilas',
      'Digicode 4521',
    ];

    it('carry ids and counts, never a name, email, address or note', async () => {
      const calls: unknown[][] = [];
      for (const level of ['log', 'warn', 'error', 'debug'] as const) {
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((...args: unknown[]) => void calls.push(args));
      }
      prisma.meal.count.mockResolvedValue(1);

      await service.create('client', 'clerk_1', {
        serviceOfferId: 'offer-1',
        startsAt: START,
        addressLine: '12 rue des Lilas',
        notes: 'Digicode 4521',
        meals: [{ mealId: 'meal-1' }],
      } as never);
      await service.update('client', 'clerk_1', 'booking-1', {
        addressLine: '12 rue des Lilas',
        notes: 'Digicode 4521',
      });
      prisma.booking.findMany
        .mockResolvedValueOnce([
          {
            ...row(),
            client: { email: 'sophie@example.com', fullName: 'Sophie M.' },
            chefProfile: {
              displayName: 'Chef Marie',
              user: { email: 'marie@example.com', fullName: 'Marie D.' },
            },
          },
        ])
        .mockResolvedValueOnce([{ id: 'booking-2' }]);
      await holds.expireUnpaid(new Date('2030-03-10T12:00:00.000Z'));

      const events = calls.map(([first]) => (first as { event?: string }).event);
      expect(events).toEqual(
        expect.arrayContaining([
          'booking.created',
          'booking.updated',
          'booking.hold_reminded',
          'booking.expired',
          'job.unpaid_holds',
        ]),
      );
      const written = JSON.stringify(calls);
      for (const value of PERSONAL) expect(written).not.toContain(value);
      jest.restoreAllMocks();
    });
  });
});
