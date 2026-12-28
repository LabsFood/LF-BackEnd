import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { Prisma } from '../../generated/prisma/client';
import { R2StorageService } from '../../integrations/r2-storage.service';
import { SupabaseService } from '../../integrations/supabase.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  archivedPlaceholderEmail,
  giftCardPeopleKeptUntil,
  prospectKeptUntil,
} from './domain/account-retention.rules';

const ERASED = 'Supprimé';

/** The files of one person, by the private bucket they are in, and their public photos. */
interface OwnedFiles {
  kyc: string[];
  messages: string[];
  recipeImports: string[];
  photos: string[];
}

/**
 * The end of what the privacy policy lets us keep (« Durée de conservation »): an archived
 * account whose legal period is over, and the people who never had one (contact forms,
 * gift cards).
 */
@Injectable()
export class AccountErasureService {
  private readonly buckets: Record<Exclude<keyof OwnedFiles, 'photos'>, string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly supabase: SupabaseService,
    private readonly photos: R2StorageService,
    config: ConfigService,
  ) {
    this.buckets = {
      kyc: config.get<string>('supabase.kycBucket', 'labsfood-kyc'),
      messages: config.get<string>('supabase.messagingBucket', 'labsfood-messages'),
      recipeImports: config.get<string>(
        'supabase.recipeImportsBucket',
        'labsfood-recipe-imports',
      ),
    };
  }

  /**
   * The end of an archive (`retentionUntil` passed, so also 10 years after the last
   * booking): what identifies the person is erased, files first. A file that cannot be
   * deleted stops it there, and the job starts again the next day with its path still
   * known. Bookings, payments, invoices and the audit trail keep pointing at the emptied
   * rows; the invoices keep the name printed on them.
   */
  async anonymiseArchived(userId: string, now = new Date()): Promise<boolean> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.deletedAt || user.anonymisedAt) return false;
    if (!user.retentionUntil || user.retentionUntil > now) return false;

    await this.deleteFiles(await this.filesOf(user));

    const own = { userId: user.id };
    const mine = { clientId: user.id };
    const ofBooking = { booking: mine };
    const ofChef = { chefProfile: own };
    const conversations = { OR: [mine, { supportUserId: user.id }] };
    await this.prisma.$transaction([
      this.prisma.conversation.deleteMany({ where: conversations }),
      this.prisma.conversationParticipant.deleteMany({ where: own }),
      this.prisma.review.deleteMany({ where: { authorId: user.id } }),
      this.prisma.urssafClientDossier.deleteMany({ where: own }),
      this.prisma.notification.deleteMany({ where: own }),
      this.prisma.clientProfile.updateMany({
        where: own,
        data: { addressStreet: null, addressCity: null, addressPostalCode: null },
      }),
      // A sponsor's code starts with their first name.
      this.prisma.referralCode.updateMany({
        where: own,
        data: { code: `X-${user.id.slice(0, 13).toUpperCase()}` },
      }),

      // What the person wrote or lived at, on what they asked for and booked.
      this.prisma.quote.updateMany({
        where: mine,
        data: {
          title: ERASED,
          brief: ERASED,
          occasion: null,
          quoteNote: null,
          chefDeclineReason: null,
          diet: [],
          allergies: [],
          addressLine: null,
          addressCity: null,
          addressPostalCode: null,
        },
      }),
      this.prisma.quoteOffer.updateMany({
        where: { quote: mine },
        data: { declineReason: null },
      }),
      this.prisma.booking.updateMany({
        where: mine,
        data: {
          addressLine: null,
          addressCity: null,
          addressPostalCode: null,
          notes: null,
          deboursMandateIp: null,
          deboursMandateUserAgent: null,
          cardLast4: null,
        },
      }),
      this.prisma.bookingPhoto.deleteMany({ where: ofBooking }),
      this.prisma.bookingReschedule.updateMany({
        where: ofBooking,
        data: { reasonNote: null },
      }),
      this.prisma.bookingCancellationCharge.updateMany({
        where: ofBooking,
        data: { claimedReason: null, waivedReason: null },
      }),
      this.prisma.bookingIssue.updateMany({ where: ofBooking, data: { details: null } }),
      this.prisma.groceryRun.updateMany({
        where: ofBooking,
        data: { mandateIp: null, mandateUserAgent: null, cardLast4: null },
      }),
      this.prisma.giftCard.updateMany({
        where: { ownerUserId: user.id },
        data: {
          recipientName: ERASED,
          recipientEmail: archivedPlaceholderEmail(user.id),
          message: null,
        },
      }),

      // A batch cooker: their business, papers, bank details, calendar.
      this.prisma.chefDocument.deleteMany({ where: ofChef }),
      this.prisma.chefBankAccount.deleteMany({ where: ofChef }),
      this.prisma.chefCalendarFeed.deleteMany({ where: ofChef }),
      this.prisma.chefTimeBlock.deleteMany({ where: ofChef }),
      this.prisma.chefAvailabilityException.deleteMany({ where: ofChef }),
      this.prisma.recipeImport.updateMany({
        where: ofChef,
        data: {
          storagePaths: [],
          sourceText: null,
          extraction: Prisma.DbNull,
          filesPurgedAt: now,
        },
      }),
      this.prisma.sepaMandate.updateMany({ where: ofChef, data: { ibanLast4: null } }),
      this.prisma.sapProfile.updateMany({
        where: ofChef,
        data: { novaCode: null, cooperativeName: null, cooperativeMembershipProof: null },
      }),
      // The candidature row stays, without the person: the consent has no one left to prove.
      this.prisma.chefApplication.updateMany({
        where: ofChef,
        data: {
          firstName: ERASED,
          lastName: ERASED,
          email: archivedPlaceholderEmail(user.id),
          phone: '',
          addressStreet: '',
          addressLine2: null,
          addressPostcode: '',
          addressCity: '',
          interventionZones: [],
          workAuthorizationDetails: null,
          companySiret: null,
          sapDeclarationNumber: null,
          sapCooperativeName: null,
          referralCode: null,
          decisionReason: null,
        },
      }),
      this.prisma.chefProfile.updateMany({
        where: own,
        data: {
          displayName: 'Compte supprimé',
          publicSlug: null,
          bio: null,
          city: null,
          interventionZones: [],
          sapDeclarationNumber: null,
          legalName: null,
          legalStatus: null,
          siren: null,
          businessAddress: null,
          vatNumber: null,
          insurerName: null,
          insuranceCoverage: null,
          mediatorName: null,
          mediatorUrl: null,
        },
      }),

      ...(user.archivedEmail
        ? [
            this.prisma.contactMessage.deleteMany({
              where: { email: { equals: user.archivedEmail, mode: 'insensitive' } },
            }),
            this.prisma.giftCard.updateMany({
              where: { buyerEmail: { equals: user.archivedEmail, mode: 'insensitive' } },
              data: { buyerEmail: null, buyerName: ERASED },
            }),
          ]
        : []),
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          fullName: null,
          phone: null,
          avatarUrl: null,
          archivedEmail: null,
          blockedReason: null,
          email: archivedPlaceholderEmail(user.id),
          anonymisedAt: now,
        },
      }),
    ]);
    return true;
  }

  /**
   * People without an account: contact messages 3 years after they wrote (« Prospects »),
   * and the names and addresses on a gift card 5 years after its end. The buyer's name
   * stays, printed on the receipt, an accounting document. The messages of someone who has
   * an account follow that account.
   */
  async eraseWithoutAccount(
    now = new Date(),
  ): Promise<{ contacts: number; giftCards: number }> {
    const contacts = await this.prisma.$executeRaw`
      DELETE FROM contact_messages c
      WHERE c.created_at < ${prospectKeptUntil(now)}
        AND NOT EXISTS (
          SELECT 1 FROM users u
          WHERE lower(u.email) = lower(c.email) OR lower(u.archived_email) = lower(c.email)
        )`;
    const { count: giftCards } = await this.prisma.giftCard.updateMany({
      where: {
        expiresAt: { lt: giftCardPeopleKeptUntil(now) },
        recipientName: { not: ERASED },
      },
      data: {
        buyerEmail: null,
        recipientName: ERASED,
        recipientEmail: 'archived@deleted.invalid',
        message: null,
      },
    });
    return { contacts, giftCards };
  }

  private async filesOf(user: {
    id: string;
    avatarUrl: string | null;
  }): Promise<OwnedFiles> {
    const own = { userId: user.id };
    const [dossier, documents, bank, imports, attachments, bookingPhotos] =
      await Promise.all([
        this.prisma.urssafClientDossier.findUnique({
          where: own,
          select: { storagePath: true },
        }),
        this.prisma.chefDocument.findMany({
          where: { chefProfile: own },
          select: { storagePath: true },
        }),
        this.prisma.chefBankAccount.findMany({
          where: { chefProfile: own },
          select: { documentPath: true },
        }),
        this.prisma.recipeImport.findMany({
          where: { chefProfile: own },
          select: { storagePaths: true },
        }),
        this.prisma.messageAttachment.findMany({
          where: {
            conversation: { OR: [{ clientId: user.id }, { supportUserId: user.id }] },
          },
          select: { storagePath: true },
        }),
        this.prisma.bookingPhoto.findMany({
          where: { booking: { clientId: user.id } },
          select: { url: true },
        }),
      ]);
    return {
      kyc: [
        ...(dossier ? [dossier.storagePath] : []),
        ...documents.map((d) => d.storagePath),
        ...bank.map((b) => b.documentPath),
      ],
      messages: attachments.map((a) => a.storagePath),
      recipeImports: imports.flatMap((i) => i.storagePaths),
      // Null for a picture that is not ours (a Clerk avatar).
      photos: [user.avatarUrl, ...bookingPhotos.map((p) => p.url)]
        .map((url) => this.photos.keyOf(url))
        .filter((key): key is string => key !== null),
    };
  }

  private async deleteFiles({ photos, ...files }: OwnedFiles): Promise<void> {
    for (const [name, paths] of Object.entries(files)) {
      const bucket = this.buckets[name as keyof typeof files];
      // Supabase deletes 1,000 objects a call at most.
      for (let i = 0; i < paths.length; i += 1000) {
        const { error } = await this.supabase
          .getClient()
          .storage.from(bucket)
          .remove(paths.slice(i, i + 1000));
        if (error) throw new Error(`Files not deleted in ${name}: ${error.message}`);
      }
    }
    for (const key of photos) await this.photos.delete(key);
  }
}
