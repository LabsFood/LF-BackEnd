import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Candidatures per IP address: only the ones that went through count (MajorD,
 * 10/12). A submission refused because the address base was slow, or by a bug of
 * ours, must not use up the candidate's hour: on 10/12 five failed retries locked
 * a real candidate out. `ThrottlerGuard` still caps the attempts, more loosely
 * (`SUBMISSION_ATTEMPTS_PER_HOUR`), so the route cannot be hammered.
 *
 * In-process, like the throttler's own storage: one replica today. With two, each
 * would count on its own, which only loosens the limit.
 */
@Injectable()
export class SubmissionLimit {
  private readonly accepted = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(config: ConfigService) {
    this.limit = config.get<number>('registerThrottle.limit', 5);
    this.windowMs = config.get<number>('registerThrottle.ttlMs', 3_600_000);
  }

  /** 429 once this IP has had `limit` candidatures accepted within the window. */
  assertAllowed(ip: string, now = Date.now()): void {
    if (this.recent(ip, now).length >= this.limit) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: 'TOO_MANY_APPLICATIONS',
          message: `At most ${this.limit} candidatures per hour from one connection.`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Counts a candidature that was created. */
  record(ip: string, now = Date.now()): void {
    this.accepted.set(ip, [...this.recent(ip, now), now]);
  }

  private recent(ip: string, now: number): number[] {
    const kept = (this.accepted.get(ip) ?? []).filter((at) => now - at < this.windowMs);
    if (kept.length === 0) this.accepted.delete(ip);
    else this.accepted.set(ip, kept);
    return kept;
  }
}
