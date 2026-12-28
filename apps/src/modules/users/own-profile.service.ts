import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, User, UserRole } from '../../generated/prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { ClerkService } from '../../integrations/clerk.service';
import { GeoService } from '../../integrations/geo.service';
import { PrismaService } from '../../prisma/prisma.service';
import { preferencesConsent } from '../allergies/domain/allergies.rules';
import { InterventionZoneDto } from '../chef-onboarding/dto/create-chef-application.dto';
import { assertInterventionZones, sortZones } from './intervention-zones.check';
import { parisToday } from '../../common/paris-time';
import { clientOnboarding } from './domain/client-onboarding.rules';
import { chefOnboarding } from './domain/chef-onboarding-steps.rules';
import { UpdateMeChefProfileDto } from './dto/chef-profile.dto';
import { UpdateMeProfileDto } from './dto/profile.dto';
import { UsersService } from './users.service';
import { OwnUserFields } from './users.types';

/**
 * What a signed-in client or batch cooker reads and changes on their own profile.
 */
@Injectable()
export class OwnProfileService {
  private readonly logger = new Logger(OwnProfileService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clerk: ClerkService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly geo: GeoService,
    private readonly users: UsersService,
  ) {}

  /** LF-0221: the client's "getting started" checklist, derived from what is stored. */
  async clientOnboarding(clerkUserId: string) {
    const user = await this.users.ensurePersistedFromClerk(clerkUserId);
    const [profile, bookings, dossiers] = await Promise.all([
      this.prisma.clientProfile.findUnique({
        where: { userId: user.id },
        select: {
          addressStreet: true,
          addressCity: true,
          addressPostalCode: true,
          allergiesDeclaredAt: true,
          dietaryPreferences: true,
          dislikes: true,
          favorites: true,
          spiceLevel: true,
        },
      }),
      this.prisma.booking.count({ where: { clientId: user.id } }),
      this.prisma.urssafClientDossier.count({ where: { userId: user.id } }),
    ]);
    return clientOnboarding({
      fullName: user.fullName,
      phone: user.phone,
      profile,
      bookings,
      advanceOffered:
        this.config.get<string>('urssaf.gateway', 'disabled') !== 'disabled',
      urssafDossierFilled: dossiers > 0,
    });
  }

  /**
   * 2026-11-24: the chef's "getting started" checklist once approved, derived from
   * what is stored (chef-onboarding-steps.rules.ts). Open to a chef still under
   * review too: the steps simply read as not done yet.
   */
  async chefOnboarding(clerkUserId: string) {
    const user = await this.users.ensurePersistedFromClerk(clerkUserId);
    const profile = await this.prisma.chefProfile.findUnique({
      where: { userId: user.id },
      select: {
        id: true,
        isVerified: true,
        isActive: true,
        bio: true,
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
        bankAccount: { select: { status: true } },
      },
    });
    if (!profile) {
      throw new NotFoundException({
        code: 'NOT_A_CHEF',
        message: 'This account has no batch cooker page.',
      });
    }
    const today = parisToday();
    const [activeOffers, workingHours, extras, publishedMenus] = await Promise.all([
      this.prisma.serviceOffer.count({
        where: { chefProfileId: profile.id, isActive: true },
      }),
      this.prisma.chefWorkingHour.count({ where: { chefProfileId: profile.id } }),
      this.prisma.chefAvailabilityException.count({
        where: { chefProfileId: profile.id, kind: 'extra', date: { gte: today } },
      }),
      this.prisma.menu.count({
        where: { chefProfileId: profile.id, status: 'published' },
      }),
    ]);
    return chefOnboarding({
      isVerified: profile.isVerified,
      isActive: profile.isActive,
      avatarUrl: user.avatarUrl,
      bio: profile.bio,
      stripeChargesEnabled: profile.stripeChargesEnabled,
      stripePayoutsEnabled: profile.stripePayoutsEnabled,
      bankAccountStatus: profile.bankAccount?.status ?? null,
      activeOffers,
      openings: workingHours + extras,
      publishedMenus,
    });
  }

  /**
   * Client onboarding (`PATCH /me/profile`, form 2).
   * Splits user-level identity fields out of the payload before touching
   * `client_profiles`, which has no columns for them.
   */
  async updateProfileByClerkUserId(clerkUserId: string, payload: UpdateMeProfileDto) {
    const {
      firstName,
      lastName,
      phone,
      consent,
      consentVersion,
      frenchTaxResident,
      kitchenEquipment,
      ...fields
    } = payload;

    const user = await this.users.ensurePersistedFromClerk(clerkUserId);
    await this.users.assertNoConflictingProfile(user.id, 'client');
    // Politique de confidentialité V1 §5: preferences can reveal health or religion.
    const consentStamp = preferencesConsent(
      fields.dietaryPreferences,
      (await this.prisma.clientProfile.findUnique({
        where: { userId: user.id },
        select: { healthConsentVersion: true },
      })) ?? { healthConsentVersion: null },
      { consent, consentVersion },
      new Date(),
    );
    // Monaco: the date of the first declaration is kept; `false` withdraws it.
    const taxResidence =
      frenchTaxResident === undefined
        ? {}
        : {
            frenchTaxResidentAt: frenchTaxResident
              ? ((
                  await this.prisma.clientProfile.findUnique({
                    where: { userId: user.id },
                    select: { frenchTaxResidentAt: true },
                  })
                )?.frenchTaxResidentAt ?? new Date())
              : null,
          };
    const kitchen = kitchenEquipment && {
      kitchenEquipment,
      kitchenEquipmentAt: new Date(),
    };
    const profileFields = { ...fields, ...consentStamp, ...taxResidence, ...kitchen };
    // The town must be a commune of the postcode; the half not sent is the one on file.
    if (
      profileFields.addressCity !== undefined ||
      profileFields.addressPostalCode !== undefined
    ) {
      const stored = await this.prisma.clientProfile.findUnique({
        where: { userId: user.id },
        select: { addressCity: true, addressPostalCode: true },
      });
      await this.geo.assertCommune(
        profileFields.addressPostalCode ?? stored?.addressPostalCode,
        profileFields.addressCity ?? stored?.addressCity,
        'addressCity',
      );
    }
    // No role argument: saving a client profile must never change `users.role`.
    await this.applyOwnUserFields(user, { firstName, lastName, phone });

    return this.prisma.clientProfile.upsert({
      where: { userId: user.id },
      update: profileFields,
      create: {
        userId: user.id,
        dietaryPreferences: profileFields.dietaryPreferences ?? [],
        dislikes: profileFields.dislikes ?? [],
        favorites: profileFields.favorites ?? [],
        spiceLevel: profileFields.spiceLevel,
        kitchenNotes: profileFields.kitchenNotes,
        addressStreet: profileFields.addressStreet,
        addressCity: profileFields.addressCity,
        addressPostalCode: profileFields.addressPostalCode,
        householdAdults: profileFields.householdAdults,
        householdKids: profileFields.householdKids,
        ...consentStamp,
        ...taxResidence,
        ...kitchen,
      },
    });
  }

  /**
   * `PATCH /me/chef-profile` — a verified batch cooker edits their own public profile.
   *
   * Update-only. It never creates a chef profile and never changes `users.role`: the
   * profile is created by submitting a candidature (FLOW-01). This route used to
   * upsert the profile and promote any signed-in client to `chef`; a client calling
   * it now gets a 404 instead.
   *
   * A candidate awaiting approval is browse-only — their candidature and documents
   * are the only things they may act on — so an unverified profile is refused.
   */
  async updateOwnChefProfile(clerkUserId: string, payload: UpdateMeChefProfileDto) {
    const user = await this.users.findByClerkId(clerkUserId);
    const profile =
      user &&
      (await this.prisma.chefProfile.findUnique({
        where: { userId: user.id },
        select: { id: true, isVerified: true },
      }));
    if (!user || !profile) {
      throw new NotFoundException('No batch cooker profile for this account.');
    }
    if (!profile.isVerified) {
      throw new ForbiddenException({
        code: 'CHEF_NOT_VERIFIED',
        message: 'Your candidature must be approved before you can edit your profile.',
      });
    }

    const { firstName, lastName, phone, ...profileFields } = payload;
    // No role argument, so this can only ever write names and phone.
    await this.applyOwnUserFields(user, { firstName, lastName, phone });

    return this.prisma.chefProfile.update({
      where: { id: profile.id },
      data: profileFields,
    });
  }

  /**
   * `PATCH /me/chef-profile/zones`: an approved batch cooker replaces their own
   * zones, with the candidature's rules (regions, towns against the official commune
   * base). A candidate awaiting approval changes them on the candidature instead.
   * Journaled before and after, as the admin's change is: the zones decide who can
   * be matched to which booking.
   */
  async updateOwnChefZones(clerkUserId: string, zones: InterventionZoneDto[]) {
    const user = await this.users.findByClerkId(clerkUserId);
    const profile =
      user &&
      (await this.prisma.chefProfile.findUnique({
        where: { userId: user.id },
        select: { id: true, isVerified: true, interventionZones: true },
      }));
    if (!user || !profile) {
      throw new NotFoundException('No batch cooker profile for this account.');
    }
    if (!profile.isVerified) {
      throw new ForbiddenException({
        code: 'CHEF_NOT_VERIFIED',
        message: 'Your zones are the candidature’s until it is approved.',
      });
    }
    await assertInterventionZones(zones, this.geo);

    const updated = await this.prisma.chefProfile.update({
      where: { id: profile.id },
      data: {
        interventionZones: sortZones(zones) as unknown as Prisma.InputJsonValue,
      },
      select: { interventionZones: true },
    });
    this.logger.log({
      event: 'chef.zones_changed',
      chefProfileId: profile.id,
      regionCodes: zones.map((zone) => zone.regionCode),
    });
    await this.audit.record({
      actorType: 'chef',
      actorUserId: user.id,
      action: 'chef.zones_changed',
      subjectType: 'chef_profile',
      subjectId: profile.id,
      metadata: { before: profile.interventionZones, after: zones },
    });
    return updated;
  }

  /** Writes shared identity fields to `users` and mirrors names into Clerk. */
  /**
   * Writes shared identity fields to `users` and mirrors names into Clerk.
   *
   * `role` is only written when a caller explicitly passes one. Onboarding must not
   * assert a default role: `client` is already applied at row creation
   * (`POST /auth/register` and the `upsertFromClerk` create path), so re-asserting it
   * here would demote an existing admin or chef who edits their own profile.
   */
  private async applyOwnUserFields(
    user: User,
    fields: OwnUserFields,
    role?: UserRole,
  ): Promise<void> {
    const fullName =
      [fields.firstName, fields.lastName].filter(Boolean).join(' ') || undefined;

    const data: { fullName?: string; phone?: string; role?: UserRole } = {};
    if (fullName && fullName !== user.fullName) data.fullName = fullName;
    if (fields.phone && fields.phone !== user.phone) data.phone = fields.phone;
    if (role !== undefined && user.role !== role) data.role = role;

    if (Object.keys(data).length > 0) {
      await this.prisma.user.update({ where: { id: user.id }, data });
    }

    if ((fields.firstName || fields.lastName) && this.clerk.configured) {
      await this.syncClerkNames(user.clerkUserId, fields);
    }
  }

  private async syncClerkNames(
    clerkUserId: string,
    fields: OwnUserFields,
  ): Promise<void> {
    try {
      await this.clerk.getClient().users.updateUser(clerkUserId, {
        ...(fields.firstName ? { firstName: fields.firstName } : {}),
        ...(fields.lastName ? { lastName: fields.lastName } : {}),
      });
    } catch {
      // Postgres is the source of truth; Clerk name sync is best-effort visibility.
    }
  }
}
