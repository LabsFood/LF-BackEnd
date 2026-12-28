import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuditService } from '../../common/audit/audit.service';
import { type User, UserRole } from '../../generated/prisma/client';
import { BrevoService } from '../../integrations/brevo.service';
import { ClerkService } from '../../integrations/clerk.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { ClientInvitationDto, PreRegisterClientDto } from './dto/admin-user.dto';
import { UsersService } from './users.service';

const SIGN_IN_LINK_TTL_SECONDS = 7 * 24 * 60 * 60;

const EMAIL_ALREADY_USED = {
  code: 'EMAIL_ALREADY_USED',
  message: 'This email already has an account.',
};

/**
 * An admin pre-registers a client: the account is created without a password, and a
 * single-use sign-in link is emailed to that address and nowhere else, never returned.
 * The client then fills in their own profile, address and allergies. The batch cooker
 * counterpart is `POST /admin/chef-applications`. Admins are not created here.
 */
@Injectable()
export class ClientInvitationsService {
  private readonly logger = new Logger(ClientInvitationsService.name);
  private readonly site: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly clerk: ClerkService,
    private readonly brevo: BrevoService,
    private readonly audit: AuditService,
    private readonly users: UsersService,
    config: ConfigService,
  ) {
    this.site = config
      .get<string>('chefOnboarding.publicSiteUrl', 'https://batchcooking.labsfood.fr')
      .replace(/\/$/, '');
  }

  /** `POST /admin/users`. */
  async preRegister(
    adminClerkUserId: string,
    input: PreRegisterClientDto,
  ): Promise<ClientInvitationDto> {
    this.assertClerk();
    const email = input.email.toLowerCase();
    const taken = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (taken) throw new ConflictException(EMAIL_ALREADY_USED);
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);

    const clerkUserId = await this.createClerkUser(email, input);
    let user: User;
    try {
      user = await this.users.createWithRole({
        clerkUserId,
        email,
        fullName: `${input.firstName} ${input.lastName}`,
        role: UserRole.client,
      });
    } catch (error) {
      // Never a Clerk account with no `users` row: the address would stay taken.
      const compensated = await this.deleteClerkUser(clerkUserId);
      await this.audit.failed(
        {
          actorType: 'admin',
          actorUserId: admin.id,
          action: 'client.pre_registered',
          subjectType: 'user',
          metadata: { clerkUserId, compensated },
        },
        error,
      );
      throw error;
    }
    await this.audit.record({
      actorType: 'admin',
      actorUserId: admin.id,
      action: 'client.pre_registered',
      subjectType: 'user',
      subjectId: user.id,
    });
    return this.sendLink(user, admin.id);
  }

  /** `POST /admin/users/:id/sign-in-link`: a fresh link, to the account's own address. */
  async resend(adminClerkUserId: string, userId: string): Promise<ClientInvitationDto> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'No account with this id.',
      });
    }
    if (user.role !== UserRole.client) {
      throw new ConflictException({
        code: 'NOT_A_CLIENT',
        message: 'Only a client account can be invited here.',
      });
    }
    this.assertClerk();
    const admin = await this.users.ensurePersistedFromClerk(adminClerkUserId);
    return this.sendLink(user, admin.id);
  }

  /** The account already exists here: a link that did not leave is told, never thrown. */
  private async sendLink(
    user: Pick<User, 'id' | 'clerkUserId' | 'email' | 'fullName'>,
    adminId: string,
  ): Promise<ClientInvitationDto> {
    const expiresAt = new Date(Date.now() + SIGN_IN_LINK_TTL_SECONDS * 1000);
    let sent = false;
    try {
      const { token } = await this.clerk.getClient().signInTokens.createSignInToken({
        userId: user.clerkUserId,
        expiresInSeconds: SIGN_IN_LINK_TTL_SECONDS,
      });
      ({ sent } = await this.brevo.sendTemplate({
        templateId: this.brevo.templates.clientSignInLink,
        to: { email: user.email, name: user.fullName ?? undefined },
        label: 'client-sign-in-link',
        params: {
          firstName: user.fullName?.trim().split(/\s+/)[0] ?? '',
          signInUrl: `${this.site}/auth/login?__clerk_ticket=${encodeURIComponent(token)}`,
          expiresAt: expiresAt.toISOString(),
        },
      }));
    } catch (error) {
      this.logger.error(
        { event: 'client.sign_in_link_failed', userId: user.id },
        error instanceof Error ? error.stack : String(error),
      );
    }
    await this.audit.record({
      actorType: 'admin',
      actorUserId: adminId,
      action: 'client.sign_in_link_sent',
      subjectType: 'user',
      subjectId: user.id,
      outcome: sent ? 'ok' : 'failed',
    });
    return { userId: user.id, sentTo: user.email, delivered: sent, expiresAt };
  }

  private async createClerkUser(
    email: string,
    input: PreRegisterClientDto,
  ): Promise<string> {
    try {
      const { id } = await this.clerk.getClient().users.createUser({
        emailAddress: [email],
        firstName: input.firstName,
        lastName: input.lastName,
        skipPasswordRequirement: true,
        // The person ticked nothing yet: Clerk asks them at their first sign-in.
        skipLegalChecks: true,
      });
      return id;
    } catch (error) {
      if (!error || typeof error !== 'object' || !('status' in error)) throw error;
      // Structural, as in `UsersService`: Clerk's own error types do not resolve here.
      const { status, errors = [] } = error as {
        status: number;
        errors?: { code?: string; longMessage?: string }[];
      };
      if (status === 409 || errors.some((e) => e.code === 'form_identifier_exists')) {
        throw new ConflictException(EMAIL_ALREADY_USED);
      }
      if (status === 400 || status === 422) {
        throw new UnprocessableEntityException({
          code: 'VALIDATION_FAILED',
          message: errors[0]?.longMessage ?? 'The email was refused.',
        });
      }
      throw error;
    }
  }

  private async deleteClerkUser(clerkUserId: string): Promise<boolean> {
    try {
      await this.clerk.getClient().users.deleteUser(clerkUserId);
      return true;
    } catch (error) {
      this.logger.error(
        { event: 'client.orphaned_clerk_user', clerkUserId },
        error instanceof Error ? error.stack : String(error),
      );
      return false;
    }
  }

  private assertClerk(): void {
    if (!this.clerk.configured) {
      throw new ServiceUnavailableException({
        code: 'CLERK_NOT_CONFIGURED',
        message: 'The server has no Clerk key, so it cannot create accounts.',
      });
    }
  }
}
