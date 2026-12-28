import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../../common/audit/audit.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { rateInForce } from '../payments/commission-policy';
import { saleVatRateBps } from '../payments/legacy-invoicing';
import { UsersService } from '../users/users.service';
import { Audience, BOOKING_DETAIL_INCLUDE, toBookingDetail } from './bookings.views';
import type { EarningsRates } from './domain/earnings';
import { consentsAuditMetadata, type ContractState } from './domain/contract.rules';
import { Caller, notFound } from './bookings.shared';

/**
 * Who is calling, which bookings they reach, and how a booking is shown to them.
 */
@Injectable()
export class BookingAccessService {
  private readonly logger = new Logger(BookingAccessService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  async caller(role: Audience, clerkUserId: string): Promise<Caller> {
    if (role === 'chef') {
      return { role, ...(await this.users.chefIdentity(clerkUserId)) };
    }
    const user =
      role === 'admin'
        ? await this.users.findByClerkId(clerkUserId)
        : await this.users.ensurePersistedFromClerk(clerkUserId);
    if (!user) throw new NotFoundException('Account not found.');
    return { role, userId: user.id };
  }

  /** The audience's filter, spread last into every `where`. */
  scope(caller: Caller): Prisma.BookingWhereInput {
    if (caller.role === 'client') return { clientId: caller.userId };
    if (caller.role === 'chef') return { chefProfileId: caller.chefProfileId };
    return {};
  }

  async view(caller: Caller, id: string) {
    const [booking, rates] = await Promise.all([
      this.prisma.booking.findFirst({
        where: { id, ...this.scope(caller) },
        include: BOOKING_DETAIL_INCLUDE,
      }),
      this.rates(caller.role),
    ]);
    if (!booking) throw notFound();
    return toBookingDetail(booking, caller.role, rates);
  }

  /** The rate a booking's next payment would be charged, for the net shown. */
  async rates(role: Audience): Promise<EarningsRates | null> {
    if (role === 'client') return null;
    return {
      saleVatRateBps: saleVatRateBps(this.config),
      rateBps: await rateInForce(
        this.prisma,
        this.config.get<number>('payments.commissionRateBps', 1500),
      ),
      vatRateBps: this.config.get<number>('payments.commissionVatRateBps', 2000),
    };
  }

  /** The proof of the boxes ticked: who, when, under which version and texts. */
  async recordConsents(userId: string, bookingId: string, consents: ContractState) {
    this.logger.log({
      event: 'booking.consents_recorded',
      bookingId,
      version: consents.contractVersion,
      cgv: Boolean(consents.cgvAcceptedAt),
      deboursMandate: Boolean(consents.deboursMandateAcceptedAt),
      earlyExecution: Boolean(consents.earlyExecutionRequestedAt),
    });
    await this.audit.record({
      actorType: 'client',
      actorUserId: userId,
      action: 'booking.consents',
      subjectType: 'booking',
      subjectId: bookingId,
      metadata: consentsAuditMetadata(consents),
    });
  }
}
