import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../prisma/prisma.service';
import type { CreateChefApplicationDto } from '../dto/create-chef-application.dto';
import type { ChefApplicationsService } from './chef-applications.service';
import { HeldApplicationsService } from './held-applications.service';

const PAYLOAD = {
  identity: { firstName: 'Marie', lastName: 'Dupont', email: 'marie@exemple.fr' },
  address: { city: 'Lyon' },
} as unknown as CreateChefApplicationDto;
const ROW = { id: 'h1', email: 'marie@exemple.fr', payload: PAYLOAD };

const build = () => {
  const table = {
    upsert: jest.fn().mockResolvedValue({ ...ROW, createdAt: new Date() }),
    findUnique: jest.fn().mockResolvedValue(ROW),
    deleteMany: jest.fn(),
  };
  const applications = {
    assertSubmittable: jest.fn().mockResolvedValue('marie@exemple.fr'),
    submit: jest.fn().mockResolvedValue({ reference: 'APP-2026-0042' }),
  };
  const service = new HeldApplicationsService(
    { heldChefApplication: table } as unknown as PrismaService,
    applications as unknown as ChefApplicationsService,
    { record: jest.fn() } as unknown as AuditService,
  );
  return { service, table, applications };
};

describe('HeldApplicationsService', () => {
  it('keeps a candidature aside without creating anything', async () => {
    const { service, applications } = build();
    await expect(service.hold(PAYLOAD)).resolves.toMatchObject({
      status: 'held',
      documents: [],
      invitation: { delivered: false },
    });
    expect(applications.submit).not.toHaveBeenCalled();
  });

  it('refuses at once what a normal submission would refuse', async () => {
    const { service, table, applications } = build();
    applications.assertSubmittable.mockRejectedValue(new Error('EMAIL_ALREADY_USED'));
    await expect(service.hold(PAYLOAD)).rejects.toThrow('EMAIL_ALREADY_USED');
    expect(table.upsert).not.toHaveBeenCalled();
  });

  it('submits it when an admin opens it, and keeps it if that fails', async () => {
    const { service, table, applications } = build();
    applications.submit.mockRejectedValueOnce(new Error('Clerk is down'));
    await expect(service.open('h1', 'admin-1')).rejects.toThrow('Clerk is down');
    expect(table.deleteMany).not.toHaveBeenCalled();

    await expect(service.open('h1', 'admin-1')).resolves.toMatchObject({
      reference: 'APP-2026-0042',
    });
    expect(applications.submit).toHaveBeenCalledWith(PAYLOAD, undefined);
    expect(table.deleteMany).toHaveBeenCalledWith({ where: { id: 'h1' } });
  });
});
