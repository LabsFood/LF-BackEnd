import type { ConfigService } from '@nestjs/config';

import { browseTracker, globalTracker, routeTracker } from './caller-tracker';

const IP = '203.0.113.7';
const token = (sub: string) => {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'HS256' })}.${part({ sub })}.signature`;
};
const request = (authorization?: string) => ({ ip: IP, headers: { authorization } });
/** `test` reads a token without checking it; `production` verifies its signature. */
const config = (environment: string) =>
  ({
    get: (key: string) =>
      ({ environment, 'clerk.secretKey': 'sk_test_placeholder' })[key],
  }) as unknown as ConfigService;

describe('globalTracker', () => {
  it('counts two accounts behind one address apart', async () => {
    const [a, b] = await Promise.all(
      ['user_a', 'user_b'].map((sub) =>
        globalTracker(request(`Bearer ${token(sub)}`), config('test')),
      ),
    );
    expect([a, b]).toEqual(['user:user_a', 'user:user_b']);
  });

  it('counts a signed-out visitor by address', async () => {
    await expect(globalTracker(request(), config('test'))).resolves.toBe(IP);
  });

  it('counts a forged token by address: it buys no fresh allowance', async () => {
    await expect(
      globalTracker(request(`Bearer ${token('user_forged')}`), config('production')),
    ).resolves.toBe(IP);
  });
});

describe('browseTracker', () => {
  it('counts a visitor by account once the global limit has checked their token', async () => {
    const signedIn = request(`Bearer ${token('user_a')}`);
    await globalTracker(signedIn, config('test'));
    await expect(browseTracker(signedIn)).resolves.toBe('user:user_a');

    const forged = request(`Bearer ${token('user_forged')}`);
    await globalTracker(forged, config('production'));
    await expect(browseTracker(forged)).resolves.toBe(IP);
    await expect(browseTracker(request())).resolves.toBe(IP);
  });
});

describe('routeTracker', () => {
  it('counts by account only behind the auth guard', () => {
    expect(routeTracker(request(`Bearer ${token('user_a')}`))).toBe(IP);
    expect(routeTracker({ ...request(), clerkUser: { userId: 'user_a' } })).toBe(
      'user:user_a',
    );
  });
});
