import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../../prisma/prisma.service';
import { AccountErasureService } from './account-erasure.service';
import { DataExportService } from './data-export.service';

/**
 * What a person can take away, and what is left of them once the law no longer asks us to
 * keep it, on a real PostgreSQL. `PERSONAL_DATA_IT_DB` points at a throwaway database with
 * the migrations applied; without it the suite is skipped.
 */
const DB = process.env.PERSONAL_DATA_IT_DB;
const suite = DB ? describe : describe.skip;

suite('personal data on a real database', () => {
  const tag = randomUUID().slice(0, 8);
  const email = `sophie-${tag}@test.fr`;
  const now = new Date();
  const long = new Date('2010-01-01T09:00:00Z');
  const removed: Record<string, string[]> = {};
  const photosDeleted: string[] = [];
  let removal: { error: { message: string } | null } = { error: null };
  let prisma: PrismaService;
  let erasure: AccountErasureService;
  const ids = { user: '', chef: '', profile: '', booking: '', quote: '', card: '' };

  const supabase = {
    getClient: () => ({
      storage: {
        from: (bucket: string) => ({
          remove: async (paths: string[]) => {
            if (!removal.error) (removed[bucket] ??= []).push(...paths);
            return removal;
          },
        }),
      },
    }),
  };
  const photos = {
    keyOf: (url: string | null) => url?.split('photos.test/')[1] ?? null,
    delete: async (key: string) => void photosDeleted.push(key),
  };

  beforeAll(async () => {
    prisma = new PrismaService(new ConfigService({ supabase: { dbUrl: DB } }));
    await prisma.$connect();
    erasure = new AccountErasureService(
      prisma,
      supabase as never,
      photos as never,
      new ConfigService({}),
    );
    // One person on both sides, to go through every table at once.
    const user = await prisma.user.create({
      data: {
        clerkUserId: `it_${tag}`,
        email,
        fullName: 'Sophie Test',
        phone: '+33600000000',
        avatarUrl: `https://photos.test/users/${tag}.jpg`,
      },
    });
    const chef = await prisma.user.create({
      data: { clerkUserId: `it_chef_${tag}`, email: `chef-${tag}@test.fr` },
    });
    const profile = await prisma.chefProfile.create({
      data: {
        userId: user.id,
        displayName: 'Sophie',
        legalName: 'Sophie Test EI',
        siren: '123456789',
        businessAddress: '1 rue de la Paix, 75002 Paris',
        documents: {
          create: {
            type: 'identity',
            storagePath: `it/${tag}/id.pdf`,
            fileName: 'cni.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 10,
          },
        },
        bankAccount: {
          create: {
            holderName: 'Sophie Test',
            ibanSealed: 'v1:x',
            ibanLast4: '1234',
            ibanCountry: 'FR',
            bic: 'AGRIFRPP',
            documentPath: `it/${tag}/rib.pdf`,
            documentFileName: 'rib.pdf',
            documentMimeType: 'application/pdf',
            documentSizeBytes: 10,
          },
        },
        serviceOffers: { create: { name: 'Offre', durationMinutes: 180, priceCents: 1 } },
      },
      include: { serviceOffers: true },
    });
    const booking = await prisma.booking.create({
      data: {
        reference: `IT-${tag}`,
        clientId: user.id,
        chefProfileId: profile.id,
        serviceOfferId: profile.serviceOffers[0].id,
        startsAt: long,
        endsAt: new Date(long.getTime() + 3_600_000),
        status: 'completed',
        priceCents: 10_000,
        addressLine: '2 rue des Lilas',
        notes: 'Code 1234',
        photos: { create: { url: `https://photos.test/bookings/${tag}.jpg` } },
      },
    });
    const quote = await prisma.quote.create({
      data: {
        reference: `ITQ-${tag}`,
        clientId: user.id,
        title: 'Anniversaire de Léa',
        persons: 4,
        mealsCount: 3,
        cuisine: 'Italienne',
        brief: 'Pour les 8 ans de Léa',
        addressLine: '2 rue des Lilas',
        allergies: ['peanuts'],
      },
    });
    await prisma.contactMessage.create({
      data: {
        source: 'batchcooking',
        name: 'Sophie',
        email: email.toUpperCase(),
        subject: 'Question',
        message: 'Bonjour',
      },
    });
    const card = await prisma.giftCard.create({
      data: {
        codeHash: randomUUID(),
        codeLast4: 'ABCD',
        amountCents: 5_000,
        vatRateBps: 1_000,
        buyerName: 'Sophie Test',
        buyerEmail: email,
        recipientName: 'Paul',
        recipientEmail: `paul-${tag}@test.fr`,
        message: 'Bon anniversaire',
      },
    });
    Object.assign(ids, {
      user: user.id,
      chef: chef.id,
      profile: profile.id,
      booking: booking.id,
      quote: quote.id,
      card: card.id,
    });
  });

  afterAll(async () => {
    await prisma.giftCard.deleteMany({ where: { id: ids.card } });
    await prisma.contactMessage.deleteMany({ where: { name: { contains: tag } } });
    await prisma.quote.deleteMany({ where: { id: ids.quote } });
    await prisma.booking.deleteMany({ where: { id: ids.booking } });
    await prisma.serviceOffer.deleteMany({ where: { chefProfileId: ids.profile } });
    await prisma.chefProfile.deleteMany({ where: { id: ids.profile } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.user, ids.chef] } } });
    await prisma.$disconnect();
  });

  it('gives the person everything they gave, batch cooker side included', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: ids.user } });
    const service = new DataExportService(
      prisma,
      { ensurePersistedFromClerk: async () => user } as never,
      { record: async () => undefined } as never,
    );
    const data = await service.exportMyData(user.clerkUserId);
    expect(data).toMatchObject({
      account: { email },
      bookings: [{ reference: `IT-${tag}` }],
      quotes: [{ brief: 'Pour les 8 ans de Léa' }],
      giftCards: [{ codeLast4: 'ABCD', message: 'Bon anniversaire' }],
      contactMessages: [{ message: 'Bonjour' }],
      batchCooker: {
        siren: '123456789',
        documents: [{ fileName: 'cni.pdf' }],
        bankAccount: { ibanLast4: '1234' },
      },
    });
    expect(JSON.stringify(data)).not.toContain(ids.booking);
    expect(JSON.stringify(data)).not.toContain('v1:x');
  });

  it('keeps everything while a file cannot be deleted, then leaves nothing', async () => {
    await expect(erasure.anonymiseArchived(ids.user, now)).resolves.toBe(false);
    await prisma.user.update({
      where: { id: ids.user },
      data: {
        deletedAt: long,
        retentionUntil: long,
        archivedEmail: email,
        email: `archived-${tag}@deleted.invalid`,
      },
    });

    removal = { error: { message: 'down' } };
    await expect(erasure.anonymiseArchived(ids.user, now)).rejects.toThrow('down');
    expect(
      await prisma.chefDocument.count({ where: { chefProfileId: ids.profile } }),
    ).toBe(1);

    removal = { error: null };
    await expect(erasure.anonymiseArchived(ids.user, now)).resolves.toBe(true);
    expect(removed['labsfood-kyc']).toEqual([`it/${tag}/id.pdf`, `it/${tag}/rib.pdf`]);
    expect(photosDeleted).toEqual([`users/${tag}.jpg`, `bookings/${tag}.jpg`]);

    const [user, profile, booking, quote, card, contacts] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: ids.user } }),
      prisma.chefProfile.findUniqueOrThrow({
        where: { id: ids.profile },
        include: { documents: true, bankAccount: true },
      }),
      prisma.booking.findUniqueOrThrow({
        where: { id: ids.booking },
        include: { photos: true },
      }),
      prisma.quote.findUniqueOrThrow({ where: { id: ids.quote } }),
      prisma.giftCard.findUniqueOrThrow({ where: { id: ids.card } }),
      prisma.contactMessage.count({ where: { email: email.toUpperCase() } }),
    ]);
    const left = JSON.stringify([user, profile, booking, quote, card]);
    for (const trace of ['Sophie', 'Léa', 'Lilas', '123456789', 'Paix', email, '1234:']) {
      expect(left).not.toContain(trace);
    }
    expect(booking).toMatchObject({ priceCents: 10_000, notes: null, photos: [] });
    expect(profile).toMatchObject({ siren: null, documents: [], bankAccount: null });
    expect(contacts).toBe(0);
    await expect(erasure.anonymiseArchived(ids.user, now)).resolves.toBe(false);
  });

  it('forgets in time the people who never had an account', async () => {
    const message = (createdAt: Date, address: string) =>
      prisma.contactMessage.create({
        data: {
          source: 'labsfood',
          name: `Visiteur ${tag}`,
          email: address,
          subject: 'Question',
          message: 'Bonjour',
          createdAt,
        },
      });
    const old = await message(long, `visiteur-${tag}@test.fr`);
    const recent = await message(now, `visiteur-${tag}@test.fr`);
    const client = await message(long, `Chef-${tag}@test.fr`);
    await prisma.giftCard.update({
      where: { id: ids.card },
      data: { expiresAt: long, recipientName: 'Paul', buyerName: 'Marc' },
    });

    await erasure.eraseWithoutAccount(now);

    const kept = await prisma.contactMessage.findMany({
      where: { id: { in: [old.id, recent.id, client.id] } },
      select: { id: true },
    });
    expect(kept.map((m) => m.id).sort()).toEqual([recent.id, client.id].sort());
    expect(
      await prisma.giftCard.findUniqueOrThrow({ where: { id: ids.card } }),
    ).toMatchObject({ recipientName: 'Supprimé', message: null, buyerName: 'Marc' });
  });
});
