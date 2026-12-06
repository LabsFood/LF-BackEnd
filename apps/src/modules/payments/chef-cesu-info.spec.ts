import { advanceAccepted, cesuAccepted } from './chef-cesu-info';

const ACTIVE = { status: 'active' };
const HABILITATED = { urssafTiersPrestationStatus: 'active' };

describe('advanceAccepted', () => {
  const saved = process.env.SAP_DECLARATION_NUMBER;
  beforeEach(() => {
    process.env.SAP_DECLARATION_NUMBER = 'SAP100715036';
  });
  afterEach(() => {
    delete process.env.LEGACY_INVOICING_ENABLED;
  });
  afterAll(() => {
    process.env.SAP_DECLARATION_NUMBER = saved;
  });

  it('needs the URSSAF habilitation, the SAS SAP number and an active mandate', () => {
    expect(advanceAccepted(HABILITATED, ACTIVE)).toBe(true);
  });

  it('no longer depends on the chef own NOVA: the request goes under the SAS SAP', () => {
    expect(advanceAccepted({ ...HABILITATED, novaCode: null } as never, ACTIVE)).toBe(
      true,
    );
  });

  it('is off while the SAS SAP number is not configured', () => {
    delete process.env.SAP_DECLARATION_NUMBER;
    expect(advanceAccepted(HABILITATED, ACTIVE)).toBe(false);
    process.env.SAP_DECLARATION_NUMBER = '  ';
    expect(advanceAccepted(HABILITATED, ACTIVE)).toBe(false);
  });

  it('is offered with every batch cooker under « prix net »: the SAS makes the request', () => {
    expect(advanceAccepted(null, null)).toBe(true);
    expect(advanceAccepted({ urssafTiersPrestationStatus: 'pending' }, null)).toBe(true);
  });

  it('is off without the habilitation or the mandate under the former invoicing', () => {
    process.env.LEGACY_INVOICING_ENABLED = 'true';
    expect(advanceAccepted({ urssafTiersPrestationStatus: 'pending' }, ACTIVE)).toBe(
      false,
    );
    expect(advanceAccepted(HABILITATED, { status: 'pending' })).toBe(false);
  });
});

describe('cesuAccepted', () => {
  beforeEach(() => {
    process.env.CESU_PLATFORM_NAN = '1957294';
  });
  afterEach(() => {
    delete process.env.CESU_PLATFORM_NAN;
    delete process.env.LEGACY_INVOICING_ENABLED;
  });

  it('is offered with every batch cooker under « prix net »: the SAS NAN collects', () => {
    expect(cesuAccepted(null, null)).toBe(true);
    expect(cesuAccepted({ acceptsCesu: false }, { status: 'pending' })).toBe(true);
  });

  it('is off while the SAS NAN is not configured', () => {
    delete process.env.CESU_PLATFORM_NAN;
    expect(cesuAccepted({ acceptsCesu: true }, ACTIVE)).toBe(false);
  });

  it('needs the opt-in and an active mandate under the former invoicing', () => {
    process.env.LEGACY_INVOICING_ENABLED = 'true';
    expect(cesuAccepted({ acceptsCesu: true }, ACTIVE)).toBe(true);
    expect(cesuAccepted({ acceptsCesu: false }, ACTIVE)).toBe(false);
    expect(cesuAccepted({ acceptsCesu: true }, { status: 'pending' })).toBe(false);
  });
});
