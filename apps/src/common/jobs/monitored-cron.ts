import { AsyncLocalStorage } from 'node:async_hooks';

import { SentryCron } from '@sentry/nestjs';

import { trackWork } from '../background';

interface JobRun {
  error?: unknown;
}

const running = new AsyncLocalStorage<JobRun>();

/** Carries the answer of a run that ended with a failure, past Sentry's check-in. */
class FailedRun extends Error {
  constructor(
    readonly result: unknown,
    cause: unknown,
  ) {
    super('A step of the job failed.', { cause });
  }
}

/**
 * Tells the monitor that something failed in the job under way, to be called wherever a
 * job catches an error to go on with the next row or step. No effect outside a job.
 */
export function jobFailed(error: unknown): void {
  const run = running.getStore();
  if (run) run.error ??= error ?? new Error('unknown');
}

/**
 * `SentryCron` for the jobs that never throw: Sentry only marks a run as failed when the
 * method throws, so one that caught its error was reported as a success. The method keeps
 * its answer; the check-in is « error » as soon as `jobFailed` was called.
 */
export function MonitoredCron(
  slug: string,
  config: Parameters<typeof SentryCron>[1],
): MethodDecorator {
  return (target, key, descriptor: PropertyDescriptor) => {
    const work = descriptor.value as (...args: unknown[]) => unknown;
    descriptor.value = function (this: unknown, ...args: unknown[]) {
      const run: JobRun = {};
      return running.run(run, async () => {
        const result = await work.apply(this, args);
        if (run.error !== undefined) throw new FailedRun(result, run.error);
        return result;
      });
    };
    SentryCron(slug, config)(target, key, descriptor);
    const monitored = descriptor.value as (...args: unknown[]) => Promise<unknown>;
    descriptor.value = async function (this: unknown, ...args: unknown[]) {
      try {
        return await trackWork(monitored.apply(this, args));
      } catch (error) {
        if (error instanceof FailedRun) return error.result;
        throw error;
      }
    };
    // What Nest and Sentry read on the method (`@Cron` is applied after).
    for (const source of [work, monitored]) {
      for (const name of Reflect.getMetadataKeys(source) as unknown[]) {
        const value: unknown = Reflect.getMetadata(name, source);
        Reflect.defineMetadata(name, value, descriptor.value as object);
      }
    }
    return descriptor;
  };
}
