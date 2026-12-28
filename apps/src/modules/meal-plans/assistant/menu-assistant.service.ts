import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';
import { AllergiesService } from '../../allergies/allergies.service';
import { checkable, HEALTH_CONSENT } from '../../allergies/domain/allergies.rules';
import { ALLERGENS } from '../../dishes/domain/dishes.rules';
import {
  andList,
  bold,
  de,
  euros,
  firstName,
  lower,
  plural,
  upper,
} from '../domain/french.rules';
import {
  fromPantry,
  newLeftovers,
  quantityOf,
  rescue,
  takenBy,
  toPantry,
} from '../domain/fridge.rules';
import { dishHas, dishText, minutesOf } from '../domain/dish.rules';
import {
  candidates,
  dayOf,
  type DishWish,
  fillMenu,
  fitsWish,
  MAX_PLAN_ITEMS,
  positionOf,
} from '../domain/menu.rules';
import { readPantry, withPantry } from '../domain/pantry.rules';
import {
  type AllergenFinding,
  asksToRemoveAllergy,
  emptyRequest,
  findAllergens,
  type FridgeItem,
  hasWish,
  isEmptyRequest,
  type MenuChange,
  type MenuRequest,
  quickRequest,
  readFridge,
  withModelAllergies,
} from '../domain/request.rules';
import { tokens } from '../domain/words.rules';
import {
  cookedLately,
  householdOf,
  type PlanMeal,
  type PlanRow,
  publishedDishesOf,
  usualAtHome,
} from '../meal-plans.queries';
import { MealPlansService } from '../meal-plans.service';
import { planDishView } from '../meal-plans.views';
import { AssistantReader } from './assistant-reader.service';
import {
  type AssistantReply,
  blankReply,
  type Context,
  mergeWishes,
  type ShownChange,
} from './assistant.types';
import { closest, fridgeDraft, wishesMenu, wishWords } from './whole-menu';

const LABEL = new Map(ALLERGENS.map((a) => [a.code, a.label]));
/** The regulated label is a sentence for these; people say one word. */
const SHORT: Record<string, string> = {
  gluten: 'gluten',
  sulphites: 'sulfites',
  sesame: 'sésame',
};
const allergenLabel = (code: string) => SHORT[code] ?? lower(LABEL.get(code) ?? code);

/**
 * The menu assistant. Artemis reads the message and nothing more; every dish is picked
 * by the rules, so no answer can propose a dish with a declared allergen, and an
 * allergy named in the message always comes back to be confirmed. Neither the message
 * nor the reply is stored or logged.
 */
@Injectable()
export class MenuAssistantService {
  private readonly logger = new Logger(MenuAssistantService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: MealPlansService,
    private readonly reader: AssistantReader,
    private readonly allergies: AllergiesService,
  ) {}

  async ask(clerkUserId: string, message: string) {
    const clientId = await this.plans.clientId(clerkUserId);
    const plan = await this.plans.required(clientId);
    const reply = blankReply();

    if (asksToRemoveAllergy(message)) {
      reply.paragraphs.push(
        'Je peux ajouter une allergie, jamais en retirer : pour en retirer une, passez par votre profil.',
      );
      return this.answer(reply, clientId);
    }

    const context = await this.context(plan, clientId);
    let found = findAllergens(message);
    let request = quickRequest(message);
    let silent: 'limit' | 'down' | null = null;
    if (!request && !onlyAnAllergy(message, found)) {
      const read = await this.reader.message(message, plan);
      if (read && read !== 'limit') {
        request = isEmptyRequest(read.request) ? null : read.request;
        found = withModelAllergies(found, read.allergies);
      } else silent = read ?? 'down';
    }

    if (this.asksToConfirm(context, found, !!request || !!silent, reply)) {
      // The rest of the message waits for the answer: no menu is made around a doubt.
      return this.answer(reply, clientId);
    }
    if (found.codes.length || found.custom.length) {
      const labels = [...found.codes.map(allergenLabel), ...found.custom];
      reply.paragraphs.push(
        `C’est déjà dans les allergies de votre foyer (${andList(labels)}) : aucun plat qui en contient n’est proposé.`,
      );
    }
    if (silent) {
      reply.paragraphs.push(
        silent === 'limit'
          ? 'Artemis ne peut plus répondre aujourd’hui. Vous pouvez changer un plat avec « Remplacer », ou réessayer demain.'
          : 'Artemis ne répond pas pour le moment. Vous pouvez changer un plat avec « Remplacer », ou réessayer dans un instant.',
      );
      return this.answer(reply, clientId);
    }
    if (!context.household.allergies?.allergiesDeclaredAt) {
      reply.paragraphs.push(
        'Avant de choisir vos plats, dites-nous si quelqu’un a une allergie dans votre foyer : c’est dans « Préférences ».',
      );
      return this.answer(reply, clientId);
    }
    if (found.tasteOnly.length) {
      reply.maybeAllergy = {
        codes: found.tasteOnly,
        labels: found.tasteOnly.map(allergenLabel),
      };
      request ??= emptyRequest();
      request.whole.text ??= `Sans ${andList(found.tasteOnly.map(allergenLabel))}`;
      request.whole.want.allergens = found.tasteOnly;
    }
    if (request) await this.apply(request, context, reply);
    if (!reply.paragraphs.length) {
      reply.paragraphs.push(
        'Je n’ai pas compris. Vous pouvez me dire un jour et une envie (« mercredi végétarien »), coller une liste d’envies, ou écrire ce qu’il y a dans votre frigo.',
      );
    }
    return this.answer(reply, clientId);
  }

  /** What is on the photo, for the client to correct. The photo is never kept. */
  async readPhoto(clerkUserId: string, photo: { mimeType: string; base64: string }) {
    const clientId = await this.plans.clientId(clerkUserId);
    await this.plans.required(clientId);
    const reply = blankReply();
    const items = await this.reader.photo(photo);
    if (items === 'limit') {
      reply.paragraphs.push(
        'Artemis ne peut plus lire de photo aujourd’hui. Vous pouvez écrire ce qu’il y a dans votre frigo.',
      );
      return this.answer(reply, clientId);
    }
    if (items?.length) reply.fridge = items;
    reply.paragraphs.push(
      items === null
        ? 'Artemis ne répond pas pour le moment. Vous pouvez écrire ce qu’il y a dans votre frigo.'
        : items.length
          ? 'Voici ce que je vois. Corrigez la liste, puis je cherche un menu qui utilise tout.'
          : 'Je ne reconnais aucun aliment sur cette photo. Essayez de plus près, ou écrivez ce que vous avez.',
    );
    return this.answer(reply, clientId);
  }

  /** « Cuisiner mon frigo » with a list the client has checked: no model involved. */
  async cookFridge(clerkUserId: string, items: FridgeItem[]) {
    const clientId = await this.plans.clientId(clerkUserId);
    const plan = await this.plans.required(clientId);
    const reply = blankReply();
    await this.cook(readFridge(items), await this.context(plan, clientId), reply);
    return this.answer(reply, clientId);
  }

  /**
   * The client confirmed: the allergy joins the profile, and every dish of the menu
   * that holds it leaves. A dish nothing can replace is taken out and named, never kept.
   */
  async confirmAllergy(
    clerkUserId: string,
    input: { codes: string[]; custom: string[]; consentVersion: string },
  ) {
    await this.allergies.add(clerkUserId, input);
    const clientId = await this.plans.clientId(clerkUserId);
    const reply = blankReply();
    const labels = [...input.codes.map(allergenLabel), ...input.custom];
    reply.paragraphs.push(
      `C’est noté dans les allergies de votre foyer : ${bold(andList(labels))}.`,
    );
    await this.repair(clientId, reply);
    return this.answer(reply, clientId);
  }

  /** The red card, when the message names an allergy the profile does not hold. */
  private asksToConfirm(
    context: Context,
    found: AllergenFinding,
    more: boolean,
    reply: AssistantReply,
  ): boolean {
    const known = context.household.allergies
      ? checkable(context.household.allergies)
      : { codes: [], text: [] };
    const codes = found.codes.filter((code) => !known.codes.includes(code));
    const custom = found.custom.filter(
      (word) => !known.text.some((t) => tokens(t).join() === tokens(word).join()),
    );
    if (!codes.length && !custom.length) return false;
    const dishes = context.plan.items
      .filter(
        ({ meal }) =>
          codes.some((code) => meal.allergens.includes(code)) ||
          custom.some((word) => dishHas(meal, word)),
      )
      .map(({ meal }) => meal.name);
    reply.allergy = {
      codes,
      custom,
      labels: [...codes.map(allergenLabel), ...custom],
      dishes,
      consent: HEALTH_CONSENT,
      more,
    };
    reply.paragraphs.push(
      `Je l’ajoute aux allergies de votre foyer. ${context.chef} la verra sur la réservation, et aucun plat qui en contient ne sera proposé.`,
    );
    if (dishes.length) {
      const one = dishes.length === 1;
      reply.paragraphs.push(
        `${plural(dishes.length, 'plat')} de votre menu en ${one ? 'contient' : 'contiennent'} : ${andList(dishes.map(bold))}. ${one ? 'Il sera remplacé' : 'Ils seront remplacés'}.`,
      );
    }
    return true;
  }

  /** Replaces what the household can no longer eat; what has no replacement goes out. */
  private async repair(clientId: string, reply: AssistantReply) {
    const plan = await this.plans.draft(clientId);
    if (!plan) return;
    const context = await this.context(plan, clientId);
    const safe = new Set(context.pool.map((dish) => dish.id));
    const out = plan.items.filter((item) => !safe.has(item.mealId));
    if (!out.length) return;
    const { swaps, stuck } = this.pair(out, context, {}, reply);
    if (swaps.length) {
      await this.plans.swap(clientId, swaps);
      reply.paragraphs.push(
        swaps.length > 1
          ? `${swaps.length} plats de votre menu ont été remplacés.`
          : 'Un plat de votre menu a été remplacé.',
      );
    }
    for (const item of stuck) await this.plans.removeFor(clientId, item.id);
    if (stuck.length) {
      reply.paragraphs.push(
        `J’ai retiré ${andList(stuck.map((item) => bold(item.meal.name)))} : ${context.chef} n’a pas d’autre plat qui vous convienne.`,
      );
    }
    reply.planChanged = true;
  }

  private async apply(request: MenuRequest, context: Context, reply: AssistantReply) {
    if (request.persons !== null && request.persons !== context.plan.persons) {
      await this.plans.updateFor(context.clientId, { persons: request.persons });
      await this.refresh(context, reply);
      reply.paragraphs.push(
        `Votre menu est maintenant pour ${plural(request.persons, 'personne')}.`,
      );
    }
    if (request.fridge.length) return this.cook(request.fridge, context, reply);
    if (request.wishes.length) {
      const { paragraphs, menu } = wishesMenu(request, context);
      reply.paragraphs.push(...paragraphs);
      reply.menu = menu;
      return;
    }
    if (request.groceriesBudgetCents !== null) {
      await this.budget(request.groceriesBudgetCents, context, reply);
    }
    if (hasWish(request.whole.want)) await this.whole(request, context, reply);
    for (const change of request.changes) {
      await this.change(change, request.whole.want, context, reply);
      // One question at a time.
      if (reply.proposal) break;
    }
  }

  private async cook(items: FridgeItem[], context: Context, reply: AssistantReply) {
    if (!items.length) return;
    const { clientId } = context;
    await this.plans.savePantry(clientId, toPantry(items), true);
    await this.refresh(context, reply);
    const pantry = readPantry(context.plan.pantry);
    const usual = await usualAtHome(this.prisma, clientId);
    const { paragraphs, menu } = fridgeDraft(items, context, (dishes) =>
      withPantry(this.plans.linesOf(context.plan, dishes), pantry, usual).filter(
        (line) => line.toBuyQty > 0 && !line.providedByChef && !line.optional,
      ),
    );
    reply.paragraphs.push(...paragraphs);
    reply.menu = menu;
  }

  private async budget(maxCents: number, context: Context, reply: AssistantReply) {
    const { plan, chef } = context;
    if (!plan.serviceOffer.shoppingIncluded) {
      reply.paragraphs.push(
        `Avec cette offre, c’est vous qui faites les courses : ${chef} n’a pas de ticket pour les estimer.`,
      );
      return;
    }
    const cents = Math.min(100_000, Math.max(500, maxCents));
    const view = await this.plans.updateFor(context.clientId, {
      groceriesBudgetCents: cents,
    });
    await this.refresh(context, reply);
    const range = view.groceriesEstimate;
    if (!range) {
      reply.paragraphs.push(
        `Je garde ${euros(cents)} pour les courses, mais ${chef} n’a pas encore assez de tickets pour les estimer.`,
      );
      return;
    }
    const between = `entre ${euros(range.lowCents)} et ${euros(range.highCents)}`;
    reply.paragraphs.push(
      view.groceriesBudget?.fits
        ? `Les courses de votre menu sont estimées ${between}, d’après les tickets réels ${de(chef)}.`
        : `Je ne trouve pas de menu à moins de ${euros(cents)} de courses avec les plats ${de(chef)}. Le vôtre est estimé ${between}.`,
    );
  }

  /** A wish for the whole menu: only the dishes that break it change. */
  private async whole(request: MenuRequest, context: Context, reply: AssistantReply) {
    const { want, text } = request.whole;
    const said = text ? `« ${upper(text)} »` : 'Votre demande';
    const wrong = context.plan.items.filter((item) => !fitsWish(item.meal, want));
    if (!wrong.length) {
      reply.paragraphs.push(`${said} : votre menu convient déjà, rien ne change.`);
      return;
    }
    const { swaps, stuck } = this.pair(wrong, context, want, reply);
    if (swaps.length) {
      await this.plans.swap(context.clientId, swaps);
      await this.refresh(context, reply);
      reply.paragraphs.push(
        `${said} est appliqué à tout le menu : ${plural(swaps.length, 'plat remplacé', 'plats remplacés')}.`,
      );
    }
    if (stuck.length) {
      reply.paragraphs.push(
        `${context.chef} n’a pas d’autre plat pour remplacer ${andList(stuck.map((item) => bold(item.meal.name)))}.`,
      );
    }
  }

  /** A replacement for each line, best first, shown in the bubble; `stuck`: none left. */
  private pair(
    lines: PlanRow['items'],
    context: Context,
    want: DishWish,
    reply: AssistantReply,
  ) {
    const free = this.free(context, want);
    const swaps: { itemId: string; mealId: string }[] = [];
    const stuck: PlanRow['items'] = [];
    for (const item of lines) {
      const next = free.shift();
      if (!next) {
        stuck.push(item);
        continue;
      }
      swaps.push({ itemId: item.id, mealId: next.id });
      reply.changes.push(shown(context, item.position, item.meal.name, next));
    }
    return { swaps, stuck };
  }

  private async change(
    change: MenuChange,
    whole: DishWish,
    context: Context,
    reply: AssistantReply,
  ) {
    const { plan, chef, clientId } = context;
    const { items } = plan;
    const included = plan.serviceOffer.mealsIncluded;
    const max = included ?? MAX_PLAN_ITEMS;
    const faster = change.want.maxMinutes === -1;
    const wish = mergeWishes(
      faster ? { ...change.want, maxMinutes: null } : change.want,
      whole,
    );

    let target = change.dish ? named(change.dish, plan) : null;
    if (!target && change.day) {
      const at = positionOf(change.day, items.length);
      target = (at === null ? null : items[at]) ?? null;
      if (!target) {
        const days = items.flatMap((_, i) => dayOf(i, items.length) ?? []);
        reply.paragraphs.push(
          `Il n’y a pas de plat prévu le ${change.day} : votre menu compte ${plural(items.length, 'plat')}${days.length ? ` (${andList(days)})` : ''}.`,
        );
        return;
      }
    }

    if (change.action === 'remove') {
      if (!target) {
        reply.paragraphs.push('Dites-moi quel plat retirer, par son nom ou son jour.');
        return;
      }
      await this.plans.removeFor(clientId, target.id);
      await this.refresh(context, reply);
      reply.paragraphs.push(`J’ai retiré ${bold(target.meal.name)}.`);
      if (included !== null) {
        reply.paragraphs.push(
          `L’offre ${de(chef)} compte ${plural(max, 'plat')} : il faudra en choisir un autre avant de réserver.`,
        );
      }
      return;
    }

    if (faster) {
      target ??=
        [...items].sort((a, b) => minutesOf(b.meal) - minutesOf(a.meal))[0] ?? null;
    }
    let free = this.free(context, wish);
    if (faster && target) {
      const now = minutesOf(target.meal);
      free = free
        .filter((dish) => minutesOf(dish) < now)
        .sort((a, b) => minutesOf(a) - minutesOf(b));
    }
    const wanted = wishWords(change.want);
    const next = closest(free, change.want.include ?? []);
    if (!next) {
      reply.paragraphs.push(
        faster
          ? `${chef} n’a pas de plat plus rapide qui vous convienne.`
          : `Je ne trouve pas d’autre plat${wanted ? ` ${wanted}` : ''} chez ${chef} qui convienne à votre foyer.`,
      );
      return;
    }

    if (change.action === 'add' && items.length < max) {
      await this.plans.addFor(clientId, next.id);
      await this.refresh(context, reply);
      reply.paragraphs.push(`J’ajoute ${bold(next.name)}.`);
      reply.changes.push(shown(context, items.length, null, next));
      return;
    }
    // Nobody said which one: the last dish that does not answer the wish makes room.
    target ??= [...items].reverse().find((item) => !fitsWish(item.meal, wish)) ?? null;
    if (!target && change.action === 'replace') {
      reply.paragraphs.push('Votre menu répond déjà à cette envie, rien ne change.');
      return;
    }
    target ??= items.at(-1) ?? null;
    if (!target) return;
    if (change.action === 'add') {
      reply.paragraphs.push(
        `L’offre ${de(chef)} compte ${plural(max, 'plat')}, sans plat en plus. Je peux remplacer ${bold(target.meal.name)} par ${bold(next.name)} (${minutesOf(next)} min). Je le fais ?`,
      );
      reply.proposal = {
        swaps: [{ itemId: target.id, mealId: next.id }],
        accept: 'Remplacer',
        decline: 'Non merci',
        declined: ['D’accord, le menu ne change pas.'],
      };
      return;
    }
    if (this.wouldLeave(target.id, next, context, reply)) return;

    await this.plans.swap(clientId, [{ itemId: target.id, mealId: next.id }]);
    reply.changes.push(shown(context, target.position, target.meal.name, next));
    await this.refresh(context, reply);
    const time = faster
      ? ` (${minutesOf(next)} min au lieu de ${minutesOf(target.meal)})`
      : '';
    reply.paragraphs.push(
      `C’est fait : ${bold(target.meal.name)} est remplacé par ${bold(next.name)}${time}.`,
    );
  }

  /**
   * A swap that leaves a product of the fridge half used is asked first, with another
   * dish that uses it when there is one.
   */
  private wouldLeave(
    itemId: string,
    next: PlanMeal,
    { plan, pool }: Context,
    reply: AssistantReply,
  ): boolean {
    const fridge = fromPantry(readPantry(plan.pantry));
    if (!fridge.length) return false;
    const before = plan.items.map((item) => item.meal);
    const after = plan.items.map((item) => (item.id === itemId ? next : item.meal));
    const left = newLeftovers(before, after, fridge, plan.persons);
    if (!left.length) return false;
    const words = left.map((use) =>
      quantityOf(use.item.name, use.left ?? use.item.qty, use.item.unit),
    );
    reply.paragraphs.push(`C’est possible, mais il resterait ${bold(andList(words))}.`);
    const swaps = [{ itemId, mealId: next.id }];
    // Never the dish they just asked to take out.
    const others = pool.filter((dish) => !before.some((meal) => meal.id === dish.id));
    const pair = rescue(after, next.id, others, fridge, plan.persons);
    if (pair) {
      const second = plan.items.find((item) => item.mealId === pair.out.id)!;
      swaps.push({ itemId: second.id, mealId: pair.in.id });
      const uses = takenBy(pair.in, fridge, plan.persons);
      reply.paragraphs.push(
        `Pour ne rien laisser, je peux aussi remplacer ${bold(second.meal.name)} par ${bold(pair.in.name)}, qui utilise ${andList(uses)}. Je le fais ?`,
      );
    }
    const names = andList(fridge.map((item) => lower(item.name)));
    reply.proposal = {
      swaps,
      accept: pair ? 'Changer les deux plats' : 'Remplacer quand même',
      decline: 'Garder le menu',
      declined: [
        `D’accord, le menu ne change pas. Sur votre liste de courses, ${names} ${fridge.length > 1 ? 'sont déjà cochés' : 'est déjà coché'} « déjà chez vous ».`,
      ],
    };
    return true;
  }

  private free({ plan, pool }: Context, want: DishWish) {
    const taken = new Set(plan.items.map((item) => item.mealId));
    return pool.filter((dish) => !taken.has(dish.id) && fitsWish(dish, want));
  }

  private async context(plan: PlanRow, clientId: string): Promise<Context> {
    const [{ household }, dishes, recent] = await Promise.all([
      householdOf(this.prisma, clientId),
      publishedDishesOf(this.prisma, plan.chefProfileId),
      cookedLately(this.prisma, clientId),
    ]);
    const pool = candidates(dishes, household);
    return {
      clientId,
      plan,
      household,
      recent,
      pool: fillMenu(pool, pool.length, { favorites: household.favorites, recent }).map(
        (picked) => picked.dish as PlanMeal,
      ),
      chef: firstName(plan.chefProfile.displayName),
    };
  }

  private async refresh(context: Context, reply: AssistantReply) {
    reply.planChanged = true;
    context.plan = await this.plans.required(context.clientId);
  }

  /** What happened is logged, never what was said nor who is allergic to what. */
  private async answer(reply: AssistantReply, clientId: string) {
    const plan = await this.plans.draft(clientId);
    this.logger.log({
      event: 'meal_plan.assistant_answered',
      planId: plan?.id ?? null,
      menu: reply.menu?.kind ?? null,
    });
    return { reply, plan: plan ? await this.plans.view(plan, clientId) : null };
  }
}

const shown = (
  { plan }: Context,
  position: number,
  before: string | null,
  dish: PlanMeal,
): ShownChange => ({
  day: dayOf(position, plan.items.length),
  before,
  dish: planDishView(dish),
});

/** The dish of the menu the client means: its name first, then what is in it. */
function named(words: string, plan: PlanRow) {
  const wanted = tokens(words);
  const score = (item: PlanRow['items'][number]) => {
    const name = tokens(item.meal.name);
    const all = tokens(dishText(item.meal));
    return wanted.reduce(
      (sum, word) => sum + (name.includes(word) ? 10 : all.includes(word) ? 1 : 0),
      0,
    );
  };
  const [best] = [...plan.items].sort((a, b) => score(b) - score(a));
  return best && score(best) > 0 ? best : null;
}

/** « Sans arachide »: nothing more to read in it. */
const onlyAnAllergy = (message: string, found: AllergenFinding) =>
  found.codes.length + found.custom.length > 0 &&
  !message.trim().includes('\n') &&
  tokens(message).length <= 4;
