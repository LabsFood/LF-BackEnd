import {
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { AuditService } from '../../common/audit/audit.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { UsersService } from '../users/users.service';
import { BookingPaymentsService } from './booking-payments.service';
import type { CommissionDebitsService } from './commission-debits.service';
import type { PaymentsService } from './payments.service';
import { settlePayment } from './payment-settlement';
import { UrssafGateway } from './urssaf.gateway';
import type { UrssafPaymentRequestsService } from './urssaf-payment-requests.service';
import type { UrssafRegistrationService } from './urssaf-registration.service';

jest.mock('./payment-settlement', () => ({
  ...jest.requireActual<object>('./payment-settlement'),
  settlePayment: jest.fn(),
  assertNoPendingCesu: jest.fn(),
  bookingCoverage: jest.fn().mockResolvedValue({ remainingAmountCents: 18000 }),
}));
jest.mock('./payment-rules', () => ({
  ...jest.requireActual<object>('./payment-rules'),
  assertPayable: jest.fn(),
}));
jest.mock('./payment-mix', () => ({ assertMethodCombinable: jest.fn() }));
jest.mock('../users/french-tax-resident', () => ({
  cardOnlyForClient: jest.fn().mockResolvedValue(false),
}));
jest.mock('./commission-policy', () => ({
  commissionForPayment: jest.fn().mockResolvedValue({ rateBps: 1500 }),
}));

const PAYMENT_ID = 'p1';
const UPDATED_AT = new Date('2026-11-16T10:00:00Z');

function setup(
  mode: 'disabled' | 'simulated' | 'manual' | 'sandbox' | 'live',
  metadata: object = {},
  invoicingMode: 'generated' | 'upload' = 'generated',
) {
  const payment = {
    id: PAYMENT_ID,
    bookingId: 'b1',
    amountTtc: 18000,
    status: 'pending',
    metadata,
    updatedAt: UPDATED_AT,
  };
  const tx = {
    payment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    commission: {
      findUnique: jest.fn().mockResolvedValue({ id: 'c1' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = {
    payment: {
      findFirst: jest.fn().mockResolvedValue(payment),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'p9' }),
      update: jest.fn().mockResolvedValue({}),
    },
    chefProfile: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'chef1',
        userId: 'chef-user',
        immediateAdvanceEnabled: true,
        sapProfile: { urssafTiersPrestationStatus: 'active', novaCode: 'SAP123456789' },
      }),
    },
    urssafClientDossier: {
      count: jest.fn().mockResolvedValue(0),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    urssafLink: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({ id: 'l1', status: 'pending' }),
      update: jest.fn().mockResolvedValue({
        id: 'l1',
        status: 'active',
        refusalReason: null,
        requestedAt: new Date('2026-12-08T10:00:00Z'),
        decidedAt: new Date('2026-12-08T11:00:00Z'),
        chefProfile: { id: 'chef1', displayName: 'Chef' },
      }),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: 'l1',
        status: 'pending',
        refusalReason: null,
        requestedAt: new Date('2026-12-08T10:00:00Z'),
        decidedAt: null,
        chefProfile: { id: 'chef1', displayName: 'Chef' },
      }),
    },
    booking: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: 'b1',
        reference: 'LF-B1',
        clientId: 'client1',
        currency: 'EUR',
        startsAt: new Date('2026-12-07T19:30:00Z'),
        addressPostalCode: '75011',
        chefProfile: {
          id: 'chef1',
          cesuEnabled: true,
          immediateAdvanceEnabled: true,
          sapProfile: { urssafTiersPrestationStatus: 'active' },
          sepaMandate: null,
        },
      }),
    },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const commissionDebits = { onCommissionDue: jest.fn() };
  const audit = { record: jest.fn() };
  const payments = { closeOpenCardAttempts: jest.fn() };
  const users = {
    ensurePersistedFromClerk: jest.fn().mockResolvedValue({ id: 'admin' }),
  };
  const registration = {
    register: jest.fn().mockResolvedValue('urssaf-c1'),
    refreshClient: jest.fn().mockResolvedValue('pending'),
  };
  const requests = {
    clientIds: jest
      .fn()
      .mockResolvedValue({ idClient: 'urssaf-c1', birthDate: '1981-04-12' }),
    transmit: jest.fn().mockResolvedValue('dp-1'),
  };
  const gateway = new UrssafGateway({ get: () => mode } as unknown as ConfigService);
  const service = new BookingPaymentsService(
    prisma as unknown as PrismaService,
    users as unknown as UsersService,
    {
      get: (key: string, fallback: unknown) =>
        key === 'payments.invoicingMode' ? invoicingMode : fallback,
    } as unknown as ConfigService,
    gateway,
    commissionDebits as unknown as CommissionDebitsService,
    audit as unknown as AuditService,
    registration as unknown as UrssafRegistrationService,
    requests as unknown as UrssafPaymentRequestsService,
    payments as unknown as PaymentsService,
    {
      recordRefund: jest.fn(),
      recordReprise: jest.fn(),
      lostToDisputes: jest.fn().mockResolvedValue(0),
    } as never,
  );
  return { service, prisma, commissionDebits, audit, registration, requests };
}

describe('BookingPaymentsService — manual URSSAF route', () => {
  beforeEach(() => jest.mocked(settlePayment).mockReset());

  describe('adminPayments', () => {
    const row = (metadata: object, sessionInvoice: object | null = null) => ({
      id: PAYMENT_ID,
      status: 'pending',
      amountTtc: 18000,
      metadata,
      failureReason: null,
      createdAt: UPDATED_AT,
      paidAt: null,
      booking: {
        id: 'b1',
        reference: 'LF-B1',
        shoppingFeeCents: 0,
        client: { fullName: 'Marie Dupont', email: 'm@example.com' },
        chefProfile: { id: 'chef1', displayName: 'Chef', sapProfile: null },
        sessionInvoice,
      },
    });

    it('tells a request held for its uploaded invoice from one to enter by hand', async () => {
      const { service, prisma } = setup('sandbox', {}, 'upload');
      Object.assign(prisma.payment, {
        findMany: jest
          .fn()
          .mockResolvedValue([
            row({ urssafGateway: 'sandbox' }),
            row({ urssafGateway: 'sandbox' }, { invoiceNumber: 'FA-1' }),
            row({ urssafGateway: 'manual' }),
          ]),
      });
      const rows = await service.adminPayments();
      expect(rows.map((r) => [r.gateway, r.awaitingInvoice])).toEqual([
        ['sandbox', true],
        ['sandbox', false],
        ['manual', false],
      ]);
    });

    it('never holds a request while the platform generates its invoices', async () => {
      const { service, prisma } = setup('sandbox');
      Object.assign(prisma.payment, {
        findMany: jest.fn().mockResolvedValue([row({ urssafGateway: 'sandbox' })]),
      });
      const [only] = await service.adminPayments();
      expect(only.awaitingInvoice).toBe(false);
    });
  });

  describe('markTransmitted', () => {
    it('records the intermediary reference once', async () => {
      const { service, prisma, audit } = setup('manual', { debitedCents: 9000 });
      const result = await service.markTransmitted('clerk', PAYMENT_ID, ' UNI-42 ');

      expect(prisma.payment.updateMany).toHaveBeenCalledWith({
        where: { id: PAYMENT_ID, status: 'pending', updatedAt: UPDATED_AT },
        data: {
          metadata: expect.objectContaining({
            debitedCents: 9000,
            externalReference: 'UNI-42',
            transmittedAt: expect.any(String),
          }),
        },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'urssaf.payment_transmitted' }),
      );
      expect(result).toEqual(
        expect.objectContaining({ paymentId: PAYMENT_ID, externalReference: 'UNI-42' }),
      );
    });

    it('answers 409 the second time', async () => {
      const { service } = setup('manual', { transmittedAt: '2026-11-16T09:00:00Z' });
      await expect(
        service.markTransmitted('clerk', PAYMENT_ID, 'UNI-42'),
      ).rejects.toMatchObject({
        response: { code: 'URSSAF_ALREADY_TRANSMITTED' },
      });
    });

    it('answers 409 when another admin got there first', async () => {
      const { service, prisma } = setup('manual');
      prisma.payment.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        service.markTransmitted('clerk', PAYMENT_ID, 'UNI-42'),
      ).rejects.toMatchObject({
        response: { code: 'URSSAF_ALREADY_TRANSMITTED' },
      });
    });

    it('is refused when the gateway is disabled', async () => {
      const { service } = setup('disabled');
      await expect(
        service.markTransmitted('clerk', PAYMENT_ID, 'UNI-42'),
      ).rejects.toMatchObject({
        response: { code: 'URSSAF_NOT_MANUAL_OR_SIMULATED' },
      });
    });
  });

  describe('recordAdminOutcome', () => {
    it('refuses `paid` in manual mode without a reference', async () => {
      const { service, commissionDebits } = setup('manual');
      await expect(
        service.recordAdminOutcome('clerk', PAYMENT_ID, 'paid', undefined, undefined),
      ).rejects.toMatchObject({ response: { code: 'URSSAF_REFERENCE_REQUIRED' } });
      expect(settlePayment).not.toHaveBeenCalled();
      expect(commissionDebits.onCommissionDue).not.toHaveBeenCalled();
    });

    it('settles a paid request in manual mode but leaves the commission to the admin', async () => {
      const { service, commissionDebits, audit } = setup('manual', {
        externalReference: 'UNI-42',
        transmittedAt: '2026-11-16T09:00:00Z',
      });
      const result = await service.recordAdminOutcome(
        'clerk',
        PAYMENT_ID,
        'paid',
        undefined,
        undefined,
      );

      expect(result.status).toBe('succeeded');
      expect(settlePayment).toHaveBeenCalled();
      expect(commissionDebits.onCommissionDue).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'urssaf.payment_recorded' }),
      );
    });

    it('takes the reference from the body when none was recorded', async () => {
      const { service, prisma } = setup('manual');
      await service.recordAdminOutcome('clerk', PAYMENT_ID, 'paid', undefined, 'UNI-43');
      expect(prisma.payment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { metadata: expect.objectContaining({ externalReference: 'UNI-43' }) },
        }),
      );
      expect(settlePayment).toHaveBeenCalled();
    });

    it('accepts a refusal without a reference: the intermediary may refuse before giving one', async () => {
      const { service } = setup('manual');
      const result = await service.recordAdminOutcome(
        'clerk',
        PAYMENT_ID,
        'refused',
        'IBAN invalide',
        undefined,
      );
      expect(result.status).toBe('failed');
    });

    it('lets an admin override an API request in live, without a reference to give', async () => {
      const { service, commissionDebits, audit } = setup('live', {
        urssafGateway: 'live',
        urssafReference: 'dp-1',
        transmittedAt: '2026-12-08T09:00:00Z',
      });
      const result = await service.recordAdminOutcome(
        'clerk',
        PAYMENT_ID,
        'paid',
        undefined,
        undefined,
      );
      expect(result.status).toBe('succeeded');
      expect(commissionDebits.onCommissionDue).toHaveBeenCalledWith('c1');
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'urssaf.payment_recorded',
          metadata: { outcome: 'paid', mode: 'live' },
        }),
      );
    });

    it('still wants the reference for a request left from the manual mode in live', async () => {
      const { service } = setup('live', { urssafGateway: 'manual' });
      await expect(
        service.recordAdminOutcome('clerk', PAYMENT_ID, 'paid', undefined, undefined),
      ).rejects.toMatchObject({ response: { code: 'URSSAF_REFERENCE_REQUIRED' } });
    });

    it('keeps the automatic commission debit in simulated mode', async () => {
      const { service, commissionDebits, audit } = setup('simulated');
      await service.recordAdminOutcome('clerk', PAYMENT_ID, 'paid', undefined, undefined);
      expect(commissionDebits.onCommissionDue).toHaveBeenCalledWith('c1');
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'urssaf.payment_simulated' }),
      );
    });
  });

  describe('decideLink', () => {
    it('lets an admin reopen a link URSSAF closed, in live too', async () => {
      const { service, prisma, audit } = setup('live');
      prisma.urssafLink.findUnique.mockResolvedValue({ id: 'l1', status: 'refused' });
      await service.decideLink('clerk', 'l1', 'active', undefined);
      expect(prisma.urssafLink.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'active' }) }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'urssaf.link_recorded',
          metadata: { from: 'refused', to: 'active', mode: 'live' },
        }),
      );
    });
  });

  describe('requestLink', () => {
    // The request is made under the SAS SAP declaration: without it, no advance.
    const savedSap = process.env.SAP_DECLARATION_NUMBER;
    beforeAll(() => {
      process.env.SAP_DECLARATION_NUMBER = 'SAP100715036';
    });
    afterAll(() => {
      process.env.SAP_DECLARATION_NUMBER = savedSap;
    });

    it('waits for the URSSAF dossier in manual mode', async () => {
      const { service } = setup('manual');
      await expect(service.requestLink('clerk', 'chef1')).rejects.toMatchObject({
        response: { code: 'URSSAF_DOSSIER_MISSING' },
      });
    });

    it('waits for the URSSAF dossier with the API too', async () => {
      const { service, registration } = setup('sandbox');
      await expect(service.requestLink('clerk', 'chef1')).rejects.toMatchObject({
        response: { code: 'URSSAF_DOSSIER_MISSING' },
      });
      expect(registration.register).not.toHaveBeenCalled();
    });

    it('registers the client with URSSAF, then reads whether the link opens', async () => {
      const { service, prisma, registration } = setup('sandbox');
      prisma.urssafClientDossier.count.mockResolvedValue(1);
      const link = await service.requestLink('clerk', 'chef1');
      expect(registration.register).toHaveBeenCalledWith('admin');
      expect(registration.refreshClient).toHaveBeenCalledWith('admin', 'urssaf-c1');
      expect(link).toMatchObject({ id: 'l1', status: 'pending' });
    });

    it('keeps the link waiting when URSSAF cannot be reached: the job retries', async () => {
      const { service, prisma, registration } = setup('sandbox');
      prisma.urssafClientDossier.count.mockResolvedValue(1);
      registration.register.mockRejectedValue(
        new ServiceUnavailableException({ code: 'URSSAF_UNAVAILABLE' }),
      );
      await expect(service.requestLink('clerk', 'chef1')).resolves.toMatchObject({
        status: 'pending',
      });
    });

    it('passes on a refusal the client can act on', async () => {
      const { service, prisma, registration } = setup('sandbox');
      prisma.urssafClientDossier.count.mockResolvedValue(1);
      registration.register.mockRejectedValue(
        new UnprocessableEntityException({ code: 'URSSAF_REGISTRATION_REFUSED' }),
      );
      await expect(service.requestLink('clerk', 'chef1')).rejects.toMatchObject({
        response: { code: 'URSSAF_REGISTRATION_REFUSED' },
      });
    });

    it('calls nothing in manual mode', async () => {
      const { service, prisma, registration } = setup('manual');
      prisma.urssafClientDossier.count.mockResolvedValue(1);
      await service.requestLink('clerk', 'chef1');
      expect(registration.register).not.toHaveBeenCalled();
    });
  });

  describe('settleWithUrssafFor, with the API', () => {
    const savedSap = process.env.SAP_DECLARATION_NUMBER;
    beforeAll(() => {
      process.env.SAP_DECLARATION_NUMBER = 'SAP100715036';
    });
    afterAll(() => {
      process.env.SAP_DECLARATION_NUMBER = savedSap;
    });

    function apiSetup() {
      const ctx = setup('sandbox');
      ctx.prisma.urssafLink.findUnique.mockResolvedValue({ status: 'active' });
      return ctx;
    }

    it('refuses a session that started before the client accepted the registration', async () => {
      const { service, prisma, requests } = apiSetup();
      prisma.urssafClientDossier.findUnique.mockResolvedValue({
        transmissionSince: new Date('2026-12-08T10:00:00Z'),
      });
      await expect(service.settleWithUrssafFor('b1')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'URSSAF_SESSION_BEFORE_LINK' }),
      });
      expect(prisma.payment.create).not.toHaveBeenCalled();
      expect(requests.transmit).not.toHaveBeenCalled();
    });

    it('reads the client at URSSAF before creating anything, then keeps the request id', async () => {
      const { service, prisma, requests } = apiSetup();
      const result = await service.settleWithUrssafFor('b1');

      expect(requests.clientIds).toHaveBeenCalledWith('client1');
      expect(prisma.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            metadata: expect.objectContaining({ urssafGateway: 'sandbox' }),
          }),
        }),
      );
      expect(requests.transmit).toHaveBeenCalledWith('p9', {
        clientId: 'client1',
        serviceDate: new Date('2026-12-07T19:30:00Z'),
        serviceEndsAt: undefined, // the mock booking has no end
        amountTtcCents: 18000,
        ids: { idClient: 'urssaf-c1', birthDate: '1981-04-12' },
      });
      expect(prisma.payment.update).toHaveBeenCalledWith({
        where: { id: 'p9' },
        data: {
          metadata: expect.objectContaining({
            urssafReference: 'dp-1',
            urssafGateway: 'sandbox',
            transmittedAt: expect.any(String),
          }),
        },
      });
      expect(result).toMatchObject({ paymentId: 'p9', status: 'processing' });
    });

    it('creates nothing when the client cannot be read at URSSAF', async () => {
      const { service, prisma, requests } = apiSetup();
      requests.clientIds.mockRejectedValue(
        new ServiceUnavailableException({ code: 'URSSAF_UNAVAILABLE' }),
      );
      await expect(service.settleWithUrssafFor('b1')).rejects.toMatchObject({
        response: { code: 'URSSAF_UNAVAILABLE' },
      });
      expect(prisma.payment.create).not.toHaveBeenCalled();
    });

    it('keeps a deferred request processing: the job sends it again', async () => {
      const { service, prisma, requests } = apiSetup();
      requests.transmit.mockResolvedValue(null);
      await expect(service.settleWithUrssafFor('b1')).resolves.toMatchObject({
        status: 'processing',
        transmittedAt: null,
      });
      // `fail` runs in a transaction: none means the payment stays pending.
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('fails the payment with URSSAF’s reason and passes the refusal on', async () => {
      const { service, prisma, requests } = apiSetup();
      requests.transmit.mockRejectedValue(
        new UnprocessableEntityException({
          code: 'URSSAF_PAYMENT_REQUEST_REFUSED',
          message: 'URSSAF ERR_MANDAT_ECHU: Mandat échu',
        }),
      );
      await expect(service.settleWithUrssafFor('b1')).rejects.toMatchObject({
        response: { code: 'URSSAF_PAYMENT_REQUEST_REFUSED' },
      });
      expect(prisma.$transaction).toHaveBeenCalled();
    });
  });
});
