import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';

import { DAY_MS } from '../../common/paris-time';
import { BookingStatus } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CLIENT_ALLERGY_SELECT } from '../allergies/domain/allergies.rules';
import {
  TasteMemoryService,
  unknownAllergy,
} from '../meal-plans/memory/taste-memory.service';
import { UsersService } from '../users/users.service';
import { OPEN_MEMO } from './pass-memos';

/** A memo taken into account stays readable this long. */
const TAKEN_SHOWN_DAYS = 30;
export const MAX_OPEN_MEMOS = 20;

/** « À prévoir pour la prochaine session »: the notes written along the week. */
@Injectable()
export class MemosService {
  private readonly logger = new Logger(MemosService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly memory: TasteMemoryService,
  ) {}

  async mine(clerkUserId: string) {
    const { id } = await this.users.ensurePersistedFromClerk(clerkUserId);
    return this.view(id);
  }

  async add(clerkUserId: string, text: string) {
    const { id: clientId } = await this.users.ensurePersistedFromClerk(clerkUserId);
    const open = await this.prisma.clientMemo.count({
      where: { clientId, ...OPEN_MEMO },
    });
    if (open >= MAX_OPEN_MEMOS) {
      throw new ConflictException({
        code: 'TOO_MANY_MEMOS',
        message: `${MAX_OPEN_MEMOS} notes at most: tick or delete one first.`,
        max: MAX_OPEN_MEMOS,
      });
    }
    const memo = await this.prisma.clientMemo.create({ data: { clientId, body: text } });
    // The note is saved whatever happens to what it teaches.
    await this.memory.learnMemo(clientId, memo).catch((error: unknown) =>
      this.logger.warn({
        event: 'memo.not_learnt',
        memoId: memo.id,
        error: error instanceof Error ? error.name : 'unknown',
      }),
    );
    const profile = await this.prisma.clientProfile.findUnique({
      where: { userId: clientId },
      select: CLIENT_ALLERGY_SELECT,
    });
    return {
      ...(await this.view(clientId)),
      /** An allergy belongs in the profile, where every dish is checked against it. */
      allergyToDeclare: unknownAllergy(
        text,
        profile ?? {
          allergies: [],
          customAllergies: [],
          allergiesNone: false,
          allergiesDeclaredAt: null,
        },
      ),
    };
  }

  async tick(clerkUserId: string, memoId: string, taken: boolean) {
    const { id: clientId } = await this.users.ensurePersistedFromClerk(clerkUserId);
    const { count } = await this.prisma.clientMemo.updateMany({
      where: { id: memoId, clientId },
      data: { takenAt: taken ? new Date() : null, bookingId: null },
    });
    if (!count) throw memoNotFound();
    return this.view(clientId);
  }

  async remove(clerkUserId: string, memoId: string) {
    const { id: clientId } = await this.users.ensurePersistedFromClerk(clerkUserId);
    // What Artemis kept from it goes with it (cascade).
    const { count } = await this.prisma.clientMemo.deleteMany({
      where: { id: memoId, clientId },
    });
    if (!count) throw memoNotFound();
    return this.view(clientId);
  }

  private async view(clientId: string, now = new Date()) {
    const memos = await this.prisma.clientMemo.findMany({
      where: {
        clientId,
        OR: [
          ...OPEN_MEMO.OR,
          { takenAt: { gt: new Date(now.getTime() - TAKEN_SHOWN_DAYS * DAY_MS) } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: MAX_OPEN_MEMOS * 2,
      select: {
        id: true,
        body: true,
        takenAt: true,
        createdAt: true,
        booking: { select: { id: true, startsAt: true, status: true } },
      },
    });
    return {
      memos: memos.map(({ booking, ...memo }) => {
        const live = booking?.status === BookingStatus.cancelled ? null : booking;
        return {
          id: memo.id,
          text: memo.body,
          createdAt: memo.createdAt,
          taken: !!memo.takenAt && (!booking || !!live),
          /** The session it was passed on to. */
          booking: live && { id: live.id, startsAt: live.startsAt },
        };
      }),
    };
  }
}

const memoNotFound = () =>
  new NotFoundException({
    code: 'MEMO_NOT_FOUND',
    message: 'This note is already gone.',
  });
