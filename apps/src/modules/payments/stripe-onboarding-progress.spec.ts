import { groupOf, onboardingProgress } from './stripe-onboarding-progress';

const user = (description: string) => ({
  description,
  awaiting_action_from: 'user',
  errors: [],
});

describe('onboardingProgress', () => {
  // The live requirements of an Express account created and never opened (01/12/2026).
  const untouched = [
    'configuration.merchant.mcc',
    'defaults.profile.business_url',
    'external_account',
    'identity.attestations.terms_of_service.account.date',
    'identity.entity_type',
    'representative.address.city',
    'representative.date_of_birth.day',
    'representative.email',
  ].map(user);

  it('sees an account nobody filled in as not started', () => {
    expect(
      onboardingProgress({
        hasAccount: true,
        payoutsEnabled: false,
        detailsSubmitted: false,
        entries: untouched,
      }),
    ).toEqual({
      state: 'not_started',
      missing: ['business', 'identity', 'bank_account', 'terms'],
      withErrors: [],
    });
  });

  it('is incomplete once part of the form is filled', () => {
    expect(
      onboardingProgress({
        hasAccount: true,
        payoutsEnabled: false,
        detailsSubmitted: false,
        entries: [user('external_account')],
      }).state,
    ).toBe('incomplete');
  });

  it('waits on Stripe when only Stripe has something to do', () => {
    expect(
      onboardingProgress({
        hasAccount: true,
        payoutsEnabled: false,
        detailsSubmitted: true,
        entries: [
          {
            description: 'representative.verification.document',
            awaiting_action_from: 'stripe',
          },
        ],
      }),
    ).toEqual({ state: 'verifying', missing: [], withErrors: [] });
  });

  it('is active once payouts are on and nothing is missing', () => {
    expect(
      onboardingProgress({
        hasAccount: true,
        payoutsEnabled: true,
        detailsSubmitted: true,
        entries: [],
      }).state,
    ).toBe('active');
  });

  it('has nothing to say without an account', () => {
    expect(
      onboardingProgress({
        hasAccount: false,
        payoutsEnabled: false,
        detailsSubmitted: false,
        entries: [],
      }).state,
    ).toBe('none');
  });

  it('groups Stripe field paths', () => {
    expect(groupOf('identity.attestations.terms_of_service.account.ip')).toBe('terms');
    expect(groupOf('external_account')).toBe('bank_account');
    expect(groupOf('representative.surname')).toBe('identity');
    expect(groupOf('identity.individual.verification.document')).toBe('identity');
    expect(groupOf('identity.business_details.registered_name')).toBe('business');
  });
});
