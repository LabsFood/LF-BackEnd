import {
  ChefCommissionDb,
  chefCommissionInForce,
  ChefTierGrid,
  DEFAULT_CHEF_TIER_GRID,
  gridCommissionBps,
} from './chef-tier-grid';

const NOW = new Date('2027-01-20T10:00:00.000Z');
const LONG_AGO = new Date('2026-10-01T10:00:00.000Z');
const ACTIVE: ChefTierGrid = { ...DEFAULT_CHEF_TIER_GRID, active: true };

describe('gridCommissionBps', () => {
  const rate = (
    tier: 'tier_1' | 'tier_2' | 'tier_3' | 'tier_4',
    ownClient: boolean,
    approvedAt: Date | null = LONG_AGO,
  ) => gridCommissionBps(ACTIVE, { tier, approvedAt }, ownClient, NOW);

  it('gives the rates decided on 22/12/2026', () => {
    expect([rate('tier_1', false), rate('tier_1', true)]).toEqual([4000, 4000]);
    expect([rate('tier_2', false), rate('tier_2', true)]).toEqual([2000, 800]);
    expect([rate('tier_3', false), rate('tier_3', true)]).toEqual([1500, 600]);
  });

  it('says nothing of tier 4, nor of anyone while it is off', () => {
    expect(rate('tier_4', false)).toBeNull();
    expect(
      gridCommissionBps(
        DEFAULT_CHEF_TIER_GRID,
        { tier: 'tier_1', approvedAt: LONG_AGO },
        false,
        NOW,
      ),
    ).toBeNull();
  });

  it('caps the rate at 15 % for the 15 days after approval, never raising it', () => {
    const day = 86_400_000;
    const lastMoment = new Date(NOW.getTime() - 15 * day + 1);
    const over = new Date(NOW.getTime() - 15 * day);

    expect(rate('tier_1', false, lastMoment)).toBe(1500);
    expect(rate('tier_1', false, over)).toBe(4000);
    // A Master’s own clients already pay less than the welcome rate.
    expect(rate('tier_3', true, lastMoment)).toBe(600);
  });

  it('gives no welcome offer to a batch cooker with no approved candidature', () => {
    expect(rate('tier_1', false, null)).toBe(4000);
  });
});

describe('chefCommissionInForce', () => {
  const db = (options: {
    grid?: ChefTierGrid;
    flat?: number;
    tier?: string;
    own?: boolean;
  }) =>
    ({
      platformSetting: {
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) => {
          const value =
            where.key === 'commission_bps' ? options.flat : (options.grid ?? undefined);
          return value === undefined ? null : { value };
        }),
      },
      chefProfile: {
        findUnique: jest.fn(async () => ({
          tier: options.tier ?? 'tier_2',
          application: { status: 'approved', decidedAt: LONG_AGO },
        })),
      },
      chefOwnClient: {
        findUnique: jest.fn(async () => (options.own ? { clientId: 'c1' } : null)),
      },
    }) as unknown as ChefCommissionDb;

  it('is the platform commission while no grid was activated', async () => {
    expect(
      await chefCommissionInForce(db({ flat: 1200, own: true }), 'chef-1', {
        clientId: 'c1',
      }),
    ).toEqual({
      showcaseBps: 1200,
      ownClientBps: 1200,
      commissionBps: 1200,
      fromGrid: false,
    });
  });

  it('charges the lower rate only on a client marked as brought', async () => {
    const ask = (own: boolean) =>
      chefCommissionInForce(db({ grid: ACTIVE, own }), 'chef-1', {
        clientId: 'c1',
        now: NOW,
      });

    expect(await ask(true)).toMatchObject({ commissionBps: 800, fromGrid: true });
    expect(await ask(false)).toMatchObject({ commissionBps: 2000, fromGrid: true });
  });

  it('leaves tier 4 at the platform commission', async () => {
    expect(
      await chefCommissionInForce(
        db({ grid: ACTIVE, flat: 1300, tier: 'tier_4' }),
        'chef-1',
        { now: NOW },
      ),
    ).toMatchObject({ commissionBps: 1300, ownClientBps: 1300, fromGrid: false });
  });
});
