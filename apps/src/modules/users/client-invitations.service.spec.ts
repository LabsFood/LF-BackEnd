import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { AuditService } from '../../common/audit/audit.service';
import type { BrevoService } from '../../integrations/brevo.service';
import type { ClerkService } from '../../integrations/clerk.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { ClientInvitationsService } from './client-invitations.service';
import { PreRegisterClientDto } from './dto/admin-user.dto';
import type { UsersService } from './users.service';

const INPUT = { email: 'Marie@Exemple.fr', firstName: 'Marie', lastName: 'Dupont' };
const CLIENT = {
  id: 'u-1',
  clerkUserId: 'user_new',
  email: 'marie@exemple.fr',
  fullName: 'Marie Dupont',
  role: 'client',
  deletedAt: null,
};

function setup(configured = true) {
  const clerkUsers = {
    createUser: jest.fn().mockResolvedValue({ id: 'user_new' }),
    deleteUser: jest.fn().mockResolvedValue({}),
  };
  const createSignInToken = jest.fn().mockResolvedValue({ token: 'tick/et' });
  const prisma = {
    user: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(CLIENT),
    },
  };
  const brevo = {
    templates: { clientSignInLink: 77 },
    sendTemplate: jest.fn().mockResolvedValue({ sent: true }),
  };
  const audit = { record: jest.fn(), failed: jest.fn() };
  const users = {
    ensurePersistedFromClerk: jest.fn().mockResolvedValue({ id: 'admin-1' }),
    createWithRole: jest.fn().mockResolvedValue(CLIENT),
  };
  const service = new ClientInvitationsService(
    prisma as unknown as PrismaService,
    {
      configured,
      getClient: () => ({ users: clerkUsers, signInTokens: { createSignInToken } }),
    } as unknown as ClerkService,
    brevo as unknown as BrevoService,
    audit as unknown as AuditService,
    users as unknown as UsersService,
    { get: (_: string, fallback?: unknown) => fallback } as unknown as ConfigService,
  );
  return { service, clerkUsers, createSignInToken, prisma, brevo, audit, users };
}

describe('ClientInvitationsService', () => {
  it('creates a client without a password and emails them the link', async () => {
    const { service, clerkUsers, users, brevo } = setup();
    const result = await service.preRegister('user_admin', INPUT);

    expect(clerkUsers.createUser).toHaveBeenCalledWith({
      emailAddress: ['marie@exemple.fr'],
      firstName: 'Marie',
      lastName: 'Dupont',
      skipPasswordRequirement: true,
      skipLegalChecks: true,
    });
    expect(users.createWithRole).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'client', fullName: 'Marie Dupont' }),
    );
    expect(brevo.sendTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: 77,
        to: { email: 'marie@exemple.fr', name: 'Marie Dupont' },
        params: expect.objectContaining({
          signInUrl:
            'https://batchcooking.labsfood.fr/auth/login?__clerk_ticket=tick%2Fet',
        }) as unknown,
      }),
    );
    expect(result).toEqual(expect.objectContaining({ userId: 'u-1', delivered: true }));
    // The link opens the account: the admin never gets it.
    expect(JSON.stringify(result)).not.toContain('tick');
  });

  it('refuses an address that has an account, here or in Clerk', async () => {
    const known = setup();
    known.prisma.user.findFirst.mockResolvedValue({ id: 'u-0' });
    await expect(known.service.preRegister('a', INPUT)).rejects.toMatchObject({
      response: { code: 'EMAIL_ALREADY_USED' },
    });
    expect(known.clerkUsers.createUser).not.toHaveBeenCalled();

    const inClerk = setup();
    inClerk.clerkUsers.createUser.mockRejectedValue({
      status: 422,
      errors: [{ code: 'form_identifier_exists' }],
    });
    await expect(inClerk.service.preRegister('a', INPUT)).rejects.toMatchObject({
      response: { code: 'EMAIL_ALREADY_USED' },
    });
  });

  it('removes the Clerk account when the row cannot be written', async () => {
    const { service, users, clerkUsers, audit, brevo } = setup();
    users.createWithRole.mockRejectedValue(new Error('db down'));
    await expect(service.preRegister('a', INPUT)).rejects.toThrow('db down');
    expect(clerkUsers.deleteUser).toHaveBeenCalledWith('user_new');
    expect(audit.failed).toHaveBeenCalled();
    expect(brevo.sendTemplate).not.toHaveBeenCalled();
  });

  it('says the link did not leave instead of losing the account', async () => {
    const off = setup();
    off.brevo.sendTemplate.mockResolvedValue({ sent: false });
    await expect(off.service.preRegister('a', INPUT)).resolves.toMatchObject({
      delivered: false,
    });
    expect(off.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'client.sign_in_link_sent', outcome: 'failed' }),
    );

    const noToken = setup();
    noToken.createSignInToken.mockRejectedValue(new Error('clerk down'));
    await expect(noToken.service.preRegister('a', INPUT)).resolves.toMatchObject({
      delivered: false,
    });
  });

  it('answers 503 without a Clerk key', async () => {
    await expect(setup(false).service.preRegister('a', INPUT)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('resends to a live client account only', async () => {
    const { service, prisma } = setup();
    await expect(service.resend('a', 'u-1')).resolves.toMatchObject({
      sentTo: 'marie@exemple.fr',
      delivered: true,
    });
    prisma.user.findUnique.mockResolvedValue({ ...CLIENT, role: 'chef' });
    await expect(service.resend('a', 'u-1')).rejects.toBeInstanceOf(ConflictException);
    prisma.user.findUnique.mockResolvedValue({ ...CLIENT, deletedAt: new Date() });
    await expect(service.resend('a', 'u-1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each(['role', 'password'])('refuses a body that carries a %s', async (field) => {
    // Mirrors `main.ts`: no one becomes an admin or a batch cooker through this route.
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true });
    await expect(
      pipe.transform(
        { ...INPUT, [field]: 'admin' },
        { type: 'body', metatype: PreRegisterClientDto },
      ),
    ).rejects.toThrow();
  });
});
