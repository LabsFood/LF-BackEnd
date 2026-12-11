import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ChefApplicationStatus,
  ClientProfileStatus,
  Prisma,
  UserRole,
} from '../../generated/prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { ClerkService } from '../../integrations/clerk.service';
import { GeoService } from '../../integrations/geo.service';
import { CommunesCatalogService } from '../../integrations/communes-catalog.service';
import { PrismaService } from '../../prisma/prisma.service';
import { UsersService } from './users.service';

describe('UsersService', () => {
  let prisma: {
    user: {
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      deleteMany: jest.Mock;
      findMany: jest.Mock;
      count: jest.Mock;
    };
    clientProfile: {
      findUnique: jest.Mock;
      findFirst: jest.Mock;
      upsert: jest.Mock;
      update: jest.Mock;
      findMany: jest.Mock;
      count: jest.Mock;
      deleteMany: jest.Mock;
      updateMany: jest.Mock;
    };
    booking: { findFirst: jest.Mock };
    conversation: { deleteMany: jest.Mock };
    conversationParticipant: { deleteMany: jest.Mock };
    review: { deleteMany: jest.Mock };
    urssafClientDossier: { deleteMany: jest.Mock };
    notification: { deleteMany: jest.Mock };
    chefProfile: {
      findUnique: jest.Mock;
      upsert: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
    };
    sapProfile: { findUnique: jest.Mock; upsert: jest.Mock; update: jest.Mock };
    platformSetting: { findUnique: jest.Mock };
    $transaction: jest.Mock;
  };
  let audit: { record: jest.Mock };
  let clerk: {
    configured: boolean;
    getClient: jest.Mock;
  };
  let config: { get: jest.Mock };
  let geo: GeoService & { communesByPostcode: jest.Mock; communesByRegion: jest.Mock };
  let service: UsersService;

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        deleteMany: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
      },
      clientProfile: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        upsert: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        deleteMany: jest.fn(),
        updateMany: jest.fn(),
      },
      booking: { findFirst: jest.fn().mockResolvedValue(null) },
      conversation: { deleteMany: jest.fn() },
      conversationParticipant: { deleteMany: jest.fn() },
      review: { deleteMany: jest.fn() },
      urssafClientDossier: { deleteMany: jest.fn() },
      notification: { deleteMany: jest.fn() },
      chefProfile: {
        findUnique: jest.fn(),
        upsert: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      sapProfile: { findUnique: jest.fn(), upsert: jest.fn(), update: jest.fn() },
      platformSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((operations: unknown[]) => Promise.all(operations)),
    };
    clerk = {
      configured: false,
      getClient: jest.fn(),
    };
    config = { get: jest.fn((_key: string, fallback?: unknown) => fallback) };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    // The real address check, over a stubbed geo.api.gouv.fr.
    geo = Object.assign(new GeoService(CommunesCatalogService.withRows([])), {
      communesByPostcode: jest.fn(
        async (code: string) =>
          ({
            '75002': [{ nom: 'Paris', code: '75056', codeDepartement: '75' }],
            '93100': [{ nom: 'Montreuil', code: '93048', codeDepartement: '93' }],
          })[code] ?? [],
      ),
      communesByRegion: jest.fn(async (code: string) =>
        code === '84' ? [{ nom: 'Lyon', code: '69123', codeDepartement: '69' }] : [],
      ),
    });
    service = new UsersService(
      prisma as unknown as PrismaService,
      clerk as unknown as ClerkService,
      config as unknown as ConfigService,
      audit as unknown as AuditService,
      geo,
    );
  });

  describe('currentUser', () => {
    it('reads the Clerk account once, for the profile and hasPassword', async () => {
      clerk.configured = true;
      const getUser = jest.fn().mockResolvedValue({
        id: 'user_admin',
        firstName: 'Ada',
        lastName: 'Lovelace',
        emailAddresses: [{ id: 'em_1', emailAddress: 'ada@example.com' }],
        primaryEmailAddressId: 'em_1',
        passwordEnabled: false,
      });
      clerk.getClient.mockReturnValue({ users: { getUser } });
      prisma.user.findUnique.mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_admin',
        email: 'ada@example.com',
        fullName: 'Ada Lovelace',
        role: UserRole.admin,
      });

      const me = await service.currentUser('user_admin');

      expect(getUser).toHaveBeenCalledTimes(1);
      expect(me).toMatchObject({
        role: UserRole.admin,
        hasPassword: false,
        chefProfile: null,
      });
    });

    it('says hasPassword true when Clerk cannot be read', async () => {
      clerk.configured = true;
      clerk.getClient.mockReturnValue({
        users: { getUser: jest.fn().mockRejectedValue(new Error('down')) },
      });
      prisma.user.findUnique.mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_admin',
        email: 'ada@example.com',
        role: UserRole.admin,
      });

      await expect(service.currentUser('user_admin')).resolves.toMatchObject({
        hasPassword: true,
      });
    });
  });

  describe('ensurePersistedFromClerk', () => {
    it('returns the stored row without reading Clerk', async () => {
      clerk.configured = true;
      const getUser = jest.fn();
      clerk.getClient.mockReturnValue({ users: { getUser } });
      const stored = { id: 'uuid-1', clerkUserId: 'user_known', role: UserRole.chef };
      prisma.user.findUnique.mockResolvedValue(stored);

      await expect(service.ensurePersistedFromClerk('user_known')).resolves.toBe(stored);

      expect(getUser).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('fetches Clerk profile via BAPI and upserts when Clerk is configured', async () => {
      clerk.configured = true;
      clerk.getClient.mockReturnValue({
        users: {
          getUser: jest.fn().mockResolvedValue({
            id: 'user_bapi',
            firstName: 'Ada',
            lastName: 'Lovelace',
            emailAddresses: [{ id: 'em_1', emailAddress: 'ada@example.com' }],
            primaryEmailAddressId: 'em_1',
            phoneNumbers: [{ id: 'ph_1', phoneNumber: '+33601020304' }],
            primaryPhoneNumberId: 'ph_1',
          }),
        },
      });
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_bapi',
        email: 'ada@example.com',
        fullName: 'Ada Lovelace',
        phone: '+33601020304',
        role: UserRole.client,
      });

      const user = await service.ensurePersistedFromClerk('user_bapi', {
        email: 'jwt-fallback@example.com',
      });

      expect(clerk.getClient().users.getUser).toHaveBeenCalledWith('user_bapi');
      expect(prisma.user.create).toHaveBeenCalledWith({
        data: {
          clerkUserId: 'user_bapi',
          email: 'ada@example.com',
          fullName: 'Ada Lovelace',
          phone: '+33601020304',
          role: UserRole.client,
        },
      });
      expect(user.clerkUserId).toBe('user_bapi');
    });

    it('falls back to JWT hints when BAPI lookup fails', async () => {
      clerk.configured = true;
      clerk.getClient.mockReturnValue({
        users: {
          getUser: jest.fn().mockRejectedValue(new Error('not found')),
        },
      });
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_jwt',
        email: 'jwt@example.com',
        role: UserRole.client,
      });

      await service.ensurePersistedFromClerk('user_jwt', { email: 'jwt@example.com' });

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: {
          clerkUserId: 'user_jwt',
          email: 'jwt@example.com',
          fullName: null,
          phone: null,
          role: UserRole.client,
        },
      });
    });

    it('uses JWT hints only in stub mode', async () => {
      clerk.configured = false;
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ id: 'uuid-1' });

      await service.ensurePersistedFromClerk('user_stub', { email: 'stub@example.com' });

      expect(clerk.getClient).not.toHaveBeenCalled();
      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          clerkUserId: 'user_stub',
          email: 'stub@example.com',
        }),
      });
    });
  });

  describe('upsertFromClerk', () => {
    it('creates a client user when no row exists', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_new',
        email: 'a@example.com',
        role: UserRole.client,
      });

      const user = await service.upsertFromClerk({
        clerkUserId: 'user_new',
        email: 'a@example.com',
        fullName: 'Ada Lovelace',
      });

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: {
          clerkUserId: 'user_new',
          email: 'a@example.com',
          fullName: 'Ada Lovelace',
          phone: null,
          role: UserRole.client,
        },
      });
      expect(user.clerkUserId).toBe('user_new');
    });

    it('creates with an explicit role when provided', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({
        id: 'uuid-1',
        role: UserRole.chef,
      });

      await service.upsertFromClerk({
        clerkUserId: 'user_chef',
        email: 'chef@example.com',
        role: UserRole.chef,
      });

      expect(prisma.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ role: UserRole.chef }),
      });
    });

    it('updates email, full name, and phone when they change', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_1',
        email: 'old@example.com',
        fullName: 'Old Name',
        phone: null,
        role: UserRole.client,
      });
      prisma.user.update.mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_1',
        email: 'new@example.com',
        fullName: 'New Name',
        phone: '+33601020304',
      });

      await service.upsertFromClerk({
        clerkUserId: 'user_1',
        email: 'new@example.com',
        fullName: 'New Name',
        phone: '+33601020304',
      });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'uuid-1' },
        data: {
          email: 'new@example.com',
          fullName: 'New Name',
          phone: '+33601020304',
        },
      });
    });

    // The number is typed in the app (PATCH /me/profile) and never pushed to Clerk:
    // Clerk only seeds an empty one, or every request would undo the save.
    it.each([
      ['has no phone', null],
      ['has another phone', '+33699999999'],
    ])('keeps the phone typed in the app when Clerk %s', async (_label, clerkPhone) => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_1',
        email: 'a@example.com',
        fullName: 'Ada Lovelace',
        phone: '+33612345678',
        role: UserRole.client,
      });

      await service.upsertFromClerk({
        clerkUserId: 'user_1',
        email: 'a@example.com',
        fullName: 'Ada Lovelace',
        phone: clerkPhone,
      });

      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('does not change role on update when role is omitted', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_1',
        email: 'a@example.com',
        fullName: null,
        role: UserRole.admin,
      });

      const result = await service.upsertFromClerk({
        clerkUserId: 'user_1',
        email: 'a@example.com',
      });

      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(result.role).toBe(UserRole.admin);
    });

    it('leaves a deleted account as it is, even when Clerk sends its details late', async () => {
      const deleted = {
        id: 'uuid-1',
        clerkUserId: 'user_1',
        email: 'deleted-uuid-1@deleted.invalid',
        fullName: null,
        phone: null,
        role: UserRole.client,
        deletedAt: new Date('2026-09-24T10:00:00Z'),
      };
      prisma.user.findUnique.mockResolvedValue(deleted);

      const result = await service.upsertFromClerk({
        clerkUserId: 'user_1',
        email: 'ada@example.com',
        fullName: 'Ada Lovelace',
        phone: '+33601020304',
      });

      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(result).toBe(deleted);
    });
  });

  describe('createWithRole', () => {
    it('delegates to upsertFromClerk with explicit role', async () => {
      const upsertSpy = jest.spyOn(service, 'upsertFromClerk').mockResolvedValue({
        id: 'uuid-1',
        role: UserRole.admin,
      } as never);

      await service.createWithRole({
        clerkUserId: 'user_admin',
        email: 'admin@example.com',
        fullName: 'Admin User',
        role: UserRole.admin,
      });

      expect(upsertSpy).toHaveBeenCalledWith({
        clerkUserId: 'user_admin',
        email: 'admin@example.com',
        fullName: 'Admin User',
        role: UserRole.admin,
      });
    });
  });

  describe('updateRole', () => {
    it('syncs Clerk profile before updating role', async () => {
      // The role change re-reads Clerk on purpose, unlike ensurePersistedFromClerk.
      const ensureSpy = jest
        .spyOn(
          service as unknown as {
            refreshFromClerk: UsersService['ensurePersistedFromClerk'];
          },
          'refreshFromClerk',
        )
        .mockResolvedValue({
          id: 'uuid-1',
          clerkUserId: 'user_1',
          role: UserRole.client,
        } as never);
      prisma.user.findUnique.mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_1',
        role: UserRole.client,
      });
      prisma.user.update.mockResolvedValue({
        id: 'uuid-1',
        role: UserRole.admin,
      });

      const user = await service.updateRole('uuid-1', UserRole.admin);

      expect(ensureSpy).toHaveBeenCalledWith('user_1');
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'uuid-1' },
        data: { role: UserRole.admin },
      });
      expect(user.role).toBe(UserRole.admin);
    });

    it('throws when user is missing', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.updateRole('missing', UserRole.chef)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('merges Clerk publicMetadata.role when Clerk is configured', async () => {
      jest
        .spyOn(
          service as unknown as {
            refreshFromClerk: UsersService['ensurePersistedFromClerk'];
          },
          'refreshFromClerk',
        )
        .mockResolvedValue({
          id: 'uuid-1',
          clerkUserId: 'user_1',
          role: UserRole.client,
        } as never);
      clerk.configured = true;
      const updateUser = jest.fn().mockResolvedValue({});
      clerk.getClient.mockReturnValue({
        users: {
          getUser: jest.fn().mockResolvedValue({
            publicMetadata: { locale: 'fr' },
          }),
          updateUser,
        },
      });
      prisma.user.findUnique.mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_1',
        role: UserRole.client,
      });
      prisma.user.update.mockResolvedValue({
        id: 'uuid-1',
        role: UserRole.chef,
      });

      await service.updateRole('uuid-1', UserRole.chef);

      expect(updateUser).toHaveBeenCalledWith('user_1', {
        publicMetadata: { locale: 'fr', role: UserRole.chef },
      });
    });
  });

  describe('provisionAdminUser', () => {
    it('returns 503 when Clerk is not configured', async () => {
      clerk.configured = false;
      await expect(
        service.provisionAdminUser({ email: 'new@example.com' }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('creates Clerk user and persists Postgres row', async () => {
      clerk.configured = true;
      clerk.getClient.mockReturnValue({
        users: {
          createUser: jest.fn().mockResolvedValue({ id: 'user_clerk_new' }),
        },
      });
      const createWithRoleSpy = jest.spyOn(service, 'createWithRole').mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_clerk_new',
        email: 'new@example.com',
        role: UserRole.client,
      } as never);

      const user = await service.provisionAdminUser({
        email: 'new@example.com',
        firstName: 'New',
        lastName: 'User',
        password: 'password123',
        role: UserRole.client,
      });

      expect(clerk.getClient().users.createUser).toHaveBeenCalledWith({
        emailAddress: ['new@example.com'],
        password: 'password123',
        firstName: 'New',
        lastName: 'User',
        skipPasswordRequirement: false,
        // Made by an admin: the person ticked nothing, Clerk's legal check is skipped.
        skipLegalChecks: true,
      });
      expect(createWithRoleSpy).toHaveBeenCalledWith({
        clerkUserId: 'user_clerk_new',
        email: 'new@example.com',
        fullName: 'New User',
        role: UserRole.client,
      });
      expect(user.clerkUserId).toBe('user_clerk_new');
    });
  });

  describe('registerClient', () => {
    const configureClerk = (createUser: jest.Mock, createSignInToken: jest.Mock) => {
      clerk.configured = true;
      clerk.getClient.mockReturnValue({
        users: { createUser },
        signInTokens: { createSignInToken },
      });
    };

    it('returns 503 when Clerk is not configured', async () => {
      clerk.configured = false;
      await expect(
        service.registerClient({
          email: 'new@example.com',
          password: 'Str0ng!UniquePass',
          legalAcceptedAt: new Date(),
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('rejects an email already present in Postgres before creating in Clerk', async () => {
      const createUser = jest.fn();
      configureClerk(createUser, jest.fn());
      prisma.user.findUnique.mockResolvedValue({ id: 'uuid-existing' });

      await expect(
        service.registerClient({
          email: 'taken@example.com',
          password: 'Str0ng!UniquePass',
          legalAcceptedAt: new Date(),
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      // The point of the pre-check: no orphaned Clerk account is left behind.
      expect(createUser).not.toHaveBeenCalled();
    });

    it('always persists role client and returns a sign-in ticket', async () => {
      const createUser = jest.fn().mockResolvedValue({ id: 'user_clerk_new' });
      const createSignInToken = jest.fn().mockResolvedValue({ token: 'sit_abc123' });
      configureClerk(createUser, createSignInToken);
      prisma.user.findUnique.mockResolvedValue(null);
      const createWithRoleSpy = jest.spyOn(service, 'createWithRole').mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_clerk_new',
        email: 'new@example.com',
        role: UserRole.client,
      } as never);

      const acceptedAt = new Date('2026-11-11T10:00:00.000Z');
      const result = await service.registerClient({
        email: 'new@example.com',
        password: 'Str0ng!UniquePass',
        legalAcceptedAt: acceptedAt,
      });

      expect(createUser).toHaveBeenCalledWith(
        expect.objectContaining({ legalAcceptedAt: acceptedAt }),
      );
      expect(createUser.mock.calls[0][0]).not.toHaveProperty('skipLegalChecks');

      expect(createWithRoleSpy).toHaveBeenCalledWith(
        expect.objectContaining({ role: UserRole.client }),
      );
      expect(createSignInToken).toHaveBeenCalledWith({
        userId: 'user_clerk_new',
        expiresInSeconds: 3600,
      });
      expect(result).toEqual({
        user: expect.objectContaining({ role: UserRole.client }),
        signInToken: 'sit_abc123',
        expiresInSeconds: 3600,
      });
    });

    it('ignores any role reaching the service and still persists client', async () => {
      const createUser = jest.fn().mockResolvedValue({ id: 'user_clerk_new' });
      configureClerk(createUser, jest.fn().mockResolvedValue({ token: 'sit_abc123' }));
      prisma.user.findUnique.mockResolvedValue(null);
      const createWithRoleSpy = jest.spyOn(service, 'createWithRole').mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_clerk_new',
        role: UserRole.client,
      } as never);

      await service.registerClient({
        email: 'new@example.com',
        password: 'Str0ng!UniquePass',
        legalAcceptedAt: new Date(),
        role: UserRole.admin,
      } as never);

      expect(createWithRoleSpy).toHaveBeenCalledWith(
        expect.objectContaining({ role: UserRole.client }),
      );
    });
  });

  describe('updateProfileByClerkUserId', () => {
    const currentUser = {
      id: 'uuid-1',
      clerkUserId: 'user_1',
      email: 'a@example.com',
      fullName: null,
      phone: null,
      role: UserRole.client,
    };

    it('splits user-level fields out of the client_profiles payload', async () => {
      jest
        .spyOn(service, 'ensurePersistedFromClerk')
        .mockResolvedValue(currentUser as never);
      prisma.chefProfile.findUnique.mockResolvedValue(null);
      prisma.user.update.mockResolvedValue(currentUser);
      prisma.clientProfile.upsert.mockResolvedValue({ id: 'profile-1' });

      await service.updateProfileByClerkUserId('user_1', {
        firstName: 'Marie',
        lastName: 'Dupont',
        phone: '+33612345678',
        addressStreet: '12 rue de la Paix',
        addressCity: 'Paris',
        addressPostalCode: '75002',
        householdAdults: 2,
      });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'uuid-1' },
        data: { fullName: 'Marie Dupont', phone: '+33612345678' },
      });

      // firstName/lastName/phone must never reach client_profiles — no such columns.
      const upsertArg = prisma.clientProfile.upsert.mock.calls[0][0];
      expect(upsertArg.update).not.toHaveProperty('firstName');
      expect(upsertArg.update).not.toHaveProperty('lastName');
      expect(upsertArg.update).not.toHaveProperty('phone');
      expect(upsertArg.update).toMatchObject({
        addressStreet: '12 rue de la Paix',
        addressCity: 'Paris',
        addressPostalCode: '75002',
        householdAdults: 2,
      });
    });

    it('stamps the French tax residence declaration once, and withdraws it', async () => {
      jest
        .spyOn(service, 'ensurePersistedFromClerk')
        .mockResolvedValue(currentUser as never);
      prisma.chefProfile.findUnique.mockResolvedValue(null);
      prisma.clientProfile.upsert.mockResolvedValue({ id: 'profile-1' });
      const first = new Date('2026-12-01T10:00:00Z');

      prisma.clientProfile.findUnique.mockResolvedValue(null);
      await service.updateProfileByClerkUserId('user_1', { frenchTaxResident: true });
      const stamped = prisma.clientProfile.upsert.mock.calls.at(-1)[0];
      expect(stamped.update.frenchTaxResidentAt).toBeInstanceOf(Date);
      expect(stamped.update).not.toHaveProperty('frenchTaxResident');

      prisma.clientProfile.findUnique.mockResolvedValue({ frenchTaxResidentAt: first });
      await service.updateProfileByClerkUserId('user_1', { frenchTaxResident: true });
      expect(prisma.clientProfile.upsert.mock.calls.at(-1)[0].update).toMatchObject({
        frenchTaxResidentAt: first,
      });

      await service.updateProfileByClerkUserId('user_1', { frenchTaxResident: false });
      expect(prisma.clientProfile.upsert.mock.calls.at(-1)[0].update).toMatchObject({
        frenchTaxResidentAt: null,
      });
    });

    it('never writes users.role when saving a client profile', async () => {
      jest
        .spyOn(service, 'ensurePersistedFromClerk')
        .mockResolvedValue(currentUser as never);
      prisma.chefProfile.findUnique.mockResolvedValue(null);
      prisma.user.update.mockResolvedValue(currentUser);
      prisma.clientProfile.upsert.mockResolvedValue({ id: 'profile-1' });

      await service.updateProfileByClerkUserId('user_1', {
        firstName: 'Marie',
        dislikes: ['coriandre'],
      });

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'uuid-1' },
        data: { fullName: 'Marie' },
      });
      expect(prisma.user.update.mock.calls[0][0].data).not.toHaveProperty('role');
    });

    it('does not demote an admin who saves a client profile', async () => {
      jest
        .spyOn(service, 'ensurePersistedFromClerk')
        .mockResolvedValue({ ...currentUser, role: UserRole.admin } as never);
      prisma.chefProfile.findUnique.mockResolvedValue(null);
      prisma.user.update.mockResolvedValue(currentUser);
      prisma.clientProfile.upsert.mockResolvedValue({ id: 'profile-1' });

      await service.updateProfileByClerkUserId('user_1', { firstName: 'Marie' });

      // Demoting here would strip the admin of back-office access, potentially
      // locking out the only admin on the instance.
      expect(prisma.user.update.mock.calls[0][0].data).not.toHaveProperty('role');
    });

    it('touches users at all only when identity fields change', async () => {
      jest
        .spyOn(service, 'ensurePersistedFromClerk')
        .mockResolvedValue(currentUser as never);
      prisma.chefProfile.findUnique.mockResolvedValue(null);
      prisma.clientProfile.upsert.mockResolvedValue({ id: 'profile-1' });

      await service.updateProfileByClerkUserId('user_1', { dislikes: ['coriandre'] });

      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    describe('the service address against the official commune base', () => {
      beforeEach(() => {
        jest
          .spyOn(service, 'ensurePersistedFromClerk')
          .mockResolvedValue(currentUser as never);
        prisma.chefProfile.findUnique.mockResolvedValue(null);
        prisma.clientProfile.upsert.mockResolvedValue({ id: 'profile-1' });
      });

      it('refuses a town the postcode does not serve, writing nothing', async () => {
        await expect(
          service.updateProfileByClerkUserId('user_1', {
            firstName: 'Marie',
            addressPostalCode: '93100',
            addressCity: 'Marseille',
          }),
        ).rejects.toMatchObject({
          status: 422,
          response: { code: 'ADDRESS_CITY_MISMATCH', communes: ['Montreuil'] },
        });
        expect(prisma.user.update).not.toHaveBeenCalled();
        expect(prisma.clientProfile.upsert).not.toHaveBeenCalled();
      });

      it('checks a changed town against the postcode on file', async () => {
        prisma.clientProfile.findUnique.mockResolvedValue({
          addressPostalCode: '93100',
          addressCity: 'Montreuil',
        });
        await expect(
          service.updateProfileByClerkUserId('user_1', { addressCity: 'Marseille' }),
        ).rejects.toMatchObject({ response: { code: 'ADDRESS_CITY_MISMATCH' } });
      });

      it('looks nothing up when the address is not sent', async () => {
        await service.updateProfileByClerkUserId('user_1', { dislikes: ['cilantro'] });
        expect(geo.communesByPostcode).not.toHaveBeenCalled();
      });
    });

    it('rejects a client profile when a chef profile already exists', async () => {
      jest
        .spyOn(service, 'ensurePersistedFromClerk')
        .mockResolvedValue(currentUser as never);
      prisma.chefProfile.findUnique.mockResolvedValue({ id: 'chef-1' });

      await expect(
        service.updateProfileByClerkUserId('user_1', { firstName: 'Marie' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.clientProfile.upsert).not.toHaveBeenCalled();
    });
  });

  describe('updateOwnChefProfile', () => {
    const chefUser = {
      id: 'user-1',
      clerkUserId: 'user_1',
      email: 'marie@exemple.fr',
      fullName: 'Marie Dupont',
      phone: null,
      role: UserRole.chef,
    };

    it('updates the public fields of the caller’s own profile', async () => {
      prisma.user.findUnique.mockResolvedValue(chefUser);
      prisma.chefProfile.findUnique.mockResolvedValue({ id: 'chef-1', isVerified: true });
      prisma.chefProfile.update.mockResolvedValue({ id: 'chef-1', bio: 'Nouvelle bio' });

      await service.updateOwnChefProfile('user_1', {
        bio: 'Nouvelle bio',
        serviceRadiusKm: 25,
      });

      expect(prisma.chefProfile.update).toHaveBeenCalledWith({
        where: { id: 'chef-1' },
        data: { bio: 'Nouvelle bio', serviceRadiusKm: 25 },
      });
    });

    it('never changes the role', async () => {
      prisma.user.findUnique.mockResolvedValue(chefUser);
      prisma.chefProfile.findUnique.mockResolvedValue({ id: 'chef-1', isVerified: true });

      await service.updateOwnChefProfile('user_1', {
        firstName: 'Marie',
        lastName: 'Martin',
      });

      // The name changed, so `users` WAS written — which is what makes the absence
      // of `role` below meaningful rather than vacuous.
      expect(prisma.user.update).toHaveBeenCalledTimes(1);
      expect(prisma.user.update.mock.calls[0][0].data).toEqual({
        fullName: 'Marie Martin',
      });
    });

    it('refuses a client with no chef profile — this route no longer promotes anyone', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...chefUser, role: UserRole.client });
      prisma.chefProfile.findUnique.mockResolvedValue(null);

      await expect(
        service.updateOwnChefProfile('user_1', { displayName: 'Chef Marie' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('never creates a chef profile', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...chefUser, role: UserRole.client });
      prisma.chefProfile.findUnique.mockResolvedValue(null);

      await expect(
        service.updateOwnChefProfile('user_1', { displayName: 'Chef Marie' }),
      ).rejects.toThrow();
      expect(prisma.chefProfile.upsert).not.toHaveBeenCalled();
      expect(prisma.chefProfile.update).not.toHaveBeenCalled();
    });

    it('does not create a users row for an unknown caller', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.updateOwnChefProfile('user_unknown', { bio: 'x' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('refuses a candidate awaiting approval — browse-only, nothing written', async () => {
      prisma.user.findUnique.mockResolvedValue(chefUser);
      prisma.chefProfile.findUnique.mockResolvedValue({
        id: 'chef-1',
        isVerified: false,
      });

      await expect(
        service.updateOwnChefProfile('user_1', { firstName: 'Marie', bio: 'x' }),
      ).rejects.toMatchObject({ status: 403, response: { code: 'CHEF_NOT_VERIFIED' } });
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.chefProfile.update).not.toHaveBeenCalled();
    });
  });

  describe('setChefVerification', () => {
    const profile = (over: Record<string, unknown> = {}) => ({
      id: 'chef-1',
      isVerified: false,
      isActive: false,
      application: null,
      ...over,
    });

    it('updates the vetting flags of a profile that predates candidatures', async () => {
      prisma.chefProfile.findUnique.mockResolvedValue(profile());
      prisma.chefProfile.update.mockResolvedValue({ id: 'chef-1', isActive: true });

      await service.setChefVerification('chef-1', { isVerified: true, isActive: true });

      expect(prisma.chefProfile.update).toHaveBeenCalledWith({
        where: { id: 'chef-1' },
        data: { isVerified: true, isActive: true },
        include: { user: true },
      });
    });

    it.each([ChefApplicationStatus.submitted, ChefApplicationStatus.rejected])(
      'refuses to verify a candidate whose candidature is %s — approval is the only way',
      async (status) => {
        prisma.chefProfile.findUnique.mockResolvedValue(
          profile({ application: { status } }),
        );
        await expect(
          service.setChefVerification('chef-1', { isVerified: true }),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'APPLICATION_NOT_APPROVED' },
        });
        expect(prisma.chefProfile.update).not.toHaveBeenCalled();
      },
    );

    it('re-verifies an approved chef whose verification an admin had revoked', async () => {
      prisma.chefProfile.findUnique.mockResolvedValue(
        profile({ application: { status: ChefApplicationStatus.approved } }),
      );
      await service.setChefVerification('chef-1', { isVerified: true });
      expect(prisma.chefProfile.update).toHaveBeenCalled();
    });

    it('refuses to put an unverified chef online', async () => {
      prisma.chefProfile.findUnique.mockResolvedValue(
        profile({ application: { status: ChefApplicationStatus.submitted } }),
      );
      await expect(
        service.setChefVerification('chef-1', { isActive: true }),
      ).rejects.toMatchObject({ status: 409, response: { code: 'CHEF_NOT_VERIFIED' } });
      expect(prisma.chefProfile.update).not.toHaveBeenCalled();
    });

    it('refuses to revoke verification while leaving the chef online', async () => {
      prisma.chefProfile.findUnique.mockResolvedValue(
        profile({ isVerified: true, isActive: true }),
      );
      await expect(
        service.setChefVerification('chef-1', { isVerified: false }),
      ).rejects.toMatchObject({ response: { code: 'CHEF_NOT_VERIFIED' } });
    });

    it('always allows taking a chef offline', async () => {
      prisma.chefProfile.findUnique.mockResolvedValue(
        profile({
          isVerified: true,
          isActive: true,
          application: { status: ChefApplicationStatus.approved },
        }),
      );
      await service.setChefVerification('chef-1', { isActive: false, isVerified: false });
      expect(prisma.chefProfile.update).toHaveBeenCalled();
    });

    it('throws when the chef profile is missing', async () => {
      prisma.chefProfile.findUnique.mockResolvedValue(null);
      await expect(
        service.setChefVerification('missing', { isActive: true }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('updateOwnChefZones', () => {
    const LYON = [
      {
        regionCode: '84',
        regionLabel: 'Auvergne-Rhône-Alpes',
        scope: 'cities' as const,
        cities: [{ name: 'Lyon', dept: '69', insee: '69123' }],
      },
    ];
    const IDF = [
      {
        regionCode: '11',
        regionLabel: 'Île-de-France',
        scope: 'region' as const,
        cities: [],
      },
    ];

    beforeEach(() => {
      prisma.user.findUnique.mockResolvedValue({ id: 'user-1', clerkUserId: 'user_1' });
      prisma.chefProfile.findUnique.mockResolvedValue({
        id: 'chef-1',
        isVerified: true,
        interventionZones: IDF,
      });
      prisma.chefProfile.update.mockResolvedValue({
        id: 'chef-1',
        interventionZones: LYON,
      });
    });

    it('replaces the zones, and journals before and after under the batch cooker', async () => {
      await service.updateOwnChefZones('user_1', LYON);

      expect(prisma.chefProfile.update).toHaveBeenCalledWith({
        where: { id: 'chef-1' },
        data: { interventionZones: LYON },
        select: { interventionZones: true },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorType: 'chef',
          actorUserId: 'user-1',
          action: 'chef.zones_changed',
          subjectId: 'chef-1',
          metadata: { before: IDF, after: LYON },
        }),
      );
    });

    it('keeps the zones alphabetical: regions by label, towns by name', async () => {
      const city = (name: string) => ({ name, dept: '69', insee: '69123' });
      const unsorted = [
        {
          ...LYON[0],
          regionLabel: 'Île-de-France',
          regionCode: '11',
          scope: 'region' as const,
          cities: [],
        },
        { ...LYON[0], cities: [{ ...city('Lyon') }] },
      ];
      await service.updateOwnChefZones('user_1', unsorted);

      const [{ data }] = prisma.chefProfile.update.mock.calls[0] as [
        { data: { interventionZones: { regionLabel: string }[] } },
      ];
      expect(data.interventionZones.map((z) => z.regionLabel)).toEqual([
        'Auvergne-Rhône-Alpes',
        'Île-de-France',
      ]);
    });

    it.each([
      ['a region outside metropolitan France', [{ ...LYON[0], regionCode: '01' }]],
      ['a cities zone with no city', [{ ...LYON[0], cities: [] }]],
      ['no zone at all', []],
    ])('refuses %s, writing nothing', async (_label, zones) => {
      await expect(service.updateOwnChefZones('user_1', zones)).rejects.toMatchObject({
        status: 422,
        response: { code: 'VALIDATION_FAILED' },
      });
      expect(prisma.chefProfile.update).not.toHaveBeenCalled();
    });

    it('refuses a town that is not the commune of its INSEE code', async () => {
      const marseille = [
        { ...LYON[0], cities: [{ name: 'Marseille', dept: '13', insee: '13055' }] },
      ];
      await expect(service.updateOwnChefZones('user_1', marseille)).rejects.toMatchObject(
        { status: 422, response: { code: 'ZONE_CITY_UNKNOWN' } },
      );
      expect(prisma.chefProfile.update).not.toHaveBeenCalled();
    });

    it('refuses a candidate awaiting approval: their zones are the candidature’s', async () => {
      prisma.chefProfile.findUnique.mockResolvedValue({
        id: 'chef-1',
        isVerified: false,
        interventionZones: IDF,
      });
      await expect(service.updateOwnChefZones('user_1', LYON)).rejects.toMatchObject({
        status: 403,
        response: { code: 'CHEF_NOT_VERIFIED' },
      });
      expect(prisma.chefProfile.update).not.toHaveBeenCalled();
    });

    it('answers 404 for an account that is not a batch cooker', async () => {
      prisma.chefProfile.findUnique.mockResolvedValue(null);
      await expect(service.updateOwnChefZones('user_1', LYON)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('exportMyData', () => {
    it("gives the person's own data only, without internal ids, and audits it", async () => {
      jest.spyOn(service, 'ensurePersistedFromClerk').mockResolvedValue({
        id: 'uuid-1',
        clerkUserId: 'user_1',
        email: 'marie@example.com',
        fullName: 'Marie Dupont',
        phone: null,
        role: UserRole.client,
        createdAt: new Date('2026-09-01T08:00:00.000Z'),
      } as never);
      const bookings = jest.fn().mockResolvedValue([{ reference: 'LF-2026-0001' }]);
      const quotes = jest.fn().mockResolvedValue([]);
      const messages = jest.fn().mockResolvedValue([{ body: 'Bonjour' }]);
      Object.assign(prisma, {
        booking: { findMany: bookings },
        quote: { findMany: quotes },
        message: { findMany: messages },
      });
      prisma.clientProfile.findUnique.mockResolvedValue({ allergies: ['Arachides'] });

      const data = await service.exportMyData('user_1');

      expect(data).toMatchObject({
        account: { email: 'marie@example.com', fullName: 'Marie Dupont', phone: null },
        clientProfile: { allergies: ['Arachides'] },
        bookings: [{ reference: 'LF-2026-0001' }],
        quotes: [],
        messages: [{ body: 'Bonjour' }],
      });
      expect(data.account).not.toHaveProperty('clerkUserId');
      expect(prisma.clientProfile.findUnique.mock.calls[0][0]).toEqual({
        where: { userId: 'uuid-1' },
        omit: { id: true, userId: true },
      });
      expect(bookings.mock.calls[0][0].where).toEqual({ clientId: 'uuid-1' });
      expect(quotes.mock.calls[0][0].where).toEqual({ clientId: 'uuid-1' });
      expect(messages.mock.calls[0][0].where).toEqual({ senderUserId: 'uuid-1' });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'user.data_exported', subjectId: 'uuid-1' }),
      );
    });
  });

  describe('getProfileByClerkUserId', () => {
    it('returns the chef profile for a chef user', async () => {
      jest.spyOn(service, 'ensurePersistedFromClerk').mockResolvedValue({
        id: 'uuid-1',
        role: UserRole.chef,
      } as never);
      prisma.chefProfile.findUnique.mockResolvedValue({ id: 'chef-1', tier: 'tier_2' });

      const result = await service.getProfileByClerkUserId('user_1');

      expect(result.profileType).toBe('chef');
      // The tier with the label an admin set (Recettes R34), the default until then.
      expect(result.profile).toEqual({
        id: 'chef-1',
        tier: 'tier_2',
        tierLabel: 'Palier 2',
        // Not approved: no showcase address yet, and no zone to file it under.
        slug: null,
        citySlug: null,
      });
      expect(prisma.clientProfile.findUnique).not.toHaveBeenCalled();
    });

    it('reports none when the user has not completed onboarding', async () => {
      jest.spyOn(service, 'ensurePersistedFromClerk').mockResolvedValue({
        id: 'uuid-1',
        role: UserRole.client,
      } as never);
      prisma.clientProfile.findUnique.mockResolvedValue(null);

      const result = await service.getProfileByClerkUserId('user_1');

      expect(result.profileType).toBe('none');
      expect(result.profile).toBeNull();
    });

    it('gives every account the same notifications: email, never SMS', async () => {
      jest.spyOn(service, 'ensurePersistedFromClerk').mockResolvedValue({
        id: 'uuid-1',
        role: UserRole.client,
      } as never);
      prisma.clientProfile.findUnique.mockResolvedValue(null);

      const result = await service.getProfileByClerkUserId('user_1');

      expect(result.notificationPreferences).toEqual({ email: true, sms: false });
    });
  });

  describe('admin client by id', () => {
    it('answers 404 CLIENT_NOT_FOUND for an unknown id, not an empty 200', async () => {
      prisma.clientProfile.findFirst.mockResolvedValue(null);

      await expect(service.getClientById('nope')).rejects.toMatchObject({
        response: { code: 'CLIENT_NOT_FOUND' },
      });
    });

    it('gives one client the same activity as the list', async () => {
      const startsAt = new Date('2026-08-03T09:00:00.000Z');
      prisma.clientProfile.findFirst.mockResolvedValue({
        id: 'cp-1',
        user: {
          id: 'u-1',
          email: 'marie@example.com',
          deletedAt: null,
          _count: { bookingsAsClient: 12 },
          bookingsAsClient: [{ startsAt }],
        },
      });

      await expect(service.getClientById('cp-1')).resolves.toEqual({
        id: 'cp-1',
        user: { id: 'u-1', email: 'marie@example.com', deletedAt: null },
        activity: { sessionsCount: 12, lastSessionAt: startsAt },
      });
      // The profile id, or the account id a booking links to.
      expect(prisma.clientProfile.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { OR: [{ id: 'cp-1' }, { userId: 'cp-1' }] } }),
      );
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('journals each opening of an archived account', async () => {
      prisma.clientProfile.findFirst.mockResolvedValue({
        id: 'cp-1',
        user: {
          id: 'u-1',
          deletedAt: new Date('2026-12-08T10:00:00.000Z'),
          _count: { bookingsAsClient: 0 },
          bookingsAsClient: [],
        },
      });
      prisma.user.findUnique.mockResolvedValue({ id: 'admin-1' });

      await service.getClientById('cp-1', 'admin_clerk');

      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: 'admin-1',
          action: 'client.archive_read',
          subjectId: 'u-1',
        }),
      );
    });

    it('refuses to change an archived account', async () => {
      prisma.clientProfile.findUnique.mockResolvedValue({ id: 'cp-1', userId: 'u-1' });
      prisma.user.findUnique.mockImplementation(({ where }) =>
        Promise.resolve(where.id ? { deletedAt: new Date() } : { id: 'admin-1' }),
      );

      await expect(
        service.updateClientById('cp-1', { status: 'vip' }, 'admin_clerk'),
      ).rejects.toMatchObject({ response: { code: 'ACCOUNT_ARCHIVED' } });
      expect(prisma.clientProfile.update).not.toHaveBeenCalled();
    });

    it('answers 404 CLIENT_NOT_FOUND when updating an unknown id, not a 500', async () => {
      prisma.clientProfile.findUnique.mockResolvedValue(null);

      await expect(
        service.updateClientById('nope', { status: 'vip' }, 'admin_clerk'),
      ).rejects.toMatchObject({ response: { code: 'CLIENT_NOT_FOUND' } });
      expect(prisma.clientProfile.update).not.toHaveBeenCalled();
    });

    it('answers 404 when the profile goes between the read and the write', async () => {
      prisma.clientProfile.findUnique.mockResolvedValue({ id: 'cp-1', allergies: [] });
      prisma.clientProfile.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('No record', {
          code: 'P2025',
          clientVersion: 'test',
        }),
      );

      await expect(
        service.updateClientById('cp-1', { dislikes: ['Coriandre'] }, 'admin_clerk'),
      ).rejects.toMatchObject({ response: { code: 'CLIENT_NOT_FOUND' } });
    });

    it('audits who corrected which fields, before and after, and only those', async () => {
      prisma.clientProfile.findUnique.mockResolvedValue({
        id: 'cp-1',
        dislikes: ['Coriandre'],
        dietaryPreferences: ['Halal'],
        kitchenNotes: 'Induction',
      });
      prisma.user.findUnique.mockResolvedValue({ id: 'admin-1' });
      prisma.clientProfile.update.mockResolvedValue({
        id: 'cp-1',
        dislikes: ['Coriandre', 'Céleri'],
        dietaryPreferences: ['Halal'],
        kitchenNotes: 'Induction',
        user: { id: 'user-1' },
      });

      await service.updateClientById(
        'cp-1',
        { dislikes: ['Coriandre', 'Céleri'] },
        'admin_clerk',
      );

      expect(prisma.clientProfile.update).toHaveBeenCalledWith({
        where: { id: 'cp-1' },
        data: { dislikes: ['Coriandre', 'Céleri'] },
        include: { user: true },
      });
      expect(audit.record).toHaveBeenCalledWith({
        actorType: 'admin',
        actorUserId: 'admin-1',
        action: 'client.profile_updated',
        subjectType: 'client_profile',
        subjectId: 'cp-1',
        metadata: {
          before: { dislikes: ['Coriandre'] },
          after: { dislikes: ['Coriandre', 'Céleri'] },
        },
      });
    });
  });

  describe('upsertFromClerkUserJson', () => {
    it('maps Clerk UserJSON to upsert input', async () => {
      const upsertSpy = jest.spyOn(service, 'upsertFromClerk').mockResolvedValue({
        id: 'uuid-1',
      } as never);

      await service.upsertFromClerkUserJson({
        id: 'user_abc',
        first_name: 'Marie',
        last_name: 'Curie',
        email_addresses: [
          {
            id: 'em_1',
            email_address: 'marie@example.com',
          } as never,
        ],
        primary_email_address_id: 'em_1',
      } as never);

      expect(upsertSpy).toHaveBeenCalledWith({
        clerkUserId: 'user_abc',
        email: 'marie@example.com',
        fullName: 'Marie Curie',
        phone: null,
      });
    });
  });

  describe('listClients', () => {
    const clientProfile = { id: 'profile-1', userId: 'uuid-1' };
    const clientUser = { id: 'uuid-1', role: UserRole.client };
    const lastSession = new Date('2026-11-29T09:00:00.000Z');
    const SESSION = {
      status: { in: ['confirmed', 'shopping', 'cooking', 'delivered', 'completed'] },
    };
    const INCLUDE = {
      clientProfile: { omit: { allergies: true, customAllergies: true } },
      _count: { select: { bookingsAsClient: { where: SESSION } } },
      bookingsAsClient: {
        where: SESSION,
        orderBy: { startsAt: 'desc' },
        take: 1,
        select: { startsAt: true },
      },
    };
    const row = (over: Record<string, unknown> = {}) => ({
      ...clientUser,
      clientProfile,
      _count: { bookingsAsClient: 4 },
      bookingsAsClient: [{ startsAt: lastSession }],
      ...over,
    });

    beforeEach(() => {
      prisma.user.findMany.mockResolvedValue([row()]);
      prisma.user.count.mockResolvedValue(41);
    });

    it('applies default page and limit when the query is empty', async () => {
      const result = await service.listClients();

      expect(prisma.user.findMany).toHaveBeenCalledWith({
        where: { role: UserRole.client, deletedAt: null },
        include: INCLUDE,
        // `id` is the tiebreaker that keeps paging stable across equal timestamps.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: 0,
        take: 20,
      });
      expect(result).toEqual({
        data: [
          {
            user: clientUser,
            clientProfile,
            activity: { sessionsCount: 4, lastSessionAt: lastSession },
          },
        ],
        counts: { all: 41, booked: 41, never: 0, dormant: 41, archived: 41 },
        meta: {
          page: 1,
          limit: 20,
          total: 41,
          totalPages: 3,
          hasNextPage: true,
          hasPreviousPage: false,
        },
      });
    });

    it('lists clients who have not saved a profile yet', async () => {
      // Listing `client_profiles` hid every client who signed up but never saved
      // their preferences: they have a `users` row and no profile row.
      prisma.user.findMany.mockResolvedValue([
        row({
          clientProfile: null,
          _count: { bookingsAsClient: 0 },
          bookingsAsClient: [],
        }),
      ]);

      const result = await service.listClients();

      expect(result.data).toEqual([
        {
          user: clientUser,
          clientProfile: null,
          activity: { sessionsCount: 0, lastSessionAt: null },
        },
      ]);
    });

    it('translates page/limit into skip/take and reports the last page', async () => {
      const result = await service.listClients({ page: 3, limit: 20 });

      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 40, take: 20 }),
      );
      expect(result.meta).toMatchObject({
        page: 3,
        hasNextPage: false,
        hasPreviousPage: true,
      });
    });

    it('counts with the same status filter it queries with', async () => {
      prisma.user.count.mockResolvedValue(1);

      const result = await service.listClients({
        status: ClientProfileStatus.vip,
        limit: 5,
      });

      const where = {
        role: UserRole.client,
        deletedAt: null,
        clientProfile: { status: ClientProfileStatus.vip },
      };
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where }),
      );
      expect(prisma.user.count).toHaveBeenCalledWith({ where });
      expect(result.meta).toMatchObject({ total: 1, totalPages: 1, limit: 5 });
    });

    it('looks for the search in names and emails, case ignored', async () => {
      await service.listClients({ search: '  Dupont ' });

      const base = {
        role: UserRole.client,
        OR: [
          { fullName: { contains: 'Dupont', mode: 'insensitive' } },
          { email: { contains: 'Dupont', mode: 'insensitive' } },
          { archivedEmail: { contains: 'Dupont', mode: 'insensitive' } },
        ],
        deletedAt: null,
      };
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: base }),
      );
      // The tabs count within the same search.
      expect(prisma.user.count).toHaveBeenCalledWith({ where: base });
    });

    it('keeps clients with a session, or without any', async () => {
      await service.listClients({ activity: 'booked' });
      expect(prisma.user.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            role: UserRole.client,
            deletedAt: null,
            AND: [{ bookingsAsClient: { some: SESSION } }],
          },
        }),
      );

      await service.listClients({ activity: 'never' });
      expect(prisma.user.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            role: UserRole.client,
            deletedAt: null,
            AND: [{ bookingsAsClient: { none: SESSION } }],
          },
        }),
      );
    });

    it('shows archived accounts under their own filter only', async () => {
      await service.listClients({ activity: 'archived' });
      expect(prisma.user.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { role: UserRole.client, deletedAt: { not: null } },
        }),
      );
    });

    it('calls dormant a client with sessions but none in the last 90 days', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-05T12:00:00.000Z'));
      try {
        await service.listClients({ activity: 'dormant' });
      } finally {
        jest.useRealTimers();
      }

      const cutoff = new Date('2026-09-06T12:00:00.000Z');
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            role: UserRole.client,
            deletedAt: null,
            AND: [
              {
                AND: [
                  { bookingsAsClient: { some: SESSION } },
                  {
                    bookingsAsClient: { none: { ...SESSION, startsAt: { gte: cutoff } } },
                  },
                ],
              },
            ],
          },
        }),
      );
    });

    it('counts every tab over the whole base, whatever the page', async () => {
      prisma.user.count
        .mockResolvedValueOnce(17) // the rows matching the filter
        .mockResolvedValueOnce(134) // every client
        .mockResolvedValueOnce(81) // with a session
        .mockResolvedValueOnce(17) // dormant
        .mockResolvedValueOnce(2); // archived

      const result = await service.listClients({ activity: 'dormant', page: 2 });

      expect(result.counts).toEqual({
        all: 134,
        booked: 81,
        never: 53,
        dormant: 17,
        archived: 2,
      });
      expect(result.meta).toMatchObject({ total: 17 });
    });

    it('reads rows and total in one transaction so the count matches the page', async () => {
      await service.listClients();

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      // Rows, their total, then the four counts the tabs show.
      expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(6);
    });

    it('clamps an oversized limit from a direct (non-HTTP) caller', async () => {
      await service.listClients({ page: 0, limit: 5_000 });

      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0, take: 100 }),
      );
    });

    it('reports zero pages when no client matches', async () => {
      prisma.user.findMany.mockResolvedValue([]);
      prisma.user.count.mockResolvedValue(0);

      const result = await service.listClients();

      expect(result.meta).toMatchObject({
        total: 0,
        totalPages: 0,
        hasNextPage: false,
        hasPreviousPage: false,
      });
    });
  });

  describe('listUsers', () => {
    const account = {
      id: 'uuid-1',
      clerkUserId: 'user_1',
      email: 'team@labsfood.fr',
      fullName: 'Lab’s Food Team',
      phone: null,
      avatarUrl: null,
      role: UserRole.admin,
      createdAt: new Date('2026-10-31T17:00:00Z'),
    };

    beforeEach(() => {
      prisma.user.findMany.mockResolvedValue([
        { ...account, clientProfile: null, chefProfile: null },
      ]);
      prisma.user.count.mockResolvedValue(1);
    });

    it('lists every role, newest first, without deleted accounts', async () => {
      await service.listUsers();

      // Admins have no client or chef profile, so only `users` lists them all.
      const where = { deletedAt: null };
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: 0,
          take: 20,
        }),
      );
      expect(prisma.user.count).toHaveBeenCalledWith({ where });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('flattens each profile to the id its admin page expects', async () => {
      prisma.user.findMany.mockResolvedValue([
        { ...account, clientProfile: { id: 'client-1' }, chefProfile: null },
        { ...account, id: 'uuid-2', clientProfile: null, chefProfile: { id: 'chef-1' } },
      ]);

      const result = await service.listUsers({ page: 1, limit: 2 });

      expect(result.data).toEqual([
        { ...account, clientProfileId: 'client-1', chefProfileId: null },
        { ...account, id: 'uuid-2', clientProfileId: null, chefProfileId: 'chef-1' },
      ]);
      expect(result.meta).toMatchObject({ page: 1, limit: 2, total: 1 });
    });

    it('selects only the public account fields', async () => {
      await service.listUsers();

      const { select } = prisma.user.findMany.mock.calls[0][0];
      expect(Object.keys(select).sort()).toEqual([
        'avatarUrl',
        'chefProfile',
        'clerkUserId',
        'clientProfile',
        'createdAt',
        'email',
        'fullName',
        'id',
        'phone',
        'role',
      ]);
    });
  });

  describe('SAP profile', () => {
    beforeEach(() => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        clerkUserId: 'clerk_1',
        email: 'chef@example.com',
        fullName: 'Chef Marie',
        phone: null,
        role: UserRole.chef,
      });
      prisma.chefProfile.findUnique.mockResolvedValue({ id: 'chef-1' });
      prisma.sapProfile.upsert.mockImplementation((args: unknown) =>
        Promise.resolve(args),
      );
    });

    it('upserts a type A declaration and clears the cooperative fields', async () => {
      await service.updateSapProfileByClerkUserId('clerk_1', {
        declarationType: 'type_a_nova',
        novaCode: 'SAP123456789',
      });

      expect(prisma.sapProfile.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { chefProfileId: 'chef-1' },
          // The former invoicing's CESU opt-in is left as it is when not sent.
          update: {
            declarationType: 'type_a_nova',
            novaCode: 'SAP123456789',
            cooperativeName: null,
            cooperativeMembershipProof: null,
          },
        }),
      );
    });

    it('lets a cooperative chef keep the route, keeping the name from the candidature', async () => {
      prisma.sapProfile.findUnique.mockResolvedValueOnce({
        declarationType: 'type_b_cooperative',
        cooperativeName: 'Unico',
        cooperativeMembershipProof: null,
      });
      await service.updateSapProfileByClerkUserId('clerk_1', {
        declarationType: 'type_b_cooperative',
        acceptsCesu: true,
      });

      expect(prisma.sapProfile.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: {
            acceptsCesu: true,
            declarationType: 'type_b_cooperative',
            novaCode: null,
            cooperativeName: 'Unico',
            cooperativeMembershipProof: null,
          },
        }),
      );
    });

    it('refuses moving into the cooperative route from the chef space', async () => {
      prisma.sapProfile.findUnique.mockResolvedValueOnce({
        declarationType: 'type_a_nova',
      });
      await expect(
        service.updateSapProfileByClerkUserId('clerk_1', {
          declarationType: 'type_b_cooperative',
          cooperativeName: 'Unico',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.sapProfile.upsert).not.toHaveBeenCalled();
    });

    it('never accepts the URSSAF status nor a CRCESU number from the caller', async () => {
      await service.updateSapProfileByClerkUserId('clerk_1', {
        declarationType: 'type_a_nova',
        novaCode: 'SAP123456789',
      });

      const [{ update, create }] = prisma.sapProfile.upsert.mock.calls[0] as [
        { update: Record<string, unknown>; create: Record<string, unknown> },
      ];
      for (const fields of [update, create]) {
        expect(fields).not.toHaveProperty('urssafTiersPrestationStatus');
        expect(fields).not.toHaveProperty('crcesuAffiliationStatus');
        expect(fields).not.toHaveProperty('crcesuNan');
      }
    });

    it('records the CESU opt-in the chef sent', async () => {
      await service.updateSapProfileByClerkUserId('clerk_1', {
        declarationType: 'type_a_nova',
        novaCode: 'SAP123456789',
        acceptsCesu: true,
      });

      expect(prisma.sapProfile.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ acceptsCesu: true }),
        }),
      );
    });

    it('refuses to write before the chef profile exists', async () => {
      prisma.chefProfile.findUnique.mockResolvedValue(null);

      await expect(
        service.updateSapProfileByClerkUserId('clerk_1', {
          declarationType: 'type_a_nova',
          novaCode: 'SAP123456789',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.sapProfile.upsert).not.toHaveBeenCalled();
    });

    describe('setSapExternalStatus', () => {
      const BEFORE = { urssafTiersPrestationStatus: 'pending' };

      it('writes the URSSAF habilitation', async () => {
        prisma.sapProfile.findUnique.mockResolvedValue(BEFORE);
        prisma.sapProfile.update.mockResolvedValue({ id: 'sap-1' });

        await service.setSapExternalStatus(
          'chef-1',
          { urssafTiersPrestationStatus: 'active' },
          'clerk_admin',
        );

        expect(prisma.sapProfile.update).toHaveBeenCalledWith({
          where: { chefProfileId: 'chef-1' },
          data: { urssafTiersPrestationStatus: 'active' },
        });
      });

      it('journals who changed what, before and after', async () => {
        prisma.sapProfile.findUnique.mockResolvedValue(BEFORE);
        prisma.user.findUnique.mockResolvedValue({ id: 'admin-1' });
        prisma.sapProfile.update.mockResolvedValue({
          id: 'sap-1',
          ...BEFORE,
          urssafTiersPrestationStatus: 'active',
        });

        await service.setSapExternalStatus(
          'chef-1',
          { urssafTiersPrestationStatus: 'active' },
          'clerk_admin',
        );

        expect(audit.record).toHaveBeenCalledWith({
          actorType: 'admin',
          actorUserId: 'admin-1',
          action: 'chef.sap_status_changed',
          subjectType: 'chef_profile',
          subjectId: 'chef-1',
          metadata: {
            before: BEFORE,
            after: { urssafTiersPrestationStatus: 'active' },
          },
        });
      });

      it('leaves an omitted status untouched', async () => {
        prisma.sapProfile.findUnique.mockResolvedValue(BEFORE);
        prisma.sapProfile.update.mockResolvedValue({ id: 'sap-1' });

        await service.setSapExternalStatus('chef-1', {}, 'clerk_admin');

        const [{ data }] = prisma.sapProfile.update.mock.calls[0] as [
          { data: Record<string, unknown> },
        ];
        expect(data).toEqual({});
      });

      it('404s when the chef has not declared a SAP route', async () => {
        prisma.sapProfile.findUnique.mockResolvedValue(null);

        await expect(
          service.setSapExternalStatus(
            'chef-1',
            { urssafTiersPrestationStatus: 'active' },
            'clerk_admin',
          ),
        ).rejects.toMatchObject({
          response: { code: 'SAP_PROFILE_NOT_FOUND' },
        });
        expect(prisma.sapProfile.update).not.toHaveBeenCalled();
        expect(audit.record).not.toHaveBeenCalled();
      });
    });

    it('gives the CESU fee of the chef tier, the default for the others', async () => {
      prisma.chefProfile.findUnique
        .mockResolvedValueOnce({ id: 'chef-1', userId: 'uuid-1' })
        .mockResolvedValueOnce({ tier: 'tier_2' });
      prisma.platformSetting.findUnique.mockResolvedValueOnce({
        value: { defaultBps: 1000, byTier: { tier_2: 800 } },
      });

      await expect(service.getOwnCesuFee('clerk_1')).resolves.toEqual({ feeBps: 800 });
    });

    it('reads the declaration of the authenticated chef', async () => {
      prisma.sapProfile.findUnique.mockResolvedValue({ id: 'sap-1' });

      await expect(service.getSapProfileByClerkUserId('clerk_1')).resolves.toEqual({
        id: 'sap-1',
      });
      expect(prisma.sapProfile.findUnique).toHaveBeenCalledWith({
        where: { chefProfileId: 'chef-1' },
      });
    });

    it('refuses to read before the chef profile exists', async () => {
      prisma.chefProfile.findUnique.mockResolvedValue(null);

      await expect(service.getSapProfileByClerkUserId('clerk_1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('archiveByClerkId', () => {
    const account = {
      id: 'uuid-1',
      clerkUserId: 'user_gone',
      email: 'marie@example.com',
      deletedAt: null,
    };

    it('archives, in one transaction, without deleting anything', async () => {
      prisma.user.findUnique.mockResolvedValue(account);
      prisma.booking.findFirst.mockResolvedValue({
        startsAt: new Date('2026-12-02T09:00:00.000Z'),
      });
      prisma.user.update.mockReturnValue('user-write');
      prisma.clientProfile.updateMany.mockReturnValue('client-write');
      prisma.chefProfile.updateMany.mockReturnValue('chef-write');

      await expect(service.archiveByClerkId('user_gone')).resolves.toBe(true);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'uuid-1' },
        data: {
          deletedAt: expect.any(Date),
          // Ten years after the last booking (contracts and invoices).
          retentionUntil: new Date('2036-12-02T09:00:00.000Z'),
          archivedEmail: 'marie@example.com',
          email: 'archived-uuid-1@deleted.invalid',
        },
      });
      // Health data and home access notes go at once; the profile row stays.
      expect(prisma.clientProfile.updateMany).toHaveBeenCalledWith({
        where: { userId: 'uuid-1' },
        data: expect.objectContaining({ allergies: [], kitchenNotes: null }),
      });
      expect(prisma.chefProfile.updateMany).toHaveBeenCalledWith({
        where: { userId: 'uuid-1' },
        data: { isActive: false, isVerified: false },
      });
      expect(prisma.$transaction).toHaveBeenCalledWith([
        'user-write',
        'client-write',
        'chef-write',
      ]);
      expect(prisma.user.deleteMany).not.toHaveBeenCalled();
      expect(prisma.clientProfile.deleteMany).not.toHaveBeenCalled();
    });

    it('leaves an account already archived as it is', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...account, deletedAt: new Date() });

      await expect(service.archiveByClerkId('user_gone')).resolves.toBe(false);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('anonymiseArchived', () => {
    const now = new Date('2036-12-03T04:00:00.000Z');
    const archived = {
      id: 'uuid-1',
      deletedAt: new Date('2026-12-08T10:00:00.000Z'),
      retentionUntil: new Date('2036-12-02T09:00:00.000Z'),
      anonymisedAt: null,
    };

    it('erases identity and messages once the retention period is over', async () => {
      prisma.user.findUnique.mockResolvedValue(archived);

      await expect(service.anonymiseArchived('uuid-1', now)).resolves.toBe(true);

      expect(prisma.conversation.deleteMany).toHaveBeenCalledWith({
        where: { OR: [{ clientId: 'uuid-1' }, { supportUserId: 'uuid-1' }] },
      });
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'uuid-1' },
        data: {
          fullName: null,
          phone: null,
          avatarUrl: null,
          archivedEmail: null,
          email: 'archived-uuid-1@deleted.invalid',
          anonymisedAt: now,
        },
      });
    });

    it('waits until the retention period is over', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...archived,
        retentionUntil: new Date('2037-01-01T00:00:00.000Z'),
      });

      await expect(service.anonymiseArchived('uuid-1', now)).resolves.toBe(false);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('never touches a live account', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...archived, deletedAt: null });

      await expect(service.anonymiseArchived('uuid-1', now)).resolves.toBe(false);
    });
  });
});
