const SERIES = '3c1ebc99-9c0b-4ef8-bb6d-6bb9bd380a71';
const DATE = '3c1ebc99-9c0b-4ef8-bb6d-6bb9bd380a72';
const BOOKING = '7b1ebc99-9c0b-4ef8-bb6d-6bb9bd380a33';
const MEAL = 'd1eebc99-9c0b-4ef8-bb6d-6bb9bd380a44';

export const SERIES_GONE = '`SERIES_NOT_FOUND`; `SERIES_ENDED` (409) once it is over.';
export const DATE_NOT_FOUND = '`SERIES_DATE_NOT_FOUND`: no such date, or not mine.';
export const DATE_CLOSED =
  '`SERIES_DATE_CLOSED`: already confirmed, freed, or the series is over.';
export const DATE_REFUSED =
  '`SERIES_DATE_TOO_SOON`: no time left to confirm it. `SERIES_DATE_TOO_FAR`: over 31 ' +
  'days from its day.';

const DELAYS = { enabled: true, horizonWeeks: 4, confirmDays: 10, releaseDays: 5 };

export const SERIES_EXAMPLE = {
  id: SERIES,
  everyWeeks: 1,
  weekday: 2,
  startMinute: 540,
  durationMinutes: 180,
  startsOn: '2027-01-13',
  pausedUntil: null,
  endedAt: null,
  endedBy: null,
  createdAt: '2026-12-27T15:00:00.000Z',
  client: { id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', name: 'Julie Martin' },
  chef: { id: 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22', displayName: 'Camille' },
  serviceOffer: {
    id: 'c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33',
    name: 'Essentielle',
    mealsIncluded: 4,
  },
  persons: 4,
  mealsCount: 4,
  dates: [
    {
      id: '3c1ebc99-9c0b-4ef8-bb6d-6bb9bd380a70',
      plannedOn: '2027-01-13',
      startsAt: '2027-01-13T08:00:00.000Z',
      endsAt: '2027-01-13T11:00:00.000Z',
      state: 'confirmed',
      confirmFrom: null,
      confirmBy: null,
      proposedByChef: false,
      booking: { id: BOOKING, reference: 'LF-2026-0412' },
    },
    {
      id: DATE,
      plannedOn: '2027-01-20',
      startsAt: '2027-01-20T08:00:00.000Z',
      endsAt: '2027-01-20T11:00:00.000Z',
      state: 'to_confirm',
      confirmFrom: '2027-01-09T23:00:00.000Z',
      confirmBy: '2027-01-15T22:59:00.000Z',
      proposedByChef: false,
      booking: null,
    },
  ],
};

export const SERIES_LIST_EXAMPLE = { ...DELAYS, data: [SERIES_EXAMPLE] };

export const SERIES_PREVIEW_EXAMPLE = {
  ...DELAYS,
  dates: [
    {
      plannedOn: '2027-01-20',
      startsAt: '2027-01-20T08:00:00.000Z',
      endsAt: '2027-01-20T11:00:00.000Z',
      available: true,
    },
  ],
};

export const SERIES_DATE_EXAMPLE = {
  series: SERIES_EXAMPLE,
  date: {
    id: DATE,
    plannedOn: '2027-01-20',
    startsAt: '2027-01-20T08:00:00.000Z',
    endsAt: '2027-01-20T11:00:00.000Z',
    state: 'held',
    confirmBy: '2027-01-15T22:59:00.000Z',
    proposedByChef: false,
  },
  previous: {
    bookingId: BOOKING,
    persons: 4,
    extraMeals: 0,
    notes: null,
    shoppingByClient: false,
    paymentMethod: 'cb',
    addressLine: '15 rue de la Paix',
    addressCity: 'Nice',
    addressPostalCode: '06000',
    card: { brand: 'visa', last4: '4242' },
    meals: [
      {
        mealId: MEAL,
        portions: 4,
        name: 'Poulet au curcuma, riz et brocoli',
        description: null,
        imageUrl: null,
        available: true,
      },
    ],
  },
};

export const SERIES_MENU_EXAMPLE = {
  meals: [
    {
      id: MEAL,
      name: 'Curry de légumes, riz et brocoli',
      description: null,
      imageUrl: null,
      category: 'main',
      country: 'IN',
      mainIngredients: ['Riz', 'Brocoli'],
      allergens: [],
      totalMinutes: 45,
      groceriesEstimate: null,
      reason: 'Vous aimez : curry',
      changed: true,
    },
  ],
};
