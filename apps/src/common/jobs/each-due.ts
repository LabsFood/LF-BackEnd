/** Rows read at a time. */
export const DUE_PAGE = 200;

/**
 * Runs a job on **every** row due, page after page in the order of the ids. A plain
 * `take: 200` reads the same first rows at each run: once enough of them wait for
 * something, the ones behind are never reached.
 *
 * `read` filters on `id: { gt: after }` and orders by id. One row failing is told to
 * `onError` and never stops the next. Returns how many rows `work` answered `true` for.
 */
export async function eachDue<T extends { id: string }>(
  read: (page: { after?: { gt: string }; take: number }) => Promise<T[]>,
  work: (row: T) => Promise<boolean>,
  onError: (error: unknown, row: T) => void,
  take = DUE_PAGE,
): Promise<number> {
  let done = 0;
  let after: { gt: string } | undefined;
  for (;;) {
    const rows = await read({ after, take });
    for (const row of rows) {
      try {
        if (await work(row)) done += 1;
      } catch (error) {
        onError(error, row);
      }
    }
    if (rows.length < take) return done;
    after = { gt: rows[rows.length - 1].id };
  }
}
