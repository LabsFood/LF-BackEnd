import type { UrssafGatewayMode } from '../../../config/config.loader';

/** An admin records URSSAF's answers: in place of URSSAF (simulated), relaying what
 * the intermediary's online space shows (manual), or overriding what the API said or
 * left pending (sandbox, live: decided 08/12/2026). Never while the advance is off. */
export const adminMayAnswer = (mode: UrssafGatewayMode): boolean => mode !== 'disabled';

/** In manual mode the admin starts each commission debit from the chef's
 * transactions summary, so a payment marked paid does not debit on its own. */
export const commissionDueAutomatically = (mode: UrssafGatewayMode): boolean =>
  mode !== 'manual';

/** Requests really go to URSSAF's API: its bac-à-sable or its production. */
export const callsUrssaf = (mode: UrssafGatewayMode): boolean =>
  mode === 'sandbox' || mode === 'live';
