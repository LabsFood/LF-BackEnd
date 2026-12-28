/** Beyond this many words a search only gets slower, never more precise. */
const MAX_WORDS = 6;

/**
 * The words of a search, each of which must be found somewhere in the row: « dupont
 * marie » finds Marie Dupont, whose first and last names may sit in two columns.
 */
export function searchWords(search: string | undefined): string[] {
  return (search ?? '').trim().split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
}

/** What one word is compared to: contained, whatever the case. */
export const containsWord = (word: string) =>
  ({ contains: word, mode: 'insensitive' }) as const;
