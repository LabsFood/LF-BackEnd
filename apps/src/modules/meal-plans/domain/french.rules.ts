/** Small French sentences, put together the way a person writes them. */

const VOWEL = /^[aeiouyàâäéèêëîïôöùûüh]/i;

/** « d’Amina », « de Karim ». */
export const de = (name: string) => (VOWEL.test(name) ? `d’${name}` : `de ${name}`);

/** The name the client knows: the first word of the display name. */
export const firstName = (displayName: string) => displayName.trim().split(/\s+/)[0];

/** « a, b et c ». */
export const andList = (items: string[]) =>
  items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} et ${items.at(-1)}`;

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n > 1 ? many : one}`;

export const bold = (text: string) => `**${text}**`;

export const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

export const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Whole euros, « 45 € ». */
export const euros = (cents: number) =>
  `${(cents / 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} €`;
