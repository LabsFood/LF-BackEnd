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
