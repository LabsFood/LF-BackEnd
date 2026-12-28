import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import { DAY_MS, parisMinute, parisToday, ymd } from '../../../common/paris-time';
import { PrismaService } from '../../../prisma/prisma.service';
import { AvailabilityService } from '../../calendar/availability.service';
import { BOOKING_SERIES_KEY } from '../../platform-settings/booking-series';
import { ShoppingListsService } from '../../shopping-lists/shopping-lists.service';
import { BookingRequestsService } from '../booking-requests.service';
import { bookingsServices } from '../testing/bookings-services';
import { CONTRACT_TERMS } from '../domain/contract.rules';
import { BookingSeriesService } from './booking-series.service';
import { SeriesNotifier } from './series-notifier.service';
import { SeriesCron } from './series.cron';

/**
 * The regular sessions against a real Postgres (Stripe and Brevo faked): from the first
 * booking to the stop, through the clock. Skipped unless `SERIES_IT_DB` names a migrated
 * database (it writes and deletes its own rows):
 *
 *   SERIES_IT_DB=postgresql://… SUPABASE_DB_URL=$SERIES_IT_DB npx jest series.integration
 */
const DB = process.env.SERIES_IT_DB;
const suite = DB ? describe : describe.skip;

const NO_CODES = {
  check: jest.fn().mockResolvedValue(null),
  onCreated: jest.fn().mockResolvedValue(undefined),
} as never;

suite('regular sessions on a real database', () => {
  let prisma: PrismaService;
  let series: BookingSeriesService;
  let cron: SeriesCron;
  const notify = jest.fn().mockResolvedValue({ id: randomUUID() });
  const sendTemplate = jest.fn().mockResolvedValue({ sent: true });
  const tag = randomUUID().slice(0, 8);
  const clerk = { client: `sr_cl_${tag}`, other: `sr_ot_${tag}`, chef: `sr_ch_${tag}` };
  const ids = { client: '', other: '', chef: '', profile: '', offer: '' };
  let meals: string[] = [];

  /** 9:00 in Paris, `n` days from today. */
  const nineIn = (n: number) =>
    parisMinute(new Date(parisToday().getTime() + n * DAY_MS), 540);
  const FIRST = nineIn(14);

  const consents = {
    version: CONTRACT_TERMS.version,
    cgv: true,
    deboursMandate: true,
    earlyExecution: true,
  };
  const body = (over: object = {}) => ({
    serviceOfferId: ids.offer,
    startsAt: FIRST,
    persons: 4,
    addressLine: '15 rue de la Paix',
    addressCity: 'Nice',
    addressPostalCode: '06000',
    paymentMethod: 'cb' as const,
    meals: meals.map((mealId) => ({ mealId, portions: 4 })),
    consents,
    repeat: { everyWeeks: 1 as const },
    ...over,
  });
  const dates = () =>
    prisma.bookingSeriesDate.findMany({
      where: { chefProfileId: ids.profile },
      orderBy: { startsAt: 'asc' },
    });
  const bells = () => notify.mock.calls.map(([user, type]) => [user, type]);
  /** Saves the card of a booking and sends it, as the Stripe page would. */
  const saveCard = (id: string) =>
    prisma.booking.update({
      where: { id },
      data: {
        stripeCustomerId: 'cus_test',
        stripePaymentMethodId: 'pm_test',
        cardBrand: 'visa',
        cardLast4: '4242',
        cardSavedAt: new Date(),
        requestedAt: new Date(),
        acceptBy: new Date(Date.now() + 2 * DAY_MS),
      },
    });

  beforeAll(async () => {
    const config = new ConfigService({ supabase: { dbUrl: DB } });
    prisma = new PrismaService(config);
    await prisma.$connect();
    const users = {
      findByClerkId: (id: string) =>
        prisma.user.findUnique({ where: { clerkUserId: id } }),
      ensurePersistedFromClerk: (id: string) =>
        prisma.user.findUniqueOrThrow({ where: { clerkUserId: id } }),
      chefIdentity: async () => ({ userId: ids.chef, chefProfileId: ids.profile }),
    } as never;
    const notifications = { notify } as never;
    const audit = { record: jest.fn(), failed: jest.fn() } as never;
    const availability = new AvailabilityService(prisma, users);
    const { bookings } = bookingsServices(
      prisma,
      users,
      new ShoppingListsService(prisma),
      availability,
      audit,
      {} as never,
      config,
      { assertCommune: jest.fn(), checkStreet: jest.fn() } as never,
      notifications,
      {} as never,
      {} as never,
      NO_CODES,
    );
    const requests = new BookingRequestsService(
      prisma,
      users,
      {} as never,
      config,
      audit,
      notifications,
      { requestChef: jest.fn() } as never,
      bookings,
      {} as never,
      {} as never,
    );
    const notifier = new SeriesNotifier(
      notifications,
      { templates: { criticalAlert: 1 }, sendTemplate } as never,
      config,
    );
    series = new BookingSeriesService(
      prisma,
      users,
      availability,
      bookings,
      requests,
      notifier,
      audit,
    );
    cron = new SeriesCron(prisma, series, availability, notifier);

    const person = (clerkUserId: string) =>
      prisma.user.create({
        data: {
          clerkUserId,
          email: `${clerkUserId}@test.fr`,
          fullName: 'Julie Test',
          clientProfile: {
            create: { allergiesNone: true, allergiesDeclaredAt: new Date() },
          },
        },
      });
    ids.client = (await person(clerk.client)).id;
    ids.other = (await person(clerk.other)).id;
    ids.chef = (
      await prisma.user.create({
        data: {
          clerkUserId: clerk.chef,
          email: `${clerk.chef}@test.fr`,
          role: 'chef',
        },
      })
    ).id;
    ids.profile = (
      await prisma.chefProfile.create({
        data: {
          userId: ids.chef,
          displayName: 'Camille',
          isActive: true,
          isVerified: true,
          stripeAccountId: `acct_${tag}`,
          stripeChargesEnabled: true,
          stripePayoutsEnabled: true,
        },
      })
    ).id;
    ids.offer = (
      await prisma.serviceOffer.create({
        data: {
          chefProfileId: ids.profile,
          name: 'Essentielle',
          durationMinutes: 180,
          priceCents: 12_000,
          mealsIncluded: 2,
          shoppingIncluded: true,
          shoppingFeeCents: 2_000,
        },
      })
    ).id;
    meals = await Promise.all(
      ['Falafels et riz', 'Poulet au curcuma', 'Curry de légumes'].map(async (name) => {
        const meal = await prisma.meal.create({
          data: {
            chefProfileId: ids.profile,
            name,
            status: 'published',
            publishedAt: new Date(),
            allergensNone: true,
            allergensVerifiedAt: new Date(),
            prepTime: 20,
            cookTime: 30,
          },
        });
        return meal.id;
      }),
    ).then((all) => all.slice(0, 2));
    await prisma.platformSetting.upsert({
      where: { key: BOOKING_SERIES_KEY },
      update: { value: { enabled: true } },
      create: { key: BOOKING_SERIES_KEY, value: { enabled: true } },
    });
  });

  const wipe = async () => {
    await prisma.bookingSeries.deleteMany({ where: { chefProfileId: ids.profile } });
    await prisma.groceryRun.deleteMany({
      where: { booking: { chefProfileId: ids.profile } },
    });
    await prisma.booking.deleteMany({ where: { chefProfileId: ids.profile } });
    await prisma.chefTimeBlock.deleteMany({ where: { chefProfileId: ids.profile } });
  };

  afterEach(async () => {
    await wipe();
    jest.clearAllMocks();
  });

  afterAll(async () => {
    if (!prisma) return;
    await wipe();
    await prisma.platformSetting.deleteMany({ where: { key: BOOKING_SERIES_KEY } });
    await prisma.meal.deleteMany({ where: { chefProfileId: ids.profile } });
    await prisma.serviceOffer.deleteMany({ where: { id: ids.offer } });
    await prisma.chefProfile.deleteMany({ where: { id: ids.profile } });
    const accounts = { in: [ids.client, ids.other, ids.chef] };
    await prisma.clientProfile.deleteMany({ where: { userId: accounts } });
    await prisma.user.deleteMany({ where: { id: accounts } });
    await prisma.$disconnect();
  });

  it('books the first session and holds the next ones, a moved one included', async () => {
    const block = nineIn(28);
    await prisma.chefTimeBlock.create({
      data: {
        chefProfileId: ids.profile,
        startsAt: block,
        endsAt: new Date(block.getTime() + DAY_MS / 8),
      },
    });
    const preview = await series.preview({
      serviceOfferId: ids.offer,
      startsAt: FIRST,
      everyWeeks: 1,
    });
    expect(preview.dates.map((d) => d.available)).toEqual([true, false, true]);

    const other = nineIn(29);
    const booking = await series.start(
      clerk.client,
      body({
        repeat: {
          everyWeeks: 1,
          moved: [{ plannedOn: preview.dates[1].plannedOn, startsAt: other }],
        },
      }),
    );
    expect(booking.series).toMatchObject({ everyWeeks: 1 });
    expect((await dates()).map((d) => [d.status, d.startsAt.toISOString()])).toEqual([
      ['confirmed', FIRST.toISOString()],
      ['held', nineIn(21).toISOString()],
      ['held', other.toISOString()],
      ['held', nineIn(35).toISOString()],
    ]);
    // Only the first one is a booking.
    expect(await prisma.booking.count({ where: { clientId: ids.client } })).toBe(1);
  });

  it('makes one booking of a request sent twice, one after the other or together', async () => {
    const twice = body({ requestId: randomUUID() });
    const [first, second] = await Promise.all([
      series.start(clerk.client, twice),
      series.start(clerk.client, twice),
    ]);
    const third = await series.start(clerk.client, twice);
    expect([second.id, third.id]).toEqual([first.id, first.id]);
    expect(await prisma.booking.count({ where: { clientId: ids.client } })).toBe(1);
    // Another request on the same slot is still refused, and another person's id is theirs.
    await expect(
      series.start(clerk.client, body({ requestId: randomUUID() })),
    ).rejects.toMatchObject({ response: { code: 'SLOT_UNAVAILABLE' } });
    await expect(series.start(clerk.other, twice)).rejects.toMatchObject({
      response: { code: 'SLOT_UNAVAILABLE' },
    });
  });

  it('starts nothing while the switch is off, nor without a payment method', async () => {
    await expect(
      series.start(clerk.client, body({ paymentMethod: undefined })),
    ).rejects.toMatchObject({ response: { code: 'SERIES_NEEDS_PAYMENT_METHOD' } });
    await prisma.platformSetting.update({
      where: { key: BOOKING_SERIES_KEY },
      data: { value: { enabled: false } },
    });
    await expect(series.start(clerk.client, body())).rejects.toMatchObject({
      response: { code: 'SERIES_DISABLED' },
    });
    await prisma.platformSetting.update({
      where: { key: BOOKING_SERIES_KEY },
      data: { value: { enabled: true } },
    });
    expect(await dates()).toEqual([]);
  });

  it('keeps the held slots from the other clients', async () => {
    await series.start(clerk.client, body());
    await expect(
      series.start(clerk.other, body({ startsAt: nineIn(21) })),
    ).rejects.toMatchObject({ response: { code: 'SLOT_UNAVAILABLE' } });
    // The database refuses it too, whatever the API checked.
    const [, held] = await dates();
    await expect(
      prisma.bookingSeriesDate.create({
        data: {
          seriesId: held.seriesId,
          chefProfileId: ids.profile,
          plannedOn: new Date('2099-01-01'),
          startsAt: held.startsAt,
          endsAt: held.endsAt,
          status: 'held',
        },
      }),
    ).rejects.toThrow();
  });

  it('confirms a session from the one before: same dishes, same card, new boxes', async () => {
    const first = await series.start(clerk.client, body());
    await saveCard(first.id);
    const [, next] = await dates();
    const detail = await series.dateDetail(clerk.client, next.id);
    expect(detail.previous).toMatchObject({
      persons: 4,
      card: { brand: 'visa', last4: '4242' },
    });
    expect(detail.previous?.meals.map((m) => m.available)).toEqual([true, true]);

    await expect(series.confirm(clerk.client, next.id, {})).rejects.toMatchObject({
      response: { code: 'CONTRACT_CONSENT_REQUIRED' },
    });
    expect((await dates())[1].status).toBe('held');

    const booking = await series.confirm(clerk.client, next.id, { consents });
    expect(booking).toMatchObject({
      status: 'pending',
      persons: 4,
      city: 'Nice',
      request: { state: 'awaiting_chef', card: { brand: 'visa', last4: '4242' } },
    });
    expect(new Date(booking.startsAt)).toEqual(next.startsAt);
    expect(booking.id).not.toBe(first.id);
    expect(bells()).toContainEqual([ids.chef, 'booking.requested']);
    // A second click finds it closed.
    await expect(
      series.confirm(clerk.client, next.id, { consents }),
    ).rejects.toMatchObject({ response: { code: 'SERIES_DATE_CLOSED' } });
    await expect(series.dateDetail(clerk.other, next.id)).rejects.toMatchObject({
      response: { code: 'SERIES_DATE_NOT_FOUND' },
    });
  });

  it('asks for a dish that is gone to be replaced', async () => {
    const first = await series.start(clerk.client, body());
    await saveCard(first.id);
    const [, next] = await dates();
    await prisma.meal.update({ where: { id: meals[0] }, data: { status: 'draft' } });
    try {
      const detail = await series.dateDetail(clerk.client, next.id);
      expect(detail.previous?.meals.find((m) => m.mealId === meals[0])?.available).toBe(
        false,
      );
      await expect(
        series.confirm(clerk.client, next.id, { consents }),
      ).rejects.toMatchObject({ response: { code: 'MEAL_UNAVAILABLE' } });
      const proposal = await series.suggest(clerk.client, next.id, []);
      expect(proposal.meals).toHaveLength(2);
      expect(proposal.meals.map((m) => m.id)).not.toContain(meals[0]);
    } finally {
      await prisma.meal.update({
        where: { id: meals[0] },
        data: { status: 'published' },
      });
    }
  });

  it('refuses a new session while an earlier one is not paid', async () => {
    const first = await series.start(clerk.client, body());
    await saveCard(first.id);
    await prisma.booking.update({
      where: { id: first.id },
      data: { status: 'completed' },
    });
    const later = new Date(FIRST.getTime() + 3 * DAY_MS);
    const third = (await dates())[2];
    await expect(
      series.confirm(clerk.client, third.id, { consents }, later),
    ).rejects.toMatchObject({
      response: { code: 'SERIES_UNPAID', bookingId: first.id },
    });
  });

  it('asks, reminds, then frees the slot, once each, and holds the next', async () => {
    const first = await series.start(clerk.client, body());
    await saveCard(first.id);
    const target = nineIn(21);
    const before = (days: number) => new Date(target.getTime() - days * DAY_MS);

    await cron.run(before(11));
    expect(bells()).toEqual([]);
    await cron.run(before(10));
    await cron.run(before(9));
    expect(bells()).toEqual([[ids.client, 'booking_series.to_confirm']]);
    expect(sendTemplate).toHaveBeenCalledTimes(1);
    await cron.run(before(7));
    await cron.run(before(6));
    expect(bells().slice(1)).toEqual([[ids.client, 'booking_series.confirm_reminder']]);
    await cron.run(before(4));
    const row = (await dates()).find((d) => +d.startsAt === +target);
    expect(row?.status).toBe('released');
    expect(bells()).toContainEqual([ids.client, 'booking_series.date_released']);
    // Still four weeks ahead of the first session: 35, 42 days from now are held.
    await cron.run(new Date(nineIn(21).getTime()));
    const held = (await dates())
      .filter((d) => d.status === 'held')
      .map((d) => +d.startsAt);
    expect(held).toEqual([nineIn(28), nineIn(35), nineIn(42)].map(Number));
  });

  it('tells the client when the batch cooker is no longer free, and holds again after', async () => {
    await saveCard((await series.start(clerk.client, body())).id);
    const at = nineIn(21);
    const block = await prisma.chefTimeBlock.create({
      data: {
        chefProfileId: ids.profile,
        startsAt: at,
        endsAt: new Date(at.getTime() + DAY_MS / 24),
      },
    });
    await cron.run();
    expect((await dates())[1].status).toBe('unavailable');
    expect(bells()).toEqual([[ids.client, 'booking_series.date_unavailable']]);
    await prisma.chefTimeBlock.delete({ where: { id: block.id } });
    await cron.run();
    expect((await dates())[1].status).toBe('held');
  });

  it('ends a series whose first card was never saved, without a word', async () => {
    const first = await series.start(clerk.client, body());
    await prisma.booking.update({
      where: { id: first.id },
      data: { status: 'cancelled' },
    });
    await cron.run();
    const row = await prisma.bookingSeries.findFirstOrThrow({
      where: { clientId: ids.client },
    });
    expect(row).toMatchObject({ endedBy: 'system' });
    expect((await dates()).filter((d) => d.status === 'held')).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('gives the slot back when the new card of a session is never saved', async () => {
    await saveCard((await series.start(clerk.client, body())).id);
    const [, next] = await dates();
    const booking = await series.confirm(clerk.client, next.id, {
      consents,
      newCard: true,
    });
    expect(booking.request?.state).toBe('awaiting_card');
    await prisma.booking.update({
      where: { id: booking.id },
      data: { status: 'cancelled' },
    });
    await cron.run();
    expect((await dates())[1]).toMatchObject({ status: 'held', bookingId: null });
  });

  it('lets the batch cooker offer another date, held until the client confirms it', async () => {
    await saveCard((await series.start(clerk.client, body())).id);
    const [, next] = await dates();
    const booking = await series.confirm(clerk.client, next.id, { consents });
    const other = nineIn(22);
    const closed = await series.proposeDate(clerk.chef, booking.id, other);
    expect(closed.status).toBe('cancelled');
    expect((await dates())[1]).toMatchObject({
      id: next.id,
      status: 'held',
      startsAt: other,
      bookingId: null,
    });
    expect(bells()).toContainEqual([ids.client, 'booking_series.date_proposed']);
    const again = await series.confirm(clerk.client, next.id, { consents });
    expect(new Date(again.startsAt)).toEqual(other);
    // An accepted request is moved the ordinary way.
    await prisma.booking.update({
      where: { id: again.id },
      data: { status: 'confirmed', acceptedAt: new Date() },
    });
    await expect(
      series.proposeDate(clerk.chef, again.id, nineIn(23)),
    ).rejects.toMatchObject({ response: { code: 'NOT_A_REQUEST' } });
  });

  it('moves, skips, pauses, resumes and stops', async () => {
    await saveCard((await series.start(clerk.client, body())).id);
    const [, next, after] = await dates();
    const me = { role: 'client' as const, clerkUserId: clerk.client };

    await series.move(clerk.client, next.id, nineIn(22));
    await expect(
      series.move(clerk.client, next.id, after.startsAt),
    ).rejects.toMatchObject({ response: { code: 'SLOT_UNAVAILABLE' } });
    const { data } = await series.skip(clerk.client, next.id);
    expect(data[0].dates.map((d) => d.state)).toEqual([
      'awaiting_chef',
      'skipped',
      'held',
      'held',
    ]);

    const back = ymd(new Date(parisToday().getTime() + 35 * DAY_MS));
    const paused = await series.pause(me, data[0].id, back);
    expect(paused.pausedUntil).toBe(back);
    expect(paused.dates.map((d) => d.state)).toEqual([
      'awaiting_chef',
      'skipped',
      'held',
    ]);
    const resumed = await series.resume(me, data[0].id);
    expect(resumed.pausedUntil).toBeNull();
    expect(resumed.dates).toHaveLength(4);

    const stopped = await series.stop(me, data[0].id);
    expect(stopped.endedBy).toBe('client');
    expect(stopped.dates.map((d) => d.state)).toEqual(['awaiting_chef', 'skipped']);
    expect(bells()).toContainEqual([ids.chef, 'booking_series.ended']);
    expect((await series.mine(clerk.client)).data).toEqual([]);
    await expect(series.stop(me, data[0].id)).rejects.toMatchObject({
      response: { code: 'SERIES_ENDED' },
    });
    // The slot is free for someone else.
    await series.start(clerk.other, body({ startsAt: nineIn(28) }));
  });

  it('lets the batch cooker stop keeping the slot, and nobody else’s', async () => {
    await saveCard((await series.start(clerk.client, body())).id);
    const { data } = await series.mine(clerk.client);
    await expect(
      series.stop({ role: 'client', clerkUserId: clerk.other }, data[0].id),
    ).rejects.toMatchObject({ response: { code: 'SERIES_NOT_FOUND' } });
    const ended = await series.stop(
      { role: 'chef', clerkUserId: clerk.chef },
      data[0].id,
    );
    expect(ended.client.name).toBe('Julie T.');
    expect(bells()).toContainEqual([ids.client, 'booking_series.ended']);
    expect(sendTemplate).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'series-ended' }),
    );
  });
});
