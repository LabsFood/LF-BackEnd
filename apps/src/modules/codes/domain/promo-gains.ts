import type { PromoCodeKind } from '../../../generated/prisma/client';
import { discountCents } from './codes.rules';

/** The session the console explains a code with. */
export const EXAMPLE_SESSION_TTC_CENTS = 15_000;

/**
 * What a session costs Lab’s Food whoever pays: bank fees, transfer, variable costs
 * (rules of 22/12/2026, « Règles de tarification »). An estimate, shown as one.
 */
export const ESTIMATED_SESSION_COST_CENTS = 728;

export interface PromoGains {
  commissionBps: number;
  clientSavesCents: number;
  chefNetCents: number;
  commissionCents: number;
  reductionHtCents: number;
  feesCents: number;
  leftCents: number;
}

/**
 * Who gains what on the example session. Not rounded: the console shows one session and
 * the whole campaign, and fifty rounded sessions would not add up.
 */
export function promoGains(
  rule: { kind: PromoCodeKind; value: number },
  commissionBps: number,
  vatRateBps: number,
): PromoGains {
  const ht = (cents: number) => (cents * 10_000) / (10_000 + vatRateBps);
  const gross = EXAMPLE_SESSION_TTC_CENTS;
  const commission = (ht(gross) * commissionBps) / 10_000;
  const saves = discountCents(rule, gross);
  const relief = rule.kind === 'commission' ? (commission * rule.value) / 10_000 : 0;
  const reduction = ht(saves) + relief;
  return {
    commissionBps,
    clientSavesCents: saves,
    chefNetCents: ht(gross) - commission + relief,
    commissionCents: commission,
    reductionHtCents: reduction,
    feesCents: ESTIMATED_SESSION_COST_CENTS,
    leftCents: commission - reduction - ESTIMATED_SESSION_COST_CENTS,
  };
}
