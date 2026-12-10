import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { SubmissionLimit } from './submission-limit';

describe('SubmissionLimit — only accepted candidatures count', () => {
  const HOUR = 3_600_000;
  const config = {
    get: (key: string) => (key === 'registerThrottle.limit' ? 2 : HOUR),
  } as unknown as ConfigService;

  it('lets any number of refused submissions through: nothing was recorded', () => {
    const limit = new SubmissionLimit(config);
    for (let i = 0; i < 10; i++)
      expect(() => limit.assertAllowed('1.2.3.4')).not.toThrow();
  });

  it('answers 429 TOO_MANY_APPLICATIONS once the IP has its accepted candidatures', () => {
    const limit = new SubmissionLimit(config);
    limit.record('1.2.3.4', 0);
    limit.record('1.2.3.4', 1000);

    const error = (() => {
      try {
        limit.assertAllowed('1.2.3.4', 2000);
      } catch (e) {
        return e as HttpException;
      }
    })();
    expect(error?.getStatus()).toBe(429);
    expect(error?.getResponse()).toMatchObject({ code: 'TOO_MANY_APPLICATIONS' });
    expect(() => limit.assertAllowed('5.6.7.8', 2000)).not.toThrow();
  });

  it('forgets a candidature after the hour', () => {
    const limit = new SubmissionLimit(config);
    limit.record('1.2.3.4', 0);
    limit.record('1.2.3.4', 1000);
    expect(() => limit.assertAllowed('1.2.3.4', HOUR + 1000)).not.toThrow();
  });
});
