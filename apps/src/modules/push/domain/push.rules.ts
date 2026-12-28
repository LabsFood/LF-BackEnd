import { DAY_MS, parisMinute, parisToday } from '../../../common/paris-time';

/**
 * What a person turns on or off, one switch each in the settings. `todo` is the team's
 * alone, `groceries` and `money` are for clients and batch cookers.
 */
export const PUSH_TOPICS = [
  'messages',
  'requests',
  'bookings',
  'groceries',
  'money',
  'todo',
] as const;
export type PushTopic = (typeof PUSH_TOPICS)[number];

/** What a phone shows. Never the text of a message, an allergy or an address. */
export interface PushNotice {
  title: string;
  body: string;
  /** Path of the site to open, never a full address. */
  url: string;
  /** A newer notice with the same tag replaces the former one on the phone. */
  tag: string;
}

/**
 * The push services of the browsers. The address comes from the caller and this server
 * posts to it: anything else would let them aim our requests at an internal host.
 */
const PUSH_HOSTS =
  /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;

export function isPushEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    PUSH_HOSTS.test(url.hostname)
  );
}

/** The reminder leaves between 6 PM and 10 PM, Paris time. */
const EVE_FROM_MINUTE = 18 * 60;
const EVE_TO_MINUTE = 22 * 60;

/** The day whose sessions are reminded now, or `null` outside the evening. */
export function eveWindow(now: Date): { from: Date; to: Date } | null {
  const today = parisToday(now);
  if (now < parisMinute(today, EVE_FROM_MINUTE)) return null;
  if (now >= parisMinute(today, EVE_TO_MINUTE)) return null;
  return {
    from: parisMinute(new Date(today.getTime() + DAY_MS), 0),
    to: parisMinute(new Date(today.getTime() + 2 * DAY_MS), 0),
  };
}

const DAY = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
const TIME = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  hour: '2-digit',
  minute: '2-digit',
});

export function messageNotice(input: {
  conversationId: string;
  senderName: string;
  role: 'client' | 'chef';
}): PushNotice {
  const page =
    input.role === 'chef' ? '/espace-chef/messagerie' : '/espace-client/messages';
  return {
    title: 'Nouveau message',
    body: `${input.senderName} vous a écrit.`,
    url: `${page}?c=${input.conversationId}`,
    tag: `message-${input.conversationId}`,
  };
}

export function bookingNotice(
  kind: 'confirmed' | 'eve',
  role: 'client' | 'chef',
  booking: { id: string; startsAt: Date; otherName: string },
): PushNotice {
  // « Session » pour le client, « prestation » pour le batch cooker : les mots de leur espace.
  const word = role === 'client' ? 'session' : 'prestation';
  const who = booking.otherName ? ` avec ${booking.otherName}` : '';
  const hour = TIME.format(booking.startsAt);
  return {
    title:
      kind === 'confirmed'
        ? `${word[0].toUpperCase()}${word.slice(1)} confirmée`
        : `Votre ${word} est demain`,
    body:
      kind === 'confirmed'
        ? `Le ${DAY.format(booking.startsAt)} à ${hour}${who}.`
        : `Rendez-vous à ${hour}${who}.`,
    url:
      role === 'client'
        ? `/espace-client/commandes/${booking.id}`
        : `/espace-chef/prestations?prestation=${booking.id}`,
    tag: `booking-${booking.id}`,
  };
}
