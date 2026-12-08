import { cardOnlyForClient } from './french-tax-resident';

describe('cardOnlyForClient (Monaco, MajorD 06/12/2026)', () => {
  const prisma = (declaredAt: Date | null) => ({
    clientProfile: {
      findUnique: jest.fn().mockResolvedValue({ frenchTaxResidentAt: declaredAt }),
    },
  });

  it('never restricts an address in France, without reading the profile', async () => {
    const db = prisma(null);
    await expect(cardOnlyForClient(db as never, '75002', 'u1')).resolves.toBe(false);
    expect(db.clientProfile.findUnique).not.toHaveBeenCalled();
  });

  it('keeps Monaco card only for a client who did not declare', async () => {
    await expect(cardOnlyForClient(prisma(null) as never, '98000', 'u1')).resolves.toBe(
      true,
    );
  });

  it('opens Monaco to every method for a client fiscally attached to France', async () => {
    await expect(
      cardOnlyForClient(prisma(new Date()) as never, '98000', 'u1'),
    ).resolves.toBe(false);
  });
});
