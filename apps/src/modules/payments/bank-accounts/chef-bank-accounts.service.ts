import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../../common/audit/audit.service';
import { cipherKey, open, seal } from '../../../common/crypto/field-cipher';
import type { ChefBankAccount } from '../../../generated/prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { KycStorageService } from '../../chef-onboarding/services/kyc-storage.service';
import { UsersService } from '../../users/users.service';
import { ibanLast4 } from '../domain/urssaf-dossier.rules';
import {
  bankAccountProblems,
  bicMatchesIban,
  holderCheck,
  normalizeBankAccount,
  type BankAccountInput,
} from './bank-account.rules';
import { BankAccountMailer } from './bank-account.mailer';

const PROBLEM_MESSAGES: Record<string, string> = {
  REQUIRED: 'Required.',
  INVALID_IBAN: 'This IBAN is not valid.',
  IBAN_OUTSIDE_SEPA:
    'Lab’s Food pays by SEPA transfer: the account must be in the SEPA zone.',
  INVALID_BIC: 'A BIC of 8 or 11 characters.',
};

/** Storage folder of the RIB files, under the chef's own prefix of the KYC bucket. */
const FILE_TYPE = 'bank-details';

/**
 * The RIB of a batch cooker's business (MajorD 02/12): the account Lab's Food sends
 * a manual transfer to (CESU, immediate advance, or a Stripe account that cannot be
 * opened). Deposited by the chef with the bank's document, checked by an admin.
 *
 * The IBAN is sealed (AES-256-GCM, `KYC_ENCRYPTION_KEY`); the chef and the payouts
 * card only ever see its last four. An admin reveals it to make the transfer, and
 * every reveal is audited. Nothing from it is ever logged.
 */
@Injectable()
export class ChefBankAccountsService {
  private readonly logger = new Logger(ChefBankAccountsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly storage: KycStorageService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    private readonly mailer: BankAccountMailer,
  ) {}

  // ── The batch cooker ──────────────────────────────────────────────────────

  /** `GET /me/bank-account`: the RIB on file, IBAN reduced to its last four. */
  async mine(clerkUserId: string) {
    const chef = await this.ownChef(clerkUserId);
    const row = await this.prisma.chefBankAccount.findUnique({
      where: { chefProfileId: chef.id },
    });
    return this.view(row);
  }

  /** `POST /me/bank-account/upload-url`: the file goes straight to the private bucket. */
  async uploadUrl(clerkUserId: string, mimeType: string, sizeBytes: number) {
    const chef = await this.ownChef(clerkUserId);
    const upload = await this.storage.createUploadUrl(
      prefix(chef.id),
      FILE_TYPE,
      mimeType,
      sizeBytes,
    );
    return {
      uploadId: upload.uploadId,
      method: upload.method,
      url: upload.url,
      headers: upload.headers,
      expiresAt: upload.expiresAt,
    };
  }

  /**
   * `PUT /me/bank-account`: records a RIB, or replaces the one on file. Always with
   * its document, and always back to `pending`: a new account is checked again
   * before any transfer, and the chef is told by e-mail that it changed.
   */
  async save(
    clerkUserId: string,
    input: BankAccountInput & { uploadId: string; fileName?: string },
    requestId?: string,
  ) {
    const chef = await this.ownChef(clerkUserId);
    const account = normalizeBankAccount(input);
    const problems = bankAccountProblems(account);
    if (problems.length > 0) {
      throw new UnprocessableEntityException({
        code: 'BANK_ACCOUNT_INVALID',
        message: 'This bank account cannot be used for a transfer as it is.',
        errors: problems.map((p) => ({
          ...p,
          message: PROBLEM_MESSAGES[p.code] ?? p.code,
        })),
      });
    }

    const documentPath = this.storage.buildPath(
      prefix(chef.id),
      FILE_TYPE,
      input.uploadId,
    );
    // Refuses a RIB with no file behind it: the document is what the admin checks.
    const stat = await this.storage.statObject(documentPath);
    const sealed = this.seal(chef.id, account.iban);
    const previous = await this.prisma.chefBankAccount.findUnique({
      where: { chefProfileId: chef.id },
      select: { documentPath: true, ibanLast4: true },
    });

    const data = {
      holderName: account.holderName,
      ibanSealed: sealed,
      ibanLast4: ibanLast4(account.iban),
      ibanCountry: account.iban.slice(0, 2),
      bic: account.bic,
      documentPath,
      documentFileName: (input.fileName?.trim() || 'rib').slice(0, 255),
      documentMimeType: stat.mimeType,
      documentSizeBytes: stat.sizeBytes,
      status: 'pending' as const,
      submittedAt: new Date(),
      decidedAt: null,
      decidedByUserId: null,
      rejectionReason: null,
    };
    const row = await this.prisma.chefBankAccount.upsert({
      where: { chefProfileId: chef.id },
      create: { chefProfileId: chef.id, ...data },
      update: data,
    });
    if (previous && previous.documentPath !== documentPath) {
      await this.storage.removeObjects([previous.documentPath]);
    }

    await this.audit.record({
      actorType: 'chef',
      actorUserId: chef.userId,
      action: previous ? 'bank_account.replaced' : 'bank_account.submitted',
      subjectType: 'chef_bank_account',
      subjectId: row.id,
      requestId,
      metadata: {
        ibanLast4: row.ibanLast4,
        previousIbanLast4: previous?.ibanLast4 ?? null,
      },
    });
    this.logger.log({
      event: previous ? 'bank_account.replaced' : 'bank_account.submitted',
      chefProfileId: chef.id,
    });

    await Promise.all([
      this.mailer.saved({
        to: { email: chef.user.email, name: chef.user.fullName },
        ibanCountry: row.ibanCountry,
        ibanLast4: row.ibanLast4,
        replaced: Boolean(previous),
      }),
      this.mailer.toReview({ chefProfileId: chef.id, chefName: chef.displayName }),
    ]);

    return this.view(row);
  }

  /** `GET /me/bank-account/document-url`: the chef's own RIB, short-lived link. */
  async ownDocumentUrl(clerkUserId: string, requestId?: string) {
    const chef = await this.ownChef(clerkUserId);
    return this.documentLink(
      chef.id,
      { actorType: 'chef', actorUserId: chef.userId },
      requestId,
    );
  }

  // ── The console ───────────────────────────────────────────────────────────

  /**
   * `GET /admin/chefs/{id}/bank-account`: the RIB on file and the checks the API can
   * make by itself. The IBAN stays masked here; `reveal` gives it whole.
   */
  async adminView(chefProfileId: string) {
    const chef = await this.prisma.chefProfile.findUnique({
      where: { id: chefProfileId },
      select: {
        id: true,
        legalName: true,
        user: { select: { fullName: true } },
        sepaMandate: { select: { ibanLast4: true, status: true } },
        bankAccount: true,
      },
    });
    if (!chef) throw new NotFoundException('No batch cooker with this id.');
    const row = chef.bankAccount;
    if (!row) return { ...this.view(null), checks: null };

    const mandateLast4 = chef.sepaMandate?.ibanLast4 ?? null;
    return {
      ...this.view(row),
      decidedAt: row.decidedAt,
      checks: {
        /** Always true on file: an IBAN with a wrong key is refused at deposit. */
        ibanChecksum: true,
        bicMatchesCountry: bicMatchesIban(row.bic, row.ibanCountry),
        holder: holderCheck(row.holderName, [chef.legalName, chef.user.fullName]),
        legalName: chef.legalName,
        /** Null without a signed mandate; false is worth a question, not a refusal. */
        sameAsMandate: mandateLast4 ? mandateLast4 === row.ibanLast4 : null,
        mandateIbanLast4: mandateLast4,
      },
    };
  }

  /** `GET /admin/chefs/{id}/bank-account/reveal`: the whole IBAN, audited. */
  async reveal(adminClerkUserId: string, chefProfileId: string, requestId?: string) {
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    const row = await this.requireAccount(chefProfileId);
    const iban = this.open(chefProfileId, row.ibanSealed);
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'bank_account.revealed',
      subjectType: 'chef_bank_account',
      subjectId: row.id,
      requestId,
    });
    this.logger.log({
      event: 'bank_account.revealed',
      chefProfileId,
      adminId: admin.id,
    });
    return { holderName: row.holderName, iban, bic: row.bic, status: row.status };
  }

  /** `GET /admin/chefs/{id}/bank-account/document-url`: the RIB file, audited. */
  async adminDocumentUrl(
    adminClerkUserId: string,
    chefProfileId: string,
    requestId?: string,
  ) {
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    return this.documentLink(
      chefProfileId,
      { actorType: 'admin', actorUserId: admin.id },
      requestId,
    );
  }

  /** `POST /admin/chefs/{id}/bank-account/decision`: verified, or refused with a reason. */
  async decide(
    adminClerkUserId: string,
    chefProfileId: string,
    decision: 'verify' | 'reject',
    reason: string | undefined,
    requestId?: string,
  ) {
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    const row = await this.requireAccount(chefProfileId);
    const motif = reason?.trim() || null;
    if (decision === 'reject' && !motif) {
      throw new BadRequestException({
        code: 'REASON_REQUIRED',
        message: 'A refusal needs a reason: the batch cooker reads it.',
      });
    }

    const updated = await this.prisma.chefBankAccount.update({
      where: { id: row.id },
      data: {
        status: decision === 'verify' ? 'verified' : 'rejected',
        decidedAt: new Date(),
        decidedByUserId: admin.id,
        rejectionReason: decision === 'reject' ? motif : null,
      },
    });
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: decision === 'verify' ? 'bank_account.verified' : 'bank_account.rejected',
      subjectType: 'chef_bank_account',
      subjectId: row.id,
      requestId,
      metadata: { ibanLast4: row.ibanLast4 },
    });

    if (decision === 'reject') {
      const chef = await this.prisma.chefProfile.findUnique({
        where: { id: chefProfileId },
        select: { user: { select: { email: true, fullName: true } } },
      });
      if (chef) {
        await this.mailer.rejected({
          to: { email: chef.user.email, name: chef.user.fullName },
          reason: motif ?? '',
        });
      }
    }
    return this.adminView(updated.chefProfileId);
  }

  /** For the payouts card: status and last four, nothing else. */
  async summary(chefProfileId: string) {
    const row = await this.prisma.chefBankAccount.findUnique({
      where: { chefProfileId },
      select: { status: true, ibanLast4: true, ibanCountry: true },
    });
    return row ?? null;
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private view(row: ChefBankAccount | null) {
    if (!row) {
      return {
        status: 'missing' as const,
        holderName: null,
        ibanCountry: null,
        ibanLast4: null,
        bic: null,
        document: null,
        submittedAt: null,
        rejectionReason: null,
      };
    }
    return {
      status: row.status,
      holderName: row.holderName,
      ibanCountry: row.ibanCountry,
      ibanLast4: row.ibanLast4,
      bic: row.bic,
      document: {
        fileName: row.documentFileName,
        mimeType: row.documentMimeType,
        sizeBytes: row.documentSizeBytes,
      },
      submittedAt: row.submittedAt,
      rejectionReason: row.rejectionReason,
    };
  }

  private async ownChef(clerkUserId: string) {
    const chef = await this.prisma.chefProfile.findFirst({
      where: { user: { clerkUserId } },
      select: {
        id: true,
        userId: true,
        displayName: true,
        user: { select: { email: true, fullName: true } },
      },
    });
    if (!chef) throw new NotFoundException('No batch cooker profile for this account.');
    return chef;
  }

  private async requireAccount(chefProfileId: string) {
    const row = await this.prisma.chefBankAccount.findUnique({
      where: { chefProfileId },
    });
    if (!row) {
      throw new NotFoundException({
        code: 'BANK_ACCOUNT_MISSING',
        message: 'This batch cooker has not deposited a RIB.',
      });
    }
    return row;
  }

  private async documentLink(
    chefProfileId: string,
    reader: { actorType: 'admin' | 'chef'; actorUserId: string },
    requestId?: string,
  ) {
    const row = await this.requireAccount(chefProfileId);
    const link = await this.storage.createDownloadUrl(row.documentPath);
    await this.audit.record({
      ...reader,
      action: 'bank_account.document_read',
      subjectType: 'chef_bank_account',
      subjectId: row.id,
      requestId,
    });
    return {
      ...link,
      fileName: row.documentFileName,
      mimeType: row.documentMimeType,
    };
  }

  private key(chefProfileId: string): Buffer {
    try {
      return cipherKey(this.config.get<string>('urssaf.kycEncryptionKey'));
    } catch (error) {
      this.fail('bank_account.key_missing', chefProfileId, error);
    }
  }

  private seal(chefProfileId: string, iban: string): string {
    return seal(iban, this.key(chefProfileId));
  }

  private open(chefProfileId: string, sealed: string): string {
    const key = this.key(chefProfileId);
    try {
      return open(sealed, key);
    } catch (error) {
      this.fail('bank_account.unreadable', chefProfileId, error);
    }
  }

  private fail(event: string, chefProfileId: string, error: unknown): never {
    this.logger.error({
      event,
      chefProfileId,
      error: error instanceof Error ? error.name : 'unknown',
    });
    throw new ServiceUnavailableException({
      code: 'BANK_ACCOUNT_UNAVAILABLE',
      message: 'The bank account cannot be read or stored right now.',
    });
  }
}

const prefix = (chefProfileId: string) => `chefs/${chefProfileId}`;
