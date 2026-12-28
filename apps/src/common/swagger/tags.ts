/**
 * Swagger sections, in the order Swagger UI shows them: the path a person takes
 * through the product first, then the back office. Controllers tag their routes
 * from here, so a typo cannot open a stray section at the bottom of the page.
 */
export const TAGS = {
  health: 'Health',
  me: 'My account',
  referentials: 'Reference lists',
  candidature: 'Batch cooker — candidature',
  documents: 'Batch cooker — documents',
  chefContent: 'Batch cooker — dishes and menus',
  chefBookings: 'Batch cooker — prestations and agenda',
  chefAssistant: 'Batch cooker — Artemis, the day and drafts',
  catalog: 'Catalog',
  mealPlans: 'My menu of the week',
  household: 'My fridge, notes and statistics',
  bookings: 'Bookings',
  payments: 'Payments',
  codes: 'Codes and gift cards',
  missions: 'Prestations — recipe sheet and shopping list',
  quotes: 'Quotes',
  messaging: 'Messaging',
  contact: 'Contact forms',
  dashboards: 'Dashboards',
  adminUsers: 'Admin — users and clients',
  adminProtection: 'Admin — protection against attacks',
  adminChefs: 'Admin — batch cookers',
  adminContent: 'Admin — dishes and menus',
  adminCatalog: 'Admin — catalog',
  adminBookings: 'Admin — bookings',
  adminQuotes: 'Admin — quotes',
  adminCodes: 'Admin — codes and gift cards',
  adminMessaging: 'Admin — messaging',
  adminContact: 'Admin — contact inbox',
  adminDashboard: 'Admin — dashboard',
  reviews: 'Reviews',
  adminReviews: 'Admin — reviews',
} as const;

/** One line under each section title. */
export const TAG_DESCRIPTIONS: Record<keyof typeof TAGS, string> = {
  health: 'Is the API up, and can it reach the database? For uptime checks and deploys.',
  me: 'The signed-in person: who they are, which space to open, and their profile.',
  referentials:
    'Fixed lists the forms need, such as the regions a batch cooker can cover.',
  candidature:
    'Become a batch cooker: apply, follow the application, apply again after a refusal.',
  documents:
    "A batch cooker's identity and business papers: upload, follow the review, renew.",
  chefContent:
    'A batch cooker writes dishes with their recipe, composes menus and publishes ' +
    'them. Public at once; admins check afterwards.',
  chefBookings:
    'The batch cooker’s prestations (bookings) and agenda: working hours and the ' +
    'free slots they leave.',
  chefAssistant:
    'What waits for the batch cooker today, the plan of a session, and the drafts ' +
    'Artemis prepares: answers, offers, a recipe idea, what clients say.',
  catalog:
    'What clients can order: the week’s cooks and their menus, each cook’s page. ' +
    'Public.',
  mealPlans:
    'The menu a client prepares with a batch cooker’s dishes, its groceries and Artemis.',
  household:
    'Between two sessions: what is left to eat, the notes for the next session, what it ' +
    'saved.',
  bookings:
    "The signed-in client's bookings: book, follow, change or cancel. Paying is under " +
    'Payments.',
  missions:
    'The documents a prestation leaves: the recipe sheet of each dish and the ' +
    'shopping list, from the recipe versions it cooks from.',
  quotes: 'Custom quote requests, for events or larger orders.',
  payments:
    'Paying a prestation: card, prefinanced CESU and URSSAF immediate advance. ' +
    'Also the batch cooker’s payout account, the commission invoices collected by ' +
    'SEPA direct debit, and the fiscal data of services à la personne.',
  codes:
    'Promo and referral codes, gift cards: buying one, the account’s balance, and the ' +
    'price of a booking with them.',
  messaging:
    'Conversations of the signed-in client or batch cooker: one per client and cook, ' +
    'plus one with the Lab’s Food team. New messages are pushed over the `/ws` WebSocket.',
  dashboards: 'Summaries for the signed-in client.',
  adminProtection:
    'Attack mode, blocked accounts, and the candidatures kept aside during an attack.',
  adminUsers:
    'Create accounts, change roles, manage client profiles and batch cooker flags. Admins only.',
  adminChefs: 'Review candidatures and documents, then approve or refuse. Admins only.',
  adminContent:
    'Batch cookers publish directly; admins look afterwards: the review queue, one-click ' +
    'review, taking content down with a reason. Admins only.',
  adminCatalog: 'Meals and weekly menus. Admins only.',
  adminBookings:
    'Every booking on the platform: list, open, create for a client, change any field ' +
    'or status. Admins only.',
  adminQuotes: 'Price and follow up quote requests. Admins only.',
  adminCodes:
    'Campaign codes, referral rates, gift cards, and the codes of one client. Admins only.',
  contact:
    'The contact forms of the public sites. No account needed: the message lands in ' +
    'the admin inbox.',
  adminMessaging:
    'The support inbox, and every client and cook conversation for moderation. ' +
    'Admins only.',
  adminDashboard: 'Figures for the back office. Admins only.',
  adminContact:
    'Read, answer by email and archive what the contact forms receive. Admins only.',
  reviews:
    'Verified reviews (CGU art. 9): a client reviews a prestation that took place, within ' +
    '30 days; the batch cooker replies once or reports it. Public reading per batch cooker.',
  adminReviews:
    'Reported reviews: keep them or hide them with a reason. Every decision is journalled. ' +
    'Admins only.',
};
