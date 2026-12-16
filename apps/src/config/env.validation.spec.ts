import { envValidationSchema } from './env.validation';

const REQUIRED = {
  SUPABASE_DB_URL: 'postgres://localhost:5432/db',
};

describe('envValidationSchema — CLERK_SECRET_KEY in production', () => {
  it('rejects a missing/malformed key in production', () => {
    const { error } = envValidationSchema.validate(
      { ...REQUIRED, ENVIRONMENT: 'production', CLERK_SECRET_KEY: 'not-a-real-key' },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error?.message).toMatch(/CLERK_SECRET_KEY/);
  });

  it('accepts a well-formed key in production', () => {
    const { error } = envValidationSchema.validate(
      { ...REQUIRED, ENVIRONMENT: 'production', CLERK_SECRET_KEY: 'sk_live_abc123' },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error).toBeUndefined();
  });

  it('still allows an empty/missing key outside production', () => {
    const { error } = envValidationSchema.validate(
      { ...REQUIRED, ENVIRONMENT: 'development' },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error).toBeUndefined();
  });
});

describe('envValidationSchema — ENVIRONMENT', () => {
  // Only develop and production are deployed; staging was retired on 2026-11-10.
  it('refuses staging', () => {
    const { error } = envValidationSchema.validate(
      { ...REQUIRED, ENVIRONMENT: 'staging' },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error?.message).toMatch(/ENVIRONMENT/);
  });
});

describe('envValidationSchema — URSSAF_GATEWAY', () => {
  const validate = (env: Record<string, string>) =>
    envValidationSchema.validate(
      { ...REQUIRED, ...env },
      { allowUnknown: true, abortEarly: false },
    );

  it('is disabled unless asked for', () => {
    expect(validate({}).value.URSSAF_GATEWAY).toBe('disabled');
  });

  it('can be simulated on the test deployment, which runs as production too', () => {
    const { error } = validate({
      ENVIRONMENT: 'production',
      CLERK_SECRET_KEY: 'sk_test_abc123',
      STRIPE_SECRET_KEY: 'sk_test_abc123',
      URSSAF_GATEWAY: 'simulated',
    });
    expect(error).toBeUndefined();
  });

  it('is never simulated beside live Stripe keys', () => {
    const { error } = validate({
      STRIPE_SECRET_KEY: 'sk_live_abc123',
      URSSAF_GATEWAY: 'simulated',
    });
    expect(error?.message).toMatch(/URSSAF_GATEWAY/);
  });

  const KEY = Buffer.alloc(32, 7).toString('base64');

  it('runs manual beside live Stripe keys: a real admin enters real requests on the intermediary’s space', () => {
    const { error } = validate({
      STRIPE_SECRET_KEY: 'sk_live_abc123',
      URSSAF_GATEWAY: 'manual',
      KYC_ENCRYPTION_KEY: KEY,
    });
    expect(error).toBeUndefined();
  });

  it('needs the dossier encryption key in manual mode', () => {
    const { error } = validate({ URSSAF_GATEWAY: 'manual' });
    expect(error?.message).toMatch(/KYC_ENCRYPTION_KEY/);
  });

  it('refuses a key that is not 32 bytes of base64', () => {
    const { error } = validate({
      URSSAF_GATEWAY: 'manual',
      KYC_ENCRYPTION_KEY: Buffer.alloc(16, 7).toString('base64'),
    });
    expect(error?.message).toMatch(/KYC_ENCRYPTION_KEY/);
  });
});

describe('envValidationSchema — URSSAF API modes', () => {
  const validate = (env: Record<string, string>) =>
    envValidationSchema.validate(
      { ...REQUIRED, ...env },
      { allowUnknown: true, abortEarly: false },
    );
  const KEY = Buffer.alloc(32, 7).toString('base64');
  const API = {
    URSSAF_API_BASE_URL: 'https://sandbox.example.test/atp/v1/tiersPrestations',
    URSSAF_TOKEN_URL: 'https://sandbox.example.test/oauth/token',
    URSSAF_CLIENT_ID: 'client-id',
    URSSAF_CLIENT_SECRET: 'client-secret',
    URSSAF_APPLICATION_ID: 'app-id',
    URSSAF_ID_TIERS_FACTURATION: 'labsfood.fr',
    KYC_ENCRYPTION_KEY: KEY,
    SAP_DECLARATION_NUMBER: 'SAP100715036',
  };

  it('accepts sandbox with every API variable', () => {
    expect(validate({ URSSAF_GATEWAY: 'sandbox', ...API }).error).toBeUndefined();
  });

  it('accepts sandbox without URSSAF_APPLICATION_ID', () => {
    const { URSSAF_APPLICATION_ID: _, ...env } = API;
    expect(validate({ URSSAF_GATEWAY: 'sandbox', ...env }).error).toBeUndefined();
  });

  it.each(Object.keys(API).filter((k) => k !== 'URSSAF_APPLICATION_ID'))(
    'refuses sandbox without %s',
    (name) => {
      const env: Record<string, string> = { URSSAF_GATEWAY: 'sandbox', ...API };
      delete env[name];
      expect(validate(env).error?.message).toMatch(new RegExp(name));
    },
  );

  it('refuses a SAS SAP number URSSAF would reject as the intervenant', () => {
    const { error } = validate({
      URSSAF_GATEWAY: 'sandbox',
      ...API,
      SAP_DECLARATION_NUMBER: 'SAP 1007',
    });
    expect(error?.message).toMatch(/SAP_DECLARATION_NUMBER/);
  });

  it('refuses the former invoicing: a request needs the SAS invoice number', () => {
    const { error } = validate({
      URSSAF_GATEWAY: 'sandbox',
      ...API,
      LEGACY_INVOICING_ENABLED: 'true',
    });
    expect(error?.message).toMatch(/LEGACY_INVOICING_ENABLED/);
  });

  it('refuses sandbox beside live Stripe keys: a test answer would settle a real prestation', () => {
    const { error } = validate({
      URSSAF_GATEWAY: 'sandbox',
      STRIPE_SECRET_KEY: 'sk_live_abc123',
      ...API,
    });
    expect(error?.message).toMatch(/URSSAF_GATEWAY/);
  });

  it('runs live beside live Stripe keys', () => {
    const { error } = validate({
      URSSAF_GATEWAY: 'live',
      STRIPE_SECRET_KEY: 'sk_live_abc123',
      ...API,
    });
    expect(error).toBeUndefined();
  });

  it('needs no API variable in manual mode', () => {
    expect(
      validate({ URSSAF_GATEWAY: 'manual', KYC_ENCRYPTION_KEY: KEY }).error,
    ).toBeUndefined();
  });

  it('keeps traces out of production: URSSAF_TRACE_DIR is refused with live', () => {
    const { error } = validate({
      URSSAF_GATEWAY: 'live',
      URSSAF_TRACE_DIR: '/tmp/traces',
      ...API,
    });
    expect(error?.message).toMatch(/URSSAF_TRACE_DIR/);
  });
});

describe('envValidationSchema — INVOICING_MODE', () => {
  const validate = (env: Record<string, string>) =>
    envValidationSchema.validate(
      { ...REQUIRED, ...env },
      { allowUnknown: true, abortEarly: false },
    );

  it('generates the invoices by default', () => {
    expect(validate({}).value.INVOICING_MODE).toBe('generated');
  });

  it('accepts invoices uploaded by the admins', () => {
    expect(validate({ INVOICING_MODE: 'upload' }).error).toBeUndefined();
  });

  it('refuses upload beside the former invoicing, which would still issue facture A', () => {
    const { error } = validate({
      INVOICING_MODE: 'upload',
      LEGACY_INVOICING_ENABLED: 'true',
    });
    expect(error?.message).toMatch(/LEGACY_INVOICING_ENABLED/);
  });

  it('refuses any other value', () => {
    expect(validate({ INVOICING_MODE: 'pdf' }).error?.message).toMatch(/INVOICING_MODE/);
  });
});

describe('envValidationSchema — SUPABASE_SECRET_KEY', () => {
  const validate = (env: Record<string, string>) =>
    envValidationSchema.validate(
      { ...REQUIRED, ...env },
      { allowUnknown: true, abortEarly: false },
    );

  it('accepts a secret API key', () => {
    expect(validate({ SUPABASE_SECRET_KEY: 'sb_secret_x' }).error).toBeUndefined();
  });

  it('refuses the legacy service_role JWT, so the legacy keys can stay off', () => {
    const { error } = validate({
      SUPABASE_SECRET_KEY: 'legacy-service-role-jwt',
    });
    expect(error?.message).toMatch(/SUPABASE_SECRET_KEY must be a Supabase secret key/);
  });

  it('stays optional', () => {
    expect(validate({ SUPABASE_SECRET_KEY: '' }).error).toBeUndefined();
    expect(validate({}).error).toBeUndefined();
  });
});
