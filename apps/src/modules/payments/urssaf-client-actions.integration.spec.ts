import { randomBytes, randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaClient } from '../../generated/prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { UrssafDossier } from './domain/urssaf-dossier.rules';
import { UrssafApiError } from './urssaf-api.client';
import { UrssafClientActionsService } from './urssaf-client-actions.service';
import { UrssafDossiersService } from './urssaf-dossiers.service';
import { UrssafGateway } from './urssaf.gateway';
import { UrssafRegistrationService } from './urssaf-registration.service';
import { UrssafTrackingService } from './urssaf-tracking.service';

/**
 * The buttons of the console's URSSAF page on a real database, URSSAF and the bucket
 * faked: `PAYMENTS_IT_DB=postgresql://… npx jest urssaf-client-actions.integration`.
 */
const url = process.env.PAYMENTS_IT_DB;
const suite = url ? describe : describe.skip;

const FORM: UrssafDossier = {
  civility: 'M',
  birthName: 'Benali',
  usageName: null,
  firstNames: 'Karim',
  birthDate: '1985-02-03',
  birthCountryCode: '99100',
  birthDepartmentCode: '034',
  birthCommuneCode: '34172',
  birthCommuneName: 'Montpellier',
  mobilePhone: '0612345678',
  email: 'karim.benali.@exemple.fr',
  address: {
    line1: '12 rue des Lilas',
    line2: null,
    postalCode: '34000',
    city: 'Montpellier',
    countryCode: '99100',
  },
  iban: 'FR7630006000011234567890189',
  bic: 'AGRIFRPP',
  accountHolder: 'Karim Benali',
};

suite('URSSAF actions on a client (database)', () => {
  let db: PrismaClient;
  let actions: UrssafClientActionsService;
  let dossiers: UrssafDossiersService;
  let registration: UrssafRegistrationService;
  let tracking: UrssafTrackingService;
  let admin: string;
  const bucket = new Map<string, Buffer>();
  const urssaf = { registerClient: jest.fn(), transmissionStatus: jest.fn() };
  const notify = jest.fn().mockResolvedValue({});
  const sendTemplate = jest.fn().mockResolvedValue({ sent: true });

  const person = async (role: 'client' | 'admin' = 'client', fullName = 'Karim Benali') =>
    (
      await db.user.create({
        data: {
          clerkUserId: `it_${randomUUID()}`,
          email: `${randomUUID()}@exemple.fr`,
          fullName,
          role,
        },
      })
    ).id;
  const withForm = async (form: Partial<UrssafDossier> = {}) => {
    const id = await person();
    await dossiers.store(id, { ...FORM, ...form });
    return id;
  };
  const correction = async (id: string, change: Partial<UrssafDossier>) => {
    const { iban: _i, bic: _b, accountHolder: _a, ...form } = { ...FORM, ...change };
    const row = await db.urssafClientDossier.findUniqueOrThrow({ where: { userId: id } });
    return { ...form, basedOn: row.updatedAt.toISOString() };
  };
  const trail = (id: string, action: string) =>
    db.auditLog.findMany({ where: { subjectId: id, action } });
  const code = (value: string) => ({ response: { code: value } });

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    admin = await person('admin', 'Julie Martin');
    const key = randomBytes(32).toString('base64');
    const config = {
      get: (name: string, fallback?: unknown) =>
        name === 'urssaf.gateway'
          ? 'sandbox'
          : name === 'urssaf.kycEncryptionKey'
            ? key
            : fallback,
    } as unknown as ConfigService;
    const prisma = db as unknown as PrismaService;
    const users = { ensurePersistedFromClerk: () => Promise.resolve({ id: admin }) };
    const geo = {
      assertCommune: () =>
        Promise.resolve({ nom: 'Montpellier', code: '34172', country: 'FR' }),
    };
    const storage = {
      putObject: (p: string, b: Buffer) => Promise.resolve(void bucket.set(p, b)),
      getObject: (p: string) => Promise.resolve(bucket.get(p)),
      removeObjects: (ps: string[]) =>
        Promise.resolve(ps.forEach((p) => bucket.delete(p))),
    };
    const audit = new AuditService(prisma);
    const gateway = new UrssafGateway(config);
    dossiers = new UrssafDossiersService(
      prisma,
      users as never,
      storage as never,
      config,
      audit,
      geo as never,
    );
    registration = new UrssafRegistrationService(
      prisma,
      dossiers,
      geo as never,
      urssaf as never,
      gateway,
      audit,
    );
    tracking = new UrssafTrackingService(
      prisma,
      gateway,
      registration,
      {} as never,
      config,
      audit,
      users as never,
    );
    actions = new UrssafClientActionsService(
      prisma,
      users as never,
      dossiers,
      registration,
      gateway,
      { notify } as never,
      { sendTemplate, templates: { criticalAlert: 1 } } as never,
      audit,
      config,
    );
  });
  beforeEach(() => {
    jest.clearAllMocks();
    urssaf.registerClient.mockImplementation(() =>
      Promise.resolve({ idClient: `c-${randomUUID()}` }),
    );
    urssaf.transmissionStatus.mockResolvedValue({
      statut: { etat: 'KO', code: 'APPAREILLAGE_EC' },
    });
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.$disconnect();
  });

  it('lists a client without a form only when asked, and says when they were reminded', async () => {
    const name = `Thomas ${randomUUID()}`;
    const id = await person('client', name);
    expect((await tracking.clients({ q: name })).total).toBe(0);

    await expect(actions.ask('a', id)).resolves.toEqual({ what: 'form', emailed: true });
    await expect(actions.ask('a', id)).rejects.toMatchObject(
      code('URSSAF_ALREADY_ASKED'),
    );
    expect(notify).toHaveBeenCalledTimes(1);

    const list = await tracking.clients({ q: name, withMissing: 'true' });
    expect(list.counts).toMatchObject({ all: 1, form_missing: 1 });
    expect(list.items[0]).toMatchObject({ userId: id, state: 'form_missing' });
    expect(list.items[0].askedAt).toBeInstanceOf(Date);
  });

  it('names what URSSAF would refuse, and sends nothing', async () => {
    const id = await withForm();
    await expect(actions.check(id)).resolves.toMatchObject({
      filled: true,
      ibanLast4: '0189',
      problems: [{ field: 'email', code: 'INVALID_EMAIL' }],
    });
    await expect(actions.register('a', id)).rejects.toMatchObject(
      code('URSSAF_DOSSIER_INVALID'),
    );
    expect(urssaf.registerClient).not.toHaveBeenCalled();
    await expect(actions.ask('a', id)).resolves.toMatchObject({ what: 'correction' });
  });

  it('corrects a slip without the agreement, traced with who and which field', async () => {
    const id = await withForm();
    const fixed = await correction(id, { email: 'karim.benali@exemple.fr' });
    await expect(actions.correct('a', id, fixed, 'req-1')).resolves.toEqual({
      fields: ['email'],
      formOnly: true,
    });

    const [row] = await trail(id, 'urssaf.dossier_corrected');
    expect(row).toMatchObject({
      actorType: 'admin',
      actorUserId: admin,
      requestId: 'req-1',
      metadata: { fields: ['email'], formOnly: true, clientAgreed: false },
    });
    expect(JSON.stringify(row)).not.toContain('exemple.fr');
    await expect(actions.check(id)).resolves.toMatchObject({
      problems: [],
      corrections: [{ by: 'Julie Martin', fields: ['email'], clientAgreed: false }],
    });
    // The bank account is the client's, and they are told.
    const stored = await db.urssafClientDossier.findUniqueOrThrow({
      where: { userId: id },
    });
    expect((await dossiers.readForRegistration(id, stored.storagePath)).iban).toBe(
      FORM.iban,
    );
    expect(notify).toHaveBeenCalledWith(id, 'urssaf_dossier.corrected', {
      type: 'user',
      id,
    });
  });

  it('changes what the client wrote only with their agreement, kept in the trail', async () => {
    const id = await withForm({ email: 'karim@exemple.fr' });
    const change = await correction(id, {
      email: 'karim@exemple.fr',
      firstNames: 'Karim Samir',
    });
    await expect(actions.correct('a', id, change)).rejects.toMatchObject(
      code('URSSAF_AGREEMENT_REQUIRED'),
    );
    expect(await trail(id, 'urssaf.dossier_corrected')).toHaveLength(0);

    await actions.correct('a', id, { ...change, clientAgreed: true });
    const [row] = await trail(id, 'urssaf.dossier_corrected');
    expect(row.metadata).toEqual({
      fields: ['firstNames'],
      formOnly: false,
      clientAgreed: true,
    });
    // Read before that correction: the form is not overwritten.
    await expect(
      actions.correct('a', id, { ...change, clientAgreed: true }),
    ).rejects.toMatchObject(code('URSSAF_DOSSIER_CHANGED'));
  });

  it('registers, then lets the job follow a client who has no link', async () => {
    const id = await withForm({ email: 'karim@exemple.fr' });
    await expect(actions.register('a', id)).resolves.toEqual({ state: 'pending' });
    expect(await trail(id, 'urssaf.registration_requested')).toMatchObject([
      { actorUserId: admin, outcome: 'ok' },
    ]);
    await expect(
      actions.correct('a', id, await correction(id, {})),
    ).rejects.toMatchObject(code('URSSAF_ALREADY_REGISTERED'));

    urssaf.transmissionStatus.mockResolvedValue({
      statut: { etat: 'OK', code: 'APPAREILLAGE_VALIDE' },
    });
    await registration.refreshPending();
    await expect(
      db.urssafClientDossier.findUniqueOrThrow({ where: { userId: id } }),
    ).resolves.toMatchObject({ transmissionState: 'active' });
  });

  it('keeps a registration URSSAF could not take, and drops one it refused', async () => {
    const id = await withForm({ email: 'karim@exemple.fr' });
    const requested = async () =>
      (await db.urssafClientDossier.findUniqueOrThrow({ where: { userId: id } }))
        .registrationRequestedAt;
    urssaf.registerClient.mockRejectedValueOnce(new UrssafApiError(0, 'DOWN', 'down'));
    await expect(actions.register('a', id)).rejects.toMatchObject(
      code('URSSAF_UNAVAILABLE'),
    );
    expect(await requested()).not.toBeNull();
    expect(await trail(id, 'urssaf.registration_requested')).toMatchObject([
      { outcome: 'failed', metadata: { code: 'URSSAF_UNAVAILABLE' } },
    ]);

    urssaf.registerClient.mockRejectedValueOnce(
      new UrssafApiError(400, 'ERR_CMPT', 'Compte bloqué'),
    );
    await registration.refreshPending();
    expect(await requested()).toBeNull();
  });
});
