import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';

import { CacheService } from './cache.service';

/** Cache keys of the public site's reads (`/menus/week`, `/chefs/:id`, …). */
export const VITRINE_CACHE_PREFIX = 'vitrine:';

/**
 * Writes that never change what the public site shows. Everything else may: a
 * dish, a menu, a showcase week, an offer, working hours, a profile, a chef's
 * state, a booking (slots left), a payment that confirms one, a setting.
 */
const UNRELATED_WRITES = [
  '/me/conversations',
  '/admin/conversations',
  '/me/notifications',
  '/contact-messages',
  '/admin/contact-messages',
];

/**
 * After any successful write, drops the cached public reads. Listing what can
 * change a card would miss the next route someone adds; with the API's handful
 * of writes a minute, wiping the vitrine keys on each costs nothing.
 *
 * It runs once the handler has answered, so after its transaction committed. A
 * write that fails invalidates nothing. A cron (a hold expired, a chef
 * auto-suspended) is caught by the TTL of the cached reads.
 */
@Injectable()
export class InvalidateVitrineInterceptor implements NestInterceptor {
  constructor(private readonly cache: CacheService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const { method, url } = context
      .switchToHttp()
      .getRequest<{ method: string; url: string }>();
    if (
      method === 'GET' ||
      method === 'HEAD' ||
      method === 'OPTIONS' ||
      UNRELATED_WRITES.some((prefix) => url.startsWith(prefix))
    ) {
      return next.handle();
    }
    return next
      .handle()
      .pipe(tap(() => void this.cache.invalidate(VITRINE_CACHE_PREFIX)));
  }
}
