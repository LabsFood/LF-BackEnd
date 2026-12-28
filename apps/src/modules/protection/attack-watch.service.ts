import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SentryCron } from '@sentry/nestjs';

import { AuditService } from '../../common/audit/audit.service';
import { runInJobContext } from '../../common/logging/request-context';
import { PrismaService } from '../../prisma/prisma.service';
import { HitCounter } from '../../redis/hit-counter.service';
import { TeamAlertsService } from '../notifications/team-alerts.service';
import {
  ALERT_EVERY_MS,
  ATTACK_MODE_KEY,
  attackModeOf,
  DAY_MS,
  HOUR_MS,
  isRefusal,
  slotOf,
  WATCH_KINDS,
  WATCH_TEXT,
  WATCH_THRESHOLDS,
  type WatchKind,
} from './domain/protection.rules';
import { ProtectionState } from './protection-state.service';

/** A candidature nobody opened is erased after this long, as an idle dossier is. */
const HELD_DAYS = 180;

const refusedKey = (now?: number) => `refused:${slotOf(HOUR_MS, now)}`;

/**
 * Tells the team when the API is probed or flooded. Refused requests are counted as they
 * are answered; the rest is read from the database every 10 minutes.
 */
@Injectable()
export class AttackWatch {
  private readonly logger = new Logger(AttackWatch.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hits: HitCounter,
    private readonly alerts: TeamAlertsService,
    private readonly audit: AuditService,
    private readonly state: ProtectionState,
  ) {}

  /** For the `onResponse` hook: never throws, never awaited. */
  answered(status: number): void {
    if (!isRefusal(status)) return;
    void this.hits
      .hit(refusedKey(), 2 * HOUR_MS)
      .then((count) => {
        // Equality: only one request is the 300th, whatever the number of replicas.
        if (count === WATCH_THRESHOLDS.refused) return this.alert('refused', count);
      })
      .catch((error: unknown) =>
        this.logger.warn({ event: 'attack.count_failed', error: String(error) }),
      );
  }

  /** The counts of the last hour (since the hour struck, for the refused requests). */
  async counts(now = new Date()): Promise<Record<WatchKind, number>> {
    const since = { createdAt: { gte: new Date(now.getTime() - HOUR_MS) } };
    const [refused, signUps, applications, held, contacts] = await Promise.all([
      this.hits.read(refusedKey(now.getTime())),
      this.prisma.user.count({ where: since }),
      this.prisma.chefApplication.count({ where: since }),
      this.prisma.heldChefApplication.count({ where: since }),
      this.prisma.contactMessage.count({ where: since }),
    ]);
    return { refused, signUps, applications: applications + held, contacts };
  }

  @Cron('0 */10 * * * *', { name: 'attack-watch' })
  @SentryCron('attack-watch', {
    checkinMargin: 5,
    maxRuntime: 5,
    failureIssueThreshold: 3,
  })
  run(): Promise<void> {
    return runInJobContext('attack-watch', async () => {
      const counts = await this.counts();
      for (const kind of WATCH_KINDS) {
        if (counts[kind] >= WATCH_THRESHOLDS[kind]) await this.alert(kind, counts[kind]);
      }
      await this.closeAttackMode();
      await this.prisma.heldChefApplication.deleteMany({
        where: { createdAt: { lt: new Date(Date.now() - HELD_DAYS * DAY_MS) } },
      });
    });
  }

  private async alert(kind: WatchKind, count: number): Promise<void> {
    const claim = await this.hits.hit(
      `alert:${kind}:${slotOf(ALERT_EVERY_MS)}`,
      ALERT_EVERY_MS,
    );
    if (claim > 1) return;
    this.logger.warn({ event: 'attack.threshold_reached', kind, count });
    const [title, message] = WATCH_TEXT[kind](count);
    await this.alerts.send({
      label: 'attack-watch',
      title,
      message,
      note: this.state.attackMode()
        ? 'Le mode attaque est déjà activé.'
        : 'Vous pouvez activer le mode attaque depuis la console.',
      path: '/protection',
    });
  }

  /** The 24 hours are over: the setting goes, and the team is told, once. */
  private async closeAttackMode(): Promise<void> {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: ATTACK_MODE_KEY },
    });
    const mode = attackModeOf(row?.value);
    if (!row || (mode && mode.until > new Date())) return;
    // `updatedAt`: not the one an admin extended meanwhile, and one replica only.
    const { count } = await this.prisma.platformSetting.deleteMany({
      where: { key: ATTACK_MODE_KEY, updatedAt: row.updatedAt },
    });
    if (count === 0) return;
    await this.state.refresh();
    await this.audit.record({
      actorType: 'system',
      action: 'protection.attack_mode_ended',
      subjectType: 'platform_setting',
    });
    await this.alerts.send({
      label: 'attack-mode-ended',
      title: 'Mode attaque terminé',
      message:
        'Les 24 heures sont passées : le site fonctionne de nouveau normalement. Pensez aux candidatures mises en attente.',
      path: '/protection',
    });
  }
}
