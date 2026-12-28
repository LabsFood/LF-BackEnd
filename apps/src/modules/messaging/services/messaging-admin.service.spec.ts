import { ConflictException } from '@nestjs/common';

import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { UsersService } from '../../users/users.service';
import { MessagingAdminService } from './messaging-admin.service';
import { MessagingEventsService } from './messaging-events.service';
import { MessagingStorageService } from './messaging-storage.service';
import { MessagingService } from './messaging.service';

describe('MessagingAdminService.markUnread', () => {
  const setup = (conversation: { type: string; adminUnreadCount: number }) => {
    const prisma = { conversation: { update: jest.fn().mockResolvedValue({}) } };
    const messaging = {
      loadConversation: jest.fn().mockResolvedValue({ id: 'conv-1', ...conversation }),
    };
    const events = { publish: jest.fn().mockResolvedValue(undefined) };
    const service = new MessagingAdminService(
      prisma as unknown as PrismaService,
      {} as UsersService,
      messaging as unknown as MessagingService,
      {} as MessagingStorageService,
      events as unknown as MessagingEventsService,
      {} as AuditService,
    );
    return { service, prisma, events };
  };

  it('puts a read support thread back among the unread ones and tells the other admins', async () => {
    const { service, prisma, events } = setup({ type: 'support', adminUnreadCount: 0 });
    await service.markUnread('conv-1');
    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: 'conv-1' },
      data: { adminUnreadCount: 1 },
    });
    expect(events.publish).toHaveBeenCalledTimes(1);
  });

  it('leaves a thread that is already unread as it is', async () => {
    const { service, prisma, events } = setup({ type: 'support', adminUnreadCount: 3 });
    await service.markUnread('conv-1');
    expect(prisma.conversation.update).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('refuses a conversation between a client and a batch cooker', async () => {
    const { service, prisma } = setup({ type: 'chef_client', adminUnreadCount: 0 });
    await expect(service.markUnread('conv-1')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.conversation.update).not.toHaveBeenCalled();
  });
});

describe('MessagingAdminService.list', () => {
  it('searches every thread, by person or by prestation, each word on its own', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const pair = { clientId: 'c1', chefProfileId: 'p1' };
    const service = new MessagingAdminService(
      {
        conversation: { findMany, count: jest.fn().mockResolvedValue(0) },
        booking: {
          findMany: jest.fn(({ where }: { where: { reference: { contains: string } } }) =>
            Promise.resolve(where.reference.contains === 'LF-26' ? [pair] : []),
          ),
        },
      } as never,
      {} as UsersService,
      { pairBookings: jest.fn().mockResolvedValue(new Map()) } as never,
      {} as MessagingStorageService,
      {} as MessagingEventsService,
      {} as AuditService,
    );
    await service.list({ type: 'chef_client', q: 'sophie LF-26' });
    const [{ where }] = findMany.mock.calls[0] as [
      { where: { AND: { OR: Record<string, unknown>[] }[] } },
    ];
    const text = { contains: 'sophie', mode: 'insensitive' };
    expect(where.AND).toHaveLength(2);
    expect(where.AND[0].OR).toContainEqual({
      client: { OR: [{ fullName: text }, { email: text }] },
    });
    expect(where.AND[1].OR).toContainEqual(pair);
  });
});
