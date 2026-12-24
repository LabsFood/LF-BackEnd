import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as webpush from 'web-push';

import { stackOf } from '../../common/logging/app-logger';
import { PrismaService } from '../../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { isPushEndpoint, type PushNotice } from './domain/push.rules';
import type { SavePushSubscriptionDto } from './dto';

/** Phones and browsers kept per person: past that, the oldest one leaves. */
const MAX_PER_USER = 10;
const SEND_TIMEOUT_MS = 10_000;

/**
 * Notifications on the phone (Web Push). Opt-in, per device: one row per browser that
 * accepted. The payload is encrypted for that browser, Google and Apple only carry it.
 * Off while the VAPID keys are missing: nothing is offered, nothing is sent.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly vapid?: { publicKey: string; privateKey: string; subject: string };

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    config: ConfigService,
  ) {
    const publicKey = config.get<string>('push.vapidPublicKey');
    const privateKey = config.get<string>('push.vapidPrivateKey');
    if (publicKey && privateKey) {
      this.vapid = {
        publicKey,
        privateKey,
        subject: config.get<string>('push.vapidSubject', 'mailto:contact@labsfood.fr'),
      };
    }
  }

  get enabled(): boolean {
    return !!this.vapid;
  }

  /** What the browser needs to subscribe; `null`: the screen offers nothing. */
  settings(): { publicKey: string | null } {
    return { publicKey: this.vapid?.publicKey ?? null };
  }

  /** The endpoint is the device: signed in with another account, it changes hands. */
  async subscribe(clerkUserId: string, dto: SavePushSubscriptionDto): Promise<void> {
    if (!this.vapid) {
      throw new ServiceUnavailableException({
        code: 'PUSH_UNAVAILABLE',
        message: 'Phone notifications are not configured.',
      });
    }
    if (!isPushEndpoint(dto.endpoint)) {
      throw new UnprocessableEntityException({
        code: 'PUSH_ENDPOINT_REFUSED',
        message: 'This address is not a known push service.',
      });
    }
    const userId = await this.userId(clerkUserId);
    const keys = { userId, p256dh: dto.p256dh, auth: dto.auth };
    await this.prisma.pushSubscription.upsert({
      where: { endpoint: dto.endpoint },
      create: { endpoint: dto.endpoint, ...keys },
      update: keys,
    });
    const extra = await this.prisma.pushSubscription.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      skip: MAX_PER_USER,
      select: { id: true },
    });
    if (extra.length) {
      await this.prisma.pushSubscription.deleteMany({
        where: { id: { in: extra.map((s) => s.id) } },
      });
    }
  }

  /** Idempotent: a device already gone is not an error. */
  async unsubscribe(clerkUserId: string, endpoint: string): Promise<void> {
    const userId = await this.userId(clerkUserId);
    await this.prisma.pushSubscription.deleteMany({ where: { endpoint, userId } });
  }

  /**
   * Best effort, never throws: a phone that cannot be reached never undoes what it was
   * about. A device the push service says is gone (404, 410) is forgotten.
   */
  async send(userId: string, notice: PushNotice, ttlSeconds: number): Promise<void> {
    if (!this.vapid) return;
    try {
      const devices = await this.prisma.pushSubscription.findMany({ where: { userId } });
      await Promise.all(devices.map((d) => this.sendTo(d, notice, ttlSeconds)));
    } catch (error) {
      this.logger.error({ event: 'push.failed', tag: notice.tag }, stackOf(error));
    }
  }

  private async sendTo(
    device: { id: string; endpoint: string; p256dh: string; auth: string },
    notice: PushNotice,
    ttlSeconds: number,
  ): Promise<void> {
    try {
      await webpush.sendNotification(
        { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
        JSON.stringify(notice),
        {
          vapidDetails: this.vapid,
          TTL: ttlSeconds,
          urgency: 'high',
          timeout: SEND_TIMEOUT_MS,
        },
      );
    } catch (error) {
      const status = error instanceof webpush.WebPushError ? error.statusCode : null;
      if (status === 404 || status === 410) {
        await this.prisma.pushSubscription.deleteMany({ where: { id: device.id } });
        return;
      }
      // Never the endpoint: whoever holds it knows the device.
      this.logger.warn({ event: 'push.refused', deviceId: device.id, status });
    }
  }

  private async userId(clerkUserId: string): Promise<string> {
    const user =
      (await this.users.findByClerkId(clerkUserId)) ??
      (await this.users.ensurePersistedFromClerk(clerkUserId));
    return user.id;
  }
}
