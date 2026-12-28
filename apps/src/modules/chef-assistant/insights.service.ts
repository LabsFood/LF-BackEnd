import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';

import { DAY_MS, parisMinute, parisToday, ymd } from '../../common/paris-time';
import { MealStatus, type Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ALLERGENS } from '../dishes/domain/dishes.rules';
import { UsersService } from '../users/users.service';
import { ChefReader } from './chef-reader.service';
import {
  allergensToCheck,
  checkIdea,
  type Feedback,
  groundPoints,
  MIN_CLIENTS,
  MIN_ENTRIES,
  mostAsked,
  readable,
  type Said,
  seasonOf,
} from './domain/insights.rules';

const IDEA_DAYS = 14;
const ASKED_DAYS = 60;
/** Read again at most once a day, and only when something new was said. */
const FEEDBACK_HOURS = 24;
const MAX_SAID = 80;
const MAX_CHARS = 500;

export interface FeedbackContent {
  /** First day of the month it covers, `YYYY-MM-DD`. */
  month: string;
  reviews: number;
  messages: boolean;
  points: Feedback;
}

export interface IdeaContent {
  name: string;
  pitch: string;
  /** « du poisson », and how many clients asked; null: an idea of the season. */
  asked: string | null;
  clients: number;
  season: string;
  /** Codes of the 14 its own words name: the batch cooker checks them. */
  allergens: string[];
}

const LABEL = new Map(ALLERGENS.map((a) => [a.code, a.label]));

/**
 * « Ce que disent vos clients » and « Une nouvelle recette ? ». Published reviews, and
 * the messages of the clients who agreed to it. Only the result is kept, with no name
 * and no quote in it.
 */
@Injectable()
export class InsightsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly reader: ChefReader,
  ) {}

  async feedback(clerkUserId: string, now = new Date()) {
    const { chefProfileId } = await this.users.chefIdentity(clerkUserId);
    const today = parisToday(now);
    const months = [0, 1].map(
      (back) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, 1)),
    );
    for (const [i, month] of months.entries()) {
      const until = i ? parisMinute(months[i - 1], 0) : now;
      const said = await this.said(chefProfileId, parisMinute(month, 0), until);
      const clients = new Set(said.map((one) => one.clientId)).size;
      if (said.length < MIN_ENTRIES || clients < MIN_CLIENTS) continue;
      return this.feedbackOf(chefProfileId, ymd(month), said, now);
    }
    return { status: 'not_enough' as const, feedback: null };
  }

  private async feedbackOf(
    chefProfileId: string,
    month: string,
    said: Said[],
    now: Date,
  ) {
    const kept = await this.kept<FeedbackContent>(chefProfileId, 'feedback');
    const same = kept?.content.month === month ? kept : null;
    const newest = Math.max(...said.map((one) => one.on.getTime()));
    const fresh =
      same &&
      (newest <= same.createdAt.getTime() ||
        now.getTime() - same.createdAt.getTime() < FEEDBACK_HOURS * 3_600_000);
    if (fresh) return { status: 'ready' as const, feedback: same.content };

    const raw = await this.reader.feedback(said);
    if (!raw) {
      return same
        ? { status: 'ready' as const, feedback: same.content }
        : { status: 'unavailable' as const, feedback: null };
    }
    const names = await this.prisma.user.findMany({
      where: { id: { in: said.map((one) => one.clientId) } },
      select: { fullName: true },
    });
    const content: FeedbackContent = {
      month,
      reviews: said.filter((one) => one.source === 'review').length,
      messages: said.some((one) => one.source === 'message'),
      points: groundPoints(
        raw,
        said,
        names.flatMap((user) => user.fullName ?? []),
      ),
    };
    await this.keep(chefProfileId, 'feedback', content, now);
    return { status: 'ready' as const, feedback: content };
  }

  async idea(clerkUserId: string, now = new Date()) {
    const { userId, chefProfileId } = await this.users.chefIdentity(clerkUserId);
    const none = { idea: null };
    const dishes = (
      await this.prisma.meal.findMany({
        where: { chefProfileId, status: { not: MealStatus.archived } },
        orderBy: { name: 'asc' },
        select: { name: true },
      })
    ).map((dish) => dish.name);
    const kept = await this.kept<IdeaContent>(chefProfileId, 'recipe_idea');
    if (kept && now.getTime() - kept.createdAt.getTime() < IDEA_DAYS * DAY_MS) {
      // « Plus tard », or already among their recipes: nothing until the next one.
      const shown = !kept.dismissedAt && checkIdea(kept.content, dishes);
      return shown ? this.ideaView(kept.content) : none;
    }

    const since = new Date(now.getTime() - ASKED_DAYS * DAY_MS);
    const said = [
      ...(await this.said(chefProfileId, since, now)),
      ...(await this.requests(userId, since)),
    ];
    const asked = mostAsked(said, dishes);
    const season = seasonOf(parisToday(now).getUTCMonth() + 1);
    const raw = await this.reader.idea({
      about: asked
        ? `Ses clients lui demandent ${asked.theme.asked}. Saison : ${season}.`
        : `Saison : ${season}. Propose un plat de saison.`,
      dishes: dishes.slice(0, 80),
    });
    const idea = raw && checkIdea(raw, dishes);
    if (!idea) return none;
    const content: IdeaContent = {
      ...idea,
      asked: asked?.theme.asked ?? null,
      clients: asked?.clients ?? 0,
      season,
      allergens: allergensToCheck(`${idea.name} ${idea.pitch}`),
    };
    await this.keep(chefProfileId, 'recipe_idea', content, now);
    return this.ideaView(content);
  }

  private ideaView(content: IdeaContent) {
    return {
      idea: {
        ...content,
        allergens: content.allergens.map((code) => ({
          code,
          label: LABEL.get(code) ?? code,
        })),
      },
    };
  }

  /** « Plus tard »: the idea leaves until the next one. */
  async dismissIdea(clerkUserId: string): Promise<void> {
    const { chefProfileId } = await this.users.chefIdentity(clerkUserId);
    const { count } = await this.prisma.chefInsight.updateMany({
      where: { chefProfileId, kind: 'recipe_idea' },
      data: { dismissedAt: new Date() },
    });
    if (!count) {
      throw new NotFoundException({
        statusCode: HttpStatus.NOT_FOUND,
        code: 'RECIPE_IDEA_NOT_FOUND',
        message: 'There is no idea to put off.',
      });
    }
  }

  private async kept<T>(chefProfileId: string, kind: 'feedback' | 'recipe_idea') {
    const row = await this.prisma.chefInsight.findUnique({
      where: { chefProfileId_kind: { chefProfileId, kind } },
    });
    return row && { ...row, content: row.content as unknown as T };
  }

  private async keep(
    chefProfileId: string,
    kind: 'feedback' | 'recipe_idea',
    content: FeedbackContent | IdeaContent,
    now: Date,
  ) {
    const json = content as unknown as Prisma.InputJsonObject;
    const data = { content: json, createdAt: now, dismissedAt: null };
    await this.prisma.chefInsight.upsert({
      where: { chefProfileId_kind: { chefProfileId, kind } },
      create: { chefProfileId, kind, ...data },
      update: data,
    });
  }

  /** What clients wrote about this batch cooker: reviews, and messages if they agreed. */
  private async said(chefProfileId: string, from: Date, to: Date): Promise<Said[]> {
    const createdAt = { gte: from, lte: to };
    const [reviews, messages] = await Promise.all([
      this.prisma.review.findMany({
        where: {
          chefProfileId,
          status: 'published',
          comment: { not: null },
          createdAt,
        },
        orderBy: { createdAt: 'desc' },
        take: MAX_SAID,
        select: { authorId: true, comment: true, rating: true, createdAt: true },
      }),
      this.prisma.message.findMany({
        where: {
          senderRole: 'client',
          contactDetected: false,
          createdAt,
          conversation: {
            type: 'chef_client',
            chefProfileId,
            client: { clientProfile: { tasteConsentAt: { not: null } } },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: MAX_SAID,
        select: { senderUserId: true, body: true, createdAt: true },
      }),
    ]);
    return [
      ...reviews.map((review): Said => ({
        source: 'review',
        clientId: review.authorId,
        text: oneLine(review.comment!),
        on: review.createdAt,
        rating: review.rating,
      })),
      ...messages.flatMap((message): Said[] =>
        message.senderUserId
          ? [
              {
                source: 'message',
                clientId: message.senderUserId,
                text: oneLine(message.body),
                on: message.createdAt,
                rating: null,
              },
            ]
          : [],
      ),
    ].filter(readable);
  }

  /** The custom requests sent to this batch cooker; counted here, never sent to a model. */
  private async requests(chefUserId: string, since: Date): Promise<Said[]> {
    const quotes = await this.prisma.quote.findMany({
      where: {
        assignedChefUserId: chefUserId,
        proposedByChef: false,
        createdAt: { gte: since },
      },
      take: MAX_SAID,
      select: {
        clientId: true,
        title: true,
        cuisine: true,
        brief: true,
        createdAt: true,
      },
    });
    return quotes
      .map((quote): Said => ({
        source: 'request',
        clientId: quote.clientId,
        text: oneLine(`${quote.title}. ${quote.cuisine}. ${quote.brief}`),
        on: quote.createdAt,
        rating: null,
      }))
      .filter(readable);
  }
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
