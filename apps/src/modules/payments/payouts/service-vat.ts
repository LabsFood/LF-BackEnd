import { parisMinute } from '../../../common/paris-time';

/** The VAT rate of a prestation from a Paris calendar date on, until the next period. */
export interface VatPeriod {
  /** `YYYY-MM-DD`, Paris. */
  from: string;
  rateBps: number;
}

/** `platform_settings` row holding the rates in force, past and to come. */
export const SERVICE_VAT_KEY = 'service_vat_rates';

/**
 * Only used while the setting is missing or unreadable: home meal preparation sold as a
 * "service à la personne" (https://entreprendre.service-public.gouv.fr/vosdroits/F31596,
 * confirmed by MajorD 25/11/2026). The migration writes the same row.
 */
export const DEFAULT_SERVICE_VAT: readonly VatPeriod[] = [
  { from: '2000-01-01', rateBps: 1000 },
];

const MAX_RATE_BPS = 3000;

/** The periods of a setting, oldest first; the default if any of them is not usable. */
export function serviceVatOf(value: unknown): readonly VatPeriod[] {
  const periods = (value as { periods?: unknown } | null | undefined)?.periods;
  if (!Array.isArray(periods) || periods.length === 0) return DEFAULT_SERVICE_VAT;
  const usable = periods.every((p: Partial<VatPeriod> | null) => {
    const rate = p?.rateBps;
    return (
      typeof p?.from === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(p.from) &&
      !Number.isNaN(Date.parse(p.from)) &&
      Number.isInteger(rate) &&
      rate! >= 0 &&
      rate! <= MAX_RATE_BPS
    );
  });
  if (!usable) return DEFAULT_SERVICE_VAT;
  return (periods as VatPeriod[])
    .map(({ from, rateBps }) => ({ from, rateBps }))
    .sort((a, b) => a.from.localeCompare(b.from));
}

let inForce: readonly VatPeriod[] = DEFAULT_SERVICE_VAT;

/** Called by `DelaySettingsRefresher`, every minute. */
export const setServiceVat = (periods: readonly VatPeriod[]) => {
  inForce = periods;
};

export const serviceVatPeriods = () => inForce;

/**
 * The VAT on a prestation, in basis points, at that instant. A service is taxed at the
 * rate of the day it is paid: pass the payment's date when there is one. A rate frozen on
 * a payout, an invoice or a fee always comes first.
 */
export function serviceVatRateBps(at: Date = new Date()): number {
  const started = inForce.filter((p) => parisMinute(new Date(p.from), 0) <= at);
  return (started.at(-1) ?? inForce[0]).rateBps;
}
