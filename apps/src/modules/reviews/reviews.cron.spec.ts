import { PrismaService } from '../../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ReviewsCron } from './reviews.cron';
import { ReviewsMailer } from './reviews.mailer';
import { REVIEW_NOTICE } from './reviews.service';

const ENDS = new Date('2026-11-26T12:00:00.000Z');

function harness(claimed = 1) {
  const prisma = {
    booking: {
      findMany: jest.fn(async () => [
        {
          id: 'b-1',
          status: 'completed',
          endsAt: ENDS,
          clientId: 'client-1',
          reviewInviteSentAt: null,
          reviewReminderSentAt: null,
          client: { email: 'c@x.fr', fullName: 'Sophie Martin' },
          chefProfile: { displayName: 'Amina K.' },
        },
      ]),
      updateMany: jest.fn(async () => ({ count: claimed })),
    },
  };
  const notifications = { notify: jest.fn(async () => ({})) };
  const mailer = { ask: jest.fn(async () => ({ sent: true })) };
  const cron = new ReviewsCron(
    prisma as unknown as PrismaService,
    notifications as unknown as NotificationsService,
    mailer as unknown as ReviewsMailer,
  );
  return { prisma, notifications, mailer, cron };
}

describe('ReviewsCron', () => {
  it('invites the day after: claims it, then mail and bell', async () => {
    const { cron, prisma, notifications, mailer } = harness();
    const now = new Date('2026-11-27T09:30:00Z');

    expect(await cron.run(now)).toEqual({ invite: 1, reminder: 0 });
    expect(prisma.booking.updateMany).toHaveBeenCalledWith({
      where: { id: 'b-1', reviewInviteSentAt: null, review: null },
      data: { reviewInviteSentAt: now },
    });
    expect(notifications.notify).toHaveBeenCalledWith('client-1', REVIEW_NOTICE.invite, {
      type: 'booking',
      id: 'b-1',
    });
    expect(mailer.ask).toHaveBeenCalledWith(
      'invite',
      expect.objectContaining({ bookingId: 'b-1', chefName: 'Amina K.' }),
    );
  });

  it('sends nothing another replica already claimed', async () => {
    const { cron, mailer } = harness(0);
    expect(await cron.run(new Date('2026-11-27T09:30:00Z'))).toEqual({
      invite: 0,
      reminder: 0,
    });
    expect(mailer.ask).not.toHaveBeenCalled();
  });

  it('sends nothing before the day after', async () => {
    const { cron, prisma } = harness();
    await cron.run(new Date('2026-11-26T20:00:00Z'));
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
  });
});
