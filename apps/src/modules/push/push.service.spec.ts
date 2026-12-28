import type { ConfigService } from '@nestjs/config';
import * as webpush from 'web-push';

import { drainBackground } from '../../common/background';
import type { PrismaService } from '../../prisma/prisma.service';
import type { UsersService } from '../users/users.service';
import { PushService } from './push.service';

jest.mock('web-push', () => ({
  ...jest.requireActual('web-push'),
  sendNotification: jest.fn(),
}));
const sendNotification = webpush.sendNotification as jest.Mock;

const NOTICE = { title: 'T', body: 'B', url: '/x', tag: 't' };
const DEVICE = {
  id: 'd1',
  endpoint: 'https://web.push.apple.com/1',
  p256dh: 'p',
  auth: 'a',
};
const DTO = { endpoint: DEVICE.endpoint, p256dh: 'p', auth: 'a' };

describe('PushService', () => {
  let subs: Record<'findMany' | 'upsert' | 'deleteMany', jest.Mock>;
  const user = {
    findUniqueOrThrow: jest.fn().mockResolvedValue({ pushMutedTopics: ['money'] }),
    findMany: jest.fn().mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }]),
  };
  const build = (keys: Record<string, string>) =>
    new PushService(
      { pushSubscription: subs, user } as unknown as PrismaService,
      {
        findByClerkId: jest.fn().mockResolvedValue({ id: 'u1' }),
      } as unknown as UsersService,
      {
        get: (key: string, fallback?: string) => keys[key] ?? fallback,
      } as unknown as ConfigService,
    );
  const on = () =>
    build({ 'push.vapidPublicKey': 'pub', 'push.vapidPrivateKey': 'priv' });

  beforeEach(() => {
    sendNotification.mockReset().mockResolvedValue({ statusCode: 201 });
    subs = {
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn(),
      deleteMany: jest.fn(),
    };
  });

  it('offers and sends nothing without its keys', async () => {
    const off = build({});
    expect(await off.settings('c')).toEqual({ publicKey: null, mutedTopics: ['money'] });
    off.tellTeam('todo', NOTICE);
    expect(user.findMany).not.toHaveBeenCalled();
    await expect(off.subscribe('c', DTO)).rejects.toMatchObject({ status: 503 });
    await off.send('u1', 'messages', NOTICE, 60);
    expect(subs.findMany).not.toHaveBeenCalled();
  });

  it('refuses an address that is not a push service', async () => {
    await expect(
      on().subscribe('c', { ...DTO, endpoint: 'https://redis.railway.internal/' }),
    ).rejects.toMatchObject({ status: 422 });
    expect(subs.upsert).not.toHaveBeenCalled();
  });

  it('gives a device to whoever signs in on it, and drops the oldest past ten', async () => {
    subs.findMany.mockResolvedValue([{ id: 'old' }]);
    await on().subscribe('c', DTO);
    expect(subs.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { endpoint: DEVICE.endpoint },
        update: { userId: 'u1', p256dh: 'p', auth: 'a' },
      }),
    );
    expect(subs.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['old'] } } });
  });

  it('removes only a device of the caller', async () => {
    await on().unsubscribe('c', DEVICE.endpoint);
    expect(subs.deleteMany).toHaveBeenCalledWith({
      where: { endpoint: DEVICE.endpoint, userId: 'u1' },
    });
  });

  it('forgets a device that is gone, keeps one that only failed, and never throws', async () => {
    subs.findMany.mockResolvedValue([DEVICE, { ...DEVICE, id: 'd2' }]);
    const error = (status: number) =>
      new webpush.WebPushError('no', status, {}, '', DEVICE.endpoint);
    sendNotification.mockRejectedValueOnce(error(410)).mockRejectedValueOnce(error(500));
    await on().send('u1', 'messages', NOTICE, 60);
    expect(subs.deleteMany).toHaveBeenCalledTimes(1);
    expect(subs.deleteMany).toHaveBeenCalledWith({ where: { id: 'd1' } });
  });

  it('leaves out whoever has turned the topic off', async () => {
    await on().send('u1', 'money', NOTICE);
    expect(subs.findMany).toHaveBeenCalledWith({
      where: { userId: 'u1', user: { NOT: { pushMutedTopics: { has: 'money' } } } },
    });
  });

  it('tells each admin, on the topic they chose', async () => {
    subs.findMany.mockResolvedValue([DEVICE]);
    on().tellTeam('todo', NOTICE);
    await drainBackground();
    expect(sendNotification).toHaveBeenCalledTimes(2);
  });
});
