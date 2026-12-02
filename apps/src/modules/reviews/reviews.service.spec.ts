import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { ReviewsMailer } from './reviews.mailer';
import { REVIEW_NOTICE, ReviewsService } from './reviews.service';

const ENDS = new Date('2026-11-26T12:00:00.000Z');
const SOON = new Date('2026-11-27T10:00:00.000Z');

const booking = (overrides: Record<string, unknown> = {}) => ({
  id: 'b-1',
  clientId: 'client-1',
  status: 'completed',
  endsAt: ENDS,
  chefProfileId: 'chef-1',
  chefProfile: { userId: 'chef-user', displayName: 'Amina K.' },
  ...overrides,
});

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'r-1',
  bookingId: 'b-1',
  chefProfileId: 'chef-1',
  authorId: 'client-1',
  rating: 4,
  comment: 'Des plats généreux, tout était rangé.',
  status: 'published',
  replyBody: null,
  repliedAt: null,
  reportedAt: null,
  reportReason: null,
  reportDetail: null,
  moderatedAt: null,
  moderationReason: null,
  moderationNote: null,
  createdAt: SOON,
  author: { fullName: 'Sophie Martin' },
  booking: { endsAt: ENDS, reference: 'LF-2026-0142' },
  chefProfile: { displayName: 'Amina K.' },
  ...overrides,
});

function harness(state: { booking?: unknown; existing?: unknown; row?: unknown } = {}) {
  const prisma = {
    booking: {
      findUnique: jest.fn(async () => ('booking' in state ? state.booking : booking())),
    },
    review: {
      findUnique: jest.fn(async (args: { select: Record<string, unknown> }) =>
        'author' in args.select && 'rating' in args.select
          ? (state.row ?? null)
          : (state.existing ?? state.row ?? null),
      ),
      findFirst: jest.fn(async () => ({ id: 'r-1' })),
      create: jest.fn(async () => row()),
      update: jest.fn(async () => row()),
      updateMany: jest.fn(async () => ({ count: 1 })),
      findMany: jest.fn(async () => [row()]),
      count: jest.fn(async () => 1),
      groupBy: jest.fn(async () => []),
    },
    chefProfile: { findFirst: jest.fn(async () => ({ id: 'chef-1' })) },
  };
  const $transaction = jest.fn(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));
  Object.assign(prisma, { $transaction });
  const users = {
    findByClerkId: jest.fn(async () => ({ id: 'client-1' })),
    ensurePersistedFromClerk: jest.fn(),
    chefIdentity: jest.fn(async () => ({ userId: 'chef-user', chefProfileId: 'chef-1' })),
  };
  const notifications = { notify: jest.fn(async () => ({})) };
  const mailer = {
    reported: jest.fn(async () => ({})),
    decision: jest.fn(async () => ({})),
  };
  const audit = { record: jest.fn(async () => undefined) };
  const service = new ReviewsService(
    prisma as unknown as PrismaService,
    users as unknown as UsersService,
    notifications as unknown as NotificationsService,
    mailer as unknown as ReviewsMailer,
    audit as unknown as AuditService,
  );
  return { prisma, users, notifications, mailer, audit, service };
}

describe('ReviewsService', () => {
  describe('create', () => {
    it('publishes at once, tells the batch cooker, journals it', async () => {
      const { service, prisma, notifications, audit } = harness();

      const view = await service.create('clerk', 'b-1', { rating: 4 }, SOON);

      expect(prisma.review.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            bookingId: 'b-1',
            chefProfileId: 'chef-1',
            authorId: 'client-1',
            rating: 4,
            comment: null,
          },
        }),
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        'chef-user',
        REVIEW_NOTICE.received,
        { type: 'review', id: 'r-1' },
        prisma,
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'review.published', actorType: 'client' }),
      );
      expect(view).toMatchObject({ authorFirstName: 'Sophie', verified: true });
      expect(JSON.stringify(view)).not.toContain('Martin');
    });

    it('refuses a prestation that did not take place', async () => {
      const { service } = harness({ booking: booking({ status: 'confirmed' }) });
      await expect(
        service.create('clerk', 'b-1', { rating: 5 }, SOON),
      ).rejects.toMatchObject({
        response: { code: 'BOOKING_NOT_COMPLETED' },
      });
    });

    it('refuses a second review, and one after 30 days', async () => {
      const twice = harness({ existing: { id: 'r-0' } });
      await expect(
        twice.service.create('clerk', 'b-1', { rating: 5 }, SOON),
      ).rejects.toMatchObject({ response: { code: 'ALREADY_REVIEWED' } });
      const late = harness();
      await expect(
        late.service.create(
          'clerk',
          'b-1',
          { rating: 5 },
          new Date('2026-12-27T08:00:00Z'),
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses someone else’s prestation', async () => {
      const { service } = harness({ booking: booking({ clientId: 'someone-else' }) });
      await expect(
        service.create('clerk', 'b-1', { rating: 5 }, SOON),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('reports a missing booking', async () => {
      const { service } = harness({ booking: null });
      await expect(
        service.create('clerk', 'b-1', { rating: 5 }, SOON),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('batch cooker', () => {
    it('replies once', async () => {
      const { service, prisma } = harness({ row: row() });
      await service.reply('clerk', 'r-1', { body: 'Merci Sophie !' }, SOON);
      expect(prisma.review.updateMany).toHaveBeenCalledWith({
        where: { id: 'r-1', chefProfileId: 'chef-1', replyBody: null },
        data: { replyBody: 'Merci Sophie !', repliedAt: SOON },
      });

      prisma.review.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(
        service.reply('clerk', 'r-1', { body: 'Encore' }, SOON),
      ).rejects.toMatchObject({ response: { code: 'ALREADY_REPLIED' } });
    });

    it('reports once, the review staying up, and tells the team', async () => {
      const { service, prisma, mailer } = harness({ row: row() });
      const dto = { reason: 'defamation' as const, detail: 'Je suis arrivée à l’heure.' };

      await service.report('clerk', 'r-1', dto, SOON);

      expect(prisma.review.updateMany).toHaveBeenCalledWith({
        where: { id: 'r-1', chefProfileId: 'chef-1', reportedAt: null },
        data: { reportedAt: SOON, reportReason: 'defamation', reportDetail: dto.detail },
      });
      expect(prisma.review.update).not.toHaveBeenCalled();
      expect(mailer.reported).toHaveBeenCalledWith(
        expect.objectContaining({ chefName: 'Amina K.', reason: 'defamation' }),
      );

      prisma.review.updateMany.mockResolvedValueOnce({ count: 0 });
      await expect(service.report('clerk', 'r-1', dto, SOON)).rejects.toMatchObject({
        response: { code: 'ALREADY_REPORTED' },
      });
    });

    it('never touches a review about someone else', async () => {
      const { service, prisma } = harness({ row: row() });
      prisma.review.findFirst.mockResolvedValueOnce(null as never);
      await expect(
        service.reply('clerk', 'r-9', { body: 'Merci' }, SOON),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.review.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('moderation', () => {
    it('needs a reason to hide', async () => {
      const { service } = harness({ row: row() });
      await expect(
        service.moderate('clerk', 'r-1', { decision: 'hide' }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('hides with a reason, journals it, and tells the author and the batch cooker', async () => {
      const reported = row({ reportedAt: SOON, reportReason: 'defamation' });
      const { service, prisma, mailer, notifications, audit } = harness({
        row: reported,
      });
      prisma.review.findUnique.mockImplementation(
        async (args: { select: Record<string, unknown> }) =>
          'rating' in args.select
            ? reported
            : {
                author: { id: 'client-1', email: 'c@x.fr', fullName: 'Sophie Martin' },
                chefProfile: {
                  user: { id: 'chef-user', email: 'a@x.fr', fullName: 'Amina K' },
                },
              },
      );

      await service.moderate(
        'clerk',
        'r-1',
        { decision: 'hide', reason: 'off_topic', note: 'Hors prestation.' },
        SOON,
      );

      expect(prisma.review.update).toHaveBeenCalledWith({
        where: { id: 'r-1' },
        data: expect.objectContaining({
          status: 'hidden',
          moderationReason: 'off_topic',
          moderatedAt: SOON,
        }),
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'review.hidden', actorType: 'admin' }),
      );
      expect(mailer.decision).toHaveBeenCalledWith(
        'author',
        expect.objectContaining({ hidden: true, reason: 'off_topic' }),
      );
      expect(mailer.decision).toHaveBeenCalledWith(
        'chef',
        expect.objectContaining({ hidden: true }),
      );
      expect(notifications.notify).toHaveBeenCalledTimes(2);
    });
  });

  it('lists a batch cooker’s published reviews only, newest first', async () => {
    const { service, prisma } = harness();
    const page = await service.listForChef('chef-1', {});
    expect(prisma.review.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { chefProfileId: 'chef-1', status: 'published' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );
    expect(page.data[0]).not.toHaveProperty('report');
    expect(page.data[0]).not.toHaveProperty('bookingReference');
    expect(page.summary).toEqual({ rating: null, reviewCount: 0 });
  });
});
