import type { BookingCodesService } from '../booking-codes.service';

/** For the specs of the flows that call the codes, when no code is typed. */
export const NO_CODES = {
  check: () => Promise.resolve(),
  onCreated: () => Promise.resolve(),
  onRepriced: () => Promise.resolve(),
  onCancelled: () => Promise.resolve(),
} as unknown as BookingCodesService;
