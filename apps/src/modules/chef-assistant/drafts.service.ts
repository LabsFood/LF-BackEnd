import { Injectable } from '@nestjs/common';

import { DAY_MS, parisToday } from '../../common/paris-time';
import {
  BookingStatus,
  MealStatus,
  QuoteOfferStatus,
} from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { chefShops } from '../bookings/domain/contract.rules';
import { menuFreeze } from '../bookings/domain/menu-freeze.rules';
import { firstName } from '../meal-plans/domain/french.rules';
import { readPreferences } from '../meal-plans/domain/diets.rules';
import { householdOf, publishedDishesOf } from '../meal-plans/meal-plans.queries';
import { touchesHealth } from '../meal-plans/memory/taste.rules';
import type { MessageView } from '../messaging/messaging.types';
import { MessagingService } from '../messaging/services/messaging.service';
import { QuotesService } from '../quotes/quotes.service';
import { shoppingDeadline } from '../shopping-lists/domain/shopping-list.rules';
import { UsersService } from '../users/users.service';
import { ChefReader } from './chef-reader.service';
import { closestOffer, offerDishes, readableBrief } from './domain/offer-draft.rules';
import {
  checkReply,
  conversationText,
  healthReply,
  remindersFor,
  type ReplyFacts,
  whenSaid,
} from './domain/reply.rules';

const READ_MESSAGES = 14;
const REFERENCE_DAYS = 365;

export interface DraftReply {
  /**
   * `ready`: a text to read again and send. `nothing`: the last word is the batch
   * cooker's. `unavailable`: Artemis could not write it, the reminders still hold.
   */
  status: 'ready' | 'nothing' | 'unavailable';
  text: string | null;
  reminders: string[];
}

/** Drafts the batch cooker reads, changes and sends. Nothing here is stored or sent. */
@Injectable()
export class DraftsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly messaging: MessagingService,
    private readonly quotes: QuotesService,
    private readonly reader: ChefReader,
  ) {}

  async reply(clerkUserId: string, conversationId: string): Promise<DraftReply> {
    const chef = await this.users.chefIdentity(clerkUserId);
    const thread = await this.messaging.getMine(clerkUserId, conversationId);
    const nothing: DraftReply = { status: 'nothing', text: null, reminders: [] };
    if (thread.type !== 'chef_client' || thread.viewerRole !== 'chef') return nothing;
    if (!thread.writable) return nothing;
    const { data } = await this.messaging.listMessages(clerkUserId, conversationId, {
      limit: READ_MESSAGES,
    });
    const asked = lastFromClient(data);
    if (!asked.trim()) return nothing;

    const facts: ReplyFacts = {
      clientFirstName: firstName(thread.counterpart.name),
      booking: await this.bookingFacts(thread.booking?.id ?? null, chef.chefProfileId),
    };
    const reminders = remindersFor(asked, facts);
    if (touchesHealth(asked)) {
      return { status: 'ready', text: healthReply(facts), reminders };
    }
    const dishes = await this.prisma.meal.findMany({
      where: { chefProfileId: chef.chefProfileId, status: MealStatus.published },
      orderBy: { name: 'asc' },
      take: 60,
      select: { name: true },
    });
    const conversation = conversationText(
      data
        .filter(({ senderRole }) => senderRole !== 'support')
        .map(({ senderRole, body }) => ({ mine: senderRole === 'chef', body })),
    );
    const draft = await this.reader.reply({
      facts: factLines(facts),
      dishes: dishes.map((dish) => dish.name),
      conversation,
    });
    const body = draft && checkReply(draft, conversation);
    if (!body) return { status: 'unavailable', text: null, reminders };
    const today = parisToday().getTime();
    const greeted = data.some(
      ({ senderRole, createdAt }) =>
        senderRole === 'chef' && parisToday(createdAt).getTime() === today,
    );
    const text = greeted ? body : `Bonjour ${facts.clientFirstName},\n\n${body}`;
    return { status: 'ready', text, reminders };
  }

  private async bookingFacts(
    bookingId: string | null,
    chefProfileId: string,
  ): Promise<ReplyFacts['booking']> {
    if (!bookingId) return null;
    const booking = await this.prisma.booking.findFirst({
      where: {
        id: bookingId,
        chefProfileId,
        status: { in: [BookingStatus.pending, BookingStatus.confirmed] },
        startsAt: { gt: new Date() },
      },
      select: {
        startsAt: true,
        concludedAt: true,
        createdAt: true,
        menuFrozenAt: true,
        shoppingByClient: true,
        serviceOffer: { select: { shoppingIncluded: true } },
        bookingMeals: { select: { meal: { select: { name: true } } } },
      },
    });
    return (
      booking && {
        startsAt: booking.startsAt,
        dishes: booking.bookingMeals.map(({ meal }) => meal.name),
        ...menuFreeze(booking),
        chefShops: chefShops(booking.serviceOffer, booking),
        listDeadline: shoppingDeadline(booking),
      }
    );
  }

  /** « Offre préparée avec vos plats »: dishes to tick, and what nothing answers. */
  async offer(clerkUserId: string, quoteId: string) {
    const chef = await this.users.chefIdentity(clerkUserId);
    const quote = await this.quotes.loadAssignedTo(chef, quoteId);
    this.quotes.assertAwaitingChef(quote);

    const text = [quote.title, quote.occasion, quote.cuisine, quote.brief]
      .filter(Boolean)
      .join('.\n');
    const brief = readableBrief(text);
    const [read, all, { household }, past] = await Promise.all([
      brief ? this.reader.wishes(brief) : null,
      publishedDishesOf(this.prisma, chef.chefProfileId),
      householdOf(this.prisma, quote.clientId),
      this.pastOffers(chef.chefProfileId, quote.id),
    ]);
    const asked = readPreferences(quote.diet);
    const draft = offerDishes(all, {
      count: quote.mealsCount,
      household: {
        ...household,
        // What Artemis remembers of a client is for their sessions, not for a quote.
        tastes: [],
        diets: [...new Set([...household.diets, ...asked.diets])],
        avoid: [...household.avoid, ...asked.avoid],
      },
      allergies: quote.allergies,
      text,
      wishes: read,
    });
    return {
      ...draft,
      /** Artemis read the request; false: the dishes only follow its size and diets. */
      read: read !== null,
      /** The client has not answered the allergy question yet. */
      allergiesUnknown: !household.allergies?.allergiesDeclaredAt,
      reference: closestOffer(past, quote),
    };
  }

  /** The batch cooker's own offers of the year, withdrawn ones apart. */
  private async pastOffers(chefProfileId: string, quoteId: string) {
    const offers = await this.prisma.quoteOffer.findMany({
      where: {
        chefProfileId,
        quoteId: { not: quoteId },
        status: { not: QuoteOfferStatus.withdrawn },
        createdAt: { gt: new Date(Date.now() - REFERENCE_DAYS * DAY_MS) },
      },
      orderBy: { createdAt: 'desc' },
      take: 60,
      select: {
        clientPriceCents: true,
        vatRateBps: true,
        createdAt: true,
        status: true,
        quote: { select: { persons: true, mealsCount: true } },
      },
    });
    return offers.map((offer) => ({
      clientPriceCents: offer.clientPriceCents,
      vatRateBps: offer.vatRateBps,
      on: offer.createdAt,
      persons: offer.quote.persons,
      mealsCount: offer.quote.mealsCount,
      accepted: offer.status === QuoteOfferStatus.accepted,
    }));
  }
}

/** Everything the client wrote since the batch cooker's last message. */
function lastFromClient(messages: MessageView[]): string {
  const said: string[] = [];
  for (const message of [...messages].reverse()) {
    if (message.senderRole !== 'client') break;
    said.unshift(message.body);
  }
  return said.join('\n');
}

function factLines({ booking }: ReplyFacts): string[] {
  if (!booking) return ['Aucune prestation à venir avec ce client.'];
  return [
    `Prochaine prestation : ${whenSaid(booking.startsAt)}.`,
    ...(booking.dishes.length ? [`Menu prévu : ${booking.dishes.join(', ')}.`] : []),
    booking.menuFrozen
      ? 'Le menu est figé : il ne change plus.'
      : `Le menu peut encore changer jusqu’à ${whenSaid(booking.frozenSince)}.`,
    booking.chefShops
      ? 'C’est vous qui faites les courses.'
      : 'C’est le client qui fait les courses.',
  ];
}
