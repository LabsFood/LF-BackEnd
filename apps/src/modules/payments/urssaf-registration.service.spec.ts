import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { AuditService } from '../../common/audit/audit.service';
import type { GeoService } from '../../integrations/geo.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { UrssafDossier } from './domain/urssaf-dossier.rules';
import { UrssafApiError, type UrssafApiClient } from './urssaf-api.client';
import type { UrssafDossiersService } from './urssaf-dossiers.service';
import { UrssafGateway } from './urssaf.gateway';
import { UrssafRegistrationService } from './urssaf-registration.service';

const DOSSIER: UrssafDossier = {
  civility: 'F',
  birthName: 'Marchand',
  usageName: null,
  firstNames: 'Sophie',
  birthDate: '1981-04-12',
  birthCountryCode: '99100',
  birthDepartmentCode: '075',
  birthCommuneCode: '75056',
  birthCommuneName: 'Paris',
  mobilePhone: '0612345678',
  email: 'sophie@exemple.fr',
  address: {
    line1: '12 rue des Lilas',
    line2: null,
    postalCode: '75011',
    city: 'Paris',
    countryCode: '99100',
  },
  iban: 'FR7630006000011234567890189',
  bic: 'AGRIFRPP',
  accountHolder: 'Sophie Marchand',
};

function setup(
  options: { mode?: string; idClient?: string | null; dossierRow?: boolean } = {},
) {
  const { mode = 'sandbox', idClient = null, dossierRow = true } = options;
  const prisma = {
    // The job's lease (`withJobLease`) is free.
    $queryRaw: jest.fn().mockResolvedValue([{ name: 'job' }]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    urssafClientDossier: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          dossierRow
            ? { userId: 'u1', storagePath: 'p1', urssafClientId: idClient }
            : null,
        ),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    urssafLink: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const dossiers = { readForRegistration: jest.fn().mockResolvedValue(DOSSIER) };
  const geo = {
    assertCommune: jest.fn().mockResolvedValue({
      nom: 'Paris',
      code: '75056',
      codeDepartement: '75',
    }),
  };
  const client = {
    registerClient: jest.fn().mockResolvedValue({ idClient: 'urssaf-c1' }),
    transmissionStatus: jest.fn(),
  };
  const audit = { record: jest.fn() };
  const gateway = new UrssafGateway({ get: () => mode } as unknown as ConfigService);
  const service = new UrssafRegistrationService(
    prisma as unknown as PrismaService,
    dossiers as unknown as UrssafDossiersService,
    geo as unknown as GeoService,
    client as unknown as UrssafApiClient,
    gateway,
    audit as unknown as AuditService,
  );
  return { service, prisma, dossiers, geo, client, audit };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation();
  jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  jest.spyOn(Logger.prototype, 'error').mockImplementation();
});
afterEach(() => jest.restoreAllMocks());

describe('UrssafRegistrationService.register', () => {
  it('reuses the URSSAF id of a client already registered', async () => {
    const { service, client } = setup({ idClient: 'urssaf-c0' });
    await expect(service.register('u1')).resolves.toBe('urssaf-c0');
    expect(client.registerClient).not.toHaveBeenCalled();
  });

  it('registers the client with the mapped dossier and keeps the URSSAF id', async () => {
    const { service, client, prisma, geo, audit } = setup();
    await expect(service.register('u1')).resolves.toBe('urssaf-c1');

    expect(geo.assertCommune).toHaveBeenCalledWith('75011', 'Paris', 'address.city');
    const body = client.registerClient.mock.calls[0]![0];
    expect(body).toMatchObject({
      civilite: '2',
      nomNaissance: 'Marchand',
      adressePostale: {
        codeCommune: '75056',
        codeTypeVoie: 'R',
        libelleVoie: 'des Lilas',
      },
    });
    expect(prisma.urssafClientDossier.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', urssafClientId: null },
      data: {
        urssafClientId: 'urssaf-c1',
        registeredAt: expect.any(Date),
        registrationRequestedAt: null,
      },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'urssaf.client_registered', subjectId: 'u1' }),
    );
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain('FR76');
  });

  it('asks for the dossier first', async () => {
    const { service } = setup({ dossierRow: false });
    await expect(service.register('u1')).rejects.toMatchObject({
      response: { code: 'URSSAF_DOSSIER_MISSING' },
    });
  });

  it('stops before URSSAF when the dossier breaks an API rule', async () => {
    const { service, dossiers, client } = setup();
    dossiers.readForRegistration.mockResolvedValue({
      ...DOSSIER,
      email: "o'neil@exemple.fr",
    });
    await expect(service.register('u1')).rejects.toMatchObject({
      response: {
        code: 'URSSAF_DOSSIER_INVALID',
        errors: [expect.objectContaining({ field: 'email', code: 'INVALID_EMAIL' })],
      },
    });
    expect(client.registerClient).not.toHaveBeenCalled();
  });

  it('refuses the waiting links when URSSAF refuses the client', async () => {
    const { service, client, prisma, audit } = setup();
    client.registerClient.mockRejectedValue(
      new UrssafApiError(400, 'ERR_CMPT_BLOQUE', 'Compte bloqué'),
    );
    await expect(service.register('u1')).rejects.toMatchObject({
      response: { code: 'URSSAF_REGISTRATION_REFUSED', urssafCode: 'ERR_CMPT_BLOQUE' },
    });
    expect(prisma.urssafLink.updateMany).toHaveBeenCalledWith({
      where: { clientId: 'u1', status: 'pending' },
      data: {
        status: 'refused',
        refusalReason: 'URSSAF ERR_CMPT_BLOQUE: Compte bloqué',
        decidedAt: expect.any(Date),
      },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'urssaf.client_registered', outcome: 'failed' }),
    );
  });

  it('keeps the links waiting when URSSAF cannot be reached', async () => {
    const { service, client, prisma } = setup();
    client.registerClient.mockRejectedValue(
      new UrssafApiError(0, 'URSSAF_UNREACHABLE', 'down'),
    );
    await expect(service.register('u1')).rejects.toMatchObject({
      response: { code: 'URSSAF_UNAVAILABLE' },
    });
    expect(prisma.urssafLink.updateMany).not.toHaveBeenCalled();
    expect(prisma.urssafClientDossier.updateMany).not.toHaveBeenCalled();
  });
});

describe('UrssafRegistrationService.refreshClient', () => {
  const status = (etat: string, code: string) => ({
    idClient: 'urssaf-c1',
    statut: { etat, code, description: `desc ${code}` },
  });

  it('opens the waiting links once URSSAF accepts transmissions', async () => {
    const { service, client, prisma } = setup({ idClient: 'urssaf-c1' });
    client.transmissionStatus.mockResolvedValue(status('OK', 'APPAREILLAGE_VALIDE'));
    await expect(service.refreshClient('u1')).resolves.toBe('active');
    expect(client.transmissionStatus).toHaveBeenCalledWith(
      { idClient: 'urssaf-c1' },
      { userId: 'u1' },
    );
    expect(prisma.urssafLink.updateMany).toHaveBeenCalledWith({
      where: { clientId: 'u1', status: 'pending' },
      data: { status: 'active', refusalReason: null, decidedAt: expect.any(Date) },
    });
  });

  it('keeps the last answer on the dossier and audits a change of state only', async () => {
    const { service, client, prisma, audit } = setup({ idClient: 'urssaf-c1' });
    client.transmissionStatus.mockResolvedValue(status('KO', 'APPAREILLAGE_NF'));
    await service.refreshClient('u1');
    expect(prisma.urssafClientDossier.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1' },
      data: {
        transmissionState: 'pending',
        transmissionCode: 'APPAREILLAGE_NF',
        transmissionCheckedAt: expect.any(Date),
      },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'urssaf.transmission_status',
        subjectId: 'u1',
        metadata: expect.objectContaining({ from: null, to: 'pending' }),
      }),
    );

    audit.record.mockClear();
    prisma.urssafClientDossier.findUnique.mockResolvedValue({
      userId: 'u1',
      urssafClientId: 'urssaf-c1',
      transmissionState: 'pending',
      transmissionCode: 'APPAREILLAGE_NF',
    });
    await service.refreshClient('u1');
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('leaves the links waiting while the client has not accepted', async () => {
    const { service, client, prisma } = setup({ idClient: 'urssaf-c1' });
    client.transmissionStatus.mockResolvedValue(status('KO', 'APPAREILLAGE_NF'));
    await expect(service.refreshClient('u1')).resolves.toBe('pending');
    expect(prisma.urssafLink.updateMany).not.toHaveBeenCalled();
  });

  it('refuses the waiting links on an expired mandate, with the reason', async () => {
    const { service, client, prisma } = setup({ idClient: 'urssaf-c1' });
    client.transmissionStatus.mockResolvedValue(status('KO', 'MANDAT_ECHU'));
    await expect(service.refreshClient('u1')).resolves.toBe('blocked');
    expect(prisma.urssafLink.updateMany).toHaveBeenCalledWith({
      where: { clientId: 'u1', status: 'pending' },
      data: {
        status: 'refused',
        refusalReason: 'URSSAF MANDAT_ECHU: desc MANDAT_ECHU',
        decidedAt: expect.any(Date),
      },
    });
  });

  it('does nothing for a client not registered yet', async () => {
    const { service, client } = setup({ idClient: null });
    await expect(service.refreshClient('u1')).resolves.toBeNull();
    expect(client.transmissionStatus).not.toHaveBeenCalled();
  });
});

describe('UrssafRegistrationService.refreshPending', () => {
  it('does nothing unless the gateway calls the API', async () => {
    const { service, prisma } = setup({ mode: 'manual' });
    await expect(service.refreshPending()).resolves.toEqual({ skipped: 1 });
    expect(prisma.urssafLink.findMany).not.toHaveBeenCalled();
  });

  it('leaves the run to the replica that already has it', async () => {
    const { service, prisma } = setup();
    prisma.$queryRaw.mockResolvedValue([]);
    await expect(service.refreshPending()).resolves.toEqual({ skipped: 1 });
    expect(prisma.urssafLink.findMany).not.toHaveBeenCalled();
  });

  it('registers then checks every client with a waiting link, one failure not stopping the rest', async () => {
    const { service, prisma, client } = setup();
    prisma.urssafLink.findMany.mockResolvedValue([
      { clientId: 'u1' },
      { clientId: 'u2' },
    ]);
    prisma.urssafClientDossier.findUnique.mockImplementation(({ where }) =>
      Promise.resolve({ userId: where.userId, storagePath: 'p', urssafClientId: null }),
    );
    client.registerClient
      .mockRejectedValueOnce(new UrssafApiError(503, 'ERREUR_TECHNIQUE', 'down'))
      .mockResolvedValueOnce({ idClient: 'urssaf-c2' });
    client.transmissionStatus.mockResolvedValue({
      idClient: 'urssaf-c2',
      statut: { etat: 'KO', code: 'APPAREILLAGE_EC' },
    });

    await expect(service.refreshPending()).resolves.toEqual({ failed: 1, pending: 1 });
    expect(prisma.urssafLink.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: 'pending' }, distinct: ['clientId'] }),
    );
  });
});
