import type { ConfigService } from '@nestjs/config';
import {
  BadRequestException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';

import type { AuditService } from '../../../common/audit/audit.service';
import { open } from '../../../common/crypto/field-cipher';
import type { PrismaService } from '../../../prisma/prisma.service';
import type { KycStorageService } from '../../chef-onboarding/services/kyc-storage.service';
import type { UsersService } from '../../users/users.service';
import type { BankAccountMailer } from './bank-account.mailer';
import { ChefBankAccountsService } from './chef-bank-accounts.service';

const KEY = randomBytes(32);
const IBAN = 'FR7630006000011234567890189';
const UPLOAD = 'up_0123456789abcdef01234567';
const CHEF = {
  id: 'c1',
  userId: 'u1',
  displayName: 'Nadia B.',
  user: { email: 'nadia@exemple.fr', fullName: 'Nadia Benard' },
};

function setup(existing: Record<string, unknown> | null = null) {
  let row: Record<string, unknown> | null = existing;
  const prisma = {
    chefProfile: {
      findFirst: jest.fn().mockResolvedValue(CHEF),
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: 'c1',
          legalName: 'Atelier Nadia Batch SAS',
          user: CHEF.user,
          sepaMandate: { ibanLast4: '0189', status: 'active' },
          bankAccount: row,
        }),
      ),
    },
    chefBankAccount: {
      findUnique: jest.fn(() => Promise.resolve(row)),
      upsert: jest.fn(({ create, update }: Record<string, Record<string, unknown>>) => {
        row = { id: 'b1', ...(row ? { ...row, ...update } : create) };
        return Promise.resolve(row);
      }),
      update: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        row = { ...row, ...data };
        return Promise.resolve(row);
      }),
    },
  };
  const storage = {
    buildPath: (p: string, t: string, u: string) => `${p}/${t}/${u}`,
    statObject: jest
      .fn()
      .mockResolvedValue({ sizeBytes: 1000, mimeType: 'application/pdf' }),
    removeObjects: jest.fn().mockResolvedValue(undefined),
    createDownloadUrl: jest
      .fn()
      .mockResolvedValue({ url: 'https://x', expiresAt: new Date() }),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const mailer = {
    saved: jest.fn().mockResolvedValue({ sent: true }),
    rejected: jest.fn().mockResolvedValue({ sent: true }),
    toReview: jest.fn().mockResolvedValue({ sent: true }),
  };
  const users = {
    ensurePersistedFromClerk: jest.fn().mockResolvedValue({ id: 'admin1' }),
  };
  const config = { get: () => KEY.toString('base64') };
  const service = new ChefBankAccountsService(
    prisma as unknown as PrismaService,
    users as unknown as UsersService,
    storage as unknown as KycStorageService,
    config as unknown as ConfigService,
    audit as unknown as AuditService,
    mailer as unknown as BankAccountMailer,
  );
  return { service, prisma, storage, audit, mailer, row: () => row };
}

const INPUT = {
  holderName: 'Atelier Nadia Batch SAS',
  iban: 'FR76 3000 6000 0112 3456 7890 189',
  bic: 'agrifrppxxx',
  uploadId: UPLOAD,
  fileName: 'rib.pdf',
};

describe('ChefBankAccountsService', () => {
  it('seals the IBAN, keeps only the last four in clear and waits for a check', async () => {
    const { service, row, mailer, audit } = setup();
    const view = await service.save('clerk_1', INPUT);

    expect(view).toMatchObject({
      status: 'pending',
      ibanLast4: '0189',
      ibanCountry: 'FR',
    });
    expect(JSON.stringify(view)).not.toContain(IBAN);
    const stored = row()!;
    expect(stored.ibanSealed).not.toContain(IBAN);
    expect(open(stored.ibanSealed as string, KEY)).toBe(IBAN);
    expect(stored.documentPath).toBe(`chefs/c1/bank-details/${UPLOAD}`);
    expect(mailer.saved).toHaveBeenCalledWith(
      expect.objectContaining({ replaced: false }),
    );
    expect(mailer.toReview).toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'bank_account.submitted' }),
    );
  });

  it('refuses an invalid IBAN before touching storage', async () => {
    const { service, storage } = setup();
    await expect(
      service.save('clerk_1', { ...INPUT, iban: 'FR7630006000011234567890188' }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(storage.statObject).not.toHaveBeenCalled();
  });

  it('a new RIB replaces the old one, back to pending, and drops the old file', async () => {
    const { service, storage, mailer, row } = setup({
      id: 'b1',
      status: 'verified',
      documentPath: 'chefs/c1/bank-details/up_old',
      ibanLast4: '1111',
    });
    await service.save('clerk_1', INPUT);
    expect(row()).toMatchObject({ status: 'pending', decidedAt: null });
    expect(storage.removeObjects).toHaveBeenCalledWith(['chefs/c1/bank-details/up_old']);
    expect(mailer.saved).toHaveBeenCalledWith(
      expect.objectContaining({ replaced: true }),
    );
  });

  it('reveals the whole IBAN to an admin, and audits it', async () => {
    const { service, audit } = setup();
    await service.save('clerk_1', INPUT);
    audit.record.mockClear();
    await expect(service.reveal('clerk_admin', 'c1')).resolves.toMatchObject({
      iban: IBAN,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'bank_account.revealed', actorUserId: 'admin1' }),
    );
  });

  it('shows the automatic checks, IBAN masked', async () => {
    const { service } = setup();
    await service.save('clerk_1', INPUT);
    const view = await service.adminView('c1');
    expect(view.checks).toMatchObject({
      holder: 'match',
      bicMatchesCountry: true,
      sameAsMandate: true,
    });
    expect(JSON.stringify(view)).not.toContain(IBAN);
  });

  it('a refusal needs a reason, and mails it', async () => {
    const { service, mailer } = setup();
    await service.save('clerk_1', INPUT);
    await expect(
      service.decide('clerk_admin', 'c1', 'reject', '  '),
    ).rejects.toBeInstanceOf(BadRequestException);
    await service.decide('clerk_admin', 'c1', 'reject', 'Titulaire différent');
    expect(mailer.rejected).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'Titulaire différent' }),
    );
  });

  it('verifies', async () => {
    const { service, row } = setup();
    await service.save('clerk_1', INPUT);
    await service.decide('clerk_admin', 'c1', 'verify', undefined);
    expect(row()).toMatchObject({ status: 'verified', decidedByUserId: 'admin1' });
  });

  it('nothing to reveal without a RIB', async () => {
    const { service } = setup();
    await expect(service.reveal('clerk_admin', 'c1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
