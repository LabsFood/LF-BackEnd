import { ymd } from '../../../common/paris-time';
import {
  DEFAULT_BOOKING_SERIES as DELAYS,
  readBookingSeries,
} from '../../platform-settings/booking-series';
import {
  confirmBy,
  confirmFrom,
  daysToHold,
  moveProblem,
  seriesDateState,
  seriesStart,
} from './series.rules';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const weekly = {
  startsOn: day('2027-01-13'),
  startMinute: 540,
  everyWeeks: 1,
  pausedUntil: null as Date | null,
};
const NOW = new Date('2026-12-27T15:00:00Z');
const held = (series = weekly, now = NOW) => daysToHold(series, DELAYS, now).map(ymd);

describe('series rules', () => {
  it('holds the weeks after the first session, four in all', () => {
    expect(held()).toEqual(['2027-01-20', '2027-01-27', '2027-02-03']);
  });

  it('always holds the next one, even past the horizon', () => {
    expect(held({ ...weekly, everyWeeks: 4 })).toEqual(['2027-02-10']);
  });

  it('moves on with the weeks, without a date too close to confirm', () => {
    // Wednesday 3 February: the 10th closes on the 5th, the 3rd is over.
    expect(held(weekly, new Date('2027-02-03T12:00:00Z'))).toEqual([
      '2027-02-10',
      '2027-02-17',
      '2027-02-24',
      '2027-03-03',
    ]);
    expect(held(weekly, new Date('2027-02-06T12:00:00Z'))[0]).toBe('2027-02-17');
  });

  it('holds nothing before the return of a pause', () => {
    const paused = { ...weekly, pausedUntil: day('2027-02-24') };
    expect(held(paused, new Date('2027-01-14T12:00:00Z'))).toEqual([]);
    expect(held(paused, new Date('2027-02-01T12:00:00Z'))).toEqual(['2027-02-24']);
  });

  it('keeps the Paris hour across the clock change', () => {
    expect(seriesStart(weekly, day('2027-03-24')).toISOString()).toBe(
      '2027-03-24T08:00:00.000Z',
    );
    expect(seriesStart(weekly, day('2027-03-31')).toISOString()).toBe(
      '2027-03-31T07:00:00.000Z',
    );
  });

  it('asks from the first minute of the 10th day, holds to the last of the 5th', () => {
    const start = seriesStart(weekly, day('2027-01-20'));
    expect(confirmFrom(start, DELAYS).toISOString()).toBe('2027-01-09T23:00:00.000Z');
    expect(confirmBy(start, DELAYS).toISOString()).toBe('2027-01-15T22:59:00.000Z');
  });

  it('says where a date stands', () => {
    const at = { status: 'held', startsAt: seriesStart(weekly, day('2027-01-20')) };
    const state = (
      status: string,
      request: 'awaiting_chef' | 'refused' | null = null,
      booking: string | null = null,
      now = NOW,
    ) => seriesDateState({ ...at, status }, request, booking, DELAYS, now);
    expect(state('held')).toBe('held');
    expect(state('held', null, null, new Date('2027-01-10T08:00:00Z'))).toBe(
      'to_confirm',
    );
    // Offered by the batch cooker: to answer at once, even three weeks ahead.
    expect(
      seriesDateState({ ...at, proposedByChefAt: NOW }, null, null, DELAYS, NOW),
    ).toBe('to_confirm');
    expect(state('released')).toBeNull();
    expect(state('confirmed', 'awaiting_chef', 'pending')).toBe('awaiting_chef');
    expect(state('confirmed', 'refused', 'cancelled')).toBeNull();
    expect(state('confirmed', null, 'confirmed')).toBe('confirmed');
  });

  it('moves a date near its day, with time left to confirm it', () => {
    const planned = day('2027-01-27');
    const move = (iso: string) => moveProblem(planned, new Date(iso), DELAYS, NOW);
    expect(move('2027-01-28T08:00:00Z')).toBeNull();
    expect(move('2026-12-30T08:00:00Z')).toBe('SERIES_DATE_TOO_SOON');
    expect(move('2027-03-10T08:00:00Z')).toBe('SERIES_DATE_TOO_FAR');
  });

  it('falls back on the default delays when the saved ones make no sense', () => {
    expect(readBookingSeries({ enabled: true, confirmDays: 6, releaseDays: 9 })).toEqual({
      ...DELAYS,
      enabled: true,
    });
    expect(readBookingSeries({}).enabled).toBe(false);
  });
});
