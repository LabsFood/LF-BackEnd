import { detectContact } from '../../messaging/domain/contact-detector';
import { foldWord, mentions } from '../../meal-plans/domain/words.rules';
import { touchesHealth } from '../../meal-plans/memory/taste.rules';

/**
 * « Réponse préparée »: a draft the batch cooker reads, changes and sends. What touches
 * an allergy or somebody's health never goes to a model: the answer is written here, and
 * it promises nothing. The reminders come from the platform's own dates.
 */

export const MAX_REPLY = 900;

export interface ReplyFacts {
  clientFirstName: string;
  /** The prestation the thread is about, when one is ahead. */
  booking: {
    startsAt: Date;
    dishes: string[];
    menuFrozen: boolean;
    frozenSince: Date;
    chefShops: boolean;
    listDeadline: Date;
  } | null;
}

const WHEN = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: 'numeric',
  minute: '2-digit',
});
/** « jeudi 24 décembre à 9 h » */
export const whenSaid = (at: Date) => {
  const part = Object.fromEntries(WHEN.formatToParts(at).map((p) => [p.type, p.value]));
  const minutes = part.minute === '00' ? '' : ` ${part.minute}`;
  return `${part.weekday} ${part.day} ${part.month} à ${Number(part.hour)} h${minutes}`;
};

export const healthReply = ({ clientFirstName }: ReplyFacts) =>
  `Bonjour ${clientFirstName}, merci de me le dire, c’est important. Pouvez-vous ` +
  'l’ajouter dans votre profil, à la rubrique « Allergies » ? Je le verrai sur votre ' +
  'session et l’application vérifiera chaque plat. Je relis aussi mes recettes de mon ' +
  'côté et je reviens vers vous.';

const MENU =
  /\b(menus?|plats?|remplac\w*|chang\w*|ajout\w*|enlev\w*|retir\w*|recettes?|plutot|a la place)\b/;
const SHOPPING =
  /\b(courses?|listes?|ingredients?|tickets?|magasins?|acheter|achat\w*)\b/;

/** What the batch cooker must have in mind when answering this message. */
export function remindersFor(text: string, facts: ReplyFacts): string[] {
  const said = foldWord(text);
  const reminders: string[] = [];
  if (touchesHealth(text)) {
    reminders.push(
      'Ce message parle d’une allergie ou de santé. Ne promettez rien sans avoir relu ' +
        'vos recettes : seul le profil du client fait foi.',
    );
  }
  const { booking } = facts;
  if (!booking) return reminders;
  if (MENU.test(said) || booking.dishes.some((name) => mentions(text, name))) {
    reminders.push(
      booking.menuFrozen
        ? `Le menu est figé depuis ${whenSaid(booking.frozenSince)} : seul un plat en ` +
            'conflit avec une allergie peut encore changer.'
        : `Le menu peut encore changer jusqu’à ${whenSaid(booking.frozenSince)}, ` +
            'ensuite il est figé.',
    );
  }
  if (SHOPPING.test(said)) {
    reminders.push(
      booking.chefShops
        ? `La liste de courses se règle jusqu’à ${whenSaid(booking.listDeadline)}.`
        : 'Sur cette prestation, c’est le client qui fait les courses.',
    );
  }
  return reminders;
}

/** What of the thread a model may read: a message on health stays out of it. */
export const conversationText = (messages: { mine: boolean; body: string }[]) =>
  messages
    .filter(({ body }) => body.trim())
    .map(({ mine, body }) =>
      touchesHealth(body)
        ? `${mine ? 'Vous' : 'Client'} : (message non transmis)`
        : `${mine ? 'Vous' : 'Client'} : ${body.replace(/\s+/g, ' ').trim().slice(0, 600)}`,
    )
    .join('\n');

const amounts = (text: string) =>
  [...text.matchAll(/(\d[\d\s.,]*)\s*(?:€|euros?\b)/gi)].map(([, n]) =>
    n.replace(/[\s.]/g, '').replace(/,(00)?$/, ''),
  );
/** Nobody but the batch cooker, recipe in hand, can say these. */
const PROMISE =
  /\b(garanti\w*|aucun risque|sans risque|sans danger|100 (pour cent|securise)|sans aucune trace|rembours\w*|offert\w*|gratuit\w*|remise)\b/;

/**
 * The model's draft, or null when it says what it must not: a phone number or an
 * e-mail, an amount nobody wrote, a promise.
 */
export function checkReply(draft: string, conversation: string): string | null {
  const text = draft
    .replace(/\*\*/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (text.length < 2 || text.length > MAX_REPLY) return null;
  if (detectContact(text) || PROMISE.test(foldWord(text))) return null;
  const known = new Set(amounts(conversation));
  return amounts(text).every((amount) => known.has(amount)) ? text : null;
}
