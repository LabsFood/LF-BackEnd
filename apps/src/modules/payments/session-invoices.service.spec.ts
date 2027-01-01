import type { ConfigService } from '@nestjs/config';

import type { AuditService } from '../../common/audit/audit.service';
import type { BrevoService } from '../../integrations/brevo.service';
import type { SupabaseService } from '../../integrations/supabase.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { UsersService } from '../users/users.service';
import type { BookingPaymentsService } from './booking-payments.service';
import { SessionInvoicesService } from './session-invoices.service';

const BOOKING_ID = 'b0000000-0000-4000-8000-000000000001';
const UPLOAD_ID = 'up_0123456789abcdef01234567';
const INPUT = {
  uploadId: UPLOAD_ID,
  invoiceNumber: 'FA-2026-0042',
  invoiceDate: '2026-12-08',
};
const BOOKING = {
  id: BOOKING_ID,
  startsAt: new Date('2026-12-07T18:00:00Z'),
  amountTtc: 18000,
  priceCents: 18000,
  currency: 'EUR',
  client: { email: 'marie@example.com', fullName: 'Marie Dupont' },
  payments: [] as Array<{ method: string; metadata: unknown }>,
  sessionInvoice: null as null | Record<string, unknown>,
};

function setup(mode: 'upload' | 'generated' = 'upload') {
  const prisma = {
    booking: { findUnique: jest.fn().mockResolvedValue(BOOKING), findMany: jest.fn() },
    sessionInvoice: {
      findFirst: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({
        bookingId: BOOKING_ID,
        invoiceNumber: 'FA-2026-0042',
        invoiceDate: new Date('2026-12-08'),
        amountTtcCents: 18000,
        uploadedAt: new Date('2026-12-08T10:00:00Z'),
      }),
    },
    paymentInvoice: { count: jest.fn().mockResolvedValue(0) },
    chefSubscriptionCharge: { count: jest.fn().mockResolvedValue(0) },
  };
  const bucket = {
    createSignedUploadUrl: jest
      .fn()
      .mockResolvedValue({ data: { signedUrl: 'https://upload' }, error: null }),
    info: jest
      .fn()
      .mockResolvedValue({ data: { size: 1000, contentType: 'application/pdf' } }),
    download: jest.fn().mockResolvedValue({ data: new Blob(['%PDF-1.7']), error: null }),
    createSignedUrl: jest
      .fn()
      .mockResolvedValue({ data: { signedUrl: 'https://read' }, error: null }),
  };
  const supabase = {
    configured: true,
    getClient: () => ({ storage: { from: () => bucket } }),
  };
  const users = {
    ensurePersistedFromClerk: jest.fn().mockResolvedValue({ id: 'admin' }),
  };
  const audit = { record: jest.fn() };
  const brevo = {
    templates: { sessionInvoiceClient: 42 },
    sendTemplate: jest.fn().mockResolvedValue({ sent: true }),
  };
  const bookingPayments = { sendAwaitingUrssaf: jest.fn().mockResolvedValue(undefined) };
  const config = {
    get: (key: string, fallback?: unknown) =>
      key === 'payments.invoicingMode' ? mode : fallback,
  } as unknown as ConfigService;
  const service = new SessionInvoicesService(
    prisma as unknown as PrismaService,
    supabase as unknown as SupabaseService,
    users as unknown as UsersService,
    config,
    audit as unknown as AuditService,
    brevo as unknown as BrevoService,
    bookingPayments as unknown as BookingPaymentsService,
  );
  return { service, prisma, bucket, audit, brevo, bookingPayments };
}

describe('SessionInvoicesService', () => {
  beforeAll(() => jest.useFakeTimers().setSystemTime(new Date('2026-12-08T12:00:00Z')));
  afterAll(() => jest.useRealTimers());

  describe('uploadUrl', () => {
    it('hands out a signed PUT for a PDF under the booking', async () => {
      const { service, bucket } = setup();
      const upload = await service.uploadUrl(BOOKING_ID, 'application/pdf', 1000);
      expect(upload).toEqual(
        expect.objectContaining({ method: 'PUT', url: 'https://upload' }),
      );
      expect(bucket.createSignedUploadUrl).toHaveBeenCalledWith(
        `sessions/${BOOKING_ID}/${upload.uploadId}.pdf`,
      );
    });

    it('takes PDF only', async () => {
      const { service } = setup();
      await expect(
        service.uploadUrl(BOOKING_ID, 'image/png', 1000),
      ).rejects.toMatchObject({ response: { code: 'UNSUPPORTED_MEDIA_TYPE' } });
    });

    it('is closed while the platform generates the invoices', async () => {
      const { service } = setup('generated');
      await expect(
        service.uploadUrl(BOOKING_ID, 'application/pdf', 1000),
      ).rejects.toMatchObject({ response: { code: 'INVOICING_NOT_UPLOAD' } });
    });
  });

  describe('current', () => {
    it('says the mode and that no invoice is there yet', async () => {
      const { service } = setup();
      await expect(service.current(BOOKING_ID)).resolves.toEqual({
        expectedTtcCents: 18000,
        invoicingMode: 'upload',
        invoice: null,
      });
    });

    it('shows the invoice, locked once URSSAF received it', async () => {
      const { service, prisma } = setup('generated');
      prisma.booking.findUnique.mockResolvedValue({
        ...BOOKING,
        sessionInvoice: {
          invoiceNumber: 'FA-2026-0041',
          invoiceDate: new Date('2026-12-07'),
          storagePath: 'x',
          amountTtcCents: 18000,
          uploadedAt: new Date('2026-12-07T10:00:00Z'),
        },
        payments: [{ method: 'avance_immediate', metadata: { urssafReference: 'dp-1' } }],
      });
      await expect(service.current(BOOKING_ID)).resolves.toEqual({
        expectedTtcCents: 18000,
        invoicingMode: 'generated',
        invoice: {
          invoiceNumber: 'FA-2026-0041',
          invoiceDate: '2026-12-07',
          amountTtcCents: 18000,
          uploadedAt: new Date('2026-12-07T10:00:00Z'),
          locked: true,
        },
      });
    });
  });

  describe('save', () => {
    it('records the invoice, tells the client, and sends a waiting URSSAF request', async () => {
      const { service, prisma, audit, brevo, bookingPayments } = setup();
      const result = await service.save('clerk', BOOKING_ID, INPUT);

      expect(prisma.sessionInvoice.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { bookingId: BOOKING_ID },
          create: expect.objectContaining({
            bookingId: BOOKING_ID,
            invoiceNumber: 'FA-2026-0042',
            invoiceDate: new Date('2026-12-08T00:00:00.000Z'),
            amountTtcCents: 18000,
            storagePath: `sessions/${BOOKING_ID}/${UPLOAD_ID}.pdf`,
            uploadedById: 'admin',
          }),
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'session_invoice.uploaded',
          subjectId: BOOKING_ID,
        }),
      );
      expect(brevo.sendTemplate).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: 42,
          to: { email: 'marie@example.com', name: 'Marie Dupont' },
          params: expect.objectContaining({
            firstName: 'Marie',
            invoiceNumber: 'FA-2026-0042',
            replaced: false,
          }),
        }),
      );
      expect(bookingPayments.sendAwaitingUrssaf).toHaveBeenCalledWith(BOOKING_ID);
      expect(result.replaced).toBe(false);
    });

    it('replaces an invoice, keeping the former one in the audit', async () => {
      const { service, prisma, audit } = setup();
      prisma.booking.findUnique.mockResolvedValue({
        ...BOOKING,
        sessionInvoice: {
          invoiceNumber: 'FA-2026-0041',
          invoiceDate: new Date('2026-12-07'),
          storagePath: 'sessions/old.pdf',
        },
      });
      const result = await service.save('clerk', BOOKING_ID, INPUT);
      expect(result.replaced).toBe(true);
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'session_invoice.replaced',
          metadata: expect.objectContaining({
            previous: {
              invoiceNumber: 'FA-2026-0041',
              invoiceDate: '2026-12-07',
              storagePath: 'sessions/old.pdf',
            },
          }),
        }),
      );
    });

    it('locks the invoice once URSSAF received it', async () => {
      const { service, prisma } = setup();
      prisma.booking.findUnique.mockResolvedValue({
        ...BOOKING,
        sessionInvoice: {
          invoiceNumber: 'FA-2026-0041',
          invoiceDate: new Date('2026-12-07'),
          storagePath: 'x',
        },
        payments: [{ method: 'avance_immediate', metadata: { urssafReference: 'dp-1' } }],
      });
      await expect(service.save('clerk', BOOKING_ID, INPUT)).rejects.toMatchObject({
        response: { code: 'SESSION_INVOICE_LOCKED' },
      });
      expect(prisma.sessionInvoice.upsert).not.toHaveBeenCalled();
    });

    it('refuses a number another invoice carries', async () => {
      const { service, prisma } = setup();
      prisma.paymentInvoice.count.mockResolvedValue(1);
      await expect(service.save('clerk', BOOKING_ID, INPUT)).rejects.toMatchObject({
        response: { code: 'INVOICE_NUMBER_TAKEN' },
      });
    });

    it('refuses a date before the session', async () => {
      const { service } = setup();
      await expect(
        service.save('clerk', BOOKING_ID, { ...INPUT, invoiceDate: '2026-12-06' }),
      ).rejects.toMatchObject({
        response: {
          code: 'SESSION_INVOICE_INVALID',
          errors: [{ field: 'invoiceDate', code: 'BEFORE_SERVICE' }],
        },
      });
    });

    it('refuses a text file renamed .pdf, and records nothing', async () => {
      const { service, prisma, bucket, brevo } = setup();
      bucket.download.mockResolvedValueOnce({ data: new Blob(['bonjour']), error: null });
      await expect(service.save('clerk', BOOKING_ID, INPUT)).rejects.toMatchObject({
        response: { code: 'UNSUPPORTED_MEDIA_TYPE' },
      });
      expect(prisma.sessionInvoice.upsert).not.toHaveBeenCalled();
      expect(brevo.sendTemplate).not.toHaveBeenCalled();
    });

    it('refuses a file that never arrived, or is not a PDF', async () => {
      const { service, bucket } = setup();
      bucket.info.mockResolvedValueOnce({ data: null, error: { message: 'nope' } });
      await expect(service.save('clerk', BOOKING_ID, INPUT)).rejects.toMatchObject({
        response: { code: 'UPLOAD_NOT_CONFIRMED' },
      });
      bucket.info.mockResolvedValueOnce({
        data: { size: 1000, contentType: 'image/png' },
      });
      await expect(service.save('clerk', BOOKING_ID, INPUT)).rejects.toMatchObject({
        response: { code: 'UNSUPPORTED_MEDIA_TYPE' },
      });
    });
  });
});
