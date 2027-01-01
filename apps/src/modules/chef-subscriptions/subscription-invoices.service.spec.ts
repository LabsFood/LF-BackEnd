import { SubscriptionInvoicesService } from './subscription-invoices.service';

const CHARGE = {
  id: 'ch1',
  chefProfileId: 'chef',
  chefProfile: { userId: 'user' },
  paidAt: new Date('2026-12-05T10:00:00Z'),
  periodStart: new Date('2026-12-05T10:00:00Z'),
  invoiceNumber: null as string | null,
  invoiceDate: null as Date | null,
  invoiceStoragePath: null as string | null,
};
const INPUT = {
  uploadId: 'up_0123456789abcdef01234567',
  invoiceNumber: 'FA-2026-0107',
  invoiceDate: '2026-12-05',
};

function setup(charge: Partial<typeof CHARGE> | null = {}, mode = 'upload') {
  const prisma = {
    chefSubscriptionCharge: {
      findFirst: jest.fn().mockResolvedValue(charge && { ...CHARGE, ...charge }),
      update: jest.fn().mockResolvedValue({}),
    },
    sessionInvoice: { count: jest.fn().mockResolvedValue(0) },
    paymentInvoice: { count: jest.fn().mockResolvedValue(0) },
  };
  const bucket = {
    info: jest
      .fn()
      .mockResolvedValue({ data: { size: 1000, contentType: 'application/pdf' } }),
    createSignedUploadUrl: jest
      .fn()
      .mockResolvedValue({ data: { signedUrl: 'https://upload' }, error: null }),
    download: jest.fn().mockResolvedValue({ data: new Blob(['%PDF-1.7']), error: null }),
  };
  const audit = { record: jest.fn() };
  const notify = jest.fn().mockResolvedValue({});
  const service = new SubscriptionInvoicesService(
    prisma as never,
    { configured: true, getClient: () => ({ storage: { from: () => bucket } }) } as never,
    { ensurePersistedFromClerk: () => Promise.resolve({ id: 'admin' }) } as never,
    {
      get: (key: string, fallback?: unknown) =>
        key === 'payments.invoicingMode' ? mode : fallback,
    } as never,
    audit as never,
    { notify } as never,
  );
  return { service, prisma, bucket, audit, notify };
}
const code = (value: string) => ({ response: { code: value } });

describe('SubscriptionInvoicesService', () => {
  beforeAll(() => jest.useFakeTimers({ now: new Date('2026-12-22T10:00:00Z') }));
  afterAll(() => jest.useRealTimers());

  it('records the invoice, audits it and tells the batch cooker', async () => {
    const { service, prisma, audit, notify } = setup();
    await expect(service.save('clerk', 'ch1', INPUT)).resolves.toMatchObject({
      invoiceNumber: 'FA-2026-0107',
      replaced: false,
    });
    expect(prisma.chefSubscriptionCharge.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          invoiceStoragePath: `subscriptions/ch1/${INPUT.uploadId}.pdf`,
        }) as unknown,
      }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'subscription_invoice.uploaded' }),
    );
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('replaces without telling again, and keeps the former one in the audit', async () => {
    const { service, audit, notify } = setup({
      invoiceNumber: 'FA-1',
      invoiceDate: new Date('2026-12-05'),
      invoiceStoragePath: 'subscriptions/ch1/old.pdf',
    });
    await service.save('clerk', 'ch1', INPUT);
    expect(notify).not.toHaveBeenCalled();
    const [[entry]] = audit.record.mock.calls as [[{ action: string; metadata: object }]];
    expect(entry.action).toBe('subscription_invoice.replaced');
    expect(entry.metadata).toMatchObject({
      previous: { invoiceNumber: 'FA-1', storagePath: 'subscriptions/ch1/old.pdf' },
    });
  });

  it.each([
    ['LF-ABO-2026-0001', '2026-12-05', 'invoiceNumber', 'RESERVED'],
    ['', '2026-12-05', 'invoiceNumber', 'REQUIRED'],
    ['FA-1', '2026-12-04', 'invoiceDate', 'BEFORE_SERVICE'],
    ['FA-1', '2026-12-23', 'invoiceDate', 'IN_THE_FUTURE'],
  ])('refuses « %s » of %s', async (invoiceNumber, invoiceDate, field, problem) => {
    const { service, prisma } = setup();
    await expect(
      service.save('clerk', 'ch1', { ...INPUT, invoiceNumber, invoiceDate }),
    ).rejects.toMatchObject({
      response: {
        code: 'SUBSCRIPTION_INVOICE_INVALID',
        errors: [{ field, code: problem }],
      },
    });
    expect(prisma.chefSubscriptionCharge.update).not.toHaveBeenCalled();
  });

  it('refuses a number another invoice carries', async () => {
    const { service, prisma } = setup();
    prisma.sessionInvoice.count.mockResolvedValue(1);
    await expect(service.save('clerk', 'ch1', INPUT)).rejects.toMatchObject(
      code('INVOICE_NUMBER_TAKEN'),
    );
    prisma.sessionInvoice.count.mockResolvedValue(0);
    prisma.chefSubscriptionCharge.update.mockRejectedValue({ code: 'P2002' });
    await expect(service.save('clerk', 'ch1', INPUT)).rejects.toMatchObject(
      code('INVOICE_NUMBER_TAKEN'),
    );
  });

  it('refuses in generated mode, on an issued invoice and on an unknown payment', async () => {
    await expect(
      setup({}, 'generated').service.uploadUrl('ch1', 'application/pdf', 10),
    ).rejects.toMatchObject(code('INVOICING_NOT_UPLOAD'));
    await expect(
      setup({ invoiceNumber: 'LF-ABO-2026-0001' }).service.save('clerk', 'ch1', INPUT),
    ).rejects.toMatchObject(code('INVOICE_ALREADY_ISSUED'));
    await expect(
      setup(null).service.uploadUrl('ch1', 'application/pdf', 10),
    ).rejects.toMatchObject(code('SUBSCRIPTION_CHARGE_NOT_FOUND'));
  });

  it('serves the uploaded file, and nothing while there is none', async () => {
    const { service } = setup({
      invoiceNumber: 'FA/1',
      invoiceStoragePath: 'subscriptions/ch1/a.pdf',
    });
    const file = await service.pdf('ch1');
    expect(file.fileName).toBe('facture-FA-1.pdf');
    expect(file.pdf.toString()).toBe('%PDF-1.7');
    await expect(setup().service.pdf('ch1')).rejects.toMatchObject(
      code('INVOICE_NOT_FOUND'),
    );
  });
});
