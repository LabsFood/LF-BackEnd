import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import {
  Paginated,
  buildPaginationMeta,
  resolvePageBounds,
} from '../../common/dto/pagination.dto';
import { containsWord, searchWords } from '../../common/search-words';
import { GeoService } from '../../integrations/geo.service';
import { ChefTier, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { feedInUse } from '../calendar/calendar-feed.service';
import { chefTierLabels } from '../platform-settings/chef-tiers';
import {
  countAwaitingDecision,
  isLiveOnUnreviewedDocument,
  METROPOLITAN_REGIONS,
  toWire,
} from '../chef-onboarding/domain/chef-onboarding.rules';
import { InterventionZoneDto } from '../chef-onboarding/dto/create-chef-application.dto';
import {
  ChefState,
  ChefStateFilter,
  ListAdminChefsQueryDto,
  UpdateChefTierDto,
} from './dto/admin-chefs.dto';
import { CHEF_LEGAL_SELECT, chefLegalIdentity } from './chef-legal.views';
import { assertInterventionZones } from './intervention-zones.check';

const REGION_LABEL = new Map<string, string>(
  METROPOLITAN_REGIONS.map((r) => [r.code, r.label]),
);

const chefNotFound = () =>
  new NotFoundException({
    code: 'CHEF_NOT_FOUND',
    message: 'No batch cooker with this id.',
  });

/** The storefront counts, without loading the rows behind them. */
const CONTENT_COUNTS = {
  select: {
    dishes: { where: { status: 'published' } },
    menus: { where: { status: 'published' } },
  },
} satisfies Prisma.ChefProfileCountOutputTypeDefaultArgs;

const CHEF_SELECT = {
  id: true,
  userId: true,
  displayName: true,
  bio: true,
  city: true,
  serviceRadiusKm: true,
  isActive: true,
  isVerified: true,
  autoSuspendedAt: true,
  tier: true,
  pausedAt: true,
  subscription: { select: { plan: true, billed: true } },
  interventionZones: true,
  sapPath: true,
  // `sapDeclarationNumber` comes with the legal fields below.
  // CGV art. 3.2: the identity clients read, and its gaps.
  ...CHEF_LEGAL_SELECT,
  sapProfile: {
    select: {
      urssafTiersPrestationStatus: true,
      novaCode: true,
    },
  },
  stripeAccountId: true,
  calendarFeed: { select: { lastFetchedAt: true } },
  createdAt: true,
  user: {
    select: {
      fullName: true,
      email: true,
      phone: true,
      avatarUrl: true,
      blockedAt: true,
      blockedReason: true,
    },
  },
  application: {
    select: {
      id: true,
      reference: true,
      status: true,
      interventionZones: true,
      submittedAt: true,
      decidedAt: true,
    },
  },
  // Every version: only the latest of each type says whether one waits for a look.
  documents: { select: { type: true, status: true, version: true } },
  _count: CONTENT_COUNTS,
} satisfies Prisma.ChefProfileSelect;

type ChefRow = Prisma.ChefProfileGetPayload<{ select: typeof CHEF_SELECT }>;

interface BookingCounts {
  upcoming: number;
  completed: number;
}

/** A declared zone, as the candidature form stores it. */
interface StoredZone {
  regionCode?: unknown;
  scope?: unknown;
  cities?: unknown;
}

interface StoredCity {
  name?: unknown;
  dept?: unknown;
  insee?: unknown;
}

/**
 * The exact condition of each state. One place: the list filter, the counts and
 * the `state` on every row all read it, so they cannot disagree.
 */
const STATE_WHERE: Record<ChefStateFilter, Prisma.ChefProfileWhereInput> = {
  online: { isVerified: true, isActive: true },
  offline: { isVerified: true, isActive: false, autoSuspendedAt: null },
  suspended: { isVerified: true, isActive: false, autoSuspendedAt: { not: null } },
  pending: { isVerified: false },
  verified: { isVerified: true },
};

/**
 * A deleted account keeps its row when bookings reference it, emptied of what
 * identified the person. It is not a batch cooker any more: never listed.
 */
const LIVE_ACCOUNT: Prisma.ChefProfileWhereInput = { user: { deletedAt: null } };

/**
 * Every batch cooker of the platform, for the back office.
 *
 * Built on `chef_profiles`, not on candidatures: a profile created before the
 * candidature flow, or by hand, has no candidature and must still be listed.
 */
@Injectable()
export class AdminChefsService {
  private readonly logger = new Logger(AdminChefsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly geo: GeoService,
  ) {}

  async list(
    query: ListAdminChefsQueryDto,
  ): Promise<Paginated<ReturnType<typeof toItem>>> {
    const bounds = resolvePageBounds(query);
    const where = this.where(query);

    const [rows, total] = await Promise.all([
      this.prisma.chefProfile.findMany({
        where,
        select: CHEF_SELECT,
        orderBy:
          query.sort === 'name'
            ? [{ displayName: 'asc' }, { id: 'asc' }]
            : [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: bounds.skip,
        take: bounds.take,
      }),
      this.prisma.chefProfile.count({ where }),
    ]);
    const [bookings, tierLabels] = await Promise.all([
      this.bookingCounts(rows.map((r) => r.id)),
      chefTierLabels(this.prisma),
    ]);

    return {
      data: rows.map((row) => toItem(row, tierLabels, bookings.get(row.id))),
      meta: buildPaginationMeta(bounds, total),
    };
  }

  /** How many batch cookers are in each state: the tabs of the list. */
  async counts(): Promise<Record<ChefState | 'all', number>> {
    const count = (state?: ChefStateFilter) =>
      this.prisma.chefProfile.count({
        where: state ? { AND: [LIVE_ACCOUNT, STATE_WHERE[state]] } : LIVE_ACCOUNT,
      });
    const [all, online, offline, suspended, pending] = await Promise.all([
      count(),
      count('online'),
      count('offline'),
      count('suspended'),
      count('pending'),
    ]);
    return { all, online, offline, suspended, pending };
  }

  async get(id: string) {
    const row = await this.prisma.chefProfile.findFirst({
      where: { AND: [LIVE_ACCOUNT, { id }] },
      select: CHEF_SELECT,
    });
    if (!row) {
      throw new NotFoundException({
        code: 'CHEF_NOT_FOUND',
        message: 'No batch cooker with this id.',
      });
    }
    const yearAgo = new Date(Date.now() - 365 * 24 * 3_600_000);
    const [bookings, tierLabels, moves] = await Promise.all([
      this.bookingCounts([row.id]),
      chefTierLabels(this.prisma),
      // The moves this batch cooker asked for over 12 months (MajorD 17/12): a
      // counter for the team, no automatic sanction.
      this.prisma.bookingReschedule.groupBy({
        by: ['kind'],
        where: {
          proposedByRole: 'chef',
          status: 'accepted',
          decidedAt: { gte: yearAgo },
          booking: { chefProfileId: row.id },
        },
        _count: { _all: true },
      }),
    ]);
    const movesOf = (kind: string) =>
      moves.find((group) => group.kind === kind)?._count._all ?? 0;
    return {
      ...toItem(row, tierLabels, bookings.get(row.id)),
      reschedules12Months: { standard: movesOf('standard'), late: movesOf('late') },
      bio: row.bio,
      serviceRadiusKm: row.serviceRadiusKm,
      sapPath: row.sapPath ? toWire(row.sapPath) : null,
      sapDeclarationNumber: row.sapDeclarationNumber,
      // Set by `PATCH /admin/chefs/{id}/sap-external-status`; null until the batch
      // cooker has declared a SAP route.
      urssafTiersPrestationStatus: row.sapProfile?.urssafTiersPrestationStatus ?? null,
      zones: zonesOf(row),
      // What clients read before booking, and what they cannot yet (never blocks).
      legalIdentity: chefLegalIdentity(row),
      // Whether the integrations are connected, never their identifiers.
      payoutsConnected: row.stripeAccountId !== null,
      // Their calendar app syncs our feed: fetched in the last 7 days.
      calendarConnected: feedInUse(row.calendarFeed?.lastFetchedAt),
      application: row.application
        ? {
            id: row.application.id,
            reference: row.application.reference,
            status: toWire(row.application.status),
            submittedAt: row.application.submittedAt,
            decidedAt: row.application.decidedAt,
          }
        : null,
    };
  }

  /**
   * `PATCH /admin/chefs/{id}/zones`: replaces the zones of an approved batch cooker.
   * The batch cooker does the same for themselves at `PATCH /me/chef-profile/zones`;
   * this one is for the team acting on their behalf. Before approval the zones are
   * the candidature's, changed there.
   */
  async setZones(id: string, zones: InterventionZoneDto[], adminClerkUserId: string) {
    await assertInterventionZones(zones, this.geo);

    const [chef, admin] = await Promise.all([
      this.prisma.chefProfile.findFirst({
        where: { AND: [LIVE_ACCOUNT, { id }] },
        select: { isVerified: true, interventionZones: true },
      }),
      this.prisma.user.findUnique({
        where: { clerkUserId: adminClerkUserId },
        select: { id: true },
      }),
    ]);
    if (!chef) {
      throw new NotFoundException({
        code: 'CHEF_NOT_FOUND',
        message: 'No batch cooker with this id.',
      });
    }
    if (!chef.isVerified) {
      throw new ConflictException({
        code: 'CHEF_NOT_VERIFIED',
        message: 'Not approved yet: the zones are the candidature’s until then.',
      });
    }

    await this.prisma.chefProfile.update({
      where: { id },
      data: { interventionZones: zones as unknown as Prisma.InputJsonValue },
    });
    this.logger.log({
      event: 'chef.zones_changed',
      chefProfileId: id,
      regionCodes: zones.map((zone) => zone.regionCode),
    });
    await this.audit.record({
      actorType: 'admin',
      // AdminGuard has just read the admin's row.
      actorUserId: admin?.id ?? null,
      action: 'chef.zones_changed',
      subjectType: 'chef_profile',
      subjectId: id,
      metadata: { before: chef.interventionZones, after: zones },
    });

    return this.get(id);
  }

  /**
   * `PATCH /admin/chefs/{id}/tier` (Recettes R34). The plan is recorded, not charged: a
   * batch cooker who pays a subscription changes it themselves.
   */
  async setTier(id: string, { tier, plan }: UpdateChefTierDto, adminClerkUserId: string) {
    const [chef, admin] = await Promise.all([
      this.prisma.chefProfile.findFirst({
        where: { AND: [LIVE_ACCOUNT, { id }] },
        select: {
          tier: true,
          pausedAt: true,
          subscription: { select: { plan: true, billed: true } },
        },
      }),
      this.prisma.user.findUnique({
        where: { clerkUserId: adminClerkUserId },
        select: { id: true },
      }),
    ]);
    if (!chef) {
      throw new NotFoundException({
        code: 'CHEF_NOT_FOUND',
        message: 'No batch cooker with this id.',
      });
    }

    if (chef.pausedAt) {
      throw new ConflictException({
        code: 'CHEF_PAUSED',
        message: 'This batch cooker paused their activity.',
      });
    }
    if (chef.subscription?.billed) {
      throw new ConflictException({
        code: 'SUBSCRIPTION_BILLED',
        message: 'This batch cooker pays a subscription: they change it themselves.',
      });
    }

    const recorded = tier === 'tier_2' || tier === 'tier_3' ? (plan ?? null) : null;
    await this.prisma.chefProfile.update({
      where: { id },
      data: {
        tier,
        subscription: {
          upsert: { create: { plan: recorded }, update: { plan: recorded } },
        },
      },
    });
    this.logger.log({
      event: 'chef.tier_changed',
      chefProfileId: id,
      from: chef.tier,
      to: tier,
    });
    await this.audit.record({
      actorType: 'admin',
      // AdminGuard has just read the admin's row.
      actorUserId: admin?.id ?? null,
      action: 'chef.tier_changed',
      subjectType: 'chef_profile',
      subjectId: id,
      metadata: {
        before: chef.tier,
        after: tier,
        planBefore: chef.subscription?.plan ?? null,
        planAfter: recorded,
      },
    });

    return this.get(id);
  }

  /** The clients this batch cooker has dealt with, and those marked as theirs. */
  async ownClients(id: string) {
    const chef = await this.prisma.chefProfile.findFirst({
      where: { AND: [LIVE_ACCOUNT, { id }] },
      select: { userId: true },
    });
    if (!chef) throw chefNotFound();

    const clients = await this.prisma.user.findMany({
      where: {
        deletedAt: null,
        OR: [
          { ownClientOf: { some: { chefProfileId: id } } },
          { bookingsAsClient: { some: { chefProfileId: id } } },
          { quotes: { some: { assignedChefUserId: chef.userId } } },
        ],
      },
      orderBy: [{ fullName: 'asc' }, { email: 'asc' }],
      select: {
        id: true,
        fullName: true,
        email: true,
        ownClientOf: { where: { chefProfileId: id }, select: { createdAt: true } },
      },
    });
    return clients.map((client) => ({
      clientId: client.id,
      fullName: client.fullName,
      email: client.email,
      ownClient: client.ownClientOf.length > 0,
      since: client.ownClientOf[0]?.createdAt ?? null,
    }));
  }

  /**
   * Whether the batch cooker brought this client. Only what is booked or priced from
   * now on takes the new rate: a booking and an offer keep theirs.
   */
  async setOwnClient(
    id: string,
    clientId: string,
    ownClient: boolean,
    adminClerkUserId: string,
  ) {
    const [chef, client, admin] = await Promise.all([
      this.prisma.chefProfile.findFirst({
        where: { AND: [LIVE_ACCOUNT, { id }] },
        select: { userId: true },
      }),
      this.prisma.user.findFirst({
        where: { id: clientId, deletedAt: null },
        select: { id: true },
      }),
      this.prisma.user.findUnique({
        where: { clerkUserId: adminClerkUserId },
        select: { id: true },
      }),
    ]);
    if (!chef) throw chefNotFound();
    if (!client || client.id === chef.userId) {
      throw new NotFoundException({
        code: 'CLIENT_NOT_FOUND',
        message: 'No client with this id.',
      });
    }

    const { count } = ownClient
      ? await this.prisma.chefOwnClient.createMany({
          data: [{ chefProfileId: id, clientId, createdByUserId: admin?.id ?? null }],
          skipDuplicates: true,
        })
      : await this.prisma.chefOwnClient.deleteMany({
          where: { chefProfileId: id, clientId },
        });
    if (count > 0) {
      await this.audit.record({
        actorType: 'admin',
        actorUserId: admin?.id ?? null,
        action: ownClient ? 'chef.own_client_added' : 'chef.own_client_removed',
        subjectType: 'chef_profile',
        subjectId: id,
        metadata: { clientId },
      });
    }
    return this.ownClients(id);
  }

  private where(query: ListAdminChefsQueryDto): Prisma.ChefProfileWhereInput {
    const and: Prisma.ChefProfileWhereInput[] = [LIVE_ACCOUNT];
    if (query.state) and.push(STATE_WHERE[query.state]);

    for (const word of searchWords(query.q)) {
      const contains = containsWord(word);
      and.push({
        OR: [
          { displayName: contains },
          { city: contains },
          { user: { fullName: contains } },
          { user: { email: contains } },
          { application: { reference: contains } },
        ],
      });
    }

    if (query.region) {
      // The zones are copied onto the profile at approval. Before that they only
      // exist on the candidature, so a pending batch cooker is matched there.
      const covers = { array_contains: [{ regionCode: query.region }] };
      and.push({
        OR: [
          { interventionZones: covers },
          { application: { interventionZones: covers } },
        ],
      });
    }
    return { AND: and };
  }

  /** Bookings ahead and done, for a page of batch cookers, in one query. */
  private async bookingCounts(ids: string[]): Promise<Map<string, BookingCounts>> {
    const counts = new Map<string, BookingCounts>();
    if (ids.length === 0) return counts;

    const groups = await this.prisma.booking.groupBy({
      by: ['chefProfileId', 'status'],
      where: { chefProfileId: { in: ids }, status: { not: 'cancelled' } },
      _count: { _all: true },
    });
    for (const group of groups) {
      const entry = counts.get(group.chefProfileId) ?? { upcoming: 0, completed: 0 };
      if (group.status === 'completed') entry.completed += group._count._all;
      else entry.upcoming += group._count._all;
      counts.set(group.chefProfileId, entry);
    }
    return counts;
  }
}

function stateOf(
  row: Pick<ChefRow, 'isVerified' | 'isActive' | 'autoSuspendedAt'>,
): ChefState {
  if (!row.isVerified) return 'pending';
  if (row.isActive) return 'online';
  return row.autoSuspendedAt ? 'suspended' : 'offline';
}

/** The profile's zones once approved, the candidature's until then. */
function storedZones(row: ChefRow): StoredZone[] {
  const own = row.interventionZones;
  if (Array.isArray(own) && own.length > 0) return own as StoredZone[];
  const declared = row.application?.interventionZones;
  return Array.isArray(declared) ? (declared as StoredZone[]) : [];
}

function zonesOf(row: ChefRow) {
  return storedZones(row)
    .filter((zone) => typeof zone.regionCode === 'string')
    .map((zone) => ({
      regionCode: zone.regionCode as string,
      regionLabel:
        REGION_LABEL.get(zone.regionCode as string) ?? (zone.regionCode as string),
      scope: zone.scope === 'cities' ? ('cities' as const) : ('region' as const),
      // Whole, as stored: what is read here goes back as is to `PATCH …/zones`.
      cities: Array.isArray(zone.cities)
        ? (zone.cities as StoredCity[])
            .filter((city) => typeof city?.name === 'string')
            .map((city) => ({
              name: city.name as string,
              dept: typeof city.dept === 'string' ? city.dept : null,
              insee: typeof city.insee === 'string' ? city.insee : null,
            }))
            .sort((a, b) => a.name.localeCompare(b.name, 'fr'))
        : [],
    }))
    .sort((a, b) => a.regionLabel.localeCompare(b.regionLabel, 'fr'));
}

function toItem(
  row: ChefRow,
  tierLabels: Record<ChefTier, string>,
  bookings?: BookingCounts,
) {
  return {
    /** The batch cooker page id (`chefProfile.id`): the `{id}` of every `/admin/chefs/…` route. */
    id: row.id,
    /** The account id, for the routes that address the person. */
    userId: row.userId,
    displayName: row.displayName,
    fullName: row.user.fullName,
    email: row.user.email,
    phone: row.user.phone,
    avatarUrl: row.user.avatarUrl,
    city: row.city,
    state: stateOf(row),
    isVerified: row.isVerified,
    isActive: row.isActive,
    autoSuspendedAt: row.autoSuspendedAt,
    /** The account is blocked: every request is refused, whatever `state` says. */
    blockedAt: row.user.blockedAt,
    blockedReason: row.user.blockedReason,
    /** Recettes R34: the code, and the name an admin gave it. */
    tier: row.tier,
    tierLabel: tierLabels[row.tier],
    /** Off by their own choice; `state` then reads `offline`. */
    pausedAt: row.pausedAt,
    subscription: {
      plan: row.subscription?.plan ?? null,
      billed: row.subscription?.billed ?? false,
    },
    // Back online on a replacement document nobody has reviewed yet.
    reactivatedPendingReview: isLiveOnUnreviewedDocument(row, row.documents),
    // Sent and not looked at yet. Once approved, a batch cooker leaves the
    // candidature queue: a renewal is reviewed from here.
    pendingDocuments: countAwaitingDecision(row.documents),
    regions: zonesOf(row).map((zone) => ({
      code: zone.regionCode,
      label: zone.regionLabel,
    })),
    /** CGV art. 3.2: everything a client must read before booking is filled. */
    legalIdentityComplete: chefLegalIdentity(row).missing.length === 0,
    application: row.application
      ? {
          id: row.application.id,
          reference: row.application.reference,
          status: toWire(row.application.status),
        }
      : null,
    counts: {
      publishedDishes: row._count.dishes,
      publishedMenus: row._count.menus,
      upcomingBookings: bookings?.upcoming ?? 0,
      completedBookings: bookings?.completed ?? 0,
    },
    createdAt: row.createdAt,
  };
}
