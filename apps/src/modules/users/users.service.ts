import type { UserJSON } from '@clerk/backend';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, User, UserRole } from '../../generated/prisma/client';
import {
  clerkProfileFromBapiUser,
  clerkProfileFromUserJson,
  type ClerkProfileFields,
} from '../../auth/clerk-user-payload';
import { ClerkService } from '../../integrations/clerk.service';
import { PrismaService } from '../../prisma/prisma.service';
import { allergyCheck, HEALTH_CONSENT } from '../allergies/domain/allergies.rules';
import { CONTRACT_TERMS } from '../bookings/domain/contract.rules';
import { chefTierLabels } from '../platform-settings/chef-tiers';
import { ensureChefSlugs } from '../dishes/chef-slugs';
import { homeCityPage, type PageZone } from '../dishes/domain/city-pages.rules';
import {
  archivedPlaceholderEmail,
  retentionUntil,
} from './domain/account-retention.rules';
import { CreateUserDto } from './dto/create-user.dto';
import {
  UpsertFromClerkInput,
  ClerkJwtHints,
  CreateWithRoleInput,
  RegisterClientInput,
  ChefIdentity,
  RegisterClientResult,
} from './users.types';

/**
 * Every email is transactional, so none can be switched off; SMS does not exist yet.
 * ponytail: a constant, not a column. Store it per account the day a channel or a
 * message becomes optional.
 */
const NOTIFICATION_PREFERENCES = { email: true, sms: false } as const;

/** The regular sessions an account is part of, as client or as batch cooker. */
const seriesOf = (userId: string): Prisma.BookingSeriesWhereInput => ({
  OR: [{ clientId: userId }, { chefProfile: { userId } }],
});

/**
 * The account: Clerk to Postgres, creation, archiving, and who is calling.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clerk: ClerkService,
    private readonly config: ConfigService,
  ) {}

  private createPersistedUser(
    input: CreateUserDto & { fullName?: string | null; role: UserRole },
  ): Promise<User> {
    return this.prisma.user.create({
      data: {
        clerkUserId: input.clerkUserId,
        email: input.email,
        fullName: input.fullName ?? null,
        role: input.role,
      },
    });
  }

  createUser(input: CreateUserDto): Promise<User> {
    return this.createPersistedUser({ ...input, role: UserRole.client });
  }

  createAdmin(input: CreateUserDto): Promise<User> {
    return this.createPersistedUser({ ...input, role: UserRole.admin });
  }

  findByClerkId(clerkUserId: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { clerkUserId } });
  }

  /**
   * The caller's batch cooker page, which must be approved: custom requests and
   * bookings are work, and a candidate awaiting approval is browse-only.
   */
  async chefIdentity(clerkUserId: string): Promise<ChefIdentity> {
    const user =
      (await this.findByClerkId(clerkUserId)) ??
      (await this.ensurePersistedFromClerk(clerkUserId));
    const profile = await this.prisma.chefProfile.findUnique({
      where: { userId: user.id },
      select: { id: true, isVerified: true },
    });
    if (!profile) {
      throw new NotFoundException({
        code: 'NOT_A_CHEF',
        message: 'This account has no batch cooker page.',
      });
    }
    if (!profile.isVerified) {
      throw new ForbiddenException({
        code: 'CHEF_NOT_VERIFIED',
        message: 'Only an approved batch cooker can do this.',
      });
    }
    return { userId: user.id, chefProfileId: profile.id };
  }

  /**
   * Get-or-create a `users` row keyed by Clerk subject.
   *
   * Read first: Clerk is asked only when the row does not exist yet. Some sixty
   * routes go through here, and each used to read the Clerk account (about
   * 250 ms) before doing anything: a batch cooker's dashboard paid it three or
   * four times on load (11/12). The row stays fresh without it: `GET /me`
   * refreshes it from Clerk once per visit, the webhook on every Clerk change.
   *
   * On creation, enriches email, fullName and phone from Clerk (JWT hints as
   * fallback in stub mode or on BAPI miss).
   */
  async ensurePersistedFromClerk(
    clerkUserId: string,
    jwtHints: ClerkJwtHints = {},
  ): Promise<User> {
    return (
      (await this.findByClerkId(clerkUserId)) ??
      this.refreshFromClerk(clerkUserId, jwtHints)
    );
  }

  /** Get-or-create the row, always re-reading the Clerk account first. */
  private async refreshFromClerk(
    clerkUserId: string,
    jwtHints: ClerkJwtHints = {},
  ): Promise<User> {
    const input = await this.resolveUpsertInput(clerkUserId, jwtHints);
    return this.upsertFromClerk(input);
  }

  /** Get-or-create a `users` row keyed by Clerk subject. */
  async upsertFromClerk(input: UpsertFromClerkInput): Promise<User> {
    const existing = await this.findByClerkId(input.clerkUserId);
    if (existing) {
      // A deleted account stays deleted: Svix does not guarantee order, and a late
      // user.updated must not bring its personal data back.
      if (existing.deletedAt) return existing;
      const data: {
        email?: string;
        fullName?: string | null;
        phone?: string | null;
        role?: UserRole;
      } = {};
      if (input.email && existing.email !== input.email) {
        data.email = input.email;
      }
      if (input.fullName !== undefined && existing.fullName !== input.fullName) {
        data.fullName = input.fullName ?? null;
      }
      // The phone is typed in the app (PATCH /me/profile) and never sent to Clerk:
      // Clerk only seeds an empty one, never clears or replaces it.
      if (input.phone && !existing.phone) {
        data.phone = input.phone;
      }
      if (input.role !== undefined && existing.role !== input.role) {
        data.role = input.role;
      }

      if (Object.keys(data).length > 0) {
        return this.prisma.user.update({
          where: { id: existing.id },
          data,
        });
      }
      return existing;
    }

    // A deleted account is archived, never removed, so its row (found above) is the
    // tombstone that keeps a late user.updated from bringing it back.
    return this.prisma.user.create({
      data: {
        clerkUserId: input.clerkUserId,
        email: input.email ?? `${input.clerkUserId}@unknown.invalid`,
        fullName: input.fullName ?? null,
        phone: input.phone ?? null,
        role: input.role ?? UserRole.client,
      },
    });
  }

  /** Persist a user row with an explicit role (admin provisioning or post-Clerk create). */
  async createWithRole(input: CreateWithRoleInput): Promise<User> {
    return this.upsertFromClerk({
      clerkUserId: input.clerkUserId,
      email: input.email,
      fullName: input.fullName,
      role: input.role,
    });
  }

  /**
   * Public self-service sign-up (`POST /auth/register`, form 1).
   *
   * The role is hard-coded to `client` and is never read from the request — chef and
   * admin must not be self-assignable. Becoming a batch cooker goes through the
   * candidature flow instead (`POST /chef-applications` then admin approval); there
   * is no self-service promotion.
   *
   * Server-side creation establishes no browser session, so a short-lived sign-in
   * ticket is returned for the frontend to redeem.
   */
  async registerClient(input: RegisterClientInput): Promise<RegisterClientResult> {
    if (!this.clerk.configured) {
      throw new ServiceUnavailableException(
        'Clerk user creation requires a real CLERK_SECRET_KEY (not sk_test_placeholder).',
      );
    }

    // Check Postgres first: creating in Clerk before finding out the email is already
    // taken locally would leave an orphaned Clerk account with no matching users row.
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(`Email ${input.email} is already registered.`);
    }

    let clerkUser;
    try {
      // BAPI auto-verifies the address (Clerk limitation for server-side creation).
      clerkUser = await this.clerk.getClient().users.createUser({
        emailAddress: [input.email],
        password: input.password,
        skipPasswordRequirement: false,
        // Clerk's legal consent (CGU): when the person ticked the box.
        legalAcceptedAt: input.legalAcceptedAt,
      });
    } catch (error) {
      this.throwMappedClerkError(error);
    }

    const user = await this.createWithRole({
      clerkUserId: clerkUser.id,
      email: input.email,
      fullName: null,
      role: UserRole.client,
    });

    const expiresInSeconds = this.config.get<number>('clerk.signInTokenTtlSeconds', 3600);
    const { token } = await this.clerk.getClient().signInTokens.createSignInToken({
      userId: user.clerkUserId,
      expiresInSeconds,
    });

    return { user, signInToken: token, expiresInSeconds };
  }

  upsertFromClerkUserJson(user: UserJSON): Promise<User> {
    return this.upsertFromClerk({
      clerkUserId: user.id,
      ...clerkProfileFromUserJson(user),
    });
  }

  /**
   * The account was deleted (by its owner, an admin, or in Clerk). Deleting only
   * archives it (MajorD 08/12, privacy policy « Durée de conservation »): the row
   * and everything attached to it (bookings, conversations, requests, reviews,
   * URSSAF records, audit trail) stay until `retentionUntil`, read-only, and
   * `AccountRetentionCron` anonymises it the day after.
   *
   * Erased now, as the policy says for a closed account: allergies, food
   * preferences and the home access notes. The address moves to `archivedEmail`
   * so it is free for a new account. A batch cooker page goes offline.
   *
   * Idempotent: an account already archived is left as it is (`false`).
   */
  async archiveByClerkId(clerkUserId: string): Promise<boolean> {
    const user = await this.findByClerkId(clerkUserId);
    if (!user || user.deletedAt) return false;

    const deletedAt = new Date();
    const lastBooking = await this.prisma.booking.findFirst({
      where: { OR: [{ clientId: user.id }, { chefProfile: { userId: user.id } }] },
      orderBy: { startsAt: 'desc' },
      select: { startsAt: true },
    });
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          deletedAt,
          retentionUntil: retentionUntil(deletedAt, lastBooking?.startsAt ?? null),
          archivedEmail: user.email.endsWith('.invalid') ? null : user.email,
          email: archivedPlaceholderEmail(user.id),
        },
      }),
      this.prisma.clientProfile.updateMany({
        where: { userId: user.id },
        data: {
          dietaryPreferences: [],
          allergies: [],
          customAllergies: [],
          allergiesNone: false,
          allergiesDeclaredAt: null,
          healthConsentAt: null,
          healthConsentVersion: null,
          dislikes: [],
          favorites: [],
          spiceLevel: null,
          kitchenNotes: null,
          kitchenEquipment: [],
          kitchenEquipmentAt: null,
          tasteConsentAt: null,
          tasteConsentVersion: null,
          tasteReadUntil: null,
          menuPreparedOn: null,
        },
      }),
      // The menus being prepared, the notes and the tastes Artemis kept go at once.
      this.prisma.pushSubscription.deleteMany({ where: { userId: user.id } }),
      this.prisma.mealPlan.deleteMany({ where: { clientId: user.id } }),
      this.prisma.clientTasteNote.deleteMany({ where: { clientId: user.id } }),
      this.prisma.clientMemo.deleteMany({ where: { clientId: user.id } }),
      // Regular sessions stop with either account; their held slots are freed.
      this.prisma.bookingSeriesDate.updateMany({
        where: { series: seriesOf(user.id), status: { in: ['held', 'unavailable'] } },
        data: { status: 'released' },
      }),
      this.prisma.bookingSeries.updateMany({
        where: { ...seriesOf(user.id), endedAt: null },
        data: { endedAt: deletedAt, endedBy: 'system' },
      }),
      this.prisma.chefProfile.updateMany({
        where: { userId: user.id },
        data: { isActive: false, isVerified: false },
      }),
    ]);
    return true;
  }

  /**
   * Returns whichever profile row the user actually holds.
   *
   * Resolved from the data rather than from `users.role`: onboarding no longer forces
   * the role to match the profile, so an admin may hold a chef profile while keeping
   * `admin`. Branching on the role would report `none` for that user despite the row
   * existing. The second query only runs when the first misses.
   */
  async getProfileByClerkUserId(clerkUserId: string) {
    const user = await this.ensurePersistedFromClerk(clerkUserId);
    const notificationPreferences = NOTIFICATION_PREFERENCES;

    const chef = await this.prisma.chefProfile.findUnique({
      where: { userId: user.id },
    });
    if (chef) {
      const tierLabels = await chefTierLabels(this.prisma);
      // The showcase address the chef shares (/menu/{citySlug}/{slug}): given
      // once approved, never before.
      const slug = chef.isVerified
        ? ((await ensureChefSlugs(this.prisma, [chef])).get(chef.id) ?? null)
        : null;
      const citySlug = homeCityPage({
        city: chef.city,
        zones: Array.isArray(chef.interventionZones)
          ? (chef.interventionZones as unknown as PageZone[])
          : [],
      });
      return {
        user,
        profileType: 'chef' as const,
        profile: { ...chef, tierLabel: tierLabels[chef.tier], slug, citySlug },
        notificationPreferences,
      };
    }

    const client = await this.prisma.clientProfile.findUnique({
      where: { userId: user.id },
    });
    const check = allergyCheck(client);
    return {
      user,
      profileType: client ? ('client' as const) : ('none' as const),
      profile: client && {
        ...client,
        allergyCheck: check.allergyCheck,
        allergyCheckReasons: check.allergyCheckReasons,
      },
      // The text a client accepts before listing allergies (PUT /me/profile/allergies).
      healthConsent: HEALTH_CONSENT,
      // The booking boxes (CGV art. 5.1), to send back with `consents`.
      contractTerms: CONTRACT_TERMS,
      notificationPreferences,
    };
  }

  async requireOwnChefProfile(
    clerkUserId: string,
  ): Promise<{ id: string; userId: string }> {
    const user = await this.ensurePersistedFromClerk(clerkUserId);
    const chefProfile = await this.prisma.chefProfile.findUnique({
      where: { userId: user.id },
      select: { id: true, userId: true },
    });
    if (!chefProfile) {
      throw new ConflictException(
        'No chef profile yet. Complete `PATCH /me/chef-profile` first.',
      );
    }
    return chefProfile;
  }

  /**
   * Switching profile type after onboarding is deliberately blocked for now; it needs
   * reconciliation of the orphaned profile, bookings, and payouts. Tracked as separate
   * work — the schema already supports both rows existing, so this is the only guard.
   *
   * ponytail: one profile per account. Ceiling: an existing client cannot become a
   * batch cooker without a second account and email (FLOW-01 §10.2). Upgrade path: a
   * client ↔ chef switcher — drop this guard, expose both profiles on `GET /me` — which
   * must ship with a self-dealing guard on bookings and quotes. Decision pending; see
   * `.claude/plans/dual-role-switcher-analysis.md`.
   */
  async assertNoConflictingProfile(
    userId: string,
    target: 'client' | 'chef',
  ): Promise<void> {
    const other =
      target === 'client'
        ? await this.prisma.chefProfile.findUnique({
            where: { userId },
            select: { id: true },
          })
        : await this.prisma.clientProfile.findUnique({
            where: { userId },
            select: { id: true },
          });

    if (other) {
      throw new ConflictException(
        `User already has a ${target === 'client' ? 'chef' : 'client'} profile. ` +
          'Switching profile type is not supported yet.',
      );
    }
  }

  private async resolveUpsertInput(
    clerkUserId: string,
    jwtHints: ClerkJwtHints,
  ): Promise<UpsertFromClerkInput> {
    const clerkUser = await this.fetchClerkUser(clerkUserId);
    return this.mergeUpsertInput(
      clerkUserId,
      clerkUser ? clerkProfileFromBapiUser(clerkUser) : {},
      jwtHints,
    );
  }

  /**
   * The Clerk account, or `null` when Clerk is unconfigured or the lookup fails
   * (deleted user, network…): callers fall back to the JWT hints.
   */
  private async fetchClerkUser(clerkUserId: string) {
    if (!this.clerk.configured) return null;
    try {
      return await this.clerk.getClient().users.getUser(clerkUserId);
    } catch {
      return null;
    }
  }

  private mergeUpsertInput(
    clerkUserId: string,
    profile: ClerkProfileFields,
    jwtHints: ClerkJwtHints,
  ): UpsertFromClerkInput {
    return {
      clerkUserId,
      email: profile.email ?? jwtHints.email,
      fullName: profile.fullName,
      phone: profile.phone,
    };
  }

  private throwMappedClerkError(error: unknown): never {
    if (error && typeof error === 'object' && 'status' in error) {
      const status = (error as { status: number }).status;
      const message =
        error instanceof Error ? error.message : 'Clerk user creation failed.';
      if (status === 409) {
        throw new ConflictException(message);
      }
      if (status === 400 || status === 422) {
        throw new BadRequestException(message);
      }
    }
    throw error;
  }

  /**
   * `GET /me` — identity plus whatever the frontend needs to route the person.
   *
   * Clients and batch cookers sign in at the same place, so until this responds the
   * user is looking at a waiting screen; the frontend gives up after 6 seconds and
   * falls back to the client space. It is therefore deliberately one indexed read
   * with a single join, and nothing else.
   */
  async currentUser(clerkUserId: string, email?: string) {
    // One Clerk read serves both the profile sync and `hasPassword`: there were
    // two in a row, about half of the 500 ms /me took (console sign-in, 10/12).
    const clerkUser = await this.fetchClerkUser(clerkUserId);
    const persisted = await this.upsertFromClerk(
      this.mergeUpsertInput(
        clerkUserId,
        clerkUser ? clerkProfileFromBapiUser(clerkUser) : {},
        { email },
      ),
    );

    const chefProfile =
      persisted.role === UserRole.chef
        ? await this.prisma.chefProfile.findUnique({
            where: { userId: persisted.id },
            select: { id: true, isVerified: true, isActive: true },
          })
        : null;
    // Whether the account has a password yet (FLOW-01 §6: a batch cooker who came
    // through the first-login link has none). `true` when Clerk cannot be read: the
    // flag only shows a "choose a password" screen, and forcing it on everyone
    // during a Clerk outage is worse than skipping it.
    const hasPassword = clerkUser ? Boolean(clerkUser.passwordEnabled) : true;

    return {
      id: persisted.id,
      clerkUserId: persisted.clerkUserId,
      email: persisted.email,
      fullName: persisted.fullName,
      phone: persisted.phone,
      avatarUrl: persisted.avatarUrl,
      role: persisted.role,
      hasPassword,
      chefProfile,
    };
  }
}
