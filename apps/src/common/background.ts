import { Logger } from '@nestjs/common';

const logger = new Logger('Background');
const underWay = new Set<Promise<unknown>>();

/** Longest wait at shutdown: under Railway's draining time (`docs/deploy/railway.md`). */
const DRAIN_MS = 20_000;

/**
 * Work the caller does not wait for (an email after the answer, a scheduled job): kept
 * track of, so the API finishes it before stopping.
 */
export function trackWork<T>(work: Promise<T>): Promise<T> {
  const settled = work.then(
    () => undefined,
    () => undefined,
  );
  underWay.add(settled);
  void settled.then(() => underWay.delete(settled));
  return work;
}

/** Waits for the tracked work, and for what it starts in turn. */
export async function drainBackground(maxMs = DRAIN_MS): Promise<void> {
  const deadline = Date.now() + maxMs;
  while (underWay.size > 0) {
    const left = deadline - Date.now();
    if (left <= 0) {
      logger.warn({ event: 'shutdown.work_unfinished', count: underWay.size });
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(underWay),
      new Promise((resolve) => (timer = setTimeout(resolve, left))),
    ]);
    clearTimeout(timer);
  }
}
