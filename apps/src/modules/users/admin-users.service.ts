import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  BookingStatus,
  Prisma,
  UserRole,
  type ClientProfile,
  type User,
} from '../../generated/prisma/client';
import {
  buildPaginationMeta,
  resolvePageBounds,
  type Paginated,
} from '../../common/dto/pagination.dto';
import { AuditService } from '../../common/audit/audit.service';
import { containsWord, searchWords } from '../../common/search-words';
import { PrismaService } from '../../prisma/prisma.service';
import {
  type ClientActivity,
  DORMANT_AFTER_DAYS,
  ListAdminClientsQueryDto,
} from './dto/admin-client.dto';
import type { AdminUserSort, ListAdminUsersQueryDto } from './dto/list-admin-users.dto';
import { UpdateAdminClientDto } from './dto/profile.dto';

/** Allergies are health data: on the client's page, never in the list (Recettes lot 1). */
const LIST_OMIT = { allergies: true, customAllergies: true } as const;

/** Row of `GET /admin/clients`: a client account and its profile, if any. */
export type AdminClientListItem = {
  user: User;
  clientProfile: Omit<ClientProfile, keyof typeof LIST_OMIT> | null;
  activity: { sessionsCount: number; lastSessionAt: Date | null };
};

/** Clients per `activity` filter, for the same search. */
export type ClientCounts = {
  all: number;
  booked: number;
  never: number;
  dormant: number;
  archived: number;
};

/** Row of `GET /admin/users`: an account, with the id of its client or chef profile. */
export type AdminUserListItem = Pick<
  User,
  | 'id'
  | 'clerkUserId'
  | 'email'
  | 'fullName'
  | 'phone'
  | 'avatarUrl'
  | 'role'
  | 'createdAt'
> & { clientProfileId: string | null; chefProfileId: string | null };

/** A booking that counts as a session: paid, not cancelled nor in dispute. */
const SESSION_STATUSES: BookingStatus[] = [
  BookingStatus.confirmed,
  BookingStatus.shopping,
  BookingStatus.cooking,
  BookingStatus.delivered,
  BookingStatus.completed,
];

const IS_SESSION = {
  status: { in: SESSION_STATUSES },
} satisfies Prisma.BookingWhereInput;

const clientNotFound = () =>
  new NotFoundException({
    code: 'CLIENT_NOT_FOUND',
    message: 'No client profile with this id.',
  });
/**
 * The console's lists of clients and accounts, and the client file it edits.
 */
@Injectable()
export class AdminUsersService {
  private readonly logger = new Logger(AdminUsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * One page of client accounts, newest sign-up first, with the total for the same
   * filters.
   *
   * Reads `users`, not `client_profiles`: a profile only exists once the client has
   * saved their preferences (`PATCH /me/profile`), so listing profiles hid every
   * client who signed up and never did. Those rows carry `clientProfile: null`, and
   * a `status` filter leaves them out since they have no CRM status yet.
   *
   * `findMany` and `count` run in a single transaction so `meta.total` can never
   * disagree with the rows served — otherwise a concurrent signup between the two
   * queries makes the admin table jump a row mid-pagination.
   *
   * `id` breaks ties on `createdAt`: without it Postgres may order rows sharing a
   * timestamp differently per query, so a row could appear on two pages or on none.
   *
   * Each row carries its `activity`, computed from the bookings (05/12/2026): the
   * console showed CRM statuses typed by hand that nobody kept up to date. `counts`
   * gives the console its tabs for the whole base, not just the page it holds.
   */
  async listClients(
    query: ListAdminClientsQueryDto = {},
  ): Promise<Paginated<AdminClientListItem> & { counts: ClientCounts }> {
    const bounds = resolvePageBounds(query);
    const words: Prisma.UserWhereInput[] = searchWords(query.search).map((word) => ({
      OR: [
        { fullName: containsWord(word) },
        { email: containsWord(word) },
        { archivedEmail: containsWord(word) },
      ],
    }));
    const searched: Prisma.UserWhereInput = {
      role: UserRole.client,
      ...(words.length ? { AND: words } : {}),
    };
    // Archived accounts only under their own filter (MajorD 08/12).
    const base: Prisma.UserWhereInput = { ...searched, deletedAt: null };
    const archived: Prisma.UserWhereInput = { ...searched, deletedAt: { not: null } };
    const cutoff = new Date(Date.now() - DORMANT_AFTER_DAYS * 24 * 60 * 60 * 1000);
    const activityWhere: Record<
      Exclude<ClientActivity, 'archived'>,
      Prisma.UserWhereInput
    > = {
      booked: { bookingsAsClient: { some: IS_SESSION } },
      never: { bookingsAsClient: { none: IS_SESSION } },
      dormant: {
        AND: [
          { bookingsAsClient: { some: IS_SESSION } },
          { bookingsAsClient: { none: { ...IS_SESSION, startsAt: { gte: cutoff } } } },
        ],
      },
    };
    const where: Prisma.UserWhereInput = {
      ...(query.activity === 'archived' ? archived : base),
      ...(query.status ? { clientProfile: { status: query.status } } : {}),
      ...(query.activity && query.activity !== 'archived'
        ? { AND: [...words, activityWhere[query.activity]] }
        : {}),
    };

    const [rows, total, all, booked, dormant, archivedCount] =
      await this.prisma.$transaction([
        this.prisma.user.findMany({
          where,
          include: {
            clientProfile: { omit: LIST_OMIT },
            _count: { select: { bookingsAsClient: { where: IS_SESSION } } },
            bookingsAsClient: {
              where: IS_SESSION,
              orderBy: { startsAt: 'desc' },
              take: 1,
              select: { startsAt: true },
            },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: bounds.skip,
          take: bounds.take,
        }),
        this.prisma.user.count({ where }),
        this.prisma.user.count({ where: base }),
        this.prisma.user.count({ where: { AND: [base, activityWhere.booked] } }),
        this.prisma.user.count({ where: { AND: [base, activityWhere.dormant] } }),
        this.prisma.user.count({ where: archived }),
      ]);

    return {
      data: rows.map(({ clientProfile, _count, bookingsAsClient, ...user }) => ({
        user,
        clientProfile,
        activity: {
          sessionsCount: _count.bookingsAsClient,
          lastSessionAt: bookingsAsClient[0]?.startsAt ?? null,
        },
      })),
      meta: buildPaginationMeta(bounds, total),
      counts: { all, booked, never: all - booked, dormant, archived: archivedCount },
    };
  }

  /**
   * One page of accounts of every role, newest first. Admins have no client or chef
   * profile, so this is the only list that shows them. Accounts deleted in Clerk are
   * left out: their row only stays for the bookings, with its personal data blanked.
   * Same transaction and tiebreaker as `listClients`, for the same reasons.
   */
  async listUsers(
    query: ListAdminUsersQueryDto = {},
  ): Promise<Paginated<AdminUserListItem>> {
    const bounds = resolvePageBounds(query);
    const words = searchWords(query.search);
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      ...(query.role ? { role: query.role } : {}),
      ...(words.length
        ? {
            AND: words.map((word) => ({
              OR: [{ fullName: containsWord(word) }, { email: containsWord(word) }],
            })),
          }
        : {}),
    };
    const order = query.order ?? 'asc';
    const sorts: Record<AdminUserSort, Prisma.UserOrderByWithRelationInput> = {
      // An account without a name yet comes last, whatever the direction.
      name: { fullName: { sort: order, nulls: 'last' } },
      email: { email: order },
      role: { role: order },
      createdAt: { createdAt: order },
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        select: {
          id: true,
          clerkUserId: true,
          email: true,
          fullName: true,
          phone: true,
          avatarUrl: true,
          role: true,
          createdAt: true,
          clientProfile: { select: { id: true } },
          chefProfile: { select: { id: true } },
        },
        orderBy: [
          ...(query.sort ? [sorts[query.sort]] : []),
          { createdAt: 'desc' },
          { id: 'desc' },
        ],
        skip: bounds.skip,
        take: bounds.take,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      data: rows.map(({ clientProfile, chefProfile, ...user }) => ({
        ...user,
        clientProfileId: clientProfile?.id ?? null,
        chefProfileId: chefProfile?.id ?? null,
      })),
      meta: buildPaginationMeta(bounds, total),
    };
  }

  /**
   * One client, with the same `activity` as in the list. Opening an archived
   * account is audited (`client.archive_read`): the archive is restricted access.
   */
  async getClientById(id: string, adminClerkUserId?: string) {
    // The profile id, or the account id a booking gives (`booking.client.id`).
    const client = await this.prisma.clientProfile.findFirst({
      where: { OR: [{ id }, { userId: id }] },
      include: {
        user: {
          include: {
            _count: { select: { bookingsAsClient: { where: IS_SESSION } } },
            bookingsAsClient: {
              where: IS_SESSION,
              orderBy: { startsAt: 'desc' },
              take: 1,
              select: { startsAt: true },
            },
          },
        },
      },
    });
    if (!client) throw clientNotFound();
    if (client.user.deletedAt && adminClerkUserId) {
      const admin = await this.prisma.user.findUnique({
        where: { clerkUserId: adminClerkUserId },
        select: { id: true },
      });
      await this.audit.record({
        actorType: 'admin',
        actorUserId: admin?.id ?? null,
        action: 'client.archive_read',
        subjectType: 'user',
        subjectId: client.user.id,
      });
    }
    const { _count, bookingsAsClient, ...user } = client.user;
    return {
      ...client,
      user,
      activity: {
        sessionsCount: _count.bookingsAsClient,
        lastSessionAt: bookingsAsClient[0]?.startsAt ?? null,
      },
    };
  }

  /** An archived account is read-only, for admins too. */
  private async assertNotArchived(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { deletedAt: true },
    });
    if (user?.deletedAt) {
      throw new ConflictException({
        code: 'ACCOUNT_ARCHIVED',
        message: 'This account was deleted and is archived: it can no longer be changed.',
      });
    }
  }

  /**
   * An admin correcting a client's profile on their behalf. Allergies are what the chef
   * cooks around, so who changed what is audited, before and after. The log line names
   * the fields only: diets and allergies are health data.
   */
  async updateClientById(
    id: string,
    payload: UpdateAdminClientDto,
    adminClerkUserId: string,
  ) {
    const fields = Object.keys(payload) as (keyof UpdateAdminClientDto)[];
    const pick = (row: Record<string, unknown>) =>
      Object.fromEntries(fields.map((field) => [field, row[field]]));
    try {
      const [before, admin] = await Promise.all([
        this.prisma.clientProfile.findUnique({ where: { id } }),
        this.prisma.user.findUnique({
          where: { clerkUserId: adminClerkUserId },
          select: { id: true },
        }),
      ]);
      if (!before) throw clientNotFound();
      await this.assertNotArchived(before.userId);

      const updated = await this.prisma.clientProfile.update({
        where: { id },
        data: payload,
        include: { user: true },
      });

      this.logger.log({ event: 'client.profile_updated', clientProfileId: id, fields });
      await this.audit.record({
        actorType: 'admin',
        actorUserId: admin?.id ?? null,
        action: 'client.profile_updated',
        subjectType: 'client_profile',
        subjectId: id,
        metadata: { before: pick(before), after: pick(updated) },
      });
      return updated;
    } catch (error) {
      // Prisma's "no row matched the `where`": a 404, not a 500.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        throw clientNotFound();
      }
      throw error;
    }
  }
}
