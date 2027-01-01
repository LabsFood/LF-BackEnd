import { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';

import { CacheService } from './cache.service';
import { InvalidateVitrineInterceptor } from './invalidate-vitrine.interceptor';

const context = (method: string, url: string) =>
  ({
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => ({ method, url }) }),
  }) as unknown as ExecutionContext;

function run(
  method: string,
  url: string,
  handler: CallHandler = { handle: () => of('ok') },
) {
  const cache = { invalidate: jest.fn(async () => undefined) };
  const interceptor = new InvalidateVitrineInterceptor(cache as unknown as CacheService);
  return {
    cache,
    result: lastValueFrom(interceptor.intercept(context(method, url), handler)),
  };
}

describe('InvalidateVitrineInterceptor', () => {
  it('drops the public reads after a successful write', async () => {
    const { cache, result } = run('POST', '/me/dishes/1/publish');
    await result;
    expect(cache.invalidate).toHaveBeenCalledWith('vitrine:');
  });

  it('leaves them on a read', async () => {
    const { cache, result } = run('GET', '/menus/week');
    await result;
    expect(cache.invalidate).not.toHaveBeenCalled();
  });

  it('leaves them on a message, which no public page shows', async () => {
    const { cache, result } = run('POST', '/me/conversations/1/messages');
    await result;
    expect(cache.invalidate).not.toHaveBeenCalled();
  });

  it.each([
    ['PATCH', '/me/meal-plan'],
    ['POST', '/me/checkout/price'],
    ['PATCH', '/me/bookings/1/shopping-list/marks'],
  ])('leaves them on a client’s own writes: %s %s', async (method, url) => {
    const { cache, result } = run(method, url);
    await result;
    expect(cache.invalidate).not.toHaveBeenCalled();
  });

  it('drops them when a booking takes a slot', async () => {
    const { cache, result } = run('POST', '/me/bookings');
    await result;
    expect(cache.invalidate).toHaveBeenCalledWith('vitrine:');
  });

  it('leaves them when the write fails', async () => {
    const { cache, result } = run('PATCH', '/me/menus/1', {
      handle: () => throwError(() => new Error('409')),
    });
    await expect(result).rejects.toThrow('409');
    expect(cache.invalidate).not.toHaveBeenCalled();
  });
});
