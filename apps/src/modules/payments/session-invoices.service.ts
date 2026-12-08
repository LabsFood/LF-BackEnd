import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';

import { AuditService } from '../../common/audit/audit.service';
import { parisToday, ymd } from '../../common/paris-time';
import { BrevoService } from '../../integrations/brevo.service';
import { SupabaseService } from '../../integrations/supabase.service';
import { PrismaService } from '../../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { BookingPaymentsService } from './booking-payments.service';
import { sentToUrssaf, sessionInvoiceProblems } from './domain/session-invoice.rules';
import { invoicesUploaded } from './legacy-invoicing';

const PDF = 'application/pdf';
const MAX_BYTES = 10 * 1024 * 1024;
/** Supabase fixes the upload token at two hours. */
const UPLOAD_TTL_MS = 2 * 60 * 60 * 1000;
const READ_TTL_SECONDS = 5 * 60;

const pathOf = (bookingId: string, uploadId: string) =>
  `sessions/${bookingId}/${uploadId}.pdf`;

export interface SessionInvoiceToSave {
  uploadId: string;
  invoiceNumber: string;
  /** `YYYY-MM-DD`. */
  invoiceDate: string;
}

/**
 * The session invoices admins upload while the platform does not invoice itself
 * (`INVOICING_MODE=upload`, 08/12/2026): one PDF per booking, whatever paid it, with
 * the number and date URSSAF receives in the payment request.
 *
 * The file goes from the admin's browser straight to the private invoices bucket (signed
 * PUT), then `save` checks it landed. Replacing keeps the former file and logs its
 * details in the audit; once URSSAF received the invoice it is locked. Logs ids only.
 */
@Injectable()
export class SessionInvoicesService {
  private readonly logger = new Logger(SessionInvoicesService.name);
  private readonly bucketName: string;
  private readonly site: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabase: SupabaseService,
    private readonly users: UsersService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly brevo: BrevoService,
    private readonly bookingPayments: BookingPaymentsService,
  ) {
    this.bucketName = config.get<string>('supabase.invoicesBucket', 'labsfood-invoices');
    this.site = config
      .get<string>('chefOnboarding.publicSiteUrl', 'https://batchcooking.labsfood.fr')
      .replace(/\/$/, '');
  }

  /** `POST /admin/bookings/{id}/session-invoice/upload-url`. */
  async uploadUrl(bookingId: string, contentType: string, sizeBytes: number) {
    this.assertUploadMode();
    await this.booking(bookingId);
    assertPdf(contentType, sizeBytes);
    const uploadId = `up_${randomBytes(12).toString('hex')}`;
    const { data, error } = await this.bucket().createSignedUploadUrl(
      pathOf(bookingId, uploadId),
    );
    if (error || !data) {
      this.logger.error({ event: 'session_invoice.sign_upload_failed', bookingId });
      throw unavailable();
    }
    return {
      uploadId,
      method: 'PUT' as const,
      url: data.signedUrl,
      headers: { 'Content-Type': PDF },
      expiresAt: new Date(Date.now() + UPLOAD_TTL_MS),
    };
  }

  /** `PUT /admin/bookings/{id}/session-invoice`: records or replaces the invoice. */
  async save(
    adminClerkUserId: string,
    bookingId: string,
    input: SessionInvoiceToSave,
    requestId?: string,
  ) {
    this.assertUploadMode();
    const booking = await this.booking(bookingId);
    const invoiceNumber = input.invoiceNumber.trim();

    const problems = sessionInvoiceProblems({
      invoiceNumber,
      invoiceDate: input.invoiceDate,
      serviceDay: ymd(parisToday(booking.startsAt)),
      today: ymd(parisToday(new Date())),
    });
    if (problems.length > 0) {
      throw new UnprocessableEntityException({
        code: 'SESSION_INVOICE_INVALID',
        message: 'This invoice cannot be recorded as it is.',
        errors: problems,
      });
    }

    const previous = booking.sessionInvoice;
    if (previous && sentToUrssaf(booking.payments)) {
      throw new ConflictException({
        code: 'SESSION_INVOICE_LOCKED',
        message: 'URSSAF received this invoice in a payment request: it stays as it is.',
      });
    }
    const taken =
      (await this.prisma.sessionInvoice.findFirst({
        where: { invoiceNumber, bookingId: { not: bookingId } },
        select: { id: true },
      })) !== null ||
      (await this.prisma.paymentInvoice.count({ where: { invoiceNumber } })) > 0;
    if (taken) throw numberTaken();

    const storagePath = pathOf(bookingId, input.uploadId);
    await this.assertUploaded(storagePath);

    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    const data = {
      invoiceNumber,
      invoiceDate: new Date(`${input.invoiceDate}T00:00:00.000Z`),
      amountTtcCents: booking.amountTtc ?? booking.priceCents,
      currency: booking.currency,
      storagePath,
      uploadedById: admin.id,
      uploadedAt: new Date(),
    };
    let saved;
    try {
      saved = await this.prisma.sessionInvoice.upsert({
        where: { bookingId },
        create: { bookingId, ...data },
        update: data,
      });
    } catch (error) {
      // `uq_session_invoices_invoice_number`: another upload took it meanwhile.
      if ((error as { code?: string }).code === 'P2002') throw numberTaken();
      throw error;
    }

    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: previous ? 'session_invoice.replaced' : 'session_invoice.uploaded',
      subjectType: 'booking',
      subjectId: bookingId,
      requestId,
      metadata: {
        invoiceNumber,
        invoiceDate: input.invoiceDate,
        storagePath,
        ...(previous
          ? {
              previous: {
                invoiceNumber: previous.invoiceNumber,
                invoiceDate: ymd(previous.invoiceDate),
                storagePath: previous.storagePath,
              },
            }
          : {}),
      },
    });
    this.logger.log({
      event: previous ? 'session_invoice.replaced' : 'session_invoice.uploaded',
      bookingId,
    });

    // Best-effort, like every send: a Brevo outage never undoes the upload.
    await this.brevo.sendTemplate({
      templateId: this.brevo.templates.sessionInvoiceClient,
      to: {
        email: booking.client.email,
        name: booking.client.fullName ?? undefined,
      },
      label: 'session-invoice-client',
      params: {
        firstName: booking.client.fullName?.trim().split(/\s+/)[0] ?? '',
        invoiceNumber,
        replaced: Boolean(previous),
        bookingUrl: `${this.site}/espace-client/commandes/${bookingId}`,
      },
    });
    // An immediate-advance request held for this invoice goes to URSSAF now.
    await this.bookingPayments.sendAwaitingUrssaf(bookingId);

    return {
      bookingId,
      invoiceNumber: saved.invoiceNumber,
      invoiceDate: ymd(saved.invoiceDate),
      amountTtcCents: saved.amountTtcCents,
      uploadedAt: saved.uploadedAt,
      replaced: Boolean(previous),
    };
  }

  /**
   * `GET /admin/bookings/{id}/session-invoice`: the invoice on file, if any, and whether
   * this server takes uploads. `locked`: URSSAF received it, it can no longer be replaced.
   */
  async current(bookingId: string) {
    const booking = await this.booking(bookingId);
    const invoice = booking.sessionInvoice;
    return {
      invoicingMode: invoicesUploaded(this.config) ? 'upload' : 'generated',
      invoice: invoice
        ? {
            invoiceNumber: invoice.invoiceNumber,
            invoiceDate: ymd(invoice.invoiceDate),
            amountTtcCents: invoice.amountTtcCents,
            uploadedAt: invoice.uploadedAt,
            locked: sentToUrssaf(booking.payments),
          }
        : null,
    };
  }

  /** `GET /admin/bookings/{id}/session-invoice/download-url`. */
  async adminDownloadUrl(bookingId: string) {
    const invoice = await this.prisma.sessionInvoice.findFirst({
      where: { bookingId },
      select: { invoiceNumber: true, storagePath: true },
    });
    if (!invoice) {
      throw new NotFoundException({
        code: 'SESSION_INVOICE_NOT_FOUND',
        message: 'No invoice was uploaded for this session.',
      });
    }
    return this.signedRead(invoice.storagePath, invoice.invoiceNumber);
  }

  /**
   * `GET /admin/session-invoices/missing`: the sessions paid, or held at URSSAF, with no
   * invoice yet. Oldest session first; 200 at most.
   */
  async missing() {
    const bookings = await this.prisma.booking.findMany({
      where: {
        sessionInvoice: null,
        payments: {
          some: {
            purpose: 'service',
            OR: [
              { status: 'succeeded' },
              { method: 'avance_immediate', status: 'pending' },
            ],
          },
        },
      },
      select: {
        id: true,
        reference: true,
        startsAt: true,
        amountTtc: true,
        priceCents: true,
        client: { select: { fullName: true, email: true } },
        chefProfile: { select: { displayName: true } },
        payments: {
          where: { purpose: 'service' },
          select: { method: true, status: true },
        },
      },
      orderBy: { startsAt: 'asc' },
      take: 200,
    });
    return bookings.map((b) => ({
      bookingId: b.id,
      reference: b.reference,
      startsAt: b.startsAt,
      amountTtcCents: b.amountTtc ?? b.priceCents,
      clientName: b.client.fullName ?? b.client.email,
      chefName: b.chefProfile.displayName,
      methods: [...new Set(b.payments.map((p) => p.method))],
      /** An immediate-advance request waits for this invoice to reach URSSAF. */
      urssafWaiting: b.payments.some(
        (p) => p.method === 'avance_immediate' && p.status === 'pending',
      ),
    }));
  }

  /** A 5-minute link to an uploaded invoice; for the client's download as the admin's. */
  async signedRead(storagePath: string, invoiceNumber: string) {
    const { data, error } = await this.bucket().createSignedUrl(
      storagePath,
      READ_TTL_SECONDS,
      { download: `facture-${invoiceNumber}.pdf` },
    );
    if (error || !data) {
      this.logger.error({ event: 'session_invoice.sign_failed', invoiceNumber });
      throw unavailable();
    }
    return {
      url: data.signedUrl,
      expiresAt: new Date(Date.now() + READ_TTL_SECONDS * 1000),
    };
  }

  private async booking(bookingId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true,
        startsAt: true,
        amountTtc: true,
        priceCents: true,
        currency: true,
        client: { select: { email: true, fullName: true } },
        payments: { select: { method: true, metadata: true } },
        sessionInvoice: {
          select: {
            invoiceNumber: true,
            invoiceDate: true,
            storagePath: true,
            amountTtcCents: true,
            uploadedAt: true,
          },
        },
      },
    });
    if (!booking) {
      throw new NotFoundException({
        code: 'BOOKING_NOT_FOUND',
        message: 'Booking not found.',
      });
    }
    return booking;
  }

  private async assertUploaded(storagePath: string): Promise<void> {
    const { data, error } = await this.bucket().info(storagePath);
    if (error || !data) {
      throw new UnprocessableEntityException({
        code: 'UPLOAD_NOT_CONFIRMED',
        message: 'No uploaded file was found for this upload id. Upload it, then save.',
      });
    }
    assertPdf(String(data.contentType ?? ''), Number(data.size ?? 0));
  }

  private assertUploadMode(): void {
    if (!invoicesUploaded(this.config)) {
      throw new ConflictException({
        code: 'INVOICING_NOT_UPLOAD',
        message: 'The platform generates the invoices on this server (INVOICING_MODE).',
      });
    }
  }

  private bucket() {
    if (!this.supabase.configured) throw unavailable();
    return this.supabase.getClient().storage.from(this.bucketName);
  }
}

function assertPdf(contentType: string, sizeBytes: number): void {
  if (contentType !== PDF) {
    throw new UnprocessableEntityException({
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'An invoice is uploaded as a PDF.',
    });
  }
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_BYTES) {
    throw new UnprocessableEntityException({
      code: 'FILE_TOO_LARGE',
      message: 'A PDF of 10 MB at most.',
    });
  }
}

function numberTaken() {
  return new ConflictException({
    code: 'INVOICE_NUMBER_TAKEN',
    message: 'Another invoice already carries this number.',
  });
}

function unavailable() {
  return new ServiceUnavailableException({
    code: 'DOCUMENT_STORAGE_UNAVAILABLE',
    message: 'The invoice could not be stored or read. Try again in a moment.',
  });
}
