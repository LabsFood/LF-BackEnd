import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { setBlockedAccounts } from '../../auth/blocked-accounts';
import { UserRole } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ATTACK_MODE_KEY,
  type AttackMode,
  attackModeOf,
  isRecent,
} from './domain/protection.rules';

const REFRESH_MS = 30_000;
/** How long « is this account new » is remembered. */
const AGE_TTL_MS = 10 * 60_000;
const MAX_REMEMBERED = 5_000;

/**
 * Attack mode and the blocked accounts, held in memory: they are read on every request.
 * Read again every 30 seconds on every replica, and at once on the one that changes them.
 */
@Injectable()
export class ProtectionState implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ProtectionState.name);
  private readonly ages = new Map<string, { isNew: boolean; readAt: number }>();
  private mode: AttackMode | null = null;
  private timer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Attack mode while it is on, else `null`. */
  attackMode(now = new Date()): AttackMode | null {
    return this.mode && this.mode.until > now ? this.mode : null;
  }

  async refresh(): Promise<void> {
    try {
      const [setting, blocked] = await Promise.all([
        this.prisma.platformSetting.findUnique({ where: { key: ATTACK_MODE_KEY } }),
        this.prisma.user.findMany({
          where: { blockedAt: { not: null } },
          select: { clerkUserId: true },
        }),
      ]);
      this.mode = attackModeOf(setting?.value);
      setBlockedAccounts(blocked.map((user) => user.clerkUserId));
    } catch (error) {
      // What was in force stays: a database hiccup unblocks nobody.
      this.logger.warn({ event: 'protection.state_not_read', error: String(error) });
    }
  }

  /**
   * An account created less than 7 days ago, or not known here yet. Never a verified batch
   * cooker nor an admin: the team has checked them. When it cannot be read, not new: a
   * database hiccup must not restrict existing clients.
   */
  async isNewAccount(clerkUserId: string): Promise<boolean> {
    const known = this.ages.get(clerkUserId);
    if (known && Date.now() - known.readAt < AGE_TTL_MS) return known.isNew;
    try {
      const user = await this.prisma.user.findUnique({
        where: { clerkUserId },
        select: {
          createdAt: true,
          role: true,
          chefProfile: { select: { isVerified: true } },
        },
      });
      const isNew =
        !user ||
        (user.role !== UserRole.admin &&
          !user.chefProfile?.isVerified &&
          isRecent(user.createdAt));
      if (this.ages.size >= MAX_REMEMBERED) this.ages.clear();
      this.ages.set(clerkUserId, { isNew, readAt: Date.now() });
      return isNew;
    } catch (error) {
      this.logger.warn({ event: 'protection.age_not_read', error: String(error) });
      return false;
    }
  }
}
