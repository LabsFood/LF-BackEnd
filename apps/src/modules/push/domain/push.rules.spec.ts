import { bookingNotice, eveWindow, isPushEndpoint } from './push.rules';

describe('isPushEndpoint', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://web.push.apple.com/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://wns2-par02p.notify.windows.com/w/?token=abc',
  ])('accepts a browser push service: %s', (url) =>
    expect(isPushEndpoint(url)).toBe(true),
  );

  it.each([
    'http://fcm.googleapis.com/abc',
    'https://redis.railway.internal/',
    'https://127.0.0.1/',
    'https://fcm.googleapis.com.evil.test/',
    'https://evilpush.apple.com.test/',
    'https://notpush.apple.com@127.0.0.1/',
    'https://fcm.googleapis.com:8443/',
    'https://xpush.apple.com/',
    'pas une adresse',
  ])('refuses anything else: %s', (url) => expect(isPushEndpoint(url)).toBe(false));
});

describe('eveWindow', () => {
  it('covers tomorrow, Paris time, in the evening only', () => {
    expect(eveWindow(new Date('2026-12-24T16:59:00Z'))).toBeNull();
    expect(eveWindow(new Date('2026-12-24T21:00:00Z'))).toBeNull();
    expect(eveWindow(new Date('2026-12-24T17:00:00Z'))).toEqual({
      from: new Date('2026-12-24T23:00:00Z'),
      to: new Date('2026-12-25T23:00:00Z'),
    });
  });

  it('follows the change of hour', () => {
    // Clocks go forward on 28 March 2027: that day lasts 23 hours.
    expect(eveWindow(new Date('2027-03-27T18:00:00Z'))).toEqual({
      from: new Date('2027-03-27T23:00:00Z'),
      to: new Date('2027-03-28T22:00:00Z'),
    });
  });
});

describe('bookingNotice', () => {
  const booking = {
    id: 'b1',
    startsAt: new Date('2027-01-05T08:00:00Z'),
    otherName: 'Camille',
  };

  it('uses the words and the page of each space', () => {
    expect(bookingNotice('confirmed', 'client', booking)).toEqual({
      title: 'Session confirmée',
      body: 'Le mardi 5 janvier à 09:00 avec Camille.',
      url: '/espace-client/commandes/b1',
      tag: 'booking-b1',
    });
    expect(bookingNotice('eve', 'chef', { ...booking, otherName: '' })).toMatchObject({
      title: 'Votre prestation est demain',
      body: 'Rendez-vous à 09:00.',
      url: '/espace-chef/prestations?prestation=b1',
    });
  });
});
