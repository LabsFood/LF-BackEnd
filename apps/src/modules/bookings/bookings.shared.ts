import { NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { parisHhmm, parisToday } from '../../common/paris-time';
import { Prisma } from '../../generated/prisma/client';
import { COVERING_PAYMENT } from '../payments/payment-settlement';
import { mealCountProblem } from './domain/meal-count.rules';

/** A dish booked for a client without a household on file. */
export const DEFAULT_PORTIONS = 4;

export type Caller =
  | { role: 'client'; userId: string }
  | { role: 'chef'; userId: string; chefProfileId: string }
  | { role: 'admin'; userId: string };

/** A booking being written, as `onCreated` reads it inside the same transaction. */
export interface CreatedBooking {
  id: string;
  clientId: string;
  chefProfileId: string;
  serviceOfferId: string;
  startsAt: Date;
  endsAt: Date;
}

export const HOUR_MS = 60 * 60 * 1000;

/** An unpaid `pending` booking holds its slot this long… */
export const HOLD_MS = 72 * HOUR_MS;

/** …and both sides are reminded when this much has passed. */
export const REMIND_AFTER_MS = 48 * HOUR_MS;

/**
 * Money that came in, or is on its way: a settled payment, or a CESU declaration or
 * an URSSAF request waiting for its answer. A card intent left `pending` is not:
 * an abandoned one stays `pending` for ever (`coveredAmount`).
 */
export const MONEY_IN = {
  // The prestation's money: a courses hold (lot 6) is released with the booking.
  purpose: 'service',
  OR: [
    ...COVERING_PAYMENT.OR,
    { status: 'pending', method: { in: ['cesu', 'avance_immediate'] } },
  ],
} satisfies Prisma.PaymentWhereInput;

export const notFound = () =>
  new NotFoundException({ code: 'BOOKING_NOT_FOUND', message: 'Booking not found.' });

export const invalid = (message: string, code = 'VALIDATION_FAILED') =>
  new UnprocessableEntityException({ code, message });

/**
 * The dishes against the offer's fixed count (`MEAL_COUNT_MISMATCH`, naming the
 * count, or `EXTRA_MEALS_NOT_OFFERED`); nothing to check on an offer without one.
 */
export const assertMealCount = (
  mealsIncluded: number | null,
  chosen: number,
  extraMeals: number,
) => {
  const problem = mealCountProblem(mealsIncluded, chosen, extraMeals);
  if (problem === 'EXTRA_MEALS_NOT_OFFERED') {
    throw invalid('This offer is a fixed number of dishes: no extra dish.', problem);
  }
  if (problem) {
    throw new UnprocessableEntityException({
      code: problem,
      message: `This offer includes ${mealsIncluded} dishes: choose exactly that many.`,
      mealsIncluded,
    });
  }
};

/** What `bookings` stores of a prestation's time, as the agenda reads it. */
export const schedule = (startsAt: Date, endsAt: Date) => ({
  startsAt,
  endsAt,
  bookingDate: parisToday(startsAt),
  timeSlot: `${parisHhmm(startsAt)}-${parisHhmm(endsAt)}`,
});

/** The console's search: reference, client name or email, batch cooker's name, town. */
export function bookingSearchWhere(q: string): Prisma.BookingWhereInput {
  const contains = { contains: q.trim(), mode: 'insensitive' as const };
  return {
    OR: [
      { reference: contains },
      { addressCity: contains },
      { client: { fullName: contains } },
      { client: { email: contains } },
      { chefProfile: { displayName: contains } },
    ],
  };
}

/** `BookingSeriesService`: the held slot this confirms, what to write with the row. */
export interface CreateOptions {
  seriesDateId?: string;
  onCreated?: (tx: Prisma.TransactionClient, created: CreatedBooking) => Promise<void>;
}
