import {
  ConflictException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { SupabaseClient } from '@supabase/supabase-js';
import { randomBytes } from 'node:crypto';

import { invoicesUploaded } from './legacy-invoicing';

/**
 * What the invoices admins upload have in common (`INVOICING_MODE=upload`): a session's,
 * a month of subscription's. The PDF goes from the browser straight to the private
 * bucket (signed PUT), then the save checks it landed.
 */

export const INVOICE_PDF = 'application/pdf';
const MAX_BYTES = 10 * 1024 * 1024;
/** Supabase fixes the upload token at two hours. */
const UPLOAD_TTL_MS = 2 * 60 * 60 * 1000;

type Bucket = ReturnType<SupabaseClient['storage']['from']>;

/** The signed PUT for one PDF; `pathOf` gives its key from the upload id. */
export async function signInvoiceUpload(
  bucket: Bucket,
  pathOf: (uploadId: string) => string,
) {
  const uploadId = `up_${randomBytes(12).toString('hex')}`;
  const { data, error } = await bucket.createSignedUploadUrl(pathOf(uploadId));
  if (error || !data) throw invoiceStorageUnavailable();
  return {
    uploadId,
    method: 'PUT' as const,
    url: data.signedUrl,
    headers: { 'Content-Type': INVOICE_PDF },
    expiresAt: new Date(Date.now() + UPLOAD_TTL_MS),
  };
}

export async function assertInvoiceUploaded(bucket: Bucket, storagePath: string) {
  const { data, error } = await bucket.info(storagePath);
  if (error || !data) {
    throw new UnprocessableEntityException({
      code: 'UPLOAD_NOT_CONFIRMED',
      message: 'No uploaded file was found for this upload id. Upload it, then save.',
    });
  }
  assertInvoicePdf(String(data.contentType ?? ''), Number(data.size ?? 0));
  // The type above is what the browser declared, from the file's name: a text file
  // renamed `.pdf` passes it. A PDF carries `%PDF-` in its first 1024 bytes.
  const file = await bucket.download(storagePath);
  if (file.error || !file.data) throw invoiceStorageUnavailable();
  const head = Buffer.from(await file.data.slice(0, 1024).arrayBuffer());
  if (!head.includes('%PDF-')) throw notAPdf();
}

export function assertInvoicesUploaded(config: Pick<ConfigService, 'get'>): void {
  if (!invoicesUploaded(config)) {
    throw new ConflictException({
      code: 'INVOICING_NOT_UPLOAD',
      message: 'The platform generates the invoices on this server (INVOICING_MODE).',
    });
  }
}

export function assertInvoicePdf(contentType: string, sizeBytes: number): void {
  if (contentType !== INVOICE_PDF) {
    throw notAPdf();
  }
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_BYTES) {
    throw new UnprocessableEntityException({
      code: 'FILE_TOO_LARGE',
      message: 'A PDF of 10 MB at most.',
    });
  }
}

function notAPdf() {
  return new UnprocessableEntityException({
    code: 'UNSUPPORTED_MEDIA_TYPE',
    message: 'An invoice is uploaded as a PDF.',
  });
}

export function invoiceNumberTaken() {
  return new ConflictException({
    code: 'INVOICE_NUMBER_TAKEN',
    message: 'Another invoice already carries this number.',
  });
}

export function invoiceStorageUnavailable() {
  return new ServiceUnavailableException({
    code: 'DOCUMENT_STORAGE_UNAVAILABLE',
    message: 'The invoice could not be stored or read. Try again in a moment.',
  });
}
