import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import {
  SERVICE_VAT_KEY,
  serviceVatOf,
  setServiceVat,
} from '../payments/payouts/service-vat';
import {
  DEFAULT_FREEZE_DELAYS,
  FreezeDelays,
  setFreezeDelays,
} from '../bookings/domain/menu-freeze.rules';
import {
  DEFAULT_PROPOSAL_DELAYS,
  ProposalDelays,
  setProposalDelays,
} from '../bookings/domain/proposal.rules';

/**
 * The freeze and proposal delays, adjustable without a deploy (MajorD, 15/12):
 * MajorD changes them from the Supabase notebooks « Délais de gel et de
 * proposition », which write these two `platform_settings` rows.
 *
 * The rules that use them are synchronous and called from views, crons and
 * services alike, so the values are held in memory and read again every minute:
 * a change applies within a minute, on every instance. A missing row, a missing
 * field or a value out of bounds falls back to the default, field by field.
 * The VAT rates of the prestations (`service_vat_rates`) are read the same way.
 */
export const FREEZE_DELAYS_KEY = 'freeze_delays';
export const PROPOSAL_DELAYS_KEY = 'proposal_delays';

/** Hours: from 0 to 14 days. */
const MAX_HOURS = 14 * 24;
const REFRESH_MS = 60_000;

function hoursOf<T extends object>(value: unknown, defaults: T): T {
  const given = (value ?? {}) as Record<string, unknown>;
  const out = { ...defaults } as Record<string, number>;
  for (const key of Object.keys(defaults)) {
    const v = given[key];
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_HOURS) {
      out[key] = v;
    }
  }
  return out as T;
}

export const freezeDelaysOf = (value: unknown): FreezeDelays =>
  hoursOf(value, DEFAULT_FREEZE_DELAYS);

export const proposalDelaysOf = (value: unknown): ProposalDelays => {
  const d = hoursOf(value, DEFAULT_PROPOSAL_DELAYS);
  // The client must have some time to answer, and the deadline must precede the start.
  return d.answerHours > 0 && d.minLeadHours > d.cutoffHours
    ? d
    : DEFAULT_PROPOSAL_DELAYS;
};

@Injectable()
export class DelaySettingsRefresher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DelaySettingsRefresher.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async refresh() {
    try {
      const rows = await this.prisma.platformSetting.findMany({
        where: { key: { in: [FREEZE_DELAYS_KEY, PROPOSAL_DELAYS_KEY, SERVICE_VAT_KEY] } },
      });
      const valueOf = (key: string) => rows.find((r) => r.key === key)?.value;
      setFreezeDelays(freezeDelaysOf(valueOf(FREEZE_DELAYS_KEY)));
      setProposalDelays(proposalDelaysOf(valueOf(PROPOSAL_DELAYS_KEY)));
      setServiceVat(serviceVatOf(valueOf(SERVICE_VAT_KEY)));
    } catch (error) {
      // Keep the values in force: a database hiccup never changes a deadline.
      this.logger.warn({ event: 'settings.delays_not_read', error: String(error) });
    }
  }
}
