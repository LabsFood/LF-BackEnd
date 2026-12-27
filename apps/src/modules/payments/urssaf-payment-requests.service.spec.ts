import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { AuditService } from '../../common/audit/audit.service';
import { currentRequest } from '../../common/logging/request-context';
import type { PrismaService } from '../../prisma/prisma.service';
import type { PaymentInvoicesService } from './payment-invoices.service';
import { UrssafApiError, type UrssafApiClient } from './urssaf-api.client';
import type { UrssafDossiersService } from './urssaf-dossiers.service';
import { UrssafGateway } from './urssaf.gateway';
import { UrssafPaymentRequestsService } from './urssaf-payment-requests.service';
import type { UrssafRegistrationService } from './urssaf-registration.service';

const IDS = { idClient: 'urssaf-c1', birthDate: '1981-04-12' };
const INVOICE = {
  id: 'i1',
  invoiceNumber: 'LF-CUS26-00001',
  issuedAt: new Date('2026-12-08T10:00:00Z'),
};
const REQUEST = {
  clientId: 'u1',
  serviceDate: new Date('2026-12-07T19:30:00Z'),
  amountTtcCents: 18000,
  ids: IDS,
};

function setup(mode = 'sandbox', invoicingMode = 'generated') {
  const prisma = {
    urssafClientDossier: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ storagePath: 'p1' }),
    },
    payment: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({ booking: { sessionInvoice: null } }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    urssafLink: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const registration = { register: jest.fn().mockResolvedValue('urssaf-c1') };
  const dossiers = {
    readForRegistration: jest.fn().mockResolvedValue({ birthDate: '1981-04-12' }),
  };
  const invoices = { issueNow: jest.fn().mockResolvedValue(INVOICE) };
  const client = {
    transmitPaymentRequests: jest
      .fn()
      .mockResolvedValue([{ idDemandePaiement: 'dp-1', statut: '10' }]),
    searchPaymentRequests: jest.fn().mockResolvedValue({ infoDemandePaiements: [] }),
  };
  const audit = { record: jest.fn() };
  const config = {
    get: (key: string) =>
      key === 'urssaf.gateway'
        ? mode
        : key === 'payments.invoicingMode'
          ? invoicingMode
          : { idTiersFacturation: 'labsfood.fr' },
  } as unknown as ConfigService;
  const service = new UrssafPaymentRequestsService(
    prisma as unknown as PrismaService,
    registration as unknown as UrssafRegistrationService,
    dossiers as unknown as UrssafDossiersService,
    invoices as unknown as PaymentInvoicesService,
    client as unknown as UrssafApiClient,
    new UrssafGateway(config),
    config,
    audit as unknown as AuditService,
  );
  return { service, prisma, registration, dossiers, invoices, client, audit };
}

describe('UrssafPaymentRequestsService', () => {
  const savedSap = process.env.SAP_DECLARATION_NUMBER;
  beforeAll(() => {
    process.env.SAP_DECLARATION_NUMBER = 'SAP100715036';
  });
  afterAll(() => {
    process.env.SAP_DECLARATION_NUMBER = savedSap;
  });

  describe('clientIds', () => {
    it('reads the URSSAF id and the birth date the request is checked against', async () => {
      const { service, registration, dossiers } = setup();
      await expect(service.clientIds('u1')).resolves.toEqual(IDS);
      expect(registration.register).toHaveBeenCalledWith('u1');
      expect(dossiers.readForRegistration).toHaveBeenCalledWith('u1', 'p1');
    });
  });

  describe('transmit', () => {
    it('sends the SAS invoice under the SAS SAP number and keeps URSSAF’s id', async () => {
      const { service, client, invoices, audit } = setup();
      await expect(service.transmit('pay1', REQUEST)).resolves.toBe('dp-1');

      expect(invoices.issueNow).toHaveBeenCalledWith('pay1', expect.any(Date));
      const [[bodies]] = client.transmitPaymentRequests.mock.calls as [[unknown[]]];
      expect(bodies).toEqual([
        expect.objectContaining({
          idTiersFacturation: 'labsfood.fr',
          idClient: 'urssaf-c1',
          dateNaissanceClient: '1981-04-12T00:00:00.000Z',
          numFactureTiers: 'LF-CUS26-00001',
          dateFacture: '2026-12-08T00:00:00.000Z',
          dateDebutEmploi: '2026-12-07T19:30:00.000Z',
          mntFactureTTC: 180,
          mntFactureHT: 163.64,
          inputPrestations: [expect.objectContaining({ complement2: 'SAP100715036' })],
        }),
      ]);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'urssaf.payment_transmitted',
          subjectId: 'pay1',
          metadata: expect.objectContaining({ idDemandePaiement: 'dp-1' }),
        }),
      );
    });

    it('holds the request until an admin uploads the session invoice', async () => {
      const { service, client, invoices } = setup('sandbox', 'upload');
      await expect(service.transmit('pay1', REQUEST)).resolves.toBeNull();
      expect(invoices.issueNow).not.toHaveBeenCalled();
      expect(client.transmitPaymentRequests).not.toHaveBeenCalled();
    });

    it('sends the uploaded invoice’s number and date', async () => {
      const { service, client, prisma } = setup('sandbox', 'upload');
      prisma.payment.findUnique.mockResolvedValue({
        booking: {
          sessionInvoice: {
            invoiceNumber: 'FA-2026-0042',
            invoiceDate: new Date('2026-12-08T00:00:00Z'),
          },
        },
      });
      await expect(service.transmit('pay1', REQUEST)).resolves.toBe('dp-1');
      const [[bodies]] = client.transmitPaymentRequests.mock.calls as [[unknown[]]];
      expect(bodies).toEqual([
        expect.objectContaining({
          numFactureTiers: 'FA-2026-0042',
          dateFacture: '2026-12-08T00:00:00.000Z',
        }),
      ]);
    });

    it('defers when URSSAF cannot be reached: the job sends it again', async () => {
      const { service, client } = setup();
      client.transmitPaymentRequests.mockRejectedValue(
        new UrssafApiError(503, 'SERVICE_INDISPONIBLE', 'Indisponible'),
      );
      await expect(service.transmit('pay1', REQUEST)).resolves.toBeNull();
    });

    it('defers on a duplicate invoice: the job finds its id', async () => {
      const { service, client } = setup();
      client.transmitPaymentRequests.mockResolvedValue([
        { errors: [{ code: 'ERR_FACTURE_DOUBLON', message: 'Doublon' }] },
      ]);
      await expect(service.transmit('pay1', REQUEST)).resolves.toBeNull();
    });

    it('refuses with URSSAF’s reason when the request is rejected', async () => {
      const { service, client, audit } = setup();
      client.transmitPaymentRequests.mockResolvedValue([
        { errors: [{ code: 'ERR_MANDAT_ECHU', message: 'Mandat échu' }] },
      ]);
      await expect(service.transmit('pay1', REQUEST)).rejects.toMatchObject({
        status: 422,
        response: {
          code: 'URSSAF_PAYMENT_REQUEST_REFUSED',
          message: 'URSSAF ERR_MANDAT_ECHU: Mandat échu',
          urssafCodes: ['ERR_MANDAT_ECHU'],
        },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'urssaf.payment_transmitted',
          outcome: 'failed',
        }),
      );
    });

    it('closes the client’s links when URSSAF refuses their account', async () => {
      const { service, client, prisma } = setup();
      client.transmitPaymentRequests.mockResolvedValue([
        { errors: [{ code: 'ERR_CMPT_BLOQUE', message: 'Compte bloqué' }] },
      ]);
      await expect(service.transmit('pay1', REQUEST)).rejects.toBeDefined();
      expect(prisma.urssafLink.updateMany).toHaveBeenCalledWith({
        where: { clientId: 'u1', status: { in: ['pending', 'active'] } },
        data: {
          status: 'refused',
          refusalReason: 'URSSAF ERR_CMPT_BLOQUE: Compte bloqué',
          decidedAt: expect.any(Date),
        },
      });
    });

    it('keeps the links on a refusal about the request itself', async () => {
      const { service, client, prisma } = setup();
      client.transmitPaymentRequests.mockRejectedValue(
        new UrssafApiError(400, 'PARAM_INVALIDE', 'Requete incorrecte'),
      );
      await expect(service.transmit('pay1', REQUEST)).rejects.toBeDefined();
      expect(prisma.urssafLink.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a request URSSAF calls malformed', async () => {
      const { service, client } = setup();
      client.transmitPaymentRequests.mockRejectedValue(
        new UrssafApiError(400, 'PARAM_INVALIDE', 'Requete incorrecte'),
      );
      await expect(service.transmit('pay1', REQUEST)).rejects.toMatchObject({
        response: {
          code: 'URSSAF_PAYMENT_REQUEST_REFUSED',
          urssafCodes: ['PARAM_INVALIDE'],
        },
      });
    });

    it('never sends a request that breaks URSSAF’s rules', async () => {
      const { service, client } = setup();
      await expect(
        service.transmit('pay1', { ...REQUEST, serviceDate: new Date('2099-01-01') }),
      ).rejects.toMatchObject({ response: { code: 'URSSAF_PAYMENT_REQUEST_INVALID' } });
      expect(client.transmitPaymentRequests).not.toHaveBeenCalled();
    });
  });

  describe('refreshPending', () => {
    const settle = jest.fn();
    beforeEach(() => settle.mockReset());

    const row = (id: string, reference: string | null, invoiceNumber?: string) => ({
      id,
      amountTtc: 18000,
      metadata: {
        urssafGateway: 'sandbox',
        urssafReference: reference,
        debitedCents: 9000,
      },
      invoice: invoiceNumber ? { invoiceNumber } : null,
      booking: { clientId: 'u1', startsAt: new Date('2026-12-07T19:30:00Z') },
    });

    it('does nothing unless the gateway calls URSSAF', async () => {
      const { service, prisma } = setup('manual');
      await expect(service.refreshPending(settle)).resolves.toEqual({ skipped: 1 });
      expect(prisma.payment.findMany).not.toHaveBeenCalled();
    });

    it('settles what URSSAF paid or refused', async () => {
      const { service, prisma, client } = setup();
      prisma.payment.findMany.mockResolvedValue([row('p1', 'dp-1'), row('p2', 'dp-2')]);
      client.searchPaymentRequests.mockResolvedValue({
        infoDemandePaiements: [
          { idDemandePaiement: 'dp-1', statut: { code: '70' } },
          {
            idDemandePaiement: 'dp-2',
            statut: { code: '40' },
            infoRejet: { code: 'REFUS', commentaire: 'Contestée' },
          },
        ],
      });

      await service.refreshPending(settle);

      expect(prisma.payment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            method: 'avance_immediate',
            status: 'pending',
            metadata: { path: ['urssafGateway'], equals: 'sandbox' },
          }),
        }),
      );
      expect(client.searchPaymentRequests).toHaveBeenCalledWith(
        { idDemandePaiements: ['dp-1', 'dp-2'] },
        { paymentIds: ['p1', 'p2'] },
      );
      expect(settle).toHaveBeenCalledWith('p1', 'paid', undefined);
      expect(settle).toHaveBeenCalledWith('p2', 'refused', 'URSSAF 40: REFUS Contestée');
    });

    it('goes on when one read, or one settlement, fails', async () => {
      const { service, prisma, client } = setup();
      const ids = Array.from({ length: 12 }, (_, i) => `p${i}`);
      prisma.payment.findMany.mockResolvedValue(ids.map((id) => row(id, `dp-${id}`)));
      client.searchPaymentRequests
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValueOnce({
          infoDemandePaiements: [
            { idDemandePaiement: 'dp-p10', statut: { code: '70' } },
            { idDemandePaiement: 'dp-p11', statut: { code: '70' } },
          ],
        });
      settle.mockRejectedValueOnce(new Error('database'));

      const counts = await service.refreshPending(settle);

      expect(settle).toHaveBeenCalledWith('p11', 'paid', undefined);
      expect(counts).toMatchObject({ unread: 1, failed: 1, paid: 1 });
    });

    it('flags an unpaid request once, without settling it before the transfer', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const { service, prisma, client, audit } = setup();
      prisma.payment.findMany.mockResolvedValue([row('p1', 'dp-1')]);
      client.searchPaymentRequests.mockResolvedValue({
        infoDemandePaiements: [{ idDemandePaiement: 'dp-1', statut: { code: '60' } }],
      });

      await service.refreshPending(settle);

      expect(settle).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'urssaf.payment_unpaid', paymentId: 'p1' }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'urssaf.payment_unpaid',
          subjectId: 'p1',
          metadata: expect.objectContaining({ urssafStatus: '60' }),
        }),
      );
      expect(prisma.payment.updateMany).toHaveBeenCalledWith({
        where: { id: 'p1', status: 'pending' },
        data: {
          metadata: expect.objectContaining({
            urssafReference: 'dp-1',
            unpaid: { code: '60', at: expect.any(String) },
          }),
        },
      });

      // Already flagged: the next run says nothing new.
      audit.record.mockClear();
      prisma.payment.findMany.mockResolvedValue([
        {
          ...row('p1', 'dp-1'),
          metadata: {
            ...row('p1', 'dp-1').metadata,
            urssafLastStatus: { code: '60', label: null, at: 'x' },
            unpaid: { code: '60', at: 'x' },
          },
        },
      ]);
      await service.refreshPending(settle);
      expect(audit.record).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('finds the id of a request URSSAF took while the answer was lost', async () => {
      const { service, prisma, client } = setup();
      prisma.payment.findMany.mockResolvedValue([row('p1', null, 'LF-CUS26-00001')]);
      client.searchPaymentRequests.mockResolvedValue({
        infoDemandePaiements: [{ idDemandePaiement: 'dp-9', statut: { code: '10' } }],
      });

      await service.refreshPending(settle);

      expect(client.searchPaymentRequests).toHaveBeenCalledWith(
        { numFactureTiers: ['LF-CUS26-00001'] },
        expect.objectContaining({ paymentIds: ['p1'] }),
      );
      expect(client.transmitPaymentRequests).not.toHaveBeenCalled();
      expect(prisma.payment.updateMany).toHaveBeenCalledWith({
        where: { id: 'p1', status: 'pending' },
        data: {
          metadata: expect.objectContaining({
            debitedCents: 9000,
            urssafReference: 'dp-9',
            transmittedAt: expect.any(String),
          }),
        },
      });
    });

    it('sends a deferred request again when URSSAF never got it', async () => {
      const { service, prisma, client } = setup();
      prisma.payment.findMany.mockResolvedValue([row('p1', null, 'LF-CUS26-00001')]);

      await service.refreshPending(settle);

      expect(client.transmitPaymentRequests).toHaveBeenCalled();
      expect(prisma.payment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { metadata: expect.objectContaining({ urssafReference: 'dp-1' }) },
        }),
      );
    });

    it('keeps each change of URSSAF status on the payment and audits it once', async () => {
      const { service, prisma, client, audit } = setup();
      prisma.payment.findMany.mockResolvedValue([row('p1', 'dp-1')]);
      client.searchPaymentRequests.mockResolvedValue({
        infoDemandePaiements: [
          { idDemandePaiement: 'dp-1', statut: { code: '20', libelle: 'En attente' } },
        ],
      });

      await service.refreshPending(settle);

      expect(prisma.payment.updateMany).toHaveBeenCalledWith({
        where: { id: 'p1', status: 'pending' },
        data: {
          metadata: expect.objectContaining({
            urssafLastStatus: { code: '20', label: 'En attente', at: expect.any(String) },
            urssafStatusHistory: [
              { code: '20', label: 'En attente', at: expect.any(String) },
            ],
          }),
        },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'urssaf.payment_status',
          subjectId: 'p1',
          metadata: { mode: 'sandbox', from: null, to: '20' },
        }),
      );

      // Same status on the next run: nothing written, nothing audited.
      prisma.payment.updateMany.mockClear();
      audit.record.mockClear();
      prisma.payment.findMany.mockResolvedValue([
        {
          ...row('p1', 'dp-1'),
          metadata: {
            ...row('p1', 'dp-1').metadata,
            urssafLastStatus: { code: '20', label: 'En attente', at: 'x' },
          },
        },
      ]);
      await service.refreshPending(settle);
      expect(prisma.payment.updateMany).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('counts the attempts at a request URSSAF could not be reached for', async () => {
      const { service, prisma, client } = setup();
      prisma.payment.findMany.mockResolvedValue([
        {
          ...row('p1', null),
          metadata: { ...row('p1', null).metadata, transmitAttempts: 2 },
        },
      ]);
      client.transmitPaymentRequests.mockRejectedValue(
        new UrssafApiError(503, 'HTTP_503', 'down'),
      );

      await expect(service.refreshPending(settle)).resolves.toEqual(
        expect.objectContaining({ deferred: 1 }),
      );
      expect(prisma.payment.updateMany).toHaveBeenCalledWith({
        where: { id: 'p1', status: 'pending' },
        data: {
          metadata: expect.objectContaining({
            transmitAttempts: 3,
            lastDeferredAt: expect.any(String),
          }),
        },
      });
    });

    it('runs the job under one id that every line and row of the run carries', async () => {
      const { service, prisma } = setup();
      let seen: string | undefined;
      prisma.payment.findMany.mockImplementation(() => {
        seen = currentRequest()?.requestId;
        return Promise.resolve([]);
      });
      await service.refreshPending(settle);
      expect(seen).toMatch(/^job-urssaf-payments-refresh-[0-9a-f]{8}$/);
    });

    it('leaves a request alone while its session invoice is missing', async () => {
      const { service, prisma, client } = setup('sandbox', 'upload');
      prisma.payment.findMany.mockResolvedValue([row('p1', null)]);
      await expect(service.refreshPending(settle)).resolves.toEqual(
        expect.objectContaining({ awaiting_invoice: 1 }),
      );
      expect(client.searchPaymentRequests).not.toHaveBeenCalled();
      expect(client.transmitPaymentRequests).not.toHaveBeenCalled();
    });

    it('reads one booking only when asked, after an upload', async () => {
      const { service, prisma } = setup();
      await service.refreshPending(settle, 'b1');
      expect(prisma.payment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ bookingId: 'b1' }) }),
      );
    });

    it('fails a deferred request URSSAF then refuses', async () => {
      const { service, prisma, client } = setup();
      prisma.payment.findMany.mockResolvedValue([row('p1', null)]);
      client.transmitPaymentRequests.mockResolvedValue([
        { errors: [{ code: 'ERR_MANDAT_ECHU', message: 'Mandat échu' }] },
      ]);

      await service.refreshPending(settle);

      expect(settle).toHaveBeenCalledWith(
        'p1',
        'refused',
        'URSSAF ERR_MANDAT_ECHU: Mandat échu',
      );
    });
  });
});
