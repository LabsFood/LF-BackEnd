import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { ServiceOffersService } from './service-offers.service';

const ROW = {
  id: 'offer-1',
  name: 'Session 4 heures',
  description: null,
  durationMinutes: 240,
  priceCents: 18000,
  currency: 'EUR',
  shoppingIncluded: true,
  shoppingFeeCents: 1500,
  isActive: true,
};

describe('ServiceOffersService', () => {
  let prisma: Record<string, Record<string, jest.Mock>>;
  let service: ServiceOffersService;
  let notifications: { notify: jest.Mock };
  let audit: { record: jest.Mock };

  beforeEach(() => {
    prisma = {
      serviceOffer: {
        findMany: jest.fn().mockResolvedValue([ROW]),
        findFirst: jest.fn().mockResolvedValue(ROW),
        create: jest.fn().mockResolvedValue(ROW),
        update: jest.fn().mockResolvedValue(ROW),
        delete: jest.fn(),
      },
      booking: {
        count: jest.fn().mockResolvedValue(0),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      chefProfile: {
        findFirst: jest.fn().mockResolvedValue({ id: 'chef-2', userId: 'u2' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      platformSetting: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    notifications = { notify: jest.fn().mockResolvedValue({}) };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    const users = {
      chefIdentity: jest
        .fn()
        .mockResolvedValue({ userId: 'u1', chefProfileId: 'chef-1' }),
    };
    service = new ServiceOffersService(
      prisma as unknown as PrismaService,
      users as unknown as UsersService,
      notifications as unknown as NotificationsService,
      audit as unknown as AuditService,
    );
  });

  it('lists with `active` in place of `isActive`', async () => {
    const [offer] = await service.list('clerk-1');
    expect(offer).toMatchObject({ id: 'offer-1', active: true });
    expect(offer).not.toHaveProperty('isActive');
  });

  it('lists every batch cooker’s offers for the admin, with the cook, never the custom-quote line', async () => {
    prisma.serviceOffer.findMany.mockResolvedValue([
      {
        ...ROW,
        chefProfile: { id: 'chef-1', displayName: 'Chef Marie D.' },
        _count: { bookings: 3 },
      },
    ]);
    prisma.booking.groupBy.mockResolvedValue([
      { serviceOfferId: 'offer-1', _sum: { amountTtc: 54000 } },
    ]);

    const [offer] = await service.listAll();

    expect(prisma.serviceOffer.findMany.mock.calls[0][0].where).toEqual({
      name: { not: 'Prestation sur-mesure' },
    });
    expect(offer).toEqual({
      id: 'offer-1',
      name: 'Session 4 heures',
      description: null,
      durationMinutes: 240,
      priceCents: 18000,
      currency: 'EUR',
      shoppingIncluded: true,
      shoppingFeeCents: 1500,
      active: true,
      supplements: {
        includedPersons: 3,
        extraPersonCents: 1500,
        includedPortions: null,
        extraPortionCents: 0,
      },
      chef: { id: 'chef-1', displayName: 'Chef Marie D.' },
      bookingsCount: 3,
      vatRateBps: 1000,
      priceHtCents: 16364,
      revenue: { ttcCents: 54000, htCents: 49091, vatCents: 4909 },
    });
    // Cancelled bookings bring no revenue.
    expect(prisma.booking.groupBy.mock.calls[0][0].where).toEqual({
      status: { not: 'cancelled' },
    });
  });

  describe('admin changes (MajorD, 08/12)', () => {
    it('adds an offer for a batch cooker, audits it and tells them', async () => {
      await service.adminCreate('admin-1', 'chef-2', {
        name: 'Session 3 h',
        priceCents: 15000,
        mealsIncluded: 4,
      });

      expect(prisma.serviceOffer.create.mock.calls[0][0].data).toMatchObject({
        chefProfileId: 'chef-2',
        name: 'Session 3 h',
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorType: 'admin',
          actorUserId: 'admin-1',
          action: 'service_offer.admin_created',
        }),
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        'u2',
        'service_offer.admin_changed',
        { type: 'service_offer', id: 'offer-1' },
      );
    });

    it('changes any batch cooker’s offer, never the hidden custom one', async () => {
      prisma.serviceOffer.findFirst
        .mockResolvedValueOnce({ chefProfileId: 'chef-2', chefProfile: { userId: 'u2' } })
        .mockResolvedValueOnce(ROW);

      await service.adminUpdate('admin-1', 'offer-1', { priceCents: 16000 });

      expect(prisma.serviceOffer.findFirst.mock.calls[0][0].where).toEqual({
        id: 'offer-1',
        name: { not: 'Prestation sur-mesure' },
      });
      expect(prisma.serviceOffer.update.mock.calls[0][0].data.priceCents).toBe(16000);
      expect(notifications.notify).toHaveBeenCalledWith(
        'u2',
        'service_offer.admin_changed',
        {
          type: 'service_offer',
          id: 'offer-1',
        },
      );
    });

    it('refuses to delete a booked offer and tells nobody', async () => {
      prisma.serviceOffer.findFirst
        .mockResolvedValueOnce({ chefProfileId: 'chef-2', chefProfile: { userId: 'u2' } })
        .mockResolvedValueOnce(ROW);
      prisma.booking.count.mockResolvedValue(2);

      await expect(service.adminRemove('admin-1', 'offer-1')).rejects.toMatchObject({
        status: 409,
      });
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('404s an unknown batch cooker', async () => {
      prisma.chefProfile.findFirst.mockResolvedValue(null);
      await expect(
        service.adminCreate('admin-1', 'nope', {
          name: 'X',
          priceCents: 1,
          mealsIncluded: 1,
        }),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('lists online batch cookers without an active offer', async () => {
      await service.adminSummary();
      expect(prisma.chefProfile.findMany.mock.calls[0][0].where).toMatchObject({
        isVerified: true,
        isActive: true,
        serviceOffers: { none: { isActive: true } },
      });
    });
  });

  describe('people and portions (decision of 29/11)', () => {
    const OWN = {
      includedPersons: 2,
      extraPersonCents: 1800,
      includedPortions: 4,
      extraPortionCents: 300,
    };

    it('shows what applies: the offer’s own, else the platform’s', async () => {
      prisma.serviceOffer.findMany.mockResolvedValue([{ ...ROW, ...OWN }, ROW]);

      const [own, unset] = await service.list('clerk-1');

      // The stored portion fields stay, but nothing applies them (MajorD, 01/12).
      expect(own).toMatchObject({
        ...OWN,
        supplements: { ...OWN, includedPortions: null, extraPortionCents: 0 },
      });
      expect(unset.supplements).toEqual({
        includedPersons: 3,
        extraPersonCents: 1500,
        includedPortions: null,
        extraPortionCents: 0,
      });
    });

    it('saves what the batch cooker sets', async () => {
      await service.create('clerk-1', {
        name: 'Douceur',
        priceCents: 9000,
        mealsIncluded: 3,
        ...OWN,
      });
      expect(prisma.serviceOffer.create.mock.calls[0][0].data).toMatchObject(OWN);

      await service.update('clerk-1', 'offer-1', { extraPersonCents: 0 });
      expect(prisma.serviceOffer.update.mock.calls[0][0].data).toMatchObject({
        extraPersonCents: 0,
      });
    });

    it('refuses the price of an extra portion without portions included', async () => {
      await expect(
        service.create('clerk-1', {
          name: 'Douceur',
          priceCents: 9000,
          mealsIncluded: 3,
          extraPortionCents: 300,
        }),
      ).rejects.toMatchObject({
        response: { code: 'PORTION_PRICE_WITHOUT_PORTIONS' },
      });
      await expect(
        service.update('clerk-1', 'offer-1', { extraPortionCents: 300 }),
      ).rejects.toMatchObject({
        response: { code: 'PORTION_PRICE_WITHOUT_PORTIONS' },
      });
    });

    it('clears the price with the portions: free portions cost nothing', async () => {
      prisma.serviceOffer.findFirst.mockResolvedValue({ ...ROW, ...OWN });

      await service.update('clerk-1', 'offer-1', { includedPortions: null });

      expect(prisma.serviceOffer.update.mock.calls[0][0].data).toMatchObject({
        includedPortions: null,
        extraPortionCents: null,
      });
    });

    it('prices the persons beyond what the offer includes, never portions', async () => {
      prisma.serviceOffer.findFirst.mockResolvedValue({
        ...ROW,
        ...OWN,
        shoppingIncluded: false,
        shoppingFeeCents: 0,
        mealsIncluded: 3,
      });

      await expect(
        service.price('offer-1', { persons: 3, portions: 7, meals: 3 }),
      ).resolves.toMatchObject({
        priceCents: 18000,
        extraPersonsCents: 1800,
        extraPortionsCents: 0,
        amountTtc: 19800,
        // 1 person = 1 portion of each dish.
        coveredPortions: 3,
      });
    });
  });

  it('creates an offer on the caller’s own page', async () => {
    await service.create('clerk-1', {
      name: ' Session 4 heures ',
      durationMinutes: 240,
      priceCents: 18000,
      shoppingIncluded: true,
      shoppingFeeCents: 1500,
      mealsIncluded: 3,
    });
    expect(prisma.serviceOffer.create.mock.calls[0][0].data).toMatchObject({
      chefProfileId: 'chef-1',
      name: 'Session 4 heures',
      shoppingFeeCents: 1500,
      isActive: true,
    });
  });

  it('blocks the default slot when the chef gives no duration', async () => {
    await service.create('clerk-1', {
      name: 'Douceur',
      priceCents: 9000,
      mealsIncluded: 3,
    });
    expect(prisma.serviceOffer.create.mock.calls[0][0].data).toMatchObject({
      durationMinutes: 240,
      mealsIncluded: 3,
    });
  });

  it('refuses a shopping fee without shopping', async () => {
    await expect(
      service.create('clerk-1', {
        name: 'x',
        durationMinutes: 60,
        priceCents: 100,
        shoppingFeeCents: 500,
        mealsIncluded: 3,
      }),
    ).rejects.toMatchObject({ response: { code: 'SHOPPING_FEE_WITHOUT_SHOPPING' } });
    expect(prisma.serviceOffer.create).not.toHaveBeenCalled();
  });

  it('refuses the reserved custom-quote name', async () => {
    await expect(
      service.create('clerk-1', {
        name: 'Prestation sur-mesure',
        durationMinutes: 60,
        priceCents: 100,
        mealsIncluded: 3,
      }),
    ).rejects.toMatchObject({ response: { code: 'OFFER_NAME_INVALID' } });
  });

  it('resets the fee when shopping is switched off', async () => {
    await service.update('clerk-1', 'offer-1', { shoppingIncluded: false });
    expect(prisma.serviceOffer.update.mock.calls[0][0].data).toMatchObject({
      shoppingIncluded: false,
      shoppingFeeCents: 0,
    });
  });

  it('refuses a fee raise on an offer without shopping', async () => {
    prisma.serviceOffer.findFirst.mockResolvedValue({
      ...ROW,
      shoppingIncluded: false,
      shoppingFeeCents: 0,
    });
    await expect(
      service.update('clerk-1', 'offer-1', { shoppingFeeCents: 200 }),
    ).rejects.toMatchObject({ response: { code: 'SHOPPING_FEE_WITHOUT_SHOPPING' } });
  });

  it('404s on someone else’s offer', async () => {
    prisma.serviceOffer.findFirst.mockResolvedValue(null);
    await expect(
      service.update('clerk-1', 'offer-9', { priceCents: 1 }),
    ).rejects.toMatchObject({
      response: { code: 'OFFER_NOT_FOUND' },
    });
  });

  it('deletes a never-booked offer, refuses a booked one', async () => {
    await service.remove('clerk-1', 'offer-1');
    expect(prisma.serviceOffer.delete).toHaveBeenCalledWith({ where: { id: 'offer-1' } });

    prisma.booking.count.mockResolvedValue(2);
    await expect(service.remove('clerk-1', 'offer-1')).rejects.toMatchObject({
      response: { code: 'OFFER_IN_USE' },
    });
    expect(prisma.serviceOffer.delete).toHaveBeenCalledTimes(1);
  });

  it('prices a booking as POST /me/bookings will, line by line', async () => {
    await expect(
      service.price('offer-1', { persons: 4, extraMeals: 2, shoppingByClient: false }),
    ).resolves.toMatchObject({
      priceCents: 18000,
      extraPersonsCents: 1500,
      extraMealsCents: 1600,
      shoppingFeeCents: 1500,
      amountTtc: 22600,
      amountAfterTax: 11300,
      rules: { includedPersons: 3, extraMealCents: 800 },
    });
    // Only an active offer of a listed batch cooker is priced.
    expect(prisma.serviceOffer.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'offer-1',
      isActive: true,
      chefProfile: { isActive: true, isVerified: true },
    });
  });

  it('404s an offer nobody can book', async () => {
    prisma.serviceOffer.findFirst.mockResolvedValue(null);
    await expect(service.price('offer-9', {})).rejects.toMatchObject({
      response: { code: 'OFFER_NOT_FOUND' },
    });
  });
});
