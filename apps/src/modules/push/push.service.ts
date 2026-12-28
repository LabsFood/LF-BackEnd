import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as webpush from 'web-push';

import { trackWork } from '../../common/background';
import { stackOf } from '../../common/logging/app-logger';
import { UserRole } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { isPushEndpoint, type PushNotice, type PushTopic } from './domain/push.rules';
import type { SavePushSubscriptionDto } from './dto';

/** Phones and browsers kept per person: past that, the oldest one leaves. */
const MAX_PER_USER = 10;
const SEND_TIMEOUT_MS = 10_000;
const DEFAULT_TTL_S = 24 * 3600;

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

  /** What the browser needs to subscribe (`null`: the screen offers nothing), and the choices. */
  async settings(
    clerkUserId: string,
  ): Promise<{ publicKey: string | null; mutedTopics: string[] }> {
    const { pushMutedTopics } = await this.prisma.user.findUniqueOrThrow({
      where: { id: await this.userId(clerkUserId) },
      select: { pushMutedTopics: true },
    });
    return { publicKey: this.vapid?.publicKey ?? null, mutedTopics: pushMutedTopics };
  }

  /** One statement, so two switches moved at once both count. */
  async setTopic(clerkUserId: string, topic: PushTopic, enabled: boolean): Promise<void> {
    const userId = await this.userId(clerkUserId);
    await this.prisma.$executeRaw`
      UPDATE "users" SET "push_muted_topics" =
        array_remove("push_muted_topics", ${topic}::varchar)
        || CASE WHEN ${enabled} THEN ARRAY[]::varchar[] ELSE ARRAY[${topic}::varchar] END
      WHERE "id" = ${userId}::uuid
    `;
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
   * about. A device the push service says is gone (404, 410) is forgotten. Nothing leaves
   * on a topic the person has turned off.
   */
  async send(
    userId: string,
    topic: PushTopic,
    notice: PushNotice,
    ttlSeconds = DEFAULT_TTL_S,
  ): Promise<void> {
    if (!this.vapid) return;
    try {
      const devices = await this.prisma.pushSubscription.findMany({
        where: { userId, user: { NOT: { pushMutedTopics: { has: topic } } } },
      });
      await Promise.all(devices.map((d) => this.sendTo(d, notice, ttlSeconds)));
    } catch (error) {
      this.logger.error({ event: 'push.failed', tag: notice.tag }, stackOf(error));
    }
  }

  /** By their profile, for whoever does not hold the account. In the background, never throws. */
  tellChef(chefProfileId: string, topic: PushTopic, notice: PushNotice): void {
    if (!this.vapid) return;
    void trackWork(
      this.prisma.chefProfile
        .findUnique({ where: { id: chefProfileId }, select: { userId: true } })
        .then((chef) => chef && this.send(chef.userId, topic, notice))
        .catch((error: unknown) =>
          this.logger.error(
            { event: 'push.chef_failed', tag: notice.tag },
            stackOf(error),
          ),
        ),
    );
  }

  /** To every admin who turned it on in the console. In the background, never throws. */
  tellTeam(topic: PushTopic, notice: PushNotice): void {
    if (!this.vapid) return;
    void trackWork(
      this.prisma.user
        .findMany({
          where: {
            role: UserRole.admin,
            deletedAt: null,
            pushSubscriptions: { some: {} },
          },
          select: { id: true },
        })
        .then((admins) => Promise.all(admins.map((a) => this.send(a.id, topic, notice))))
        .catch((error: unknown) =>
          this.logger.error(
            { event: 'push.team_failed', tag: notice.tag },
            stackOf(error),
          ),
        ),
    );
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
