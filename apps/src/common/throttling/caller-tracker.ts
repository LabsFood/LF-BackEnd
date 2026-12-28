import type { ConfigService } from '@nestjs/config';

import {
  bearerTokenOf,
  clerkUserOf,
  knownClerkUserOf,
  type ClerkRequest,
} from '../../auth/clerk-auth.guard';
import { ATTACK_LIMIT_DIVISOR } from '../../modules/protection/domain/protection.rules';
import type { ProtectionState } from '../../modules/protection/protection-state.service';
import { GLOBAL_THROTTLER } from './global-throttler.guard';

type TrackedRequest = ClerkRequest & { ip: string };

/**
 * Who a request counts against, for the global limit: the signed-in account, else the IP.
 *
 * Mobile operators put many subscribers behind one address, so an IP alone would refuse
 * people who did nothing. This runs before the auth guards, so the token is verified
 * here: an unchecked `sub` would hand anyone a fresh allowance with every request.
 */
export async function globalTracker(
  request: Record<string, unknown>,
  config: ConfigService,
): Promise<string> {
  const req = request as unknown as TrackedRequest;
  if (!bearerTokenOf(req)) return req.ip;
  try {
    return `user:${(await clerkUserOf(req, config)).userId}`;
  } catch {
    // An invalid token is the auth guard's to refuse.
    return req.ip;
  }
}

/**
 * The global limit of a request: five times lower for a new account while attack mode is on.
 * A signed-out address keeps the full one: a mobile operator puts many people behind it.
 */
export async function globalLimit(
  request: Record<string, unknown>,
  config: ConfigService,
  protection: Pick<ProtectionState, 'attackMode' | 'isNewAccount'>,
): Promise<number> {
  const { limit } = GLOBAL_THROTTLER;
  const req = request as unknown as TrackedRequest;
  if (!protection.attackMode() || !bearerTokenOf(req)) return limit;
  try {
    const { userId } = await clerkUserOf(req, config);
    return (await protection.isNewAccount(userId)) ? limit / ATTACK_LIMIT_DIVISOR : limit;
  } catch {
    return limit;
  }
}

/**
 * The same for the limits set on a route. Only `ClerkAuthGuard` counts as signed in here:
 * on a public form (sign-up, candidature, contact) a token must not buy a second quota.
 */
export function routeTracker(request: Record<string, unknown>): string {
  const req = request as unknown as TrackedRequest;
  return req.clerkUser ? `user:${req.clerkUser.userId}` : req.ip;
}

/**
 * For the public reads (menus, reviews, free slots): the account when the visitor is
 * signed in, which the global limit has just verified, else the IP. No auth guard runs on
 * these routes, so `routeTracker` would count everyone behind one address together.
 */
export async function browseTracker(request: Record<string, unknown>): Promise<string> {
  const req = request as unknown as TrackedRequest;
  try {
    const user = await knownClerkUserOf(req);
    return user ? `user:${user.userId}` : req.ip;
  } catch {
    return req.ip;
  }
}
