import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { DAY_MS, parisToday } from '../../../common/paris-time';
import { BookingStatus, MealStatus } from '../../../generated/prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  type ClientAllergies,
  CLIENT_ALLERGY_SELECT,
} from '../../allergies/domain/allergies.rules';
import { NotificationsService } from '../../notifications/notifications.service';
import { eatenInTime, fridgeState } from '../../household/domain/fridge.rules';
import { UsersService } from '../../users/users.service';
import { findAllergens } from '../domain/request.rules';
import { isFamily } from '../domain/dish.rules';
import { foldWord, mentions } from '../domain/words.rules';
import { tastesOf } from '../meal-plans.queries';
import {
  groundTastes,
  MAX_NOTES,
  mayBeRead,
  type NewTaste,
  NOTE_MONTHS,
  readMemo,
  sameTarget,
  sourceLabel,
  TASTE_CONSENT,
  type TasteEntry,
  tasteLabel,
  type TasteSource,
} from './taste.rules';
import { TasteReader } from './taste-reader.service';

/** Reviews and messages older than this are never read. */
const LOOK_BACK_DAYS = 90;
const MAX_MESSAGES = 60;
const MAX_ENTRY_CHARS = 400;
const COOKED: BookingStatus[] = [BookingStatus.delivered, BookingStatus.completed];

type Origin = Pick<TasteEntry, 'source' | 'on' | 'memoId' | 'chefProfileId' | 'rating'>;

/**
 * « Ce qu'Artemis retient ». A memo is read at once, by code; once a week a model reads
 * what is new, reviews and messages only with the client's consent. What is kept is a
 * short note they can see and erase; an allergy found on the way is never kept here, the
 * client is asked to declare it.
 */
@Injectable()
export class TasteMemoryService {
  private readonly logger = new Logger(TasteMemoryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly reader: TasteReader,
    private readonly notifications: NotificationsService,
  ) {}

  async mine(clerkUserId: string) {
    return this.view((await this.users.ensurePersistedFromClerk(clerkUserId)).id);
  }

  async view(clientId: string) {
    const [profile, tastes] = await Promise.all([
      this.prisma.clientProfile.findUnique({
        where: { userId: clientId },
        select: { tasteConsentAt: true },
      }),
      tastesOf(this.prisma, clientId),
    ]);
    return {
      /** « Utiliser mes avis et mes messages ». */
      enabled: !!profile?.tasteConsentAt,
      consent: { version: TASTE_CONSENT.version, text: TASTE_CONSENT.text },
      notes: tastes.map((taste) => ({
        id: taste.id,
        label: tasteLabel(taste),
        source: taste.source,
        from: sourceLabel(taste),
        kind: taste.kind,
      })),
    };
  }

  async setConsent(
    clerkUserId: string,
    input: { enabled: boolean; consentVersion?: string },
  ) {
    const { id: clientId } = await this.users.ensurePersistedFromClerk(clerkUserId);
    if (input.enabled && input.consentVersion !== TASTE_CONSENT.version) {
      throw new UnprocessableEntityException({
        code: 'CONSENT_REQUIRED',
        message: 'The consent text changed: accept its current version.',
        consentVersion: TASTE_CONSENT.version,
      });
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      if (!input.enabled) {
        // Withdrawn: what it taught goes at once.
        await tx.clientTasteNote.deleteMany({
          where: { clientId, source: { in: ['review', 'messages'] } },
        });
        // Their messages may be in what a batch cooker reads of the month: made again.
        await tx.chefInsight.deleteMany({
          where: {
            kind: 'feedback',
            chefProfile: { conversations: { some: { clientId } } },
          },
        });
      }
      return tx.clientProfile.updateMany({
        where: {
          userId: clientId,
          ...(input.enabled && { tasteConsentAt: null }),
        },
        data: input.enabled
          ? {
              tasteConsentAt: new Date(),
              tasteConsentVersion: TASTE_CONSENT.version,
              tasteReadUntil: null,
            }
          : { tasteConsentAt: null, tasteConsentVersion: null, tasteReadUntil: null },
      });
    });
    if (!updated.count && input.enabled) {
      const profile = await this.prisma.clientProfile.count({
        where: { userId: clientId },
      });
      if (!profile) {
        throw new ConflictException({
          code: 'PROFILE_REQUIRED',
          message: 'Fill your profile in first.',
        });
      }
    }
    this.logger.log({ event: 'taste_memory.consent', enabled: input.enabled });
    return this.view(clientId);
  }

  async forget(clerkUserId: string, noteId: string) {
    const { id: clientId } = await this.users.ensurePersistedFromClerk(clerkUserId);
    const note = await this.prisma.clientTasteNote.findFirst({
      where: { id: noteId, clientId, forgottenAt: null },
      select: { source: true },
    });
    if (!note) {
      throw new NotFoundException({
        code: 'TASTE_NOTE_NOT_FOUND',
        message: 'This note is already gone.',
      });
    }
    if (note.source === 'fridge') {
      // Mon frigo would teach it again: remember only that it is not wanted.
      await this.prisma.clientTasteNote.update({
        where: { id: noteId },
        data: { forgottenAt: new Date(), label: '' },
      });
    } else {
      await this.prisma.clientTasteNote.deleteMany({ where: { id: noteId } });
    }
    return this.view(clientId);
  }

  /** A memo just written: the plain cases are used at once. */
  async learnMemo(clientId: string, memo: { id: string; body: string; createdAt: Date }) {
    const found = readMemo(memo.body, await this.dishesKnown(clientId));
    for (const taste of found) {
      // « Pas de four cette semaine » is a practical note: only a product is a taste.
      if (taste.phrase && !(await this.isFood(taste.phrase))) continue;
      await this.keep(clientId, taste, {
        source: 'memo',
        on: memo.createdAt,
        memoId: memo.id,
        chefProfileId: null,
        rating: null,
      });
    }
  }

  private async isFood(phrase: string): Promise<boolean> {
    if (isFamily(phrase)) return true;
    const rows = await this.prisma.catalogIngredient.findMany({
      where: { normalizedName: { contains: phrase.split(' ')[0] }, chefProfileId: null },
      take: 200,
      select: { name: true },
    });
    return rows.some((row) => mentions(row.name, phrase));
  }

  /** The weekly reading: what is new since the last one. */
  async learn(clientId: string, now = new Date()): Promise<void> {
    const profile = await this.prisma.clientProfile.findUnique({
      where: { userId: clientId },
      select: { tasteConsentAt: true, tasteReadUntil: true, ...CLIENT_ALLERGY_SELECT },
    });
    if (!profile) return;
    await this.prisma.clientTasteNote.deleteMany({
      where: {
        clientId,
        forgottenAt: null,
        notedOn: { lt: new Date(now.getTime() - NOTE_MONTHS * 30 * DAY_MS) },
      },
    });
    await this.learnFridge(clientId, now);

    const since = new Date(
      Math.max(
        profile.tasteReadUntil?.getTime() ?? 0,
        now.getTime() - LOOK_BACK_DAYS * DAY_MS,
      ),
    );
    const said = profile.tasteConsentAt ? await this.saidSince(clientId, since) : [];
    if (said.some((entry) => unknownAllergy(entry.text, profile))) {
      // Nothing about it is stored or named here: only the client can declare it.
      await this.notifications.notify(clientId, 'allergy.to_declare', {
        type: 'user',
        id: clientId,
      });
    }
    const entries = [...(await this.unreadMemos(clientId, since)), ...said].filter(
      (entry) => mayBeRead(entry.text),
    );
    if (entries.length) {
      const dishes = await this.dishesKnown(clientId);
      const raw = await this.reader.read(
        entries,
        dishes.map((dish) => dish.name),
      );
      // Not read (budget, outage): next week starts from the same point.
      if (!raw) return;
      for (const { entry, ...taste } of groundTastes(raw, entries, dishes)) {
        await this.keep(clientId, taste, entry);
      }
    }
    await this.prisma.clientProfile.updateMany({
      where: { userId: clientId },
      data: { tasteReadUntil: now },
    });
  }

  private async unreadMemos(clientId: string, since: Date): Promise<TasteEntry[]> {
    const memos = await this.prisma.clientMemo.findMany({
      where: { clientId, takenAt: null, createdAt: { gt: since }, notes: { none: {} } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, body: true, createdAt: true },
    });
    return memos.map((memo) => ({
      source: 'memo',
      text: memo.body,
      on: memo.createdAt,
      rating: null,
      memoId: memo.id,
      chefProfileId: null,
    }));
  }

  /** The client's own words only: never what a batch cooker wrote. */
  private async saidSince(clientId: string, since: Date): Promise<TasteEntry[]> {
    const [reviews, messages] = await Promise.all([
      this.prisma.review.findMany({
        where: { authorId: clientId, createdAt: { gt: since }, comment: { not: null } },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { comment: true, rating: true, createdAt: true, chefProfileId: true },
      }),
      this.prisma.message.findMany({
        where: {
          senderUserId: clientId,
          senderRole: 'client',
          contactDetected: false,
          createdAt: { gt: since },
          conversation: { type: 'chef_client', clientId },
        },
        orderBy: { createdAt: 'desc' },
        take: MAX_MESSAGES,
        select: {
          body: true,
          createdAt: true,
          conversation: { select: { chefProfileId: true } },
        },
      }),
    ]);
    return [
      ...reviews.map((review): TasteEntry => ({
        source: 'review',
        text: oneLine(review.comment!),
        on: review.createdAt,
        rating: review.rating,
        memoId: null,
        chefProfileId: review.chefProfileId,
      })),
      ...messages.map((message): TasteEntry => ({
        source: 'messages',
        text: oneLine(message.body),
        on: message.createdAt,
        rating: null,
        memoId: null,
        chefProfileId: message.conversation.chefProfileId,
      })),
    ].filter((entry) => entry.text.length >= 8);
  }

  /** « Le saumon est toujours mangé »: cooked twice at least, eaten in time each time. */
  private async learnFridge(clientId: string, now: Date) {
    const rows = await this.prisma.bookingMeal.findMany({
      where: {
        booking: {
          clientId,
          status: { in: COOKED },
          startsAt: { gt: new Date(now.getTime() - NOTE_MONTHS * 30 * DAY_MS) },
        },
      },
      select: {
        mealId: true,
        eatenAt: true,
        meal: { select: { name: true, storage: true } },
        recipe: { select: { storage: true } },
        booking: { select: { startsAt: true } },
      },
    });
    const byDish = new Map<string, { name: string; eaten: number; total: number }>();
    for (const row of rows) {
      const one = {
        startsAt: row.booking.startsAt,
        storage: row.recipe?.storage ?? row.meal.storage,
        eatenAt: row.eatenAt,
      };
      if (fridgeState(one, [], now).state === 'in') continue;
      const dish = byDish.get(row.mealId) ?? { name: row.meal.name, eaten: 0, total: 0 };
      dish.total += 1;
      if (eatenInTime(one)) dish.eaten += 1;
      byDish.set(row.mealId, dish);
    }
    const always = [...byDish].filter(
      ([, dish]) => dish.total >= 2 && dish.eaten === dish.total,
    );
    await this.prisma.clientTasteNote.deleteMany({
      where: {
        clientId,
        source: 'fridge',
        forgottenAt: null,
        mealId: { notIn: always.map(([mealId]) => mealId) },
      },
    });
    for (const [mealId, dish] of always) {
      const known = await this.prisma.clientTasteNote.findFirst({
        where: { clientId, source: 'fridge', mealId },
        select: { id: true, forgottenAt: true },
      });
      if (known?.forgottenAt) continue;
      const data = {
        label: `Mangé à temps ${dish.eaten} fois sur ${dish.total}`,
        notedOn: parisToday(now),
      };
      if (known) {
        await this.prisma.clientTasteNote.update({ where: { id: known.id }, data });
      } else {
        await this.prisma.clientTasteNote.create({
          data: { ...data, clientId, source: 'fridge', kind: 'like', mealId },
        });
      }
    }
  }

  /** One note per target: said again, it is refreshed, and the last word wins. */
  private async keep(clientId: string, taste: NewTaste, from: Origin) {
    const existing = await this.prisma.clientTasteNote.findMany({
      where: { clientId, forgottenAt: null, source: { not: 'fridge' } },
      orderBy: { notedOn: 'desc' },
      select: { id: true, kind: true, mealId: true, phrase: true },
    });
    const same = existing.filter((note) =>
      sameTarget({ ...note, kind: note.kind as NewTaste['kind'] }, taste),
    );
    const extra = existing.slice(MAX_NOTES - 1).map((note) => note.id);
    await this.prisma.$transaction([
      this.prisma.clientTasteNote.deleteMany({
        where: { id: { in: [...same.map((note) => note.id), ...extra] } },
      }),
      this.prisma.clientTasteNote.create({
        data: {
          clientId,
          ...taste,
          source: from.source satisfies TasteSource,
          rating: from.rating,
          memoId: from.memoId,
          chefProfileId: from.chefProfileId,
          notedOn: parisToday(from.on),
        },
      }),
    ]);
  }

  /** The dishes a client may name: those cooked for them, and their batch cooker's. */
  private async dishesKnown(clientId: string): Promise<{ id: string; name: string }[]> {
    const last = await this.prisma.booking.findFirst({
      where: { clientId, status: { in: COOKED } },
      orderBy: { startsAt: 'desc' },
      select: { chefProfileId: true },
    });
    const dishes = await this.prisma.meal.findMany({
      where: {
        OR: [
          {
            bookingMeals: { some: { booking: { clientId, status: { in: COOKED } } } },
          },
          ...(last
            ? [{ chefProfileId: last.chefProfileId, status: MealStatus.published }]
            : []),
        ],
      },
      orderBy: { name: 'asc' },
      take: 200,
      select: { id: true, name: true },
    });
    return dishes;
  }
}

const oneLine = (text: string) =>
  text.replace(/\s+/g, ' ').trim().slice(0, MAX_ENTRY_CHARS);

/** An allergy said there and absent from the profile. */
export function unknownAllergy(text: string, profile: ClientAllergies): boolean {
  if (!/allerg|intol[eé]r|coeliaque|cœliaque/i.test(text)) return false;
  const { codes, custom } = findAllergens(text);
  const own = profile.customAllergies.map(foldWord);
  return (
    codes.some((code) => !profile.allergies.includes(code)) ||
    custom.some((word) => !own.some((mine) => mine.includes(foldWord(word))))
  );
}
