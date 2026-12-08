import { advanceAccepted, cesuAccepted } from './chef-cesu-info';

const ACTIVE = { status: 'active' };
const HABILITATED = { urssafTiersPrestationStatus: 'active' };
const TAKES = { cesuEnabled: true, immediateAdvanceEnabled: true };
const REFUSES = { cesuEnabled: false, immediateAdvanceEnabled: false };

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
    expect(advanceAccepted(HABILITATED, ACTIVE, TAKES)).toBe(true);
  });

  it('no longer depends on the chef own NOVA: the request goes under the SAS SAP', () => {
    expect(
      advanceAccepted({ ...HABILITATED, novaCode: null } as never, ACTIVE, TAKES),
    ).toBe(true);
  });

  it('is off while the SAS SAP number is not configured', () => {
    delete process.env.SAP_DECLARATION_NUMBER;
    expect(advanceAccepted(HABILITATED, ACTIVE, TAKES)).toBe(false);
    process.env.SAP_DECLARATION_NUMBER = '  ';
    expect(advanceAccepted(HABILITATED, ACTIVE, TAKES)).toBe(false);
  });

  it('is offered with every batch cooker under « prix net »: the SAS makes the request', () => {
    expect(advanceAccepted(null, null, TAKES)).toBe(true);
    expect(advanceAccepted({ urssafTiersPrestationStatus: 'pending' }, null, TAKES)).toBe(
      true,
    );
  });

  it('is off without the habilitation or the mandate under the former invoicing', () => {
    process.env.LEGACY_INVOICING_ENABLED = 'true';
    expect(
      advanceAccepted({ urssafTiersPrestationStatus: 'pending' }, ACTIVE, TAKES),
    ).toBe(false);
    expect(advanceAccepted(HABILITATED, { status: 'pending' }, TAKES)).toBe(false);
  });

  it('is left out when the batch cooker does not take it (MajorD, 08/12)', () => {
    expect(advanceAccepted(HABILITATED, ACTIVE, REFUSES)).toBe(false);
  });

  it('ignores that choice under the former invoicing, which has its own rules', () => {
    process.env.LEGACY_INVOICING_ENABLED = 'true';
    expect(advanceAccepted(HABILITATED, ACTIVE, REFUSES)).toBe(true);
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
    expect(cesuAccepted(null, null, TAKES)).toBe(true);
    expect(cesuAccepted({ acceptsCesu: false }, { status: 'pending' }, TAKES)).toBe(true);
  });

  it('is left out when the batch cooker does not take it (MajorD, 08/12)', () => {
    expect(cesuAccepted({ acceptsCesu: true }, ACTIVE, REFUSES)).toBe(false);
  });

  it('is off while the SAS NAN is not configured', () => {
    delete process.env.CESU_PLATFORM_NAN;
    expect(cesuAccepted({ acceptsCesu: true }, ACTIVE, TAKES)).toBe(false);
  });

  it('needs the opt-in and an active mandate under the former invoicing', () => {
    process.env.LEGACY_INVOICING_ENABLED = 'true';
    expect(cesuAccepted({ acceptsCesu: true }, ACTIVE, TAKES)).toBe(true);
    expect(cesuAccepted({ acceptsCesu: false }, ACTIVE, TAKES)).toBe(false);
    expect(cesuAccepted({ acceptsCesu: true }, { status: 'pending' }, TAKES)).toBe(false);
  });
});
