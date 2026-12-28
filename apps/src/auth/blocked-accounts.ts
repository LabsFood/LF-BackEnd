import { ForbiddenException } from '@nestjs/common';

/**
 * The accounts the team blocked, by Clerk id. Held in memory because a token is checked on
 * every request and on the messaging socket; `ProtectionState` fills it from the database
 * every 30 seconds, and at once on the replica that blocks.
 */
let blocked: ReadonlySet<string> = new Set();

export function setBlockedAccounts(clerkUserIds: Iterable<string>): void {
  blocked = new Set(clerkUserIds);
}

export const isBlockedAccount = (clerkUserId: string): boolean =>
  blocked.has(clerkUserId);

export function assertNotBlocked(clerkUserId: string): void {
  if (!isBlockedAccount(clerkUserId)) return;
  throw new ForbiddenException({
    code: 'ACCOUNT_BLOCKED',
    message: 'Votre compte est bloqué. Écrivez-nous si vous pensez que c’est une erreur.',
  });
}
