import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ChefApplicationStatus } from '../../generated/prisma/client';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { isValidSiren } from '../chef-onboarding/domain/chef-onboarding.rules';
import { CHEF_LEGAL_SELECT, chefLegalIdentity } from './chef-legal.views';
import { UpdateChefLegalDto } from './dto/chef-legal.dto';
import { cesuFeeBpsFor, cesuFeeRulesInForce } from '../platform-settings/cesu-fee';
import {
  UpdateChefPaymentMethodsDto,
  UpdateMeSapProfileDto,
  UpdateSapExternalStatusDto,
} from './dto/sap-profile.dto';
import { UsersService } from './users.service';

/**
 * The business side of a batch cooker's profile: the payment methods they take, their
 * SAP declaration, their legal identity, and the team's verification.
 */
@Injectable()
export class ChefBusinessService {
  private readonly logger = new Logger(ChefBusinessService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly users: UsersService,
  ) {}

  /**
   * Reads the chef's own SAP declaration (`GET /me/chef-profile/sap`).
   * Returns `null` when the chef has not declared yet; a user without a chef profile
   * is a `ConflictException`, same as on write.
   */
  /**
   * `GET /me/chef-profile/cesu-fee` — the « frais de traitement et d'encaissement des
   * CESU » this batch cooker bears, at their tier, shown before they accept CESU.
   */
  async getOwnCesuFee(clerkUserId: string) {
    const { id } = await this.users.requireOwnChefProfile(clerkUserId);
    const [chef, rules] = await Promise.all([
      this.prisma.chefProfile.findUnique({ where: { id }, select: { tier: true } }),
      cesuFeeRulesInForce(this.prisma),
    ]);
    return { feeBps: cesuFeeBpsFor(rules, chef?.tier ?? 'tier_1') };
  }

  /**
   * The means of payment the batch cooker takes besides the card
   * (`GET /me/chef-profile/payment-methods`, MajorD 08/12/2026). A client only sees
   * those (`cesuAccepted`, `advanceAccepted`). The card is always taken, once the
   * payout account is ready.
   */
  async getOwnPaymentMethods(clerkUserId: string) {
    const { id } = await this.users.requireOwnChefProfile(clerkUserId);
    return this.paymentMethodsView(id);
  }

  /** `PATCH /me/chef-profile/payment-methods`: omitted fields are left as they are. */
  async updateOwnPaymentMethods(
    clerkUserId: string,
    payload: UpdateChefPaymentMethodsDto,
  ) {
    const { id, userId } = await this.users.requireOwnChefProfile(clerkUserId);
    const data = {
      ...(payload.cesuEnabled !== undefined ? { cesuEnabled: payload.cesuEnabled } : {}),
      ...(payload.immediateAdvanceEnabled !== undefined
        ? { immediateAdvanceEnabled: payload.immediateAdvanceEnabled }
        : {}),
    };
    if (Object.keys(data).length > 0) {
      await this.prisma.chefProfile.update({ where: { id }, data });
      await this.audit.record({
        actorType: 'chef',
        actorUserId: userId,
        action: 'chef.payment_methods_changed',
        subjectType: 'chef_profile',
        subjectId: id,
        metadata: data,
      });
    }
    return this.paymentMethodsView(id);
  }

  private async paymentMethodsView(chefProfileId: string) {
    const chef = await this.prisma.chefProfile.findUniqueOrThrow({
      where: { id: chefProfileId },
      select: {
        cesuEnabled: true,
        immediateAdvanceEnabled: true,
        stripeAccountId: true,
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
      },
    });
    return {
      cardReady: Boolean(
        chef.stripeAccountId && chef.stripeChargesEnabled && chef.stripePayoutsEnabled,
      ),
      cesuEnabled: chef.cesuEnabled,
      immediateAdvanceEnabled: chef.immediateAdvanceEnabled,
    };
  }

  async getSapProfileByClerkUserId(clerkUserId: string) {
    const chefProfile = await this.users.requireOwnChefProfile(clerkUserId);
    return this.prisma.sapProfile.findUnique({
      where: { chefProfileId: chefProfile.id },
    });
  }

  /**
   * Chef self-declaration of their "service à la personne" route
   * (`PATCH /me/chef-profile/sap`).
   *
   * Only the declarative fields are writable here. `urssafTiersPrestationStatus` is
   * admin-maintained instead (`setSapExternalStatus`,
   * `PATCH /admin/chefs/:id/sap-external-status`) — the same split as `isActive`/
   * `isVerified` on `chef_profiles`. There is no URSSAF/CRCESU API to write them from, so
   * an admin transcribing the agency's own answer is the only source they can have.
   *
   * Fields belonging to the other declaration type are cleared, so switching from
   * type A to type B cannot leave a stale NOVA code attached to a cooperative chef.
   */
  async updateSapProfileByClerkUserId(
    clerkUserId: string,
    payload: UpdateMeSapProfileDto,
  ) {
    const chefProfile = await this.users.requireOwnChefProfile(clerkUserId);
    const isTypeA = payload.declarationType === 'type_a_nova';

    // The cooperative route is opened by the candidature only, with its certificate in
    // the dossier: a chef can keep it or leave it for their own NOVA, never move into it.
    const current = isTypeA
      ? null
      : await this.prisma.sapProfile.findUnique({
          where: { chefProfileId: chefProfile.id },
        });
    if (!isTypeA && current?.declarationType !== 'type_b_cooperative') {
      throw new ConflictException({
        code: 'SAP_COOPERATIVE_NOT_ALLOWED',
        message:
          'The cooperative route is declared in the candidature, with its certificate.',
      });
    }

    const fields = {
      declarationType: payload.declarationType,
      novaCode: isTypeA ? (payload.novaCode ?? null) : null,
      cooperativeName: isTypeA
        ? null
        : payload.cooperativeName?.trim() || (current?.cooperativeName ?? null),
      cooperativeMembershipProof: isTypeA
        ? null
        : (payload.cooperativeMembershipProof ??
          current?.cooperativeMembershipProof ??
          null),
      ...(payload.acceptsCesu !== undefined ? { acceptsCesu: payload.acceptsCesu } : {}),
    };

    return this.prisma.sapProfile.upsert({
      where: { chefProfileId: chefProfile.id },
      update: fields,
      create: { chefProfileId: chefProfile.id, ...fields },
    });
  }

  /**
   * Admin-maintained URSSAF habilitation (`PATCH /admin/chefs/:id/sap-external-status`).
   *
   * Same split as `isActive` / `isVerified`: a chef declares, an admin habilitates.
   * There is no URSSAF API to read it from. Batch cookers no longer hold a CRCESU
   * affiliation: CESU is paid to the platform.
   *
   * `:id` is the chef profile uuid, and the row has to exist: a status about a
   * declaration that was never made would be meaningless. Audited before and after.
   */
  async setSapExternalStatus(
    chefProfileId: string,
    payload: UpdateSapExternalStatusDto,
    adminClerkUserId: string,
  ) {
    const statuses = { urssafTiersPrestationStatus: true };
    const [before, admin] = await Promise.all([
      this.prisma.sapProfile.findUnique({ where: { chefProfileId }, select: statuses }),
      this.prisma.user.findUnique({
        where: { clerkUserId: adminClerkUserId },
        select: { id: true },
      }),
    ]);
    if (!before) {
      throw new NotFoundException({
        code: 'SAP_PROFILE_NOT_FOUND',
        message: 'No SAP declaration for this batch cooker: nothing to habilitate yet.',
      });
    }

    const updated = await this.prisma.sapProfile.update({
      where: { chefProfileId },
      data: {
        ...(payload.urssafTiersPrestationStatus !== undefined
          ? { urssafTiersPrestationStatus: payload.urssafTiersPrestationStatus }
          : {}),
      },
    });
    const after = {
      urssafTiersPrestationStatus: updated.urssafTiersPrestationStatus,
    };

    this.logger.log({ event: 'chef.sap_status_changed', chefProfileId, ...after });
    await this.audit.record({
      actorType: 'admin',
      // AdminGuard has just read the admin's row.
      actorUserId: admin?.id ?? null,
      action: 'chef.sap_status_changed',
      subjectType: 'chef_profile',
      subjectId: chefProfileId,
      metadata: { before, after },
    });

    return updated;
  }

  /**
   * The SAP declaration hangs off `chef_profiles`, so onboarding form 2
   * (`PATCH /me/chef-profile`) has to come first.
   */
  /** `GET /me/chef-profile/legal`: the fields as entered, and what is still missing. */
  async getChefLegal(clerkUserId: string) {
    const { id } = await this.users.requireOwnChefProfile(clerkUserId);
    return this.chefLegalView(id);
  }

  /** `PATCH /me/chef-profile/legal`: CGV art. 3.2, entered by the chef. */
  async updateChefLegal(clerkUserId: string, dto: UpdateChefLegalDto) {
    const { id } = await this.users.requireOwnChefProfile(clerkUserId);
    if (dto.siren && !isValidSiren(dto.siren)) {
      throw new UnprocessableEntityException({
        code: 'VALIDATION_FAILED',
        message: 'siren fails its Luhn key.',
      });
    }
    const data = Object.fromEntries(
      Object.entries(dto).filter(([, value]) => value !== undefined),
    );
    await this.prisma.chefProfile.update({ where: { id }, data });
    this.logger.log({
      event: 'chef.legal_updated',
      chefProfileId: id,
      fields: Object.keys(data),
    });
    return this.chefLegalView(id);
  }

  private async chefLegalView(chefProfileId: string) {
    const row = await this.prisma.chefProfile.findUniqueOrThrow({
      where: { id: chefProfileId },
      select: CHEF_LEGAL_SELECT,
    });
    const { sapDeclarationNumber: _sap, sapProfile: _profile, ...fields } = row;
    const identity = chefLegalIdentity(row);
    return { ...fields, sapNumber: identity.sapNumber, missing: identity.missing };
  }

  /**
   * Admin switch for a chef's `isVerified` / `isActive` flags.
   *
   * It cannot stand in for approval: a profile born from a candidature is verified
   * only by approving that candidature, which is where the document check lives.
   * Without this, every candidate — who holds a chef profile from submission — would
   * be one call away from verified with no document looked at. A profile with no
   * candidature predates FLOW-01 and keeps the old manual path.
   */
  async setChefVerification(
    chefProfileId: string,
    input: { isVerified?: boolean; isActive?: boolean },
  ) {
    const profile = await this.prisma.chefProfile.findUnique({
      where: { id: chefProfileId },
      select: {
        id: true,
        isVerified: true,
        isActive: true,
        pausedAt: true,
        application: { select: { status: true } },
        user: { select: { blockedAt: true } },
      },
    });
    if (!profile) {
      throw new NotFoundException(`Chef profile ${chefProfileId} not found.`);
    }

    const verifies = input.isVerified === true && !profile.isVerified;
    if (
      verifies &&
      profile.application &&
      profile.application.status !== ChefApplicationStatus.approved
    ) {
      throw new ConflictException({
        code: 'APPLICATION_NOT_APPROVED',
        message: 'Verify this batch cooker by approving their candidature.',
      });
    }
    if (
      (input.isActive ?? profile.isActive) &&
      !(input.isVerified ?? profile.isVerified)
    ) {
      throw new ConflictException({
        code: 'CHEF_NOT_VERIFIED',
        message: 'An unverified batch cooker cannot be made active.',
      });
    }

    if (input.isActive && profile.user.blockedAt) {
      throw new ConflictException({
        code: 'ACCOUNT_BLOCKED',
        message: 'This account is blocked: unblock it first.',
      });
    }

    if (input.isActive && profile.pausedAt) {
      throw new ConflictException({
        code: 'CHEF_PAUSED',
        message: 'This batch cooker paused their activity: only they can resume it.',
      });
    }

    return this.prisma.chefProfile.update({
      where: { id: chefProfileId },
      data: input,
      include: { user: true },
    });
  }
}
