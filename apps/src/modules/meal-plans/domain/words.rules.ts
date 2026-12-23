/** French words compared loosely: case, accents, plurals and small words set aside. */

export const foldWord = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const SMALL = new Set(
  (
    'a au aux avec ce ces chose dans de des du d en et j je l la le les ma mes mon ' +
    'on ou par pas plat plats pour qu que quelque quelques repas s sans ses son sur ' +
    'trop tres un une y il ait bien fois truc envie voudrais veux aimerais type style ' +
    'genre bio frais fraiche fraiches'
  ).split(' '),
);

/** « tomates » and « tomate », « choux » and « chou » are the same word. */
export const stem = (word: string) =>
  word.length > 3 && /[sx]$/.test(word) ? word.slice(0, -1) : word;

/** The words that carry the meaning, as stems. */
export const tokens = (text: string): string[] =>
  foldWord(text)
    .split(' ')
    .filter((word) => word.length > 1 && !SMALL.has(word))
    .map(stem);

/** Every meaningful word of `needle` is in `haystack`. */
export function mentions(haystack: string, needle: string): boolean {
  const wanted = tokens(needle);
  if (!wanted.length) return false;
  const have = new Set(tokens(haystack));
  return wanted.every((word) => have.has(word));
}

/**
 * The same product, one written more precisely than the other: « riz » and « riz
 * basmati », never « lait » and « lait de coco » (another product).
 */
const OTHER_PRODUCT: [string, string][] = [
  ['lait', 'coco'],
  ['lait', 'soja'],
  ['lait', 'amande'],
  ['lait', 'avoine'],
  ['lait', 'riz'],
  ['creme', 'coco'],
  ['beurre', 'cacahuete'],
  ['pomme', 'terre'],
  ['noix', 'coco'],
  ['noix', 'muscade'],
  ['haricot', 'vert'],
  ['patate', 'douce'],
  ['vinaigre', 'riz'],
  ['farine', 'riz'],
  ['sauce', 'soja'],
  ['sauce', 'tomate'],
  ['concentre', 'tomate'],
  ['bouillon', 'poulet'],
  ['bouillon', 'boeuf'],
  ['bouillon', 'legume'],
  ['huile', 'olive'],
  ['huile', 'sesame'],
];

export function sameProduct(a: string, b: string): boolean {
  const [left, right] = [tokens(a), tokens(b)];
  if (!left.length || !right.length) return false;
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  if (!short.every((word) => long.includes(word))) return false;
  const extra = long.filter((word) => !short.includes(word));
  // « tomate » is not « sauce tomate »: the long one must start with the product.
  if (extra.length && long[0] !== short[0]) return false;
  return !OTHER_PRODUCT.some(([base, other]) => {
    const inShort = short.includes(base) && short.includes(other);
    const inLong = long.includes(base) && long.includes(other);
    return inShort !== inLong && short.includes(base);
  });
}
