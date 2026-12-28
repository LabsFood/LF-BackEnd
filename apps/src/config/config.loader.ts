import { resolveAllowedOrigins } from './allowed-origins';

/** Env vars are strings; an unset or unparseable template id stays undefined. */
const optionalNumber = (value?: string): number | undefined => {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};
export const URSSAF_GATEWAY_MODES = [
  'disabled',
  'simulated',
  'manual',
  'sandbox',
  'live',
] as const;
export type UrssafGatewayMode = (typeof URSSAF_GATEWAY_MODES)[number];

/**
 * Both branches share `executeDebit()`; only the moment a `CommissionInvoice` is cut
 * differs, so switching does not rewrite the engine.
 */
export const COMMISSION_DEBIT_TRIGGERS = ['on_payment', 'monthly_batch'] as const;
export type CommissionDebitTrigger = (typeof COMMISSION_DEBIT_TRIGGERS)[number];

export interface AppConfig {
  environment: string;
  debug: boolean;
  api: {
    host: string;
    port: number;
  };
  /**
   * Optional. Without it the messaging rate limit and realtime fan-out stay inside
   * this process, which is right for one instance and for local development.
   */
  redisUrl?: string;
  push: {
    vapidPublicKey?: string;
    vapidPrivateKey?: string;
    vapidSubject: string;
  };
  cors: {
    origins: string[];
  };
  /** `/docs` and `/openapi.json`: the whole map of the API. Never served in production. */
  apiDocs: { enabled: boolean };
  /** Rate limit applied to unauthenticated public writes (candidatures, contact form). */
  registerThrottle: {
    ttlMs: number;
    limit: number;
  };
  /** Rate limit applied to money-moving payment endpoints (intent/CESU/SEPA setup). */
  paymentsThrottle: {
    ttlMs: number;
    limit: number;
  };
  giftCards: {
    /** Every gift card code is worked out from it: losing it loses them all. */
    secret?: string;
  };
  clerk: {
    secretKey?: string;
    webhookSigningSecret?: string;
  };
  stripe: {
    secretKey?: string;
    /** Signing secret of the "Your account" webhook endpoint. */
    webhookSecret?: string;
    /** Signing secret of the "Connected accounts" endpoint (`account.updated`). */
    connectWebhookSecret?: string;
  };
  urssaf: {
    /**
     * `disabled`: the immediate advance is not offered at all. `simulated`: it runs
     * end to end with an admin answering in URSSAF's place. `manual`: an admin enters
     * real requests on the intermediary's online space and records the real answers.
     * `sandbox` and `live` call the URSSAF "tiers de prestation" API (its bac-à-sable,
     * its production), with the same code and different credentials.
     */
    gateway: UrssafGatewayMode;
    /** Base64 AES-256 key for the clients' URSSAF dossiers. */
    kycEncryptionKey?: string;
    /** Credentials and endpoints of the API; set for `sandbox` and `live` only. */
    api: {
      /** Up to and including `/tiersPrestations`, no trailing slash. */
      baseUrl?: string;
      tokenUrl?: string;
      clientId?: string;
      clientSecret?: string;
      /** Sent as the `recouv.application.id` header on every call. */
      applicationId?: string;
      /** Required by the contract, not used by URSSAF: any stable string. */
      idTiersFacturation?: string;
      /** Sandbox only: where the test-book request/response traces are written. */
      traceDir?: string;
    };
  };
  payments: {
    /** Platform commission on the pre-VAT amount, in basis points. 1500 = the
     * contracted 15 % HT; overridable per environment. */
    commissionRateBps: number;
    /** VAT applied on top of the commission, in basis points (2000 = 20 %). */
    commissionVatRateBps: number;
    /** Where Stripe sends a chef whose onboarding link expired. */
    stripeConnectRefreshUrl: string;
    /** Where Stripe sends a chef who finished (or abandoned) onboarding. */
    stripeConnectReturnUrl: string;
    /**
     * When a commission that Stripe could not withhold at charge time (CESU today,
     * avance immédiate later) is invoiced and debited. `on_payment` bills and debits
     * each payment as it settles; `monthly_batch` leaves commissions `pending` for
     * `POST /admin/commission-invoices/run-due` to group per chef and per period.
     */
    commissionDebitTrigger: CommissionDebitTrigger;
    /** The former facture A / facture B + SEPA debit: off unless `LEGACY_INVOICING_ENABLED`. */
    legacyInvoicing: boolean;
    /** `upload`: admins upload each session's invoice (env.validation.ts). */
    invoicingMode: 'generated' | 'upload';
    /** Debit attempts allowed per facture B before an admin has to intervene. */
    commissionDebitMaxAttempts: number;
    /** Numbering prefix of facture B: `<prefix>-<year>-NNNN`. */
    commissionInvoicePrefix: string;
    /** Numbering template of facture A, the client's invoice: `LF-CUSYY-XXXXX`. */
    paymentInvoicePrefix: string;
  };
  /** Approved e-invoicing platform (plateforme agréée). `none` sends nothing. */
  einvoicing: {
    provider: 'none' | 'b2brouter';
    b2brouter: {
      env: 'sandbox' | 'production';
      apiKey: string;
      accountId: string;
    };
  };
  brevo: {
    apiKey?: string;
    senderEmail: string;
    senderName: string;
    /** Base URL of the email layout's images, no trailing slash. */
    assetsUrl: string;
    /** Brevo template ids; an absent id turns that email into a logged no-op. */
    templates: {
      applicationReceived?: number;
      applicationReceivedAdmin?: number;
      documentRejected?: number;
      changesRequested?: number;
      applicationRejected?: number;
      applicationApproved?: number;
      signInLink?: number;
      clientSignInLink?: number;
      documentExpiring?: number;
      chefSuspended?: number;
      sourceChanged?: number;
      contentSuspended?: number;
      contentsSuspended?: number;
      recipeAllergensChanged?: number;
      recipesMigrated?: number;
      newMessage?: number;
      contactReceivedAdmin?: number;
      contactReply?: number;
      quoteRequestChef?: number;
      quoteNeedsChefAdmin?: number;
      quoteOfferClient?: number;
      quoteOfferDeclinedChef?: number;
      quoteClosed?: number;
      bookingConfirmed?: number;
      bookingHoldReminderClient?: number;
      bookingHoldReminderChef?: number;
      bookingRescheduleProposed?: number;
      bookingRescheduleAnswered?: number;
      bookingContractClient?: number;
      bookingWithdrawalAck?: number;
      bookingWithdrawalAdmin?: number;
      bookingRequestChef?: number;
      bookingRequestDeclined?: number;
      bookingCardNotSaved?: number;
      bookingChargeFailed?: number;
      bookingCesuReminder?: number;
      groceriesNotice?: number;
      /** Bell + e-mail for the events nobody must miss (MajorD 06/12). */
      criticalAlert?: number;
      // Budget IA: an admin heads-up when AI spending crosses its alert or its cap.
      aiBudgetAlert?: number;
      // Avis clients: invitation, last-day reminder, report, decision.
      reviewInvite?: number;
      reviewLastDay?: number;
      reviewReportedAdmin?: number;
      bankAccountSaved?: number;
      bankAccountRejected?: number;
      bankAccountToReviewAdmin?: number;
      reviewDecisionChef?: number;
      sessionInvoiceClient?: number;
      chefMonthlyStatement?: number;
      giftCard?: number;
      giftCardBuyer?: number;
      giftCardExpiring?: number;
      reviewDecisionAuthor?: number;
    };
    webhookToken?: string;
  };
  /** Structured stdout logging, read by Railway's log explorer. */
  logging: {
    level: string;
    /** JSON lines in production, human-readable locally. */
    json: boolean;
  };
  chefOnboarding: {
    /**
     * The batch cooking site, for the links in the chef-onboarding emails: sign-in,
     * dossier, dashboard. It must use the same Clerk instance as this API, or the
     * sign-in link is refused.
     */
    publicSiteUrl: string;
    /** Where the internal "new candidature" notification goes. */
    adminNotificationEmail?: string;
  };
  /** The public contact forms and the admin inbox they feed. */
  contact: {
    /** Where the "new contact message" heads-up goes. Unset: no email, the inbox only. */
    notificationEmail?: string;
    /** The admin console, for the link in that email. */
    adminSiteUrl: string;
  };
  google: {
    mapsApiKey?: string;
  };
  supabase: {
    /** Runtime app connection — Supabase pooler (6543) in cloud; direct OK locally. */
    dbUrl: string;
    /** Connections this process keeps to Postgres (`DB_POOL_MAX`). */
    poolMax: number;
    /** Prisma migrate — direct session (5432) on Supabase; falls back to dbUrl locally. */
    migrationDbUrl: string;
    url?: string;
    /** Secret API key (`sb_secret_…`), for Storage. */
    secretKey?: string;
    /** Private bucket holding KYC documents. Never publicly readable. */
    kycBucket: string;
    /** Private bucket holding the files sent in conversations. Never publicly readable. */
    messagingBucket: string;
    /** Private bucket holding the recipes chefs send to the AI import, purged after 30 days. */
    recipeImportsBucket: string;
    /** Private bucket holding the clients' invoices (facture A). Never publicly readable. */
    invoicesBucket: string;
  };
  /**
   * Cloudflare R2, for dish and profile photos (FLOW-02). Optional: without all five, photo
   * routes answer 503 PHOTOS_UNAVAILABLE and the rest of the API is unaffected.
   */
  r2: {
    accountId?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    bucket?: string;
    /** Public address of the bucket (custom domain or r2.dev URL). */
    publicBaseUrl?: string;
  };
}

export const configLoader = (): AppConfig => ({
  environment: process.env.ENVIRONMENT ?? 'development',
  debug: (process.env.DEBUG ?? 'true').toLowerCase() === 'true',
  api: {
    host: process.env.API_HOST ?? '0.0.0.0',
    port: Number(process.env.API_PORT ?? process.env.PORT ?? 8000),
  },
  redisUrl: process.env.REDIS_URL || undefined,
  push: {
    vapidPublicKey: process.env.VAPID_PUBLIC_KEY || undefined,
    vapidPrivateKey: process.env.VAPID_PRIVATE_KEY || undefined,
    vapidSubject: process.env.VAPID_SUBJECT || 'mailto:contact@labsfood.fr',
  },
  cors: {
    origins: resolveAllowedOrigins(process.env.CORS_ORIGINS, process.env.ENVIRONMENT),
  },
  apiDocs: {
    enabled: process.env.API_DOCS_ENABLED
      ? process.env.API_DOCS_ENABLED === 'true'
      : process.env.ENVIRONMENT !== 'production',
  },
  registerThrottle: {
    ttlMs: Number(process.env.REGISTER_THROTTLE_TTL_MS ?? 3_600_000),
    limit: Number(process.env.REGISTER_THROTTLE_LIMIT ?? 5),
  },
  paymentsThrottle: {
    ttlMs: Number(process.env.PAYMENTS_THROTTLE_TTL_MS ?? 60_000),
    limit: Number(process.env.PAYMENTS_THROTTLE_LIMIT ?? 20),
  },

  giftCards: { secret: process.env.GIFT_CARD_SECRET },

  clerk: {
    secretKey: process.env.CLERK_SECRET_KEY,
    webhookSigningSecret: process.env.CLERK_WEBHOOK_SIGNING_SECRET,
  },
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    connectWebhookSecret: process.env.STRIPE_CONNECT_WEBHOOK_SECRET,
  },
  urssaf: {
    // Joi (env.validation.ts) rejects any other value, and `simulated` or `sandbox`
    // beside live Stripe keys.
    gateway: (process.env.URSSAF_GATEWAY ?? 'disabled') as UrssafGatewayMode,
    kycEncryptionKey: process.env.KYC_ENCRYPTION_KEY,
    api: {
      baseUrl: process.env.URSSAF_API_BASE_URL?.replace(/\/+$/, ''),
      tokenUrl: process.env.URSSAF_TOKEN_URL,
      clientId: process.env.URSSAF_CLIENT_ID,
      clientSecret: process.env.URSSAF_CLIENT_SECRET,
      applicationId: process.env.URSSAF_APPLICATION_ID,
      idTiersFacturation: process.env.URSSAF_ID_TIERS_FACTURATION,
      traceDir: process.env.URSSAF_TRACE_DIR,
    },
  },
  payments: {
    commissionRateBps: Number(process.env.PAYMENTS_COMMISSION_RATE_BPS ?? 1500),
    commissionVatRateBps: Number(process.env.PAYMENTS_COMMISSION_VAT_RATE_BPS ?? 2000),
    // Joi (env.validation.ts) rejects any other value and defaults this.
    commissionDebitTrigger: (process.env.PAYMENTS_COMMISSION_DEBIT_TRIGGER ??
      'on_payment') as CommissionDebitTrigger,
    legacyInvoicing: process.env.LEGACY_INVOICING_ENABLED === 'true',
    invoicingMode: process.env.INVOICING_MODE === 'upload' ? 'upload' : 'generated',
    commissionDebitMaxAttempts: Number(
      process.env.PAYMENTS_COMMISSION_DEBIT_MAX_ATTEMPTS ?? 3,
    ),
    commissionInvoicePrefix: process.env.PAYMENTS_COMMISSION_INVOICE_PREFIX ?? 'LF-COM',
    paymentInvoicePrefix: process.env.PAYMENTS_INVOICE_PREFIX ?? 'LF-CUSYY-XXXXX',
    // Port 3005 is batchcooking-web (see config/allowed-origins.ts).
    stripeConnectRefreshUrl:
      process.env.STRIPE_CONNECT_REFRESH_URL ??
      'http://localhost:3005/retour-stripe?vers=/espace-chef/remuneration&stripe=expire',
    stripeConnectReturnUrl:
      process.env.STRIPE_CONNECT_RETURN_URL ??
      'http://localhost:3005/retour-stripe?vers=/espace-chef/remuneration&stripe=retour',
  },
  einvoicing: {
    provider: process.env.EINVOICING_PROVIDER === 'b2brouter' ? 'b2brouter' : 'none',
    b2brouter: {
      env: process.env.B2BROUTER_ENV === 'production' ? 'production' : 'sandbox',
      apiKey: process.env.B2BROUTER_API_KEY ?? '',
      accountId: process.env.B2BROUTER_ACCOUNT_ID ?? '',
    },
  },
  brevo: {
    apiKey: process.env.BREVO_API_KEY,
    senderEmail: process.env.BREVO_SENDER_EMAIL ?? 'noreply@labsfood.com',
    senderName: process.env.BREVO_SENDER_NAME ?? 'LAB’S FOOD',
    assetsUrl: (process.env.BREVO_ASSETS_URL ?? 'https://www.labsfood.fr/email').replace(
      /\/$/,
      '',
    ),
    templates: {
      applicationReceived: optionalNumber(process.env.BREVO_TPL_APPLICATION_RECEIVED),
      applicationReceivedAdmin: optionalNumber(
        process.env.BREVO_TPL_APPLICATION_RECEIVED_ADMIN,
      ),
      documentRejected: optionalNumber(process.env.BREVO_TPL_DOCUMENT_REJECTED),
      changesRequested: optionalNumber(process.env.BREVO_TPL_CHANGES_REQUESTED),
      applicationRejected: optionalNumber(process.env.BREVO_TPL_APPLICATION_REJECTED),
      applicationApproved: optionalNumber(process.env.BREVO_TPL_APPLICATION_APPROVED),
      signInLink: optionalNumber(process.env.BREVO_TPL_SIGN_IN_LINK),
      clientSignInLink: optionalNumber(process.env.BREVO_TPL_CLIENT_SIGN_IN_LINK),
      documentExpiring: optionalNumber(process.env.BREVO_TPL_DOCUMENT_EXPIRING),
      chefSuspended: optionalNumber(process.env.BREVO_TPL_CHEF_SUSPENDED),
      sourceChanged: optionalNumber(process.env.BREVO_TPL_SOURCE_CHANGED),
      contentSuspended: optionalNumber(process.env.BREVO_TPL_CONTENT_SUSPENDED),
      contentsSuspended: optionalNumber(process.env.BREVO_TPL_CONTENTS_SUSPENDED),
      recipeAllergensChanged: optionalNumber(
        process.env.BREVO_TPL_RECIPE_ALLERGENS_CHANGED,
      ),
      recipesMigrated: optionalNumber(process.env.BREVO_TPL_RECIPES_MIGRATED),
      newMessage: optionalNumber(process.env.BREVO_TPL_NEW_MESSAGE),
      contactReceivedAdmin: optionalNumber(process.env.BREVO_TPL_CONTACT_RECEIVED_ADMIN),
      contactReply: optionalNumber(process.env.BREVO_TPL_CONTACT_REPLY),
      quoteRequestChef: optionalNumber(process.env.BREVO_TPL_QUOTE_REQUEST_CHEF),
      quoteNeedsChefAdmin: optionalNumber(process.env.BREVO_TPL_QUOTE_NEEDS_CHEF_ADMIN),
      quoteOfferClient: optionalNumber(process.env.BREVO_TPL_QUOTE_OFFER_CLIENT),
      quoteOfferDeclinedChef: optionalNumber(
        process.env.BREVO_TPL_QUOTE_OFFER_DECLINED_CHEF,
      ),
      quoteClosed: optionalNumber(process.env.BREVO_TPL_QUOTE_CLOSED),
      bookingConfirmed: optionalNumber(process.env.BREVO_TPL_BOOKING_CONFIRMED),
      bookingHoldReminderClient: optionalNumber(
        process.env.BREVO_TPL_BOOKING_HOLD_REMINDER_CLIENT,
      ),
      bookingHoldReminderChef: optionalNumber(
        process.env.BREVO_TPL_BOOKING_HOLD_REMINDER_CHEF,
      ),
      bookingRescheduleProposed: optionalNumber(
        process.env.BREVO_TPL_BOOKING_RESCHEDULE_PROPOSED,
      ),
      bookingRescheduleAnswered: optionalNumber(
        process.env.BREVO_TPL_BOOKING_RESCHEDULE_ANSWERED,
      ),
      bookingContractClient: optionalNumber(
        process.env.BREVO_TPL_BOOKING_CONTRACT_CLIENT,
      ),
      bookingWithdrawalAck: optionalNumber(process.env.BREVO_TPL_BOOKING_WITHDRAWAL_ACK),
      bookingWithdrawalAdmin: optionalNumber(
        process.env.BREVO_TPL_BOOKING_WITHDRAWAL_ADMIN,
      ),
      bookingRequestChef: optionalNumber(process.env.BREVO_TPL_BOOKING_REQUEST_CHEF),
      bookingRequestDeclined: optionalNumber(
        process.env.BREVO_TPL_BOOKING_REQUEST_DECLINED,
      ),
      bookingCardNotSaved: optionalNumber(process.env.BREVO_TPL_BOOKING_CARD_NOT_SAVED),
      bookingChargeFailed: optionalNumber(process.env.BREVO_TPL_BOOKING_CHARGE_FAILED),
      bookingCesuReminder: optionalNumber(process.env.BREVO_TPL_BOOKING_CESU_REMINDER),
      groceriesNotice: optionalNumber(process.env.BREVO_TPL_GROCERIES_NOTICE),
      criticalAlert: optionalNumber(process.env.BREVO_TPL_CRITICAL_ALERT),
      aiBudgetAlert: optionalNumber(process.env.BREVO_TPL_AI_BUDGET_ALERT),
      reviewInvite: optionalNumber(process.env.BREVO_TPL_REVIEW_INVITE),
      reviewLastDay: optionalNumber(process.env.BREVO_TPL_REVIEW_LAST_DAY),
      reviewReportedAdmin: optionalNumber(process.env.BREVO_TPL_REVIEW_REPORTED_ADMIN),
      bankAccountSaved: optionalNumber(process.env.BREVO_TPL_BANK_ACCOUNT_SAVED),
      bankAccountRejected: optionalNumber(process.env.BREVO_TPL_BANK_ACCOUNT_REJECTED),
      sessionInvoiceClient: optionalNumber(process.env.BREVO_TPL_SESSION_INVOICE_CLIENT),
      chefMonthlyStatement: optionalNumber(process.env.BREVO_TPL_CHEF_MONTHLY_STATEMENT),
      giftCard: optionalNumber(process.env.BREVO_TPL_GIFT_CARD),
      giftCardBuyer: optionalNumber(process.env.BREVO_TPL_GIFT_CARD_BUYER),
      giftCardExpiring: optionalNumber(process.env.BREVO_TPL_GIFT_CARD_EXPIRING),
      bankAccountToReviewAdmin: optionalNumber(
        process.env.BREVO_TPL_BANK_ACCOUNT_TO_REVIEW_ADMIN,
      ),
      reviewDecisionChef: optionalNumber(process.env.BREVO_TPL_REVIEW_DECISION_CHEF),
      reviewDecisionAuthor: optionalNumber(process.env.BREVO_TPL_REVIEW_DECISION_AUTHOR),
    },
    /** Recettes lot 6: the secret the Brevo webhook URL carries (`?token=`). */
    webhookToken: process.env.BREVO_WEBHOOK_TOKEN,
  },
  logging: {
    level:
      process.env.LOG_LEVEL ??
      (process.env.ENVIRONMENT === 'production' ? 'info' : 'debug'),
    json:
      (process.env.LOG_JSON ?? String(process.env.ENVIRONMENT === 'production')) ===
      'true',
  },
  chefOnboarding: {
    publicSiteUrl: process.env.PUBLIC_SITE_URL ?? 'https://batchcooking.labsfood.fr',
    adminNotificationEmail: process.env.CHEF_APPLICATION_ADMIN_EMAIL,
  },
  contact: {
    notificationEmail: process.env.CONTACT_NOTIFICATION_EMAIL || undefined,
    adminSiteUrl: process.env.ADMIN_SITE_URL ?? 'https://admin.labsfood.fr',
  },
  google: {
    mapsApiKey: process.env.GOOGLE_MAPS_API_KEY,
  },
  supabase: {
    dbUrl: process.env.SUPABASE_DB_URL ?? '',
    poolMax: Number(process.env.DB_POOL_MAX ?? 30),
    migrationDbUrl:
      process.env.SUPABASE_DB_MIGRATION_URL ??
      process.env.SUPABASE_DB_URL ??
      process.env.DATABASE_URL ??
      '',
    url: process.env.SUPABASE_URL,
    secretKey: process.env.SUPABASE_SECRET_KEY,
    kycBucket: process.env.SUPABASE_KYC_BUCKET ?? 'labsfood-kyc',
    messagingBucket: process.env.SUPABASE_MESSAGING_BUCKET ?? 'labsfood-messages',
    recipeImportsBucket:
      process.env.SUPABASE_RECIPE_IMPORTS_BUCKET ?? 'labsfood-recipe-imports',
    invoicesBucket: process.env.SUPABASE_INVOICES_BUCKET ?? 'labsfood-invoices',
  },
  r2: {
    accountId: process.env.R2_ACCOUNT_ID,
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    bucket: process.env.R2_BUCKET,
    publicBaseUrl: process.env.R2_PUBLIC_BASE_URL,
  },
});
