import { Prisma } from '../../../generated/prisma/client';
import { isChefOverlap, overlapAs, overlapOrChangedMeanwhile } from './booking-overlap';

const overlap = new Prisma.PrismaClientKnownRequestError(
  'Database error. Code: `23P01`.',
  {
    code: 'P2039',
    clientVersion: 'test',
    meta: {
      driverAdapterError: {
        cause: {
          code: '23P01',
          message:
            'conflicting key value violates exclusion constraint "ex_bookings_chef_no_overlap"',
        },
      },
    },
  },
);

describe('the double-booking guard', () => {
  it('recognises the exclusion constraint, by message or by meta', () => {
    expect(isChefOverlap(overlap)).toBe(true);
    expect(isChefOverlap(new Error('… "ex_bookings_chef_no_overlap"'))).toBe(true);
    expect(isChefOverlap(new Error('something else'))).toBe(false);
    expect(isChefOverlap('ex_bookings_chef_no_overlap')).toBe(false);
  });

  it('answers 409 with the code asked, and rethrows anything else', () => {
    expect(() => overlapAs('SLOT_UNAVAILABLE')(overlap)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'SLOT_UNAVAILABLE' }),
      }),
    );
    const other = new Error('boom');
    expect(() => overlapAs('SLOT_UNAVAILABLE')(other)).toThrow(other);
  });

  it('reads the guard before « changed meanwhile »', () => {
    expect(() => overlapOrChangedMeanwhile(overlap)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'CHEF_ALREADY_BOOKED' }),
      }),
    );
    const gone = new Prisma.PrismaClientKnownRequestError('gone', {
      code: 'P2025',
      clientVersion: 'test',
    });
    expect(() => overlapOrChangedMeanwhile(gone)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'CHANGED_MEANWHILE' }),
      }),
    );
  });
});
