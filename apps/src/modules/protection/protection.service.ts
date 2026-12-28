import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import {
  buildPaginationMeta,
  type PaginationQueryDto,
  resolvePageBounds,
} from '../../common/dto/pagination.dto';
import { BookingStatus, UserRole } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { TeamAlertsService } from '../notifications/team-alerts.service';
import { AttackWatch } from './attack-watch.service';
import {
  ATTACK_MODE_HOURS,
  ATTACK_MODE_KEY,
  HOUR_MS,
  WATCH_THRESHOLDS,
} from './domain/protection.rules';
import { ProtectionState } from './protection-state.service';

/** What an admin does against an attack: attack mode, and blocking an account. */
@Injectable()
export class ProtectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly state: ProtectionState,
    private readonly watch: AttackWatch,
    private readonly alerts: TeamAlertsService,
    private readonly audit: AuditService,
  ) {}

  /** `GET /admin/protection`. */
  async overview() {
    await this.state.refresh();
    const mode = this.state.attackMode();
    const [setting, counts, heldApplications, blockedAccounts] = await Promise.all([
      this.prisma.platformSetting.findUnique({
        where: { key: ATTACK_MODE_KEY },
        select: { updatedByUserId: true },
      }),
      this.watch.counts(),
      this.prisma.heldChefApplication.count(),
      this.prisma.user.count({ where: { blockedAt: { not: null }, deletedAt: null } }),
    ]);
    const by =
      mode && setting?.updatedByUserId
        ? await this.prisma.user.findUnique({
            where: { id: setting.updatedByUserId },
            select: { fullName: true },
          })
        : null;
    return {
      attackMode: {
        active: mode !== null,
        since: mode?.since ?? null,
        until: mode?.until ?? null,
        by: by?.fullName ?? null,
      },
      lastHour: { counts, thresholds: WATCH_THRESHOLDS },
      heldApplications,
      blockedAccounts,
    };
  }

  /** `PUT /admin/protection/attack-mode`. */
  async setAttackMode(active: boolean, adminUserId: string) {
    await this.state.refresh();
    const current = this.state.attackMode();
    if (!active && !current) return this.overview();

    if (active) {
      const now = new Date();
      const value = {
        since: (current?.since ?? now).toISOString(),
        until: new Date(now.getTime() + ATTACK_MODE_HOURS * HOUR_MS).toISOString(),
      };
      await this.prisma.platformSetting.upsert({
        where: { key: ATTACK_MODE_KEY },
        create: { key: ATTACK_MODE_KEY, value, updatedByUserId: adminUserId },
        update: { value, updatedByUserId: adminUserId },
      });
    } else {
      await this.prisma.platformSetting.deleteMany({ where: { key: ATTACK_MODE_KEY } });
    }
    await this.state.refresh();
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: !active
        ? 'protection.attack_mode_off'
        : current
          ? 'protection.attack_mode_extended'
          : 'protection.attack_mode_on',
      subjectType: 'platform_setting',
    });
    // Not awaited: the switch must answer at once. Extending it tells nobody anything new.
    if (!active || !current) void this.tellTeam(active);
    return this.overview();
  }

  /** `GET /admin/blocked-accounts`, the latest first. */
  async blocked(query: PaginationQueryDto) {
    const bounds = resolvePageBounds(query);
    const where = { blockedAt: { not: null }, deletedAt: null };
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: [{ blockedAt: 'desc' }, { id: 'asc' }],
        skip: bounds.skip,
        take: bounds.take,
        select: {
          id: true,
          fullName: true,
          email: true,
          role: true,
          blockedAt: true,
          blockedReason: true,
          chefProfile: { select: { id: true } },
        },
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      data: rows.map(({ chefProfile, ...row }) => ({
        ...row,
        chefProfileId: chefProfile?.id ?? null,
      })),
      meta: buildPaginationMeta(bounds, total),
    };
  }

  /** `POST /admin/users/:id/block`. A batch cooker's showcase goes offline with it. */
  async block(userId: string, reason: string, adminUserId: string) {
    const user = await this.account(userId);
    if (user.role === UserRole.admin) {
      throw new ConflictException({
        code: 'CANNOT_BLOCK_ADMIN',
        message: 'An admin account cannot be blocked from the console.',
      });
    }
    const blockedAt = user.blockedAt ?? new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { blockedAt, blockedReason: reason },
      }),
      this.prisma.chefProfile.updateMany({
        where: { userId, isActive: true },
        data: { isActive: false },
      }),
    ]);
    await this.state.refresh();
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminUserId,
      action: 'account.blocked',
      subjectType: 'user',
      subjectId: userId,
      metadata: { reason, tookOffline: user.chefProfile?.isActive ?? false },
    });
    return { blockedAt, upcomingBookings: await this.upcomingBookings(userId) };
  }

  /** `POST /admin/users/:id/unblock`. A showcase stays offline until an admin puts it back. */
  async unblock(userId: string, adminUserId: string) {
    const user = await this.account(userId);
    if (user.blockedAt) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { blockedAt: null, blockedReason: null },
      });
      await this.state.refresh();
      await this.audit.record({
        actorType: 'admin',
        actorUserId: adminUserId,
        action: 'account.unblocked',
        subjectType: 'user',
        subjectId: userId,
      });
    }
    return { blockedAt: null };
  }

  private async account(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        role: true,
        deletedAt: true,
        blockedAt: true,
        chefProfile: { select: { isActive: true } },
      },
    });
    if (!user || user.deletedAt) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'No such account, or it was deleted.',
      });
    }
    return user;
  }

  /** Blocking cancels nothing: the team decides for each prestation still to come. */
  private upcomingBookings(userId: string): Promise<number> {
    return this.prisma.booking.count({
      where: {
        OR: [{ clientId: userId }, { chefProfile: { userId } }],
        status: { in: [BookingStatus.pending, BookingStatus.confirmed] },
        startsAt: { gt: new Date() },
      },
    });
  }

  private tellTeam(active: boolean): Promise<void> {
    return this.alerts.send({
      label: active ? 'attack-mode-on' : 'attack-mode-off',
      title: active ? 'Mode attaque activé' : 'Mode attaque désactivé',
      message: active
        ? 'Les candidatures sont mises en attente, les messages de contact arrivent sans e-mail et Artemis est en pause pour les comptes de moins de 7 jours. Les clients existants ne voient aucune différence.'
        : 'Le site fonctionne de nouveau normalement. Pensez aux candidatures mises en attente.',
      note: active ? 'Le mode attaque s’arrête seul au bout de 24 heures.' : undefined,
      path: '/protection',
    });
  }
}
