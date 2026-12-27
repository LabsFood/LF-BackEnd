import { ConflictException } from '@nestjs/common';

import { changedMeanwhile } from '../../dishes/dishes.service';

/**
 * The database's guard against a double booking (MajorD 17/12): two prestations of
 * one batch cooker holding overlapping times (`HOLDS_SLOT`) are refused by this
 * exclusion constraint, whatever route writes them. The API checks first, for a
 * clear answer; this catches two requests in the same instant.
 */
export const NO_OVERLAP_CONSTRAINT = 'ex_bookings_chef_no_overlap';

/** The same guard between two slots held for regular clients (`booking_series_dates`). */
export const NO_HELD_OVERLAP_CONSTRAINT = 'ex_booking_series_dates_no_overlap';

/** Prisma reports it as a driver error (Postgres 23P01) naming the constraint. */
export const isChefOverlap = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  const text = `${error.message} ${JSON.stringify((error as { meta?: unknown }).meta) ?? ''}`;
  return [NO_OVERLAP_CONSTRAINT, NO_HELD_OVERLAP_CONSTRAINT].some((name) =>
    text.includes(name),
  );
};

export type OverlapCode = 'SLOT_UNAVAILABLE' | 'CHEF_ALREADY_BOOKED';

export const chefAlreadyBooked = (code: OverlapCode = 'CHEF_ALREADY_BOOKED') =>
  new ConflictException({
    code,
    message: 'The batch cooker has another prestation at this time.',
  });

/** A `.catch` for a write that may hit the guard: 409 with `code`, else rethrown. */
export const overlapAs =
  (code: OverlapCode) =>
  (error: unknown): never => {
    if (isChefOverlap(error)) throw chefAlreadyBooked(code);
    throw error;
  };

/** `changedMeanwhile`, with the double-booking guard read first. */
export const overlapOrChangedMeanwhile = (error: unknown): never => {
  if (isChefOverlap(error)) throw chefAlreadyBooked();
  return changedMeanwhile(error);
};
