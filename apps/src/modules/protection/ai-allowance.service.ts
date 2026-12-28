import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';

import { HitCounter } from '../../redis/hit-counter.service';
import {
  AI_DAILY_LIMITS,
  AI_LIMITED_POSTE,
  DAY_MS,
  parisDay,
} from './domain/protection.rules';
import { ProtectionState } from './protection-state.service';

export const AI_DAILY_LIMIT = 'AI_DAILY_LIMIT';
export const AI_PAUSED = 'AI_PAUSED';

const refusal = (code: string, message: string) =>
  new HttpException({ code, message }, HttpStatus.TOO_MANY_REQUESTS);

/**
 * Who may still ask a model today. `AiGateway` calls it before every run made for a person;
 * a scheduled job has no caller and is not counted.
 */
@Injectable()
export class AiAllowance {
  private readonly logger = new Logger(AiAllowance.name);

  constructor(
    private readonly hits: HitCounter,
    private readonly state: ProtectionState,
  ) {}

  async take(clerkUserId: string, poste: string): Promise<void> {
    const attacked = this.state.attackMode() !== null;
    if (poste !== AI_LIMITED_POSTE && !attacked) return;

    const isNew = await this.state.isNewAccount(clerkUserId);
    if (attacked && isNew) {
      throw refusal(
        AI_PAUSED,
        'Artemis est en pause pour les nouveaux comptes. Réessayez demain.',
      );
    }
    if (poste !== AI_LIMITED_POSTE) return;

    const day = parisDay();
    const mine = await this.hits.hit(`ai:${day}:${clerkUserId}`, DAY_MS);
    const limit = isNew ? AI_DAILY_LIMITS.newAccount : AI_DAILY_LIMITS.account;
    if (mine > limit) throw this.over(mine === limit + 1 ? 'account' : null, limit);

    // Counted after the account's own limit: one account cannot use up the others' share.
    if (!isNew) return;
    const all = await this.hits.hit(`ai:${day}:new-accounts`, DAY_MS);
    if (all > AI_DAILY_LIMITS.allNewAccounts) {
      throw this.over(
        all === AI_DAILY_LIMITS.allNewAccounts + 1 ? 'new_accounts' : null,
        AI_DAILY_LIMITS.allNewAccounts,
      );
    }
  }

  /** Logged once per limit and day: past it, every request comes here. */
  private over(scope: string | null, limit: number): HttpException {
    if (scope) this.logger.warn({ event: 'ai.daily_limit_reached', scope, limit });
    return refusal(
      AI_DAILY_LIMIT,
      'Artemis a répondu à toutes les demandes possibles pour aujourd’hui. Réessayez demain.',
    );
  }
}
