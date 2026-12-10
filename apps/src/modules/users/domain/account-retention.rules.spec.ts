import { archivedPlaceholderEmail, retentionUntil } from './account-retention.rules';

describe('retentionUntil', () => {
  const deletedAt = new Date('2026-12-08T10:00:00Z');

  it('keeps an account without bookings 5 years after its deletion', () => {
    expect(retentionUntil(deletedAt, null)).toEqual(new Date('2031-12-08T10:00:00Z'));
  });

  it('keeps an account 10 years after its last booking when that is later', () => {
    expect(retentionUntil(deletedAt, new Date('2026-12-02T09:00:00Z'))).toEqual(
      new Date('2036-12-02T09:00:00Z'),
    );
  });

  it('keeps the 5 years of archive when the last booking is old', () => {
    expect(retentionUntil(deletedAt, new Date('2018-01-10T09:00:00Z'))).toEqual(
      new Date('2031-12-08T10:00:00Z'),
    );
  });
});

describe('archivedPlaceholderEmail', () => {
  it('is an address no one can receive mail at', () => {
    expect(archivedPlaceholderEmail('abc')).toBe('archived-abc@deleted.invalid');
  });
});
