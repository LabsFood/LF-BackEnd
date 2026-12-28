const checkIns: string[] = [];
jest.mock('@sentry/nestjs', () => ({
  // As Sentry does: « error » when the method throws, « ok » otherwise.
  SentryCron:
    () =>
    (_target: object, _key: string, descriptor: { value: () => Promise<unknown> }) => {
      const work = descriptor.value;
      descriptor.value = async function (this: unknown) {
        try {
          const result = await work.call(this);
          checkIns.push('ok');
          return result;
        } catch (error) {
          checkIns.push('error');
          throw error;
        }
      };
      return descriptor;
    },
}));

import { jobFailed, MonitoredCron } from './monitored-cron';

class Jobs {
  @MonitoredCron('fine', {} as never)
  async fine() {
    return 3;
  }

  @MonitoredCron('partly', {} as never)
  async partly() {
    await Promise.resolve();
    jobFailed(new Error('one row'));
    return 2;
  }

  @MonitoredCron('thrown', {} as never)
  async thrown() {
    throw new Error('all of it');
  }
}

describe('MonitoredCron', () => {
  beforeEach(() => (checkIns.length = 0));

  it('reports a run that went well', async () => {
    expect(await new Jobs().fine()).toBe(3);
    expect(checkIns).toEqual(['ok']);
  });

  it('reports a caught failure, and still gives the answer of the run', async () => {
    expect(await new Jobs().partly()).toBe(2);
    expect(checkIns).toEqual(['error']);
  });

  it('lets an uncaught error through', async () => {
    await expect(new Jobs().thrown()).rejects.toThrow('all of it');
    expect(checkIns).toEqual(['error']);
  });

  it('does nothing outside a job', () => {
    expect(() => jobFailed(new Error('manual run'))).not.toThrow();
  });
});
