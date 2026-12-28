import type { CesuIssuer } from '../../generated/prisma/client';
import { cesuCollector } from './cesu-collector';
import { sasIdentity } from './sas-identity';

/**
 * Every issuer a French beneficiary can hold a prefinanced CESU account with. Purely
 * informational: none of them is queryable, and `domiserve` runs its own circuit outside
 * the CRCESU.
 */
export const CESU_SUPPORTED_ISSUERS: readonly CesuIssuer[] = [
  'pluxee',
  'edenred',
  'up',
  'bimpli',
  'domiserve',
  'other',
];

/** Prisma `select` for the chef fields a client needs before paying in CESU. */
export const CHEF_CESU_INFO_SELECT = {
  id: true,
  displayName: true,
  cesuEnabled: true,
  immediateAdvanceEnabled: true,
  sapProfile: { select: { acceptsCesu: true } },
  sepaMandate: { select: { status: true } },
} as const;

export type ChefCesuInfoRow = ChefMethodChoice & {
  id: string;
  displayName: string;
  sapProfile: { acceptsCesu: boolean } | null;
  sepaMandate: { status: string } | null;
};

/**
 * What the batch cooker chose to take besides the card (`chef_profiles`, MajorD
 * 08/12/2026). Read under the SAS invoicing; the former invoicing keeps its own opt-in.
 */
export interface ChefMethodChoice {
  cesuEnabled: boolean;
  immediateAdvanceEnabled: boolean;
}

export interface ChefCesuInfo {
  chefProfileId: string;
  chefDisplayName: string;
  acceptsCesu: boolean;
  /** The platform's NAN (`cesu-collector.ts`): the client never pays the batch cooker. */
  payeeNan: string | null;
  /** Who the client pays in CESU (the SAP structure). */
  payeeName: string | null;
  supportedIssuers: CesuIssuer[];
}

/**
 * Whether the commission can be debited from this chef (`sepa-mandates.service.ts`).
 * CESU and the immediate advance never cross Stripe, so their commission can only be
 * collected by direct debit: without an active mandate, neither is offered.
 */
export const mandateActive = (mandate: { status: string } | null | undefined) =>
  mandate?.status === 'active';

/**
 * « Prix net » (26/11/2026): the SAS is the seller, so CESU and the immediate advance
 * are paid to it and the commission is kept back from the batch cooker's payout. No
 * SEPA mandate is needed; the batch cooker only says whether they take each method
 * (`ChefMethodChoice`, MajorD 08/12/2026, on by default). Only the former invoicing
 * (`LEGACY_INVOICING_ENABLED`) debits the commission from the batch cooker and still
 * needs its opt-in and mandate. Read from the environment at call time, like
 * `cesuCollector`.
 */
export const sasCollects = (env: NodeJS.ProcessEnv = process.env) =>
  env.LEGACY_INVOICING_ENABLED?.trim().toLowerCase() !== 'true';

/**
 * CESU is paid to the platform's NAN, so it is offered only when that NAN is configured,
 * and the batch cooker takes it. Under the former invoicing, the batch cooker must
 * accept it there and have an active mandate for the commission.
 */
export const cesuAccepted = (
  sap: { acceptsCesu: boolean } | null | undefined,
  mandate: { status: string } | null | undefined,
  choice: Pick<ChefMethodChoice, 'cesuEnabled'>,
) =>
  Boolean(
    cesuCollector() &&
    (sasCollects() ? choice.cesuEnabled : sap?.acceptsCesu && mandateActive(mandate)),
  );

/**
 * The SAS SAP declaration is configured: every immediate-advance request is made under
 * it, never under the chef's own NOVA (MajorD, 26/11/2026). The chef's NOVA is only
 * checked by the admin when vetting the dossier.
 */
export const sasSapSet = () => Boolean(sasIdentity().sapDeclarationNumber);

/**
 * The immediate advance: the SAS SAP declaration the request is made under, and the
 * batch cooker takes it. Under the former invoicing, instead the batch cooker's URSSAF
 * habilitation (flipped by an admin once the dossier, NOVA included, is checked) and a
 * mandate for the commission.
 */
export const advanceAccepted = (
  sap: { urssafTiersPrestationStatus: string } | null | undefined,
  mandate: { status: string } | null | undefined,
  choice: Pick<ChefMethodChoice, 'immediateAdvanceEnabled'>,
) =>
  sasSapSet() &&
  (sasCollects()
    ? choice.immediateAdvanceEnabled
    : sap?.urssafTiersPrestationStatus === 'active' && mandateActive(mandate));

export function toChefCesuInfo(chef: ChefCesuInfoRow): ChefCesuInfo {
  const acceptsCesu = cesuAccepted(chef.sapProfile, chef.sepaMandate, chef);
  const collector = acceptsCesu ? cesuCollector() : null;
  return {
    chefProfileId: chef.id,
    chefDisplayName: chef.displayName,
    acceptsCesu,
    payeeNan: collector?.nan ?? null,
    payeeName: collector?.name ?? null,
    supportedIssuers: [...CESU_SUPPORTED_ISSUERS],
  };
}

/**
 * The card. Under « prix net » the SAS charges it, so the batch cooker's Stripe account
 * is not needed to pay: their net waits for it (`ChefPayoutsCron`). Only the former
 * invoicing charges on that account, and needs it ready.
 */
export const cardAccepted = (
  chef: {
    stripeAccountId: string | null;
    stripeChargesEnabled: boolean;
    stripePayoutsEnabled: boolean;
  },
  sasSells = sasCollects(),
) =>
  sasSells ||
  Boolean(chef.stripeAccountId && chef.stripeChargesEnabled && chef.stripePayoutsEnabled);

/** Prisma `select` for `offeredMethods`. */
export const OFFERED_METHODS_SELECT = {
  stripeAccountId: true,
  stripeChargesEnabled: true,
  stripePayoutsEnabled: true,
  cesuEnabled: true,
  immediateAdvanceEnabled: true,
  sapProfile: true,
  sepaMandate: { select: { status: true } },
} as const;

/**
 * Which methods a client can choose with this chef at booking (CGV V1 5.1). The advance needs an open URSSAF gateway (`urssaf.gateway`
 * not `disabled`).
 */
export const offeredMethods = (
  chef: ChefMethodChoice & {
    stripeAccountId: string | null;
    stripeChargesEnabled: boolean;
    stripePayoutsEnabled: boolean;
    sapProfile: Parameters<typeof advanceAccepted>[0] &
      Parameters<typeof cesuAccepted>[0];
    sepaMandate: { status: string } | null;
  },
  urssafMode: string,
) => ({
  cb: cardAccepted(chef),
  avance_immediate:
    urssafMode !== 'disabled' && advanceAccepted(chef.sapProfile, chef.sepaMandate, chef),
  cesu: cesuAccepted(chef.sapProfile, chef.sepaMandate, chef),
});
