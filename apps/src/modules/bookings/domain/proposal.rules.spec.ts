import { proposalAcceptBy, proposalState } from './proposal.rules';

const H = 60 * 60 * 1000;
const now = new Date('2027-01-04T10:00:00Z');
const at = (hours: number) => new Date(now.getTime() + hours * H);

describe('proposalAcceptBy', () => {
  it('gives 72 h when the session is far', () => {
    expect(proposalAcceptBy(now, at(24 * 7))).toEqual(at(72));
  });

  it('cuts the answer 12 h before a close session', () => {
    expect(proposalAcceptBy(now, at(48))).toEqual(at(36));
    expect(proposalAcceptBy(now, at(24))).toEqual(at(12));
  });

  it('refuses a session less than 24 h away', () => {
    expect(proposalAcceptBy(now, at(23))).toBeNull();
  });
});

describe('proposalState', () => {
  const base = { status: 'pending', proposalAcceptBy: at(10), proposalAcceptedAt: null };

  it('is null for a booking that is not a proposal', () => {
    expect(proposalState({ ...base, proposalAcceptBy: null }, now)).toBeNull();
  });

  it('awaits, then expires', () => {
    expect(proposalState(base, now)).toBe('awaiting');
    expect(proposalState(base, at(11))).toBe('expired');
  });

  it('is accepted once the client said yes, declined when cancelled before the deadline', () => {
    expect(
      proposalState({ ...base, status: 'confirmed', proposalAcceptedAt: at(1) }, now),
    ).toBe('accepted');
    expect(proposalState({ ...base, status: 'cancelled' }, now)).toBe('declined');
  });
});
