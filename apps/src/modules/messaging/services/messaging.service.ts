import { trackWork } from '../../../common/background';
import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { stackOf } from '../../../common/logging/app-logger';
import { Prisma, User, UserRole } from '../../../generated/prisma/client';
import { BrevoService } from '../../../integrations/brevo.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { allergyLabels } from '../../allergies/domain/allergies.rules';
import { kitchenView } from '../../users/domain/kitchen.rules';
import { messageNotice } from '../../push/domain/push.rules';
import { PushService } from '../../push/push.service';
import { UsersService } from '../../users/users.service';
import {
  detectContact,
  detectSplitContact,
  maskContact,
} from '../domain/contact-detector';
import {
  DEFAULT_MESSAGE_PAGE_SIZE,
  MAX_MESSAGE_PAGE_SIZE,
  PairBooking,
  currentBooking,
  isWritable,
  shortName,
} from '../domain/messaging.rules';
import {
  CreateAttachmentUploadDto,
  ListMessagesQueryDto,
  SendMessageDto,
} from '../dto/messaging.dto';
import type {
  AdminMessageView,
  AttachmentView,
  BookingSummary,
  ClientCardView,
  ConversationDetailView,
  ConversationView,
  CounterpartView,
  MessagePage,
  MessageView,
  SenderRole,
} from '../messaging.types';
import { MessagingEventsService } from './messaging-events.service';
import { MessagingRateLimiter } from './messaging-rate-limiter';
import { MessagingStorageService } from './messaging-storage.service';
import { homeCityPage, type PageZone } from '../../dishes/domain/city-pages.rules';

export const SUPPORT_NAME = 'Support Lab’s Food';

/** A phone switched off longer than this finds the message in the app. */
const MESSAGE_PUSH_TTL_S = 24 * 3600;

/** A custom request the two sides may still talk about. */
/** A number sent in pieces is looked for among the sender's last messages of this window. */
const SPLIT_WINDOW_MS = 6 * 60 * 60 * 1000;
const SPLIT_MAX_MESSAGES = 12;

const OPEN_REQUEST = ['submitted', 'in_review', 'quoted', 'declined'] as const;

const PERSON = {
  id: true,
  fullName: true,
  email: true,
  phone: true,
  avatarUrl: true,
  role: true,
  deletedAt: true,
} satisfies Prisma.UserSelect;

const MESSAGE_INCLUDE = {
  attachments: true,
  sender: { select: { fullName: true } },
} satisfies Prisma.MessageInclude;

/** Newest first, with the id as a tie-break so a page boundary is never ambiguous. */
const NEWEST_FIRST = [
  { createdAt: 'desc' },
  { id: 'desc' },
] satisfies Prisma.MessageOrderByWithRelationInput[];

export const CONVERSATION_INCLUDE = {
  client: { select: PERSON },
  chefProfile: {
    select: {
      id: true,
      displayName: true,
      // The showcase a client opens from the thread header.
      isVerified: true,
      isActive: true,
      publicSlug: true,
      city: true,
      interventionZones: true,
      user: { select: PERSON },
    },
  },
  // A batch cooker writing to support: the console opens their file by profile id.
  supportUser: { select: { ...PERSON, chefProfile: { select: { id: true } } } },
  messages: { orderBy: NEWEST_FIRST, take: 1, include: MESSAGE_INCLUDE },
} satisfies Prisma.ConversationInclude;

export type LoadedConversation = Prisma.ConversationGetPayload<{
  include: typeof CONVERSATION_INCLUDE;
}>;
export type LoadedMessage = Prisma.MessageGetPayload<{ include: typeof MESSAGE_INCLUDE }>;

type Membership = { role: SenderRole; unreadCount: number };

/** Who is posting. An admin writes as the team, whatever the thread. */
export interface Sender {
  userId: string;
  role: SenderRole;
  isAdmin: boolean;
}

const notFound = () =>
  new NotFoundException({
    code: 'CONVERSATION_NOT_FOUND',
    message: 'Conversation not found.',
  });

/**
 * Conversations as their participants use them, and the one place a message is
 * posted from (`postMessage`), whoever posts it.
 *
 * One access rule: a conversation the caller does not take part in answers 404,
 * on a read as on a write, so its existence is never confirmed to a stranger.
 */
@Injectable()
export class MessagingService {
  private readonly logger = new Logger(MessagingService.name);
  /** The team's mailbox, alerted when a support thread gets a message. */
  private readonly teamEmail?: string;
  private readonly adminSiteUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly storage: MessagingStorageService,
    private readonly rateLimiter: MessagingRateLimiter,
    private readonly events: MessagingEventsService,
    private readonly brevo: BrevoService,
    config: ConfigService,
    private readonly push: PushService,
  ) {
    this.teamEmail = config.get<string>('contact.notificationEmail') || undefined;
    this.adminSiteUrl = config
      .get<string>('contact.adminSiteUrl', 'https://admin.labsfood.fr')
      .replace(/\/$/, '');
  }

  // ── Participant routes ────────────────────────────────────────────────────

  async listMine(clerkUserId: string): Promise<ConversationView[]> {
    const user = await this.me(clerkUserId);
    const memberships = await this.prisma.conversationParticipant.findMany({
      where: { userId: user.id },
      include: { conversation: { include: CONVERSATION_INCLUDE } },
      orderBy: [
        { conversation: { lastMessageAt: { sort: 'desc', nulls: 'last' } } },
        { createdAt: 'desc' },
      ],
    });
    const conversations = memberships.map((m) => m.conversation);
    const [bookings, requests] = await Promise.all([
      this.pairBookings(conversations),
      this.openRequestPairs(conversations),
    ]);
    const now = new Date();
    return memberships.map((m) =>
      this.toView(
        m.conversation,
        m,
        bookings.get(m.conversationId) ?? [],
        now,
        requests.has(m.conversationId),
      ),
    );
  }

  async unreadCount(clerkUserId: string): Promise<{ total: number }> {
    const user = await this.me(clerkUserId);
    const sum = await this.prisma.conversationParticipant.aggregate({
      where: { userId: user.id },
      _sum: { unreadCount: true },
    });
    return { total: sum._sum.unreadCount ?? 0 };
  }

  /**
   * The thread between the client and the batch cooker of one of the caller's
   * bookings, created on first use.
   */
  async openForBooking(
    clerkUserId: string,
    bookingId: string,
  ): Promise<ConversationDetailView> {
    const user = await this.me(clerkUserId);
    const booking = await this.prisma.booking.findFirst({
      where: {
        id: bookingId,
        OR: [{ clientId: user.id }, { chefProfile: { userId: user.id } }],
      },
      select: { clientId: true, chefProfileId: true, status: true },
    });
    if (!booking) {
      throw new NotFoundException({
        code: 'BOOKING_NOT_FOUND',
        message: 'Booking not found.',
      });
    }
    if (booking.status === 'cancelled') {
      throw new ConflictException({
        code: 'BOOKING_CANCELLED',
        message: 'A cancelled booking does not open a conversation.',
      });
    }
    const id = await this.ensurePair(booking.clientId, booking.chefProfileId);
    return this.detailFor(user.id, id);
  }

  /**
   * The thread between the client of a custom request and the batch cooker it is
   * with, before an offer is accepted: an allergy warning on an offer invites the
   * two to talk (decision of 15/11). The same pair thread as their bookings.
   */
  async openForQuote(
    clerkUserId: string,
    quoteId: string,
  ): Promise<ConversationDetailView> {
    const user = await this.me(clerkUserId);
    const quote = await this.prisma.quote.findFirst({
      where: {
        id: quoteId,
        assignedChefUserId: { not: null },
        OR: [{ clientId: user.id }, { assignedChefUserId: user.id }],
      },
      select: { clientId: true, assignedChefUserId: true, status: true },
    });
    const chef = quote?.assignedChefUserId
      ? await this.prisma.chefProfile.findUnique({
          where: { userId: quote.assignedChefUserId },
          select: { id: true },
        })
      : null;
    if (!quote || !chef) {
      throw new NotFoundException({
        code: 'QUOTE_NOT_FOUND',
        message: 'Request not found.',
      });
    }
    if (quote.status === 'cancelled' || quote.status === 'closed') {
      throw new ConflictException({
        code: 'QUOTE_CLOSED',
        message: 'A withdrawn or closed request does not open a conversation.',
      });
    }
    const id = await this.ensurePair(quote.clientId, chef.id);
    return this.detailFor(user.id, id);
  }

  /** The caller's thread with the Lab's Food team, created on first use. */
  async openSupport(clerkUserId: string): Promise<ConversationDetailView> {
    const user = await this.me(clerkUserId);
    if (user.role === UserRole.admin) {
      throw new ForbiddenException({
        code: 'ADMIN_USES_BACK_OFFICE',
        message: 'Admins answer support threads from /admin/conversations.',
      });
    }
    const id = await this.ensureSupport(user);
    return this.detailFor(user.id, id);
  }

  async getMine(clerkUserId: string, id: string): Promise<ConversationDetailView> {
    const user = await this.me(clerkUserId);
    return this.detailFor(user.id, id);
  }

  async listMessages(
    clerkUserId: string,
    id: string,
    query: ListMessagesQueryDto,
  ): Promise<MessagePage<MessageView>> {
    const user = await this.me(clerkUserId);
    const { conversation } = await this.loadForParticipant(user.id, id);
    const masked = await this.isMasked(conversation);
    const page = await this.pageMessages(id, query);
    return {
      data: page.data.map((m) => toMessageView(m, masked)),
      nextCursor: page.nextCursor,
    };
  }

  async sendMessage(
    clerkUserId: string,
    id: string,
    dto: SendMessageDto,
  ): Promise<MessageView> {
    const user = await this.me(clerkUserId);
    // Before anything is read: a flood is refused without touching the database.
    await this.rateLimiter.assertCanSend(user.id);
    const { conversation, membership } = await this.loadForParticipant(user.id, id);
    const { message, masked } = await this.postMessage(
      conversation,
      { userId: user.id, role: membership.role, isAdmin: false },
      dto,
    );
    return toMessageView(message, masked);
  }

  async markRead(clerkUserId: string, id: string): Promise<void> {
    const user = await this.me(clerkUserId);
    const { membership } = await this.loadForParticipant(user.id, id);
    await this.prisma.conversationParticipant.update({
      where: { conversationId_userId: { conversationId: id, userId: user.id } },
      data: { unreadCount: 0, lastReadAt: new Date() },
    });
    if (membership.unreadCount > 0) {
      // The same person on another tab or device: its badge follows.
      void this.events.publish({
        userIds: [user.id],
        toUsers: { event: 'conversation.updated', data: { conversationId: id } },
        toAdmins: null,
      });
    }
  }

  async createUploadUrl(clerkUserId: string, id: string, dto: CreateAttachmentUploadDto) {
    const user = await this.me(clerkUserId);
    const { conversation } = await this.loadForParticipant(user.id, id);
    await this.assertWritable(conversation);
    return this.storage.createUploadUrl(id, user.id, dto.mimeType, dto.sizeBytes);
  }

  async attachmentDownloadUrl(clerkUserId: string, id: string, attachmentId: string) {
    const user = await this.me(clerkUserId);
    await this.loadForParticipant(user.id, id);
    return this.downloadUrl(id, attachmentId);
  }

  // ── Shared with the admin service ─────────────────────────────────────────

  /**
   * Posts one message. The only writer of `messages`, for participants and admins
   * alike, in this order: the thread is open, the message is not a retry, it has
   * content, its files really exist, contact details are detected, everything is
   * stored in one transaction, and only then is anyone told.
   */
  async postMessage(
    conversation: LoadedConversation,
    sender: Sender,
    dto: SendMessageDto,
  ): Promise<{ message: LoadedMessage; masked: boolean }> {
    const bookings = await this.bookingsOf(conversation);
    const now = new Date();
    const masked = conversation.type === 'chef_client';

    if (dto.clientMessageId) {
      const existing = await this.findByClientMessageId(
        conversation.id,
        sender.userId,
        dto.clientMessageId,
      );
      if (existing) return { message: existing, masked };
    }

    if (!sender.isAdmin) await this.assertOpen(conversation, bookings, now);

    const body = (dto.body ?? '').trim();
    const refs = dto.attachments ?? [];
    if (!body && refs.length === 0) {
      throw new UnprocessableEntityException({
        code: 'EMPTY_MESSAGE',
        message: 'A message needs a text or a file.',
      });
    }

    const attachments = await Promise.all(
      refs.map(async (ref) => {
        const storagePath = this.storage.pathFor(
          conversation.id,
          sender.userId,
          ref.uploadId,
        );
        const stat = await this.storage.statObject(storagePath);
        return { storagePath, fileName: ref.fileName, ...stat };
      }),
    );

    // The team is not policed, and a support thread hides nothing.
    const policed = !sender.isAdmin && conversation.type === 'chef_client';
    let contactDetected = policed && detectContact(body);
    // A number sent in pieces: this message completes it, so the earlier ones are flagged too.
    let fragmentIds: string[] = [];
    if (policed && !contactDetected) {
      const recent = await this.prisma.message.findMany({
        where: {
          conversationId: conversation.id,
          senderUserId: sender.userId,
          createdAt: { gte: new Date(now.getTime() - SPLIT_WINDOW_MS) },
        },
        orderBy: { createdAt: 'desc' },
        take: SPLIT_MAX_MESSAGES,
        select: { id: true, body: true },
      });
      const count = detectSplitContact(recent.map((m) => m.body).reverse(), body);
      contactDetected = count > 0;
      fragmentIds = recent.slice(0, count).map((m) => m.id);
    }
    const toTeam = conversation.type === 'support' && !sender.isAdmin;

    let message: LoadedMessage;
    let alertTeam = false;
    try {
      message = await this.prisma.$transaction(async (tx) => {
        const created = await tx.message.create({
          data: {
            conversationId: conversation.id,
            senderUserId: sender.userId,
            senderRole: sender.role,
            body,
            contactDetected,
            clientMessageId: dto.clientMessageId ?? null,
            createdAt: now,
            attachments: {
              create: attachments.map((a) => ({
                conversationId: conversation.id,
                uploaderUserId: sender.userId,
                ...a,
              })),
            },
          },
          include: MESSAGE_INCLUDE,
        });
        if (fragmentIds.length) {
          await tx.message.updateMany({
            where: { id: { in: fragmentIds } },
            data: { contactDetected: true },
          });
        }
        const updated = await tx.conversation.update({
          where: { id: conversation.id },
          data: {
            lastMessageAt: now,
            ...(contactDetected ? { contactFlaggedAt: now } : {}),
            ...(toTeam ? { adminUnreadCount: { increment: 1 } } : {}),
          },
        });
        // One email per burst: only the message that makes a read thread unread.
        alertTeam = toTeam && updated.adminUnreadCount === 1;
        await tx.conversationParticipant.updateMany({
          where: { conversationId: conversation.id, userId: { not: sender.userId } },
          data: { unreadCount: { increment: 1 } },
        });
        // Writing in a thread is having read it.
        await tx.conversationParticipant.updateMany({
          where: { conversationId: conversation.id, userId: sender.userId },
          data: { unreadCount: 0, lastReadAt: now },
        });
        return created;
      });
    } catch (error) {
      // Two identical sends raced: the unique index let one through. Serve it.
      const winner =
        dto.clientMessageId && isUniqueViolation(error)
          ? await this.findByClientMessageId(
              conversation.id,
              sender.userId,
              dto.clientMessageId,
            )
          : null;
      if (!winner) throw error;
      return { message: winner, masked };
    }

    void this.events.publish({
      userIds: participantIds(conversation),
      toUsers: {
        event: 'message.created',
        data: {
          conversationId: conversation.id,
          message: toMessageView(message, masked),
        },
      },
      toAdmins: {
        event: 'message.created',
        data: { conversationId: conversation.id, message: toAdminMessageView(message) },
      },
    });
    if (alertTeam) void trackWork(this.alertTeam(conversation, message.body));
    void trackWork(this.pushToOthers(conversation, sender));

    return { message, masked };
  }

  /** On the phone of whoever did not write it. Says who, never what. */
  private async pushToOthers(conversation: LoadedConversation, sender: Sender) {
    if (!this.push.enabled) return;
    try {
      const others = await this.prisma.conversationParticipant.findMany({
        where: { conversationId: conversation.id, userId: { not: sender.userId } },
        select: { userId: true, user: { select: { role: true } } },
      });
      await Promise.all(
        others.map(({ userId, user }) => {
          // The account's role: in a support thread the participant's says nothing.
          const role = user.role === 'chef' ? 'chef' : 'client';
          const senderName =
            sender.isAdmin || conversation.type === 'support'
              ? SUPPORT_NAME
              : role === 'client'
                ? (conversation.chefProfile?.displayName ?? 'Votre batch cooker')
                : shortName(conversation.client?.fullName);
          return this.push.send(
            userId,
            'messages',
            messageNotice({
              conversationId: conversation.id,
              senderName,
              role,
            }),
            MESSAGE_PUSH_TTL_S,
          );
        }),
      );
    } catch (error) {
      this.logger.error(
        { event: 'message.push_failed', conversationId: conversation.id },
        stackOf(error),
      );
    }
  }

  /**
   * A dated line from Lab's Food in a client ↔ batch cooker thread (MajorD 06/12): an
   * event both must see where they talk, groceries cancelled or a dish replaced. No
   * sender (`support`, no user), unread for both, never policed, never emailed here:
   * the caller sends its own alert.
   */
  async postNotice(clientId: string, chefProfileId: string, body: string): Promise<void> {
    const conversationId = await this.ensurePair(clientId, chefProfileId);
    const now = new Date();
    const message = await this.prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: {
          conversationId,
          senderUserId: null,
          senderRole: 'support',
          body,
          createdAt: now,
        },
        include: MESSAGE_INCLUDE,
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: now },
      });
      await tx.conversationParticipant.updateMany({
        where: { conversationId },
        data: { unreadCount: { increment: 1 } },
      });
      return created;
    });
    const conversation = await this.loadConversation(conversationId);
    void this.events.publish({
      userIds: participantIds(conversation),
      toUsers: {
        event: 'message.created',
        data: { conversationId, message: toMessageView(message, true) },
      },
      toAdmins: {
        event: 'message.created',
        data: { conversationId, message: toAdminMessageView(message) },
      },
    });
  }

  /**
   * A message from someone to the team, in their support thread, as if they had typed
   * it: the team reads it in the console inbox and gets the usual email. Used by the
   * batch cooker's « Signaler un problème » on a prestation (MajorD 06/12).
   */
  async writeToTeam(user: Pick<User, 'id' | 'role'>, body: string): Promise<void> {
    const id = await this.ensureSupport(user);
    const conversation = await this.loadConversation(id);
    await this.postMessage(
      conversation,
      {
        userId: user.id,
        role: user.role === UserRole.chef ? 'chef' : 'client',
        isAdmin: false,
      },
      { body },
    );
  }

  /**
   * Best-effort heads-up to the team's mailbox: the message is in the support
   * inbox whether or not this email leaves. No Reply-To: the answer belongs in the
   * thread, where the person reads it.
   */
  private async alertTeam(conversation: LoadedConversation, body: string): Promise<void> {
    const person = conversation.supportUser;
    if (!person) return;
    this.push.tellTeam('messages', {
      title: 'Message à l’équipe',
      body: `${shortName(person.fullName)} vous a écrit.`,
      url: `/messagerie?c=${conversation.id}`,
      tag: `message-${conversation.id}`,
    });
    if (!this.teamEmail) return;
    try {
      await this.brevo.sendTemplate({
        templateId: this.brevo.templates.contactReceivedAdmin,
        to: { email: this.teamEmail },
        label: 'support-message-admin',
        params: {
          name: person.fullName ?? person.email,
          email: person.email,
          phone: person.phone ?? '',
          subject:
            body
              .split('\n')
              .find((line) => line.trim())
              ?.trim()
              .slice(0, 120) ?? 'Fichier joint',
          message: body,
          site: `la messagerie support (${person.role === UserRole.chef ? 'batch cooker' : 'client'})`,
          inboxUrl: `${this.adminSiteUrl}/messagerie?c=${conversation.id}`,
        },
      });
    } catch (error) {
      this.logger.error(
        { event: 'messaging.support_alert_failed', conversationId: conversation.id },
        stackOf(error),
      );
    }
  }

  async loadConversation(id: string): Promise<LoadedConversation> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id },
      include: CONVERSATION_INCLUDE,
    });
    if (!conversation) throw notFound();
    return conversation;
  }

  /** One page of a thread, oldest first, from the newest or from above a cursor. */
  async pageMessages(
    conversationId: string,
    query: ListMessagesQueryDto,
  ): Promise<MessagePage<LoadedMessage>> {
    const limit = Math.min(
      MAX_MESSAGE_PAGE_SIZE,
      Math.max(1, query.limit ?? DEFAULT_MESSAGE_PAGE_SIZE),
    );
    if (query.before) {
      // A cursor from another thread would otherwise page from the wrong place.
      const anchor = await this.prisma.message.findFirst({
        where: { id: query.before, conversationId },
        select: { id: true },
      });
      if (!anchor) {
        throw new UnprocessableEntityException({
          code: 'INVALID_CURSOR',
          message: '`before` is not a message of this conversation.',
        });
      }
    }
    const rows = await this.prisma.message.findMany({
      where: { conversationId },
      orderBy: NEWEST_FIRST,
      take: limit + 1,
      ...(query.before ? { cursor: { id: query.before }, skip: 1 } : {}),
      include: MESSAGE_INCLUDE,
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const oldest = page[page.length - 1];
    return {
      data: [...page].reverse(),
      nextCursor: hasMore ? oldest.id : null,
    };
  }

  /** The bookings between the two people of each `chef_client` conversation. */
  async pairBookings(
    conversations: Pick<LoadedConversation, 'id' | 'clientId' | 'chefProfileId'>[],
  ): Promise<Map<string, PairBooking[]>> {
    const pairs = conversations.filter((c) => c.clientId && c.chefProfileId);
    const byConversation = new Map<string, PairBooking[]>();
    if (pairs.length === 0) return byConversation;

    const rows = await this.prisma.booking.findMany({
      where: {
        status: { not: 'cancelled' },
        OR: pairs.map((c) => ({
          clientId: c.clientId as string,
          chefProfileId: c.chefProfileId as string,
        })),
      },
      select: {
        id: true,
        reference: true,
        status: true,
        startsAt: true,
        endsAt: true,
        clientId: true,
        chefProfileId: true,
      },
    });
    const key = (clientId: string, chefProfileId: string) =>
      `${clientId}:${chefProfileId}`;
    const byPair = new Map<string, PairBooking[]>();
    for (const row of rows) {
      const list = byPair.get(key(row.clientId, row.chefProfileId)) ?? [];
      list.push(row as PairBooking);
      byPair.set(key(row.clientId, row.chefProfileId), list);
    }
    for (const c of pairs) {
      byConversation.set(
        c.id,
        byPair.get(key(c.clientId as string, c.chefProfileId as string)) ?? [],
      );
    }
    return byConversation;
  }

  /**
   * The `chef_client` conversations whose two people still have a custom request
   * open between them (not accepted, withdrawn nor closed): they may talk before an
   * offer is accepted, about a dish or an allergy (decision of 15/11).
   */
  async openRequestPairs(
    conversations: Pick<LoadedConversation, 'id' | 'clientId' | 'chefProfile'>[],
  ): Promise<Set<string>> {
    const pairs = conversations.filter((c) => c.clientId && c.chefProfile);
    const open = new Set<string>();
    if (pairs.length === 0) return open;
    const rows = await this.prisma.quote.findMany({
      where: {
        status: { in: [...OPEN_REQUEST] },
        OR: pairs.map((c) => ({
          clientId: c.clientId as string,
          assignedChefUserId: c.chefProfile!.user.id,
        })),
      },
      select: { clientId: true, assignedChefUserId: true },
    });
    for (const c of pairs) {
      if (
        rows.some(
          (r) =>
            r.clientId === c.clientId && r.assignedChefUserId === c.chefProfile!.user.id,
        )
      ) {
        open.add(c.id);
      }
    }
    return open;
  }

  async bookingsOf(conversation: LoadedConversation): Promise<PairBooking[]> {
    return (await this.pairBookings([conversation])).get(conversation.id) ?? [];
  }

  /**
   * Get-or-create the thread of a (client, batch cooker) pair, and return its id.
   * Also the entry point for the booking flow once it confirms a booking.
   */
  async ensurePair(clientId: string, chefProfileId: string): Promise<string> {
    const chef = await this.prisma.chefProfile.findUnique({
      where: { id: chefProfileId },
      select: { userId: true },
    });
    if (!chef) throw notFound();
    if (chef.userId === clientId) {
      throw new ConflictException({
        code: 'SAME_PERSON',
        message: 'A conversation needs two different people.',
      });
    }
    const where = { clientId_chefProfileId: { clientId, chefProfileId } };
    return this.getOrCreate(where, {
      type: 'chef_client',
      clientId,
      chefProfileId,
      participants: {
        create: [
          { userId: clientId, role: 'client' },
          { userId: chef.userId, role: 'chef' },
        ],
      },
    });
  }

  /** Get-or-create someone's thread with the team, and return its id. */
  async ensureSupport(user: Pick<User, 'id' | 'role'>): Promise<string> {
    return this.getOrCreate(
      { supportUserId: user.id },
      {
        type: 'support',
        supportUserId: user.id,
        participants: {
          create: [
            { userId: user.id, role: user.role === UserRole.chef ? 'chef' : 'client' },
          ],
        },
      },
    );
  }

  /**
   * Two people opening the same thread at the same moment both miss it and both
   * insert: the unique index refuses the second, which then reads the first.
   */
  private async getOrCreate(
    where: Prisma.ConversationWhereUniqueInput,
    create: Prisma.ConversationUncheckedCreateInput,
  ): Promise<string> {
    const existing = await this.prisma.conversation.findUnique({
      where,
      select: { id: true },
    });
    if (existing) return existing.id;
    try {
      const created = await this.prisma.conversation.create({
        data: create,
        select: { id: true },
      });
      return created.id;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const winner = await this.prisma.conversation.findUnique({
        where,
        select: { id: true },
      });
      if (!winner) throw error;
      return winner.id;
    }
  }

  async downloadUrl(conversationId: string, attachmentId: string) {
    const attachment = await this.prisma.messageAttachment.findFirst({
      where: { id: attachmentId, conversationId },
      select: { storagePath: true },
    });
    if (!attachment) {
      throw new NotFoundException({
        code: 'ATTACHMENT_NOT_FOUND',
        message: 'Attachment not found.',
      });
    }
    return this.storage.createDownloadUrl(attachment.storagePath);
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  /**
   * The local row for a Clerk subject. Read first: `ensurePersistedFromClerk`
   * calls Clerk on every use, which a chat cannot afford per message.
   */
  private async me(clerkUserId: string): Promise<User> {
    return (
      (await this.users.findByClerkId(clerkUserId)) ??
      this.users.ensurePersistedFromClerk(clerkUserId)
    );
  }

  private async loadForParticipant(
    userId: string,
    id: string,
  ): Promise<{ conversation: LoadedConversation; membership: Membership }> {
    const membership = await this.prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId: id, userId } },
      include: { conversation: { include: CONVERSATION_INCLUDE } },
    });
    if (!membership) throw notFound();
    return { conversation: membership.conversation, membership };
  }

  private async detailFor(userId: string, id: string): Promise<ConversationDetailView> {
    const { conversation, membership } = await this.loadForParticipant(userId, id);
    const [bookings, requests] = await Promise.all([
      this.bookingsOf(conversation),
      this.openRequestPairs([conversation]),
    ]);
    const view = this.toView(
      conversation,
      membership,
      bookings,
      new Date(),
      requests.has(conversation.id),
    );
    return { ...view, clientCard: await this.clientCard(conversation, membership) };
  }

  /** The household a batch cooker cooks for. Never the street address. */
  private async clientCard(
    conversation: LoadedConversation,
    membership: Membership,
  ): Promise<ClientCardView | null> {
    if (
      conversation.type !== 'chef_client' ||
      membership.role !== 'chef' ||
      !conversation.clientId
    ) {
      return null;
    }
    const profile = await this.prisma.clientProfile.findUnique({
      where: { userId: conversation.clientId },
    });
    if (!profile) return null;
    return {
      city: profile.addressCity,
      householdAdults: profile.householdAdults,
      householdKids: profile.householdKids,
      allergies: allergyLabels(profile),
      dietaryPreferences: profile.dietaryPreferences,
      kitchenNotes: profile.kitchenNotes,
      kitchen: kitchenView(profile),
    };
  }

  private async isMasked(conversation: LoadedConversation): Promise<boolean> {
    if (conversation.type !== 'chef_client') return false;
    return true;
  }

  private async assertWritable(conversation: LoadedConversation): Promise<void> {
    await this.assertOpen(conversation, await this.bookingsOf(conversation), new Date());
  }

  private async assertOpen(
    conversation: LoadedConversation,
    bookings: PairBooking[],
    now: Date,
  ): Promise<void> {
    if (writable(conversation, bookings, now)) return;
    // Read only when no prestation keeps it open: an open custom request may.
    const requests = await this.openRequestPairs([conversation]);
    if (!writable(conversation, bookings, now, requests.has(conversation.id))) {
      throw new ConflictException({
        code: 'CONVERSATION_READ_ONLY',
        message:
          'This conversation is closed: no prestation is ahead or recent. ' +
          'Write to support instead.',
      });
    }
  }

  private findByClientMessageId(
    conversationId: string,
    senderUserId: string,
    clientMessageId: string,
  ): Promise<LoadedMessage | null> {
    return this.prisma.message.findFirst({
      where: { conversationId, senderUserId, clientMessageId },
      include: MESSAGE_INCLUDE,
    });
  }

  private toView(
    conversation: LoadedConversation,
    membership: Membership,
    bookings: PairBooking[],
    now: Date,
    openRequest = false,
  ): ConversationView {
    const masked = conversation.type === 'chef_client';
    const last = conversation.messages[0];
    return {
      id: conversation.id,
      type: conversation.type,
      viewerRole: membership.role,
      counterpart: counterpartOf(conversation, membership.role),
      booking: toBookingSummary(currentBooking(bookings, now)),
      writable: writable(conversation, bookings, now, openRequest),
      // Kept so existing clients still parse the view: contacts are never released.
      contactReleased: false,
      contactReleaseAt: null,
      lastMessage: last ? toMessageView(last, masked) : null,
      lastMessageAt: conversation.lastMessageAt,
      unreadCount: membership.unreadCount,
      createdAt: conversation.createdAt,
    };
  }
}

// ── Pure helpers ────────────────────────────────────────────────────────────

/** A support thread is always open; a client thread follows its bookings. */
function writable(
  conversation: LoadedConversation,
  bookings: PairBooking[],
  now: Date,
  openRequest = false,
): boolean {
  if (conversation.type === 'support') return !conversation.supportUser?.deletedAt;
  // Nobody answers from a deleted account.
  if (conversation.client?.deletedAt || conversation.chefProfile?.user.deletedAt) {
    return false;
  }
  // A custom request still being discussed keeps the thread open (15/11).
  return openRequest || isWritable(bookings, now);
}

function counterpartOf(
  conversation: LoadedConversation,
  viewerRole: SenderRole,
): CounterpartView {
  if (conversation.type === 'support') {
    return {
      role: 'support',
      name: SUPPORT_NAME,
      avatarUrl: null,
      phone: null,
      showcasePath: null,
    };
  }
  if (viewerRole === 'client') {
    const chef = conversation.chefProfile;
    return {
      role: 'chef',
      name: chef?.displayName ?? 'Batch cooker',
      avatarUrl: chef?.user.avatarUrl ?? null,
      phone: null,
      showcasePath: chef ? showcasePathOf(chef) : null,
    };
  }
  const client = conversation.client;
  return {
    role: 'client',
    name: shortName(client?.fullName),
    avatarUrl: client?.avatarUrl ?? null,
    phone: null,
    showcasePath: null,
  };
}

/**
 * Where the site serves a batch cooker's showcase, as `GET /chefs/by-slug/:slug`
 * finds it: listed (verified and active) with a slug already given. The slug is
 * never minted here; a chef who has none yet simply has no link.
 */
function showcasePathOf(
  chef: NonNullable<LoadedConversation['chefProfile']>,
): string | null {
  if (!chef.isVerified || !chef.isActive || !chef.publicSlug) return null;
  if (chef.user.deletedAt) return null;
  const citySlug = homeCityPage({
    city: chef.city,
    zones: Array.isArray(chef.interventionZones)
      ? (chef.interventionZones as unknown as PageZone[])
      : [],
  });
  return citySlug ? `/menu/${citySlug}/${chef.publicSlug}` : null;
}

export function participantIds(conversation: LoadedConversation): string[] {
  if (conversation.type === 'support') {
    return conversation.supportUserId ? [conversation.supportUserId] : [];
  }
  return [conversation.clientId, conversation.chefProfile?.user.id].filter(
    (id): id is string => Boolean(id),
  );
}

export function toBookingSummary(booking: PairBooking | null): BookingSummary | null {
  if (!booking) return null;
  return {
    id: booking.id,
    reference: booking.reference,
    status: booking.status,
    startsAt: booking.startsAt,
    endsAt: booking.endsAt,
  };
}

function toAttachmentViews(message: LoadedMessage): AttachmentView[] {
  return message.attachments.map((a) => ({
    id: a.id,
    fileName: a.fileName,
    mimeType: a.mimeType,
    sizeBytes: a.sizeBytes,
  }));
}

/** What a participant reads. `masked`: the thread's contact details are not released. */
export function toMessageView(message: LoadedMessage, masked: boolean): MessageView {
  const hide = masked && message.contactDetected;
  // Nothing found alone: the message is a piece of a split number, hide its digits.
  const hidden = hide ? maskContact(message.body) : message.body;
  return {
    id: message.id,
    conversationId: message.conversationId,
    senderRole: message.senderRole,
    body: hide && hidden === message.body ? maskContact(message.body, true) : hidden,
    contactMasked: hide,
    attachments: toAttachmentViews(message),
    clientMessageId: message.clientMessageId,
    createdAt: message.createdAt,
  };
}

/** What an admin reads: the text as written. */
export function toAdminMessageView(message: LoadedMessage): AdminMessageView {
  return {
    id: message.id,
    conversationId: message.conversationId,
    senderRole: message.senderRole,
    body: message.body,
    contactDetected: message.contactDetected,
    senderName: message.sender?.fullName ?? null,
    attachments: toAttachmentViews(message),
    clientMessageId: message.clientMessageId,
    createdAt: message.createdAt,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
