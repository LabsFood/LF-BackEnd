import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import { BookingStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BellPushCron } from './bell-push.cron';
import { BookingPushCron } from './booking-push.cron';
import { PushService } from './push.service';

/**
 * The claims of the phone notifications, against a real Postgres. Skipped unless
 * `PUSH_IT_DB` names a migrated database (it writes and deletes its own rows):
 *
 *   PUSH_IT_DB=postgresql://… npx jest push.integration
 */
const DB = process.env.PUSH_IT_DB;
const suite = DB ? describe : describe.skip;

suite('booking notices, on a real database', () => {
  let prisma: PrismaService;
  const send = jest.fn().mockResolvedValue(undefined);
  const push = { enabled: true, send } as unknown as PushService;
  const tag = randomUUID().slice(0, 8);
  const ids = { client: '', chef: '', profile: '', offer: '' };
  // Far in the future, so the rows of another test are never claimed for it.
  const NOON = new Date('2040-01-10T11:00:00Z');
  const EVENING = new Date('2040-01-10T17:30:00Z');

  const book = (startsAt: string, status: BookingStatus) =>
    prisma.booking.create({
      data: {
        reference: `PU-${randomUUID().slice(0, 12)}`,
        clientId: ids.client,
        chefProfileId: ids.profile,
        serviceOfferId: ids.offer,
        startsAt: new Date(startsAt),
        endsAt: new Date(new Date(startsAt).getTime() + 3 * 3_600_000),
        status,
        priceCents: 16_500,
      },
    });
  /** Two replicas firing the same minute. */
  const run = async (now: Date) => {
    send.mockClear();
    const replica = () => new BookingPushCron(prisma, push).run(now);
    await Promise.all([replica(), replica()]);
    return send.mock.calls
      .filter(([userId]) => userId === ids.client || userId === ids.chef)
      .map(([userId, , notice]) => [userId, notice.title]);
  };

  beforeAll(async () => {
    prisma = new PrismaService(new ConfigService({ supabase: { dbUrl: DB } }));
    await prisma.$connect();
    const user = (role: 'client' | 'chef') =>
      prisma.user.create({
        data: {
          clerkUserId: `pu_${role}_${tag}`,
          email: `pu-${role}-${tag}@test.fr`,
          role,
        },
      });
    ids.client = (await user('client')).id;
    ids.chef = (await user('chef')).id;
    ids.profile = (
      await prisma.chefProfile.create({
        data: { userId: ids.chef, displayName: 'Amina Test' },
      })
    ).id;
    ids.offer = (
      await prisma.serviceOffer.create({
        data: {
          chefProfileId: ids.profile,
          name: 'Semaine',
          durationMinutes: 180,
          priceCents: 16_500,
          mealsIncluded: 2,
        },
      })
    ).id;
  });

  afterEach(() => prisma.booking.deleteMany({ where: { clientId: ids.client } }));

  afterAll(async () => {
    await prisma.notification.deleteMany({
      where: { userId: { in: [ids.client, ids.chef] } },
    });
    await prisma.serviceOffer.deleteMany({ where: { id: ids.offer } });
    await prisma.chefProfile.deleteMany({ where: { id: ids.profile } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.client, ids.chef] } } });
    await prisma.$disconnect();
  });

  it('announces a confirmed session once to each of the two', async () => {
    await book('2040-02-01T09:00:00Z', BookingStatus.confirmed);
    await book('2040-02-02T09:00:00Z', BookingStatus.pending);
    expect((await run(NOON)).sort()).toEqual(
      [
        [ids.client, 'Session confirmée'],
        [ids.chef, 'Prestation confirmée'],
      ].sort(),
    );
    expect(await run(NOON)).toEqual([]);
  });

  it('reminds the evening before, once, and again when the session has moved', async () => {
    const tomorrow = await book('2040-01-11T09:00:00Z', BookingStatus.confirmed);
    await book('2040-01-12T09:00:00Z', BookingStatus.confirmed);
    await book('2040-01-11T15:00:00Z', BookingStatus.cancelled);
    await run(NOON);

    expect((await run(EVENING)).sort()).toEqual(
      [
        [ids.client, 'Votre session est demain'],
        [ids.chef, 'Votre prestation est demain'],
      ].sort(),
    );
    expect(await run(new Date(EVENING.getTime() + 3_600_000))).toEqual([]);

    await prisma.booking.update({
      where: { id: tomorrow.id },
      data: {
        startsAt: new Date('2040-01-15T09:00:00Z'),
        endsAt: new Date('2040-01-15T12:00:00Z'),
      },
    });
    expect(await run(new Date('2040-01-14T17:30:00Z'))).toHaveLength(2);
  });

  it('sends what reaches the bell once, to the right space, and the team once', async () => {
    const booking = await book('2040-02-01T09:00:00Z', BookingStatus.cancelled);
    const bell = (userId: string, type: string, data = {}) =>
      prisma.notification.create({
        data: { userId, type, subjectType: 'booking', subjectId: booking.id, ...data },
      });
    await bell(ids.client, 'booking.cancelled');
    await bell(ids.chef, 'booking.cancelled');
    await bell(ids.chef, 'shopping_list.marks_updated');
    await bell(ids.client, 'booking.proposed', { readAt: new Date() });
    await bell(ids.client, 'booking.proposed', {
      createdAt: new Date(Date.now() - 2 * 3_600_000),
    });

    send.mockClear();
    const tellTeam = jest.fn();
    const replica = () =>
      new BellPushCron(prisma, { enabled: true, send, tellTeam } as never).run();
    await Promise.all([replica(), replica()]);
    await replica();
    expect(
      send.mock.calls
        .filter(([userId]) => userId === ids.client || userId === ids.chef)
        .map(([userId, topic, notice]) => [userId, topic, notice.url])
        .sort(),
    ).toEqual(
      [
        [ids.client, 'bookings', `/espace-client/commandes/${booking.id}`],
        [ids.chef, 'bookings', `/espace-chef/prestations?prestation=${booking.id}`],
      ].sort(),
    );
    const told = tellTeam.mock.calls.filter(([, n]) => n.url.endsWith(booking.id));
    expect(told).toHaveLength(1);
  });

  it('keeps two topics turned off at the same moment, and turns one back on', async () => {
    const service = new PushService(
      prisma,
      { findByClerkId: () => Promise.resolve({ id: ids.client }) } as never,
      new ConfigService({}),
    );
    const muted = async () => (await service.settings('c')).mutedTopics.sort();
    await Promise.all([
      service.setTopic('c', 'money', false),
      service.setTopic('c', 'groceries', false),
      service.setTopic('c', 'money', false),
    ]);
    expect(await muted()).toEqual(['groceries', 'money']);
    await service.setTopic('c', 'money', true);
    expect(await muted()).toEqual(['groceries']);
  });
});
