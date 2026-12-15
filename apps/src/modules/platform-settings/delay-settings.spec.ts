import { freezeDelaysOf, proposalDelaysOf } from './delay-settings';
import { DEFAULT_FREEZE_DELAYS } from '../bookings/domain/menu-freeze.rules';
import { DEFAULT_PROPOSAL_DELAYS } from '../bookings/domain/proposal.rules';

describe('delays adjustable from the notebooks (MajorD, 15/12)', () => {
  it('keeps the defaults without a row', () => {
    expect(freezeDelaysOf(undefined)).toEqual(DEFAULT_FREEZE_DELAYS);
    expect(proposalDelaysOf(null)).toEqual(DEFAULT_PROPOSAL_DELAYS);
  });

  it('takes each valid field, and the default for the others', () => {
    expect(
      freezeDelaysOf({ menuFreezeHours: 48, floorHours: -1, lateListGraceHours: 'x' }),
    ).toEqual({ ...DEFAULT_FREEZE_DELAYS, menuFreezeHours: 48 });
  });

  it('refuses proposal delays whose deadline would not precede the start', () => {
    expect(proposalDelaysOf({ minLeadHours: 6, cutoffHours: 12 })).toEqual(
      DEFAULT_PROPOSAL_DELAYS,
    );
    expect(proposalDelaysOf({ answerHours: 48 })).toEqual({
      ...DEFAULT_PROPOSAL_DELAYS,
      answerHours: 48,
    });
  });
});
