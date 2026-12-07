import {
  adminMayAnswer,
  callsUrssaf,
  commissionDueAutomatically,
} from './urssaf-mode.rules';

describe('urssaf-mode rules', () => {
  it('lets an admin answer in simulated and manual modes only', () => {
    expect(adminMayAnswer('simulated')).toBe(true);
    expect(adminMayAnswer('manual')).toBe(true);
    expect(adminMayAnswer('disabled')).toBe(false);
    expect(adminMayAnswer('sandbox')).toBe(false);
    expect(adminMayAnswer('live')).toBe(false);
  });

  it('leaves the commission for the admin to collect in manual mode', () => {
    expect(commissionDueAutomatically('manual')).toBe(false);
    expect(commissionDueAutomatically('simulated')).toBe(true);
    expect(commissionDueAutomatically('sandbox')).toBe(true);
    expect(commissionDueAutomatically('live')).toBe(true);
  });

  it('calls the URSSAF API in sandbox and live modes only', () => {
    expect(callsUrssaf('sandbox')).toBe(true);
    expect(callsUrssaf('live')).toBe(true);
    for (const mode of ['disabled', 'simulated', 'manual'] as const) {
      expect(callsUrssaf(mode)).toBe(false);
    }
  });
});
