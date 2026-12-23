import { displayQuantity } from '../../dishes/domain/units.rules';
import { DIET_WORDS } from '../domain/diets.rules';
import { andList, bold, de, lower, plural, upper } from '../domain/french.rules';
import { fridgeMenu, fridgeUse, quantityOf, takenBy } from '../domain/fridge.rules';
import { dishHas } from '../domain/dish.rules';
import { type DishWish, fillMenu, fitsWish, MAX_PLAN_ITEMS } from '../domain/menu.rules';
import type { PantryLine } from '../domain/pantry.rules';
import { type FridgeItem, hasWish, type MenuRequest } from '../domain/request.rules';
import { tokens } from '../domain/words.rules';
import type { PlanMeal } from '../meal-plans.queries';
import type { Context, MenuDraft } from './assistant.types';

/**
 * A whole menu at once, from a list of wishes or from the fridge: what Artemis shows
 * before anything replaces the menu. Pure: the same words give the same menu.
 */
export interface WholeMenu {
  paragraphs: string[];
  menu: MenuDraft | null;
}

/** The first dish whose name says it, else the first of all: they come best first. */
export function closest(free: PlanMeal[], words: string[]): PlanMeal | null {
  const wanted = words.flatMap(tokens);
  const named = wanted.length
    ? free.find((dish) => {
        const name = tokens(dish.name);
        return wanted.every((word) => name.includes(word));
      })
    : undefined;
  return named ?? free[0] ?? null;
}

/** The wish in words: « végétarien, avec lentille, sans porc ». */
export function wishWords(want: DishWish): string {
  return [
    ...(want.diets ?? []).map((diet) => DIET_WORDS[diet]),
    ...(want.include?.length ? [`avec ${andList(want.include.map(lower))}`] : []),
    ...(want.exclude?.length ? [`sans ${andList(want.exclude.map(lower))}`] : []),
    ...(want.mild ? ['peu épicé'] : []),
    ...(want.forKids ? ['pour les enfants'] : []),
    ...(want.maxMinutes && want.maxMinutes > 0
      ? [`en ${want.maxMinutes} min au plus`]
      : []),
  ].join(', ');
}

/** A pasted or dictated list: one dish a wish, the rest filled as usual. */
export function wishesMenu(request: MenuRequest, context: Context): WholeMenu {
  const { plan, chef } = context;
  const { want: whole, text: wholeText } = request.whole;
  const count = Math.min(
    MAX_PLAN_ITEMS,
    plan.serviceOffer.mealsIncluded ?? Math.max(plan.items.length, request.wishes.length),
  );
  const pool = context.pool.filter((dish) => fitsWish(dish, whole));
  const chosen: { dish: PlanMeal; why: string }[] = [];
  const missed: string[] = [];
  const over: string[] = [];
  for (const wish of request.wishes) {
    const text = lower(wish.text);
    const precise = hasWish(wish.want);
    const answers = (dish: PlanMeal) =>
      precise
        ? fitsWish(dish, wish.want)
        : tokens(wish.text).some((word) => dishHas(dish, word));
    // One dish can answer two wishes: « des lentilles », « un plat pour les enfants ».
    const already = chosen.find((c) => answers(c.dish));
    if (already) {
      already.why = `${already.why} · ${text}`;
      continue;
    }
    const next = closest(pool.filter(answers), wish.want.include ?? []);
    if (!next) missed.push(text);
    else if (chosen.length >= count) over.push(text);
    else chosen.push({ dish: next, why: text });
  }
  const filled = fillMenu(pool, count, {
    kept: chosen.map((c) => c.dish),
    favorites: context.household.favorites,
    recent: context.recent,
  });
  for (const { dish, reason } of filled) {
    chosen.push({ dish: dish as PlanMeal, why: reason ?? `proposé par ${chef}` });
  }
  if (!chosen.length) {
    return {
      paragraphs: [
        `Je ne trouve pas de plat ${de(chef)} qui réponde à ces envies et convienne à votre foyer.`,
      ],
      menu: null,
    };
  }
  const n = request.wishes.length + (hasWish(whole) ? 1 : 0);
  const paragraphs = [
    n > 1
      ? `J’ai lu vos ${n} envies d’un coup. Voici ce que je propose avec les plats ${de(chef)} :`
      : `Voici ce que je propose avec les plats ${de(chef)} :`,
  ];
  if (hasWish(whole)) {
    const out = context.pool.filter((dish) => !fitsWish(dish, whole)).slice(0, 3);
    paragraphs.push(
      `« ${upper(wholeText ?? wishWords(whole))} » est appliqué à tout le menu.` +
        (out.length ? ` J’ai écarté ${andList(out.map((dish) => dish.name))}.` : ''),
    );
  }
  if (missed.length) {
    paragraphs.push(`Pas de plat ${de(chef)} pour : ${missed.join(', ')}.`);
  }
  if (over.length) {
    paragraphs.push(
      `L’offre compte ${plural(count, 'plat')} : j’ai laissé de côté ${andList(over)}.`,
    );
  }
  return {
    paragraphs,
    menu: {
      kind: 'wishes',
      dishes: chosen.map(({ dish, why }) => ({ mealId: dish.id, name: dish.name, why })),
      allUsed: false,
    },
  };
}

const MAX_TO_BUY = 6;

/**
 * « Cuisiner mon frigo »: the menu that leaves nothing half used. `toBuy` gives the
 * groceries of a menu once what is at home is taken off.
 */
export function fridgeDraft(
  items: FridgeItem[],
  context: Context,
  toBuy: (menu: PlanMeal[]) => PantryLine[],
): WholeMenu {
  const { plan, chef } = context;
  const count = plan.serviceOffer.mealsIncluded ?? Math.max(plan.items.length, 4);
  const menu = fridgeMenu(context.pool, items, count, plan.persons) as PlanMeal[];
  if (!menu.length) {
    return {
      paragraphs: [`${chef} n’a pas de plat qui convienne à votre foyer.`],
      menu: null,
    };
  }
  const use = fridgeUse(menu, items, plan.persons);
  const left = use.filter((u) => u.state === 'none' || u.state === 'part');
  const unsure = use.some((u) => u.state === 'unknown');
  const paragraphs = [
    left.length
      ? `Voici le menu avec les plats ${de(chef)} qui utilise le plus de ce que vous avez :`
      : `Voici un menu avec les plats ${de(chef)} qui utilise tout ce que vous avez :`,
  ];
  // Some of it is at home: say how much more, or « poulet » reads as a mistake.
  const names = [
    ...new Set(
      toBuy(menu).map((line) =>
        line.haveQty
          ? `${lower(line.name)} (encore ${displayQuantity(line.toBuyQty, line.unit)})`
          : lower(line.name),
      ),
    ),
  ];
  if (names.length) {
    const more = names.length - MAX_TO_BUY;
    const shown =
      more > 0
        ? `${names.slice(0, MAX_TO_BUY).join(', ')} et ${plural(more, 'autre produit', 'autres produits')}`
        : andList(names);
    paragraphs.push(
      `${bold('À acheter en plus :')} ${shown}. ${names.length > 1 ? 'Ils vont' : 'Il va'} sur la liste de courses.`,
    );
  }
  if (left.length) {
    paragraphs.push(
      `Il resterait ${bold(andList(left.map((u) => quantityOf(u.item.name, u.left ?? u.item.qty, u.item.unit))))} : aucun autre menu ${de(chef)} ne fait mieux.`,
    );
  }
  if (unsure) {
    paragraphs.push(
      `Les quantités sont celles que vous avez écrites : ${chef} vérifie sur place.`,
    );
  }
  return {
    paragraphs,
    menu: {
      kind: 'fridge',
      dishes: menu.map((dish) => ({
        mealId: dish.id,
        name: dish.name,
        why:
          takenBy(dish, items, plan.persons).join(' · ') || 'pour compléter la semaine',
      })),
      allUsed: !left.length && !unsure,
    },
  };
}
