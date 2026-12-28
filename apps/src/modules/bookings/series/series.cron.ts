import { jobFailed, MonitoredCron } from '../../../common/jobs/monitored-cron';
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { withJobLease } from '../../../common/jobs/job-lease';
import { stackOf } from '../../../common/logging/app-logger';
import { runInJobContext } from '../../../common/logging/request-context';
import { DAY_MS } from '../../../common/paris-time';
import type { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AvailabilityService } from '../../calendar/availability.service';
import {
  type BookingSeriesRules,
  bookingSeriesInForce,
} from '../../platform-settings/booking-series';
import { isChefOverlap } from '../domain/booking-overlap';
import { confirmBy, confirmFrom, isPaused, remindFrom } from '../domain/series.rules';
import { BookingSeriesService, offerStands } from './booking-series.service';
import { SeriesNotifier } from './series-notifier.service';
import { seriesInclude, type SeriesRow } from './series.views';

const LEASE_MS = 50 * 60 * 1000;
const PAGE = 100;

type DateRow = Prisma.BookingSeriesDateGetPayload<object>;

/**
 * The clock of the regular sessions, every hour of the day (people are written to, so
 * not at night). For each running series: a session whose card was never saved gives its
 * slot back, the dates up to the horizon are held, and each held date is checked again,
 * asked for, asked for again, then freed.
 *
 * One replica at a time (lease); each message is claimed by an UPDATE besides, so a run
 * cut short never sends one twice. One series that fails does not stop the others.
 */
@Injectable()
export class SeriesCron {
  private readonly logger = new Logger(SeriesCron.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly series: BookingSeriesService,
    private readonly availability: AvailabilityService,
    private readonly notifier: SeriesNotifier,
  ) {}

  @Cron('5 8-20 * * *', { name: 'booking-series', timeZone: 'Europe/Paris' })
  @MonitoredCron('booking-series', {
    checkinMargin: 10,
    maxRuntime: 45,
    failureIssueThreshold: 2,
  })
  handle() {
    return runInJobContext('booking-series', () =>
      withJobLease(this.prisma, 'booking-series', LEASE_MS, () => this.run()),
    );
  }

  async run(now = new Date()) {
    const started = Date.now();
    const rules = await bookingSeriesInForce(this.prisma);
    const counts = { series: 0, failed: 0 };
    for (let after: string | undefined; ;) {
      const page = await this.prisma.bookingSeries.findMany({
        where: { endedAt: null, ...(after && { id: { gt: after } }) },
        orderBy: { id: 'asc' },
        take: PAGE,
        include: seriesInclude(now),
      });
      for (const row of page) {
        counts.series += 1;
        try {
          await this.tick(row, rules, now);
        } catch (error) {
          counts.failed += 1;
          jobFailed(error);
          this.logger.error(
            { event: 'series.tick_failed', seriesId: row.id },
            stackOf(error),
          );
        }
      }
      if (page.length < PAGE) break;
      after = page[page.length - 1].id;
    }
    this.logger.log({ event: 'job.booking_series', ...counts, ms: Date.now() - started });
    return counts;
  }

  /** Everything one series needs at `now`. */
  private async tick(series: SeriesRow, rules: BookingSeriesRules, now: Date) {
    if (await this.neverStarted(series)) {
      await this.series.end(series, 'system', null, now);
      return;
    }
    await this.giveBackUnsent(series.id);
    await this.series.fill(series, now);

    const dates = await this.prisma.bookingSeriesDate.findMany({
      where: { seriesId: series.id, status: { in: ['held', 'unavailable'] } },
      orderBy: { startsAt: 'asc' },
    });
    for (const date of dates) {
      if (confirmBy(date.startsAt, rules) <= now) await this.release(series, date);
      else if (await this.stillFree(series, date))
        await this.ask(series, date, rules, now);
    }
  }

  /**
   * The first session was never sent (no card saved): there is no series. The first
   * date is still tied to that booking, and no other session was ever confirmed.
   */
  private async neverStarted({ id: seriesId, startsOn }: SeriesRow) {
    const sessions = await this.prisma.booking.findMany({
      where: { seriesDate: { seriesId } },
      select: {
        status: true,
        requestedAt: true,
        seriesDate: { select: { plannedOn: true } },
      },
      take: 2,
    });
    const [first] = sessions;
    return (
      sessions.length === 1 &&
      first.status === 'cancelled' &&
      first.requestedAt === null &&
      first.seriesDate?.plannedOn.getTime() === startsOn.getTime()
    );
  }

  /** A session confirmed with a new card that was never saved: held again. */
  private async giveBackUnsent(seriesId: string) {
    const rows = await this.prisma.bookingSeriesDate.findMany({
      where: { seriesId, status: 'confirmed', booking: unsent(seriesId) },
      select: { id: true, bookingId: true },
    });
    for (const { id, bookingId } of rows) {
      await this.prisma.bookingSeriesDate
        .updateMany({
          where: { id, bookingId, status: 'confirmed' },
          data: { status: 'held', bookingId: null },
        })
        .catch((error: unknown) => {
          // Taken by another regular client meanwhile.
          if (!isChefOverlap(error)) throw error;
        });
    }
  }

  private async release(series: SeriesRow, date: DateRow) {
    const { count } = await this.prisma.bookingSeriesDate.updateMany({
      where: { id: date.id, status: date.status },
      data: { status: 'released' },
    });
    if (count === 1 && date.status === 'held') {
      await this.notifier.slotLost(series, date, 'date_released');
    }
  }

  /**
   * The batch cooker may have closed a day or blocked an hour since: the client is told
   * and can take another day. The other way round, a day that opens is held again.
   */
  private async stillFree(series: SeriesRow, date: DateRow): Promise<boolean> {
    const free =
      offerStands(series) &&
      (await this.availability.isFree(date.chefProfileId, date.startsAt, date.endsAt, {
        seriesDateId: date.id,
      }));
    const status = free ? 'held' : 'unavailable';
    if (status === date.status) return free;
    try {
      const { count } = await this.prisma.bookingSeriesDate.updateMany({
        where: { id: date.id, status: date.status },
        data: { status },
      });
      if (count === 1 && !free) {
        await this.notifier.slotLost(series, date, 'date_unavailable');
      }
      return count === 1 && free;
    } catch (error) {
      if (isChefOverlap(error)) return false;
      throw error;
    }
  }

  private async ask(
    series: SeriesRow,
    date: DateRow,
    rules: BookingSeriesRules,
    now: Date,
  ) {
    if (isPaused(series, now)) return;
    const until = confirmBy(date.startsAt, rules);
    if (!date.askedAt) {
      if (confirmFrom(date.startsAt, rules) > now) return;
      const { count } = await this.prisma.bookingSeriesDate.updateMany({
        where: { id: date.id, status: 'held', askedAt: null },
        data: { askedAt: now },
      });
      if (count === 1) await this.notifier.toConfirm(series, date, until, false);
      return;
    }
    // Never on the heels of the first message.
    if (
      date.remindedAt ||
      remindFrom(date.startsAt, rules) > now ||
      now.getTime() - date.askedAt.getTime() < DAY_MS
    ) {
      return;
    }
    const { count } = await this.prisma.bookingSeriesDate.updateMany({
      where: { id: date.id, status: 'held', remindedAt: null },
      data: { remindedAt: now },
    });
    if (count === 1) await this.notifier.toConfirm(series, date, until, true);
  }
}

/** Dropped because no card was saved (`dropWithoutCard`): never sent. */
const unsent = (seriesId: string) =>
  ({
    seriesDate: { seriesId },
    status: 'cancelled',
    requestedAt: null,
  }) satisfies Prisma.BookingWhereInput;
