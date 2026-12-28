import type { PushNotice, PushTopic } from './push.rules';

/** Where a notice opens: in the client's space, the batch cooker's, or the reader's own. */
type Page = string | { client: string; chef: string };

interface BellWording {
  topic: PushTopic;
  title: string;
  body: string;
  /** `{id}` is the subject of the notification. */
  page: Page;
}

const CLIENT_BOOKING = '/espace-client/commandes/{id}';
const CHEF_BOOKING = '/espace-chef/prestations?prestation={id}';
const BOOKING: Page = { client: CLIENT_BOOKING, chef: CHEF_BOOKING };
const SHOPPING = '/espace-client/courses';
const SERIES = '/espace-client/commandes/confirmer/{id}';
const CLIENT_BOOKINGS = '/espace-client/commandes';
const ADVANCE = '/espace-client/compte/avance-immediate';

const on =
  (topic: PushTopic) =>
  (title: string, body: string, page: Page): BellWording => ({
    topic,
    title,
    body,
    page,
  });
const requests = on('requests');
const bookings = on('bookings');
const groceries = on('groceries');
const money = on('money');

/**
 * What the phone says of a notification of the bell. A type that is not here stays in the
 * bell: small news, and what the phone already says otherwise (`booking.accepted`,
 * `booking.proposal_accepted`: « Session confirmée »). Read on a locked screen: no
 * allergy, no address, no amount, no name.
 */
const BELL: Record<string, BellWording> = {
  // Demandes, offres et propositions
  'booking.requested': requests(
    'Nouvelle demande',
    'Un client attend votre réponse.',
    CHEF_BOOKING,
  ),
  'booking.proposed': requests(
    'Session proposée',
    'Votre batch cooker attend votre réponse.',
    CLIENT_BOOKING,
  ),
  'booking.proposal_declined': requests(
    'Proposition refusée',
    'Votre client a refusé la prestation proposée.',
    CHEF_BOOKING,
  ),
  'booking.proposal_expired': requests(
    'Proposition expirée',
    'Une proposition est restée sans réponse : elle est annulée.',
    BOOKING,
  ),
  'booking.reschedule_proposed': requests(
    'Autre date proposée',
    'Acceptez-la ou refusez-la.',
    BOOKING,
  ),
  'booking.reschedule_proposed_late': requests(
    'Autre date proposée',
    'Répondez dans les 12 h, sinon la date ne change pas.',
    BOOKING,
  ),
  'booking_series.date_proposed': requests(
    'Autre date proposée',
    'Votre batch cooker vous propose une autre date.',
    SERIES,
  ),
  'booking_series.to_confirm': requests(
    'Session à confirmer',
    'Le créneau de votre prochaine session vous est gardé.',
    SERIES,
  ),
  'booking_series.confirm_reminder': requests(
    'Session à confirmer',
    'Dernier rappel, sinon le créneau est libéré.',
    SERIES,
  ),

  // Sessions et prestations
  'booking.cancelled': bookings('Annulation', 'Une session est annulée.', BOOKING),
  'booking.expired': bookings(
    'Demande expirée',
    'Votre demande est restée sans réponse : rien n’est débité.',
    CLIENT_BOOKING,
  ),
  'booking.withdrawn': bookings(
    'Prestation annulée',
    'Votre client s’est rétracté.',
    CHEF_BOOKING,
  ),
  'booking.reschedule_accepted': bookings(
    'Date modifiée',
    'La nouvelle date est acceptée.',
    BOOKING,
  ),
  'booking.reschedule_declined': bookings(
    'Date inchangée',
    'La nouvelle date est refusée.',
    BOOKING,
  ),
  'booking.reschedule_expired': bookings(
    'Date inchangée',
    'Le report proposé est resté sans réponse.',
    BOOKING,
  ),
  'booking.rescheduled_by_team': bookings(
    'Date modifiée',
    'L’équipe Lab’s Food a déplacé votre session.',
    BOOKING,
  ),
  'booking.meals_changed': bookings(
    'Plats modifiés',
    'Votre batch cooker a changé les plats de votre session.',
    CLIENT_BOOKING,
  ),
  'booking.meal_replaced': bookings(
    'Plat remplacé',
    'Votre client a remplacé un plat de la prestation.',
    CHEF_BOOKING,
  ),
  'allergy.conflict': bookings(
    'Plat à remplacer',
    'Un plat de votre session est à remplacer.',
    CLIENT_BOOKING,
  ),
  'mission.allergy_conflict': bookings(
    'Plat à remplacer',
    'Un plat d’une prestation est à remplacer.',
    '/espace-chef/prestations',
  ),
  'booking_series.date_unavailable': bookings(
    'Date indisponible',
    'Choisissez un autre jour pour une de vos sessions.',
    CLIENT_BOOKINGS,
  ),
  'booking_series.date_released': bookings(
    'Créneau libéré',
    'Une session non confirmée est libérée, sans frais.',
    CLIENT_BOOKINGS,
  ),
  'booking_series.ended': bookings(
    'Sessions régulières arrêtées',
    'Les créneaux gardés sont libérés.',
    { client: CLIENT_BOOKINGS, chef: '/espace-chef/agenda' },
  ),
  'booking_series.paused': bookings(
    'Sessions régulières en pause',
    'Un client régulier fait une pause.',
    '/espace-chef/agenda',
  ),
  'booking_series.resumed': bookings(
    'Sessions régulières reprises',
    'Un client régulier reprend ses sessions.',
    '/espace-chef/agenda',
  ),

  // Courses et plats
  'shopping_list.sent': groceries(
    'Liste de courses',
    'Votre liste est prête à vérifier.',
    SHOPPING,
  ),
  'shopping_list.ready': groceries(
    'Liste de courses',
    'Votre liste est prête.',
    SHOPPING,
  ),
  'shopping_list.updated': groceries(
    'Liste de courses',
    'Votre liste a été mise à jour.',
    SHOPPING,
  ),
  'shopping_list.final_sent': groceries(
    'Liste de courses',
    'Votre batch cooker a envoyé la version finale.',
    SHOPPING,
  ),
  'shopping_list.reply': groceries(
    'Liste de courses',
    'Votre batch cooker a répondu à vos commentaires.',
    SHOPPING,
  ),
  'shopping_list.reminder_answer': groceries(
    'Liste de courses',
    'Vérifiez-la et renvoyez-la avant demain midi.',
    SHOPPING,
  ),
  'shopping_list.frozen': groceries(
    'Liste de courses',
    'Elle est figée : votre batch cooker fait les courses.',
    SHOPPING,
  ),
  'shopping_list.final_received': groceries(
    'Liste de courses',
    'Un client a renvoyé sa liste.',
    '/espace-chef/prestations',
  ),
  'shopping_list.reminder_send': groceries(
    'Liste de courses',
    'Une prestation approche : envoyez la liste à votre client.',
    '/espace-chef/prestations',
  ),
  'groceries.reminder': groceries(
    'Courses à faire',
    'Faites les courses et validez-les avant la prestation.',
    CHEF_BOOKING,
  ),
  'groceries.card_needed': groceries(
    'Courses',
    'Enregistrez la carte qui paiera vos courses.',
    CLIENT_BOOKING,
  ),
  'groceries.chef_account_needed': groceries(
    'Budget Courses',
    'Finalisez votre compte de paiement pour le recevoir.',
    '/espace-chef/remuneration',
  ),
  'groceries.hold_placed': groceries(
    'Budget Courses',
    'Il est réservé sur votre carte.',
    CLIENT_BOOKING,
  ),
  'groceries.budget_guaranteed': groceries(
    'Budget Courses',
    'Le client l’a réservé sur sa carte.',
    CHEF_BOOKING,
  ),
  'groceries.hold_failed': groceries(
    'Budget Courses',
    'Votre carte a été refusée : essayez-en une autre.',
    CLIENT_BOOKING,
  ),
  'groceries.notice': groceries(
    'Courses',
    'Vos courses vont être faites : confirmez-les ou annulez-les.',
    CLIENT_BOOKING,
  ),
  'groceries.confirm_needed': groceries(
    'Courses',
    'Votre batch cooker attend votre réponse.',
    CLIENT_BOOKING,
  ),
  'groceries.confirmed': groceries(
    'Courses confirmées',
    'Vous pouvez faire les courses.',
    CHEF_BOOKING,
  ),
  'groceries.awaiting_client': groceries(
    'Courses en attente',
    'Le client n’a pas encore répondu : ne les faites pas.',
    CHEF_BOOKING,
  ),
  'groceries.cancelled': groceries(
    'Courses annulées',
    'La session est maintenue.',
    BOOKING,
  ),
  'groceries.receipts_submitted': groceries(
    'Tickets de courses',
    'Ils sont déposés : vous avez 48 h pour les vérifier.',
    CLIENT_BOOKING,
  ),
  'groceries.captured': groceries(
    'Courses réglées',
    'Le montant exact des tickets est prélevé.',
    BOOKING,
  ),
  'meal_plan.ready': groceries(
    'Menu de la semaine',
    'Votre menu est prêt.',
    '/espace-client/ma-semaine/assistant',
  ),
  'conservation.ready': groceries(
    'Vos plats sont prêts',
    'Voici jusqu’à quand les manger.',
    '/espace-client/frigo',
  ),

  // Paiements, versements et documents
  'groceries.line_contested': money(
    'Ticket contesté',
    'Le client conteste une ligne de vos tickets.',
    CHEF_BOOKING,
  ),
  'groceries.contest_decided': money(
    'Contestation de courses',
    'Lab’s Food a rendu sa décision.',
    BOOKING,
  ),
  'booking.card_failed': money(
    'Carte refusée',
    'Réessayez pour envoyer votre demande.',
    CLIENT_BOOKING,
  ),
  'booking.card_abandoned': money(
    'Demande non envoyée',
    'Aucune carte n’a été enregistrée.',
    CLIENT_BOOKING,
  ),
  'booking.cancellation_fee_due': money(
    'Frais d’annulation',
    'Des frais sont à régler.',
    CLIENT_BOOKING,
  ),
  'booking.cancellation_fee_on_hold': money(
    'Justificatif à envoyer',
    'Vous avez 5 jours, rien n’est débité d’ici là.',
    CLIENT_BOOKING,
  ),
  'urssaf_dossier.form': money(
    'Avance immédiate',
    'Remplissez votre formulaire.',
    ADVANCE,
  ),
  'urssaf_dossier.correction': money(
    'Avance immédiate',
    'Une information de votre formulaire est à corriger.',
    ADVANCE,
  ),
  'urssaf_dossier.acceptance': money(
    'Avance immédiate',
    'Validez l’e-mail de l’URSSAF pour l’activer.',
    ADVANCE,
  ),
  'payout.adjusted': money(
    'Versement modifié',
    'Un client a été remboursé : votre part est ajustée.',
    CHEF_BOOKING,
  ),
  'chef_statement.ready': money(
    'Relevé du mois',
    'Votre relevé est disponible.',
    '/espace-chef/revenus',
  ),
  'chef_subscription.invoice_ready': money(
    'Facture d’abonnement',
    'Votre facture est disponible.',
    '/espace-chef/revenus',
  ),
  'chef_subscription.payment_failed': money(
    'Abonnement',
    'Le prélèvement a échoué : réglez le mois.',
    '/espace-chef/remuneration',
  ),
};

/** `null`: this one stays in the bell. */
export function bellNotice(
  bell: { type: string; subjectId: string },
  role: 'client' | 'chef',
): { topic: PushTopic; notice: PushNotice } | null {
  if (!Object.hasOwn(BELL, bell.type)) return null;
  const { topic, title, body, page } = BELL[bell.type];
  const url = typeof page === 'string' ? page : page[role];
  return {
    topic,
    notice: {
      title,
      body,
      url: url.replace('{id}', bell.subjectId),
      tag: `${bell.type}-${bell.subjectId}`,
    },
  };
}

/** The team follows every request and every cancellation, from the bell of the two sides. */
export function teamBellNotice(bell: {
  type: string;
  subjectId: string;
}): PushNotice | null {
  const words: Record<string, [string, string]> = {
    'booking.requested': ['Nouvelle réservation', 'Un client a demandé une prestation.'],
    'booking.cancelled': ['Réservation annulée', 'Une prestation est annulée.'],
  };
  if (!Object.hasOwn(words, bell.type)) return null;
  const [title, body] = words[bell.type];
  return {
    title,
    body,
    url: `/reservations/${bell.subjectId}`,
    tag: `${bell.type}-${bell.subjectId}`,
  };
}
