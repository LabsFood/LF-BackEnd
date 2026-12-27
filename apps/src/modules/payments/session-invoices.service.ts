import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../common/audit/audit.service';
import { parisToday, ymd } from '../../common/paris-time';
import { BrevoService } from '../../integrations/brevo.service';
import { SupabaseService } from '../../integrations/supabase.service';
import { PrismaService } from '../../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { BookingPaymentsService } from './booking-payments.service';
import {
  invoiceExpected,
  RECEIVED,
  sentToUrssaf,
  sessionInvoiceProblems,
} from './domain/session-invoice.rules';
import { invoicesUploaded } from './legacy-invoicing';
import {
  assertInvoicePdf,
  assertInvoicesUploaded,
  assertInvoiceUploaded,
  invoiceNumberTaken,
  invoiceStorageUnavailable,
  signInvoiceUpload,
} from './uploaded-invoices';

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
    assertInvoicesUploaded(this.config);
    await this.booking(bookingId);
    assertInvoicePdf(contentType, sizeBytes);
    return signInvoiceUpload(this.bucket(), (uploadId) => pathOf(bookingId, uploadId));
  }

  /** `PUT /admin/bookings/{id}/session-invoice`: records or replaces the invoice. */
  async save(
    adminClerkUserId: string,
    bookingId: string,
    input: SessionInvoiceToSave,
    requestId?: string,
  ) {
    assertInvoicesUploaded(this.config);
    const booking = await this.booking(bookingId);
    const expected = invoiceExpected(booking);
    const invoiceNumber = input.invoiceNumber.trim();

    const problems = sessionInvoiceProblems({
      invoiceNumber,
      invoiceDate: input.invoiceDate,
      serviceDay: ymd(parisToday(expected.from)),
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
      (await this.prisma.paymentInvoice.count({ where: { invoiceNumber } })) > 0 ||
      (await this.prisma.chefSubscriptionCharge.count({ where: { invoiceNumber } })) > 0;
    if (taken) throw invoiceNumberTaken();

    const storagePath = pathOf(bookingId, input.uploadId);
    await assertInvoiceUploaded(this.bucket(), storagePath);

    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    const data = {
      invoiceNumber,
      invoiceDate: new Date(`${input.invoiceDate}T00:00:00.000Z`),
      amountTtcCents: expected.amountTtcCents,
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
      if ((error as { code?: string }).code === 'P2002') throw invoiceNumberTaken();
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
      expectedTtcCents: invoiceExpected(booking).amountTtcCents,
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
   * `GET /admin/session-invoices/missing`: the sessions paid, or held at URSSAF, and the
   * late cancellation fees paid, with no invoice yet. Oldest session first; 200 at most.
   */
  async missing() {
    const bookings = await this.prisma.booking.findMany({
      where: {
        sessionInvoice: null,
        payments: {
          some: {
            purpose: { in: ['service', 'cancellation_fee'] },
            // A gift card was sold with its VAT: its part is not invoiced again.
            method: { not: 'carte_cadeau' },
            OR: [
              { status: { in: [...RECEIVED] } },
              { method: 'avance_immediate', status: 'pending' },
            ],
          },
        },
      },
      select: {
        id: true,
        reference: true,
        status: true,
        startsAt: true,
        amountTtc: true,
        priceCents: true,
        client: { select: { fullName: true, email: true } },
        chefProfile: { select: { displayName: true } },
        payments: {
          where: { purpose: { in: ['service', 'cancellation_fee'] } },
          select: {
            purpose: true,
            method: true,
            status: true,
            amountTtc: true,
            paidAt: true,
          },
        },
      },
      orderBy: { startsAt: 'asc' },
      take: 200,
    });
    return bookings.map((b) => ({
      bookingId: b.id,
      reference: b.reference,
      startsAt: b.startsAt,
      amountTtcCents: invoiceExpected(b).amountTtcCents,
      /** `cancellation_fee`: the client cancelled late, only the fee is invoiced. */
      kind: invoiceExpected(b).kind,
      clientName: b.client.fullName ?? b.client.email,
      chefName: b.chefProfile.displayName,
      methods: [...new Set(b.payments.map((p) => p.method))].filter(
        (method) => method !== 'carte_cadeau',
      ),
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
      throw invoiceStorageUnavailable();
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
        status: true,
        startsAt: true,
        amountTtc: true,
        priceCents: true,
        currency: true,
        client: { select: { email: true, fullName: true } },
        payments: {
          select: {
            purpose: true,
            method: true,
            status: true,
            amountTtc: true,
            paidAt: true,
            metadata: true,
          },
        },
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

  private bucket() {
    if (!this.supabase.configured) throw invoiceStorageUnavailable();
    return this.supabase.getClient().storage.from(this.bucketName);
  }
}
