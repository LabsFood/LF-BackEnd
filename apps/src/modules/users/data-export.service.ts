import { Injectable, Logger } from '@nestjs/common';

import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { UsersService } from './users.service';

@Injectable()
export class DataExportService {
  private readonly logger = new Logger(DataExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly audit: AuditService,
  ) {}

  /**
   * RGPD (art. 15 and 20): what the person gave the platform, as a file they can keep.
   * Internal ids and payment-provider references stay out: they mean nothing outside.
   *
   * Bank details are named by their last digits only: the person has them, a file on a
   * computer should not. Documents they sent are listed; each opens from their space.
   */
  async exportMyData(clerkUserId: string) {
    const user = await this.users.ensurePersistedFromClerk(clerkUserId);
    const address = { addressLine: true, addressCity: true, addressPostalCode: true };
    const own = { userId: user.id };
    const mine = { clientId: user.id };
    const [
      clientProfile,
      bookings,
      quotes,
      messages,
      payments,
      reviews,
      memos,
      tastes,
      fees,
      giftCards,
      contactMessages,
      urssaf,
      referral,
      chef,
    ] = await Promise.all([
      this.prisma.clientProfile.findUnique({
        where: { userId: user.id },
        omit: { id: true, userId: true },
      }),
      this.prisma.booking.findMany({
        where: { clientId: user.id },
        orderBy: { startsAt: 'desc' },
        select: {
          reference: true,
          startsAt: true,
          endsAt: true,
          status: true,
          persons: true,
          amountTtc: true,
          amountAfterTax: true,
          currency: true,
          ...address,
          notes: true,
          createdAt: true,
          chefProfile: { select: { displayName: true } },
        },
      }),
      this.prisma.quote.findMany({
        where: { clientId: user.id },
        orderBy: { createdAt: 'desc' },
        select: {
          reference: true,
          title: true,
          status: true,
          persons: true,
          mealsCount: true,
          cuisine: true,
          diet: true,
          allergies: true,
          brief: true,
          occasion: true,
          desiredDate: true,
          timeSlot: true,
          startTime: true,
          ...address,
          budgetCents: true,
          quoteAmountTtc: true,
          createdAt: true,
        },
      }),
      this.prisma.message.findMany({
        where: { senderUserId: user.id },
        orderBy: { createdAt: 'asc' },
        select: {
          body: true,
          createdAt: true,
          attachments: { select: { fileName: true } },
        },
      }),
      this.prisma.payment.findMany({
        where: { booking: mine },
        orderBy: { createdAt: 'desc' },
        select: {
          method: true,
          purpose: true,
          status: true,
          amountTtc: true,
          currency: true,
          taxCreditEligibleAmount: true,
          paidAt: true,
          refundedAmount: true,
          refundedAt: true,
          booking: { select: { reference: true } },
        },
      }),
      this.prisma.review.findMany({
        where: { authorId: user.id },
        orderBy: { createdAt: 'desc' },
        select: {
          rating: true,
          comment: true,
          replyBody: true,
          createdAt: true,
          chefProfile: { select: { displayName: true } },
        },
      }),
      this.prisma.clientMemo.findMany({
        where: mine,
        orderBy: { createdAt: 'desc' },
        select: { body: true, createdAt: true },
      }),
      this.prisma.clientTasteNote.findMany({
        where: { ...mine, forgottenAt: null },
        orderBy: { createdAt: 'desc' },
        select: { source: true, kind: true, label: true, phrase: true, notedOn: true },
      }),
      this.prisma.bookingCancellationCharge.findMany({
        where: { booking: mine },
        select: {
          status: true,
          amountTtcCents: true,
          claimedReason: true,
          cancelledAt: true,
          booking: { select: { reference: true } },
        },
      }),
      this.prisma.giftCard.findMany({
        where: {
          OR: [
            { ownerUserId: user.id },
            { buyerEmail: { equals: user.email, mode: 'insensitive' } },
          ],
        },
        select: {
          codeLast4: true,
          status: true,
          amountCents: true,
          balanceCents: true,
          buyerName: true,
          recipientName: true,
          message: true,
          createdAt: true,
          expiresAt: true,
        },
      }),
      this.prisma.contactMessage.findMany({
        where: { email: { equals: user.email, mode: 'insensitive' } },
        orderBy: { createdAt: 'desc' },
        select: {
          subject: true,
          message: true,
          phone: true,
          createdAt: true,
          replies: { select: { body: true, createdAt: true } },
        },
      }),
      this.prisma.urssafClientDossier.findUnique({
        where: own,
        select: { ibanLast4: true, transmissionState: true },
      }),
      this.prisma.referralCode.findUnique({ where: own, select: { code: true } }),
      this.chefSide(user.id),
    ]);

    this.logger.log({ event: 'user.data_exported', userId: user.id });
    await this.audit.record({
      actorType: user.role,
      actorUserId: user.id,
      action: 'user.data_exported',
      subjectType: 'user',
      subjectId: user.id,
    });

    return {
      exportedAt: new Date(),
      account: {
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        createdAt: user.createdAt,
      },
      clientProfile,
      bookings,
      quotes,
      messages,
      payments,
      cancellationFees: fees,
      reviews,
      memos,
      tastes,
      giftCards,
      contactMessages,
      urssafDossier: urssaf,
      referralCode: referral?.code ?? null,
      /** `null` for someone who is not a batch cooker. */
      batchCooker: chef,
    };
  }

  private chefSide(userId: string) {
    return this.prisma.chefProfile.findUnique({
      where: { userId },
      select: {
        displayName: true,
        bio: true,
        city: true,
        serviceRadiusKm: true,
        languages: true,
        interventionZones: true,
        legalName: true,
        legalStatus: true,
        siren: true,
        businessAddress: true,
        vatRegime: true,
        vatNumber: true,
        sapDeclarationNumber: true,
        insurerName: true,
        insuranceCoverage: true,
        mediatorName: true,
        mediatorUrl: true,
        createdAt: true,
        application: {
          select: {
            reference: true,
            status: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            addressStreet: true,
            addressLine2: true,
            addressPostcode: true,
            addressCity: true,
            addressCountry: true,
            companyLegalForm: true,
            companySiret: true,
            createdAt: true,
          },
        },
        documents: {
          select: { type: true, fileName: true, status: true, expiresOn: true },
        },
        bankAccount: { select: { holderName: true, ibanLast4: true, status: true } },
        serviceOffers: {
          select: { name: true, description: true, priceCents: true },
        },
        dishes: { select: { name: true, description: true, createdAt: true } },
        chefPayouts: {
          orderBy: { receivedAt: 'desc' },
          select: {
            amountTtcCents: true,
            commissionCents: true,
            netCents: true,
            status: true,
            receivedAt: true,
            paidAt: true,
          },
        },
        reviews: {
          where: { replyBody: { not: null } },
          select: { replyBody: true, repliedAt: true },
        },
      },
    });
  }
}
