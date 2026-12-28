import { Injectable, NotFoundException } from '@nestjs/common';

import { AuditService } from '../../../common/audit/audit.service';
import {
  buildPaginationMeta,
  type PaginationQueryDto,
  resolvePageBounds,
} from '../../../common/dto/pagination.dto';
import { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import type { CreateChefApplicationDto } from '../dto/create-chef-application.dto';
import { ChefApplicationsService } from './chef-applications.service';

/**
 * Candidatures received while attack mode is on. They cost nothing until an admin looks:
 * no Clerk account, no e-mail to an address a robot may have made up.
 */
@Injectable()
export class HeldApplicationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly applications: ChefApplicationsService,
    private readonly audit: AuditService,
  ) {}

  /** The same refusals as a normal submission, then kept aside. One per address, the last. */
  async hold(payload: CreateChefApplicationDto) {
    const email = await this.applications.assertSubmittable(payload);
    const json = JSON.parse(JSON.stringify(payload)) as Prisma.InputJsonValue;
    const held = await this.prisma.heldChefApplication.upsert({
      where: { email },
      create: { email, payload: json },
      update: { payload: json },
    });
    // The shape of a normal answer, so a site that does not know `held` still reads it.
    return {
      id: held.id,
      reference: null,
      status: 'held',
      submittedAt: held.createdAt,
      documents: [],
      invitation: { delivered: false },
    };
  }

  async list(query: PaginationQueryDto) {
    const bounds = resolvePageBounds(query);
    const [rows, total] = await Promise.all([
      this.prisma.heldChefApplication.findMany({
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: bounds.skip,
        take: bounds.take,
      }),
      this.prisma.heldChefApplication.count(),
    ]);
    return {
      data: rows.map((row) => {
        const { identity, address } = row.payload as unknown as CreateChefApplicationDto;
        return {
          id: row.id,
          firstName: identity.firstName,
          lastName: identity.lastName,
          email: row.email,
          phone: identity.phone,
          city: address.city,
          receivedAt: row.createdAt,
        };
      }),
      meta: buildPaginationMeta(bounds, total),
    };
  }

  /** Submits it as if it had just arrived: account, candidature, e-mail. */
  async open(id: string, adminUserId: string, requestId?: string) {
    const held = await this.find(id);
    const created = await this.applications.submit(
      held.payload as unknown as CreateChefApplicationDto,
      requestId,
    );
    await this.prisma.heldChefApplication.deleteMany({ where: { id } });
    await this.record('application.held_opened', id, adminUserId);
    return created;
  }

  async discard(id: string, adminUserId: string): Promise<void> {
    await this.find(id);
    await this.prisma.heldChefApplication.deleteMany({ where: { id } });
    await this.record('application.held_discarded', id, adminUserId);
  }

  private async find(id: string) {
    const held = await this.prisma.heldChefApplication.findUnique({ where: { id } });
    if (held) return held;
    throw new NotFoundException({
      code: 'HELD_APPLICATION_NOT_FOUND',
      message: 'This candidature was already opened or removed.',
    });
  }

  private record(action: string, subjectId: string, actorUserId: string) {
    return this.audit.record({
      actorType: 'admin',
      actorUserId,
      action,
      subjectType: 'held_chef_application',
      subjectId,
    });
  }
}
