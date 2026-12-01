/**
 * What the chef still owes Stripe, in four plain groups the chef space can name, rather
 * than Stripe's field paths. Pure: fed with the account's open requirements.
 */
export type OnboardingGroup = 'business' | 'identity' | 'bank_account' | 'terms';

export const ONBOARDING_GROUPS: OnboardingGroup[] = [
  'business',
  'identity',
  'bank_account',
  'terms',
];

export type OnboardingState =
  /** No connected account yet. */
  | 'none'
  /** Account created, nothing entered in the hosted form. */
  | 'not_started'
  /** Something entered, something still missing. */
  | 'incomplete'
  /** Nothing left for the chef: Stripe is checking. */
  | 'verifying'
  /** Payouts enabled. */
  | 'active';

export interface OnboardingProgress {
  state: OnboardingState;
  /** Groups the chef still has to fill, in display order. */
  missing: OnboardingGroup[];
  /** Missing groups where Stripe rejected what was sent (document unreadable, data mismatch…). */
  withErrors: OnboardingGroup[];
}

interface Entry {
  description?: string | null;
  awaiting_action_from?: string | null;
  errors?: unknown[] | null;
}

/** The group a requirement path belongs to; anything unknown counts as business details. */
export function groupOf(path: string): OnboardingGroup {
  if (path.startsWith('identity.attestations') || path.includes('tos_acceptance'))
    return 'terms';
  if (
    path.includes('external_account') ||
    path.includes('payout_method') ||
    path.includes('bank_account')
  ) {
    return 'bank_account';
  }
  if (
    path.startsWith('representative') ||
    path.startsWith('identity.individual') ||
    path.includes('verification') ||
    path.includes('owners') ||
    path.includes('directors') ||
    path.includes('executives')
  ) {
    return 'identity';
  }
  return 'business';
}

export function onboardingProgress(input: {
  hasAccount: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  entries: Entry[];
}): OnboardingProgress {
  if (!input.hasAccount) return { state: 'none', missing: [], withErrors: [] };

  const byChef = input.entries.filter(
    (e) => e.awaiting_action_from !== 'stripe' && e.description,
  );
  const missingSet = new Set(byChef.map((e) => groupOf(e.description as string)));
  const errorSet = new Set(
    byChef
      .filter((e) => (e.errors?.length ?? 0) > 0)
      .map((e) => groupOf(e.description as string)),
  );
  const missing = ONBOARDING_GROUPS.filter((g) => missingSet.has(g));
  const withErrors = ONBOARDING_GROUPS.filter((g) => errorSet.has(g));

  if (input.payoutsEnabled && missing.length === 0)
    return { state: 'active', missing, withErrors };
  if (missing.length === 0) return { state: 'verifying', missing, withErrors };
  const notStarted =
    !input.detailsSubmitted && missing.length === ONBOARDING_GROUPS.length;
  return { state: notStarted ? 'not_started' : 'incomplete', missing, withErrors };
}
