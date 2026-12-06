import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  ASSETS,
  brandDocument,
  brandHeader,
  COLOR,
  FONT,
  footer,
  label,
  PAGE,
  panel,
  section,
  TEXT,
  toBuffer,
} from '../../common/pdf/brand';
import { WITHDRAWAL_DECLARATION } from './domain/withdrawal.rules';

/**
 * The documents of a booking's contract (CGV art. 2.4): the CGV as published, the
 * withdrawal form of Annexe 1 pre-filled, and the particular débours mandate of
 * Annexe 3. The last two are built on demand from the booking; nothing is stored.
 */

const COMPANY = "LAB'S FOOD";
/** The publisher, as the Mentions légales V1 name it. */
const LEGAL_NAME = "LAB'S FOOD - BATCHCOOKING";
const POSTAL_ADDRESS = '200 rue de la Croix Nivert, 75015 Paris';
const WITHDRAWAL_EMAIL = 'retractation@labsfood.fr';

const day = (date: Date) =>
  date.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'long' });
const dayTime = (date: Date) =>
  date.toLocaleString('fr-FR', {
    timeZone: 'Europe/Paris',
    dateStyle: 'long',
    timeStyle: 'short',
  });

/**
 * The CGV PDF of a version, as legal published it. One file per version, kept for
 * good: a contract is archived 10 years (L.213-1), on the terms of its own day.
 */
export const cgvPath = (version: string) => join(ASSETS, 'legal', `cgv-${version}.pdf`);
export const cgvPdf = (version: string) => readFile(cgvPath(version));

function title(doc: PDFKit.PDFDocument, kicker: string, text: string, sub: string) {
  doc.y = 122;
  label(doc, kicker, COLOR.terra);
  doc.y += 6;
  doc
    .font(FONT.display)
    .fontSize(24)
    .fillColor(COLOR.navy)
    .text(text, PAGE.left, doc.y, TEXT);
  doc.y += 2;
  doc.font(FONT.text).fontSize(10).fillColor(COLOR.inkMid).text(sub, TEXT);
  doc.y += 18;
}

export interface WithdrawalFormInput {
  reference: string;
  chefName: string;
  /** When the booking was made: the form's « Prestation réservée le ». */
  bookedOn: Date;
  clientName: string;
  clientAddress: string | null;
  generatedAt?: Date;
}

/** Annexe 1, pre-filled; Annexe 2's information follows it. */
export function renderWithdrawalFormPdf(input: WithdrawalFormInput): Promise<Buffer> {
  const doc = brandDocument({
    Title: `Formulaire de rétractation ${input.reference}`,
    Author: COMPANY,
    Subject: 'Formulaire de rétractation (Annexe 1 des CGV)',
  });
  const done = toBuffer(doc);

  brandHeader(doc, 'Réservation', input.reference);
  title(
    doc,
    'Annexe 1 des CGV',
    'Formulaire de rétractation',
    'À compléter et renvoyer uniquement si vous souhaitez vous rétracter du contrat.',
  );

  section(
    doc,
    'Destinataire',
    `À l’attention de ${LEGAL_NAME}, agissant au nom et pour le compte du batch ` +
      `cooker concerné : par e-mail à ${WITHDRAWAL_EMAIL}, ou par courrier recommandé ` +
      `avec accusé de réception au ${POSTAL_ADDRESS}. Vous pouvez aussi utiliser le ` +
      'bouton « Se rétracter » de votre espace, rubrique « Paramètres », section « Droit de rétractation ».',
  );
  section(doc, 'Déclaration', WITHDRAWAL_DECLARATION);
  doc.y += 10;
  panel(doc, COLOR.cream, COLOR.inkSoft, [
    { label: 'Prestation réservée le', value: day(input.bookedOn) },
    {
      label: 'Batch cooker et réservation',
      value: `${input.chefName} — ${input.reference}`,
      strong: true,
    },
    { label: 'Nom du consommateur', value: input.clientName },
    { label: 'Adresse du consommateur', value: input.clientAddress ?? '…' },
    { label: 'Signature (sur papier seulement)', value: '…' },
    { label: 'Date', value: '…' },
  ]);

  section(
    doc,
    'Annexe 2 — Votre droit de rétractation',
    'Vous avez le droit de vous rétracter du présent contrat sans donner de motif dans ' +
      'un délai de quatorze jours après le jour de sa conclusion. Il suffit que vous ' +
      'transmettiez votre décision avant l’expiration de ce délai, par une déclaration ' +
      'dénuée d’ambiguïté. En cas de rétractation, nous vous remboursons tous les ' +
      'paiements reçus de vous au plus tard quatorze jours après en avoir été informés, ' +
      'par le même moyen de paiement, sans frais. Si vous avez demandé que la prestation ' +
      'commence pendant le délai de rétractation, vous payez la part déjà fournie ; les ' +
      'produits achetés pour vous vous sont remis et leur coût exact reste dû.',
  );

  footer(
    doc,
    `Document établi par ${COMPANY} le ${dayTime(input.generatedAt ?? new Date())}.`,
  );
  doc.end();
  return done;
}

export interface DeboursMandateInput {
  reference: string;
  clientName: string;
  chefName: string;
  chefSiren: string | null;
  startsAt: Date;
  address: string | null;
  meals: string[];
  /**
   * When the batch cooker sent the final Liste de Courses, which the mandate refers
   * to. The list itself is no longer copied here (MajorD 06/12): it lives in the
   * client's space, where it can still be read line by line.
   */
  listValidatedAt: Date | null;
  /** The groceries were cancelled: the mandate is revoked (MajorD 06/12). */
  revokedAt?: Date | null;
  acceptedAt: Date;
  version: string;
  generatedAt?: Date;
  /**
   * Recettes lot 6, model 2.0: the Budget Courses (the mandate's maximum) and the
   * hold on the card. Absent before the client saved a card.
   */
  groceries?: {
    budgetCents: number;
    mandateVersion: string;
    card: string | null;
    holdPlacedAt: Date | null;
    holdExpiresAt: Date | null;
  } | null;
}

const euros = (cents: number) =>
  `${(cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/**
 * The particular mandate of Annexe 3, generated on demand. Ticking the mandate box
 * stands as its signature (CGU, decision of 16/11: no other signature). From lot 6
 * (model 2.0) it carries the Budget Courses, its maximum, and the hold.
 */
export function renderDeboursMandatePdf(input: DeboursMandateInput): Promise<Buffer> {
  const doc = brandDocument({
    Title: `Mandat de débours ${input.reference}`,
    Author: COMPANY,
    Subject: 'Mandat de débours (Annexe 3 des CGV)',
  });
  const done = toBuffer(doc);

  brandHeader(doc, 'Réservation', input.reference);
  title(
    doc,
    'Annexe 3 des CGV',
    'Mandat de débours',
    'Mandat particulier : l’achat de vos courses en votre nom, sans marge.',
  );

  if (input.revokedAt) {
    panel(doc, COLOR.cream, COLOR.terra, [
      {
        label: 'Mandat révoqué',
        value:
          `Les courses ont été annulées le ${dayTime(input.revokedAt)} : ce mandat est ` +
          'révoqué. Aucune course n’est achetée ni débitée à ce titre.',
        strong: true,
      },
    ]);
    doc.y += 12;
  }

  panel(doc, COLOR.cream, COLOR.inkSoft, [
    { label: 'Mandant', value: input.clientName, strong: true },
    {
      label: 'Mandataire',
      value: `${LEGAL_NAME}, SASU, ${POSTAL_ADDRESS} (RCS Paris 131 895 203)`,
    },
    {
      label: 'Personne désignée pour les achats',
      value: [input.chefName, input.chefSiren && `SIREN ${input.chefSiren}`]
        .filter(Boolean)
        .join(' — '),
    },
    {
      label: 'Prestation',
      value: [`${dayTime(input.startsAt)}`, input.address].filter(Boolean).join('\n'),
    },
    {
      label: 'Menu',
      value: input.meals.join(', ') || 'À définir avec votre batch cooker',
    },
    ...(input.groceries
      ? [
          {
            label: 'Budget Courses (montant maximum)',
            value:
              `${euros(input.groceries.budgetCents)}. Le mandataire ne le dépasse jamais : ` +
              'au-delà, l’écart reste à la charge du batch cooker.',
            strong: true,
          },
          {
            label: 'Empreinte bancaire',
            value: input.groceries.holdPlacedAt
              ? `Posée le ${dayTime(input.groceries.holdPlacedAt)}` +
                (input.groceries.card ? ` sur la carte ${input.groceries.card}` : '') +
                (input.groceries.holdExpiresAt
                  ? `, valable jusqu’au ${dayTime(input.groceries.holdExpiresAt)}.`
                  : '.')
              : 'Posée au Verrouillage, 48 heures avant la prestation, du montant du Budget ' +
                'Courses' +
                (input.groceries.card ? ` sur la carte ${input.groceries.card}` : '') +
                '. Seul le total des tickets est prélevé ; le reste est libéré aussitôt.',
          },
        ]
      : []),
  ]);

  section(
    doc,
    'Liste de Courses',
    input.listValidatedAt
      ? 'Les produits achetés sont ceux de la Liste de Courses validée le ' +
          `${dayTime(input.listValidatedAt)}, que vous retrouvez dans votre espace.`
      : 'Les produits achetés sont ceux de la Liste de Courses validée, que vous ' +
          'retrouvez dans votre espace. Elle y est envoyée au plus tard au Verrouillage ' +
          '(48 heures avant la prestation).',
  );
  section(
    doc,
    'Objet et prix',
    `Le mandant charge ${COMPANY} d’acheter, en son nom et pour son compte, les produits ` +
      'de la Liste de Courses validée. Le mandat est gratuit : ni marge, ni commission, ' +
      'ni frais. Les courses sont refacturées au centime près.',
  );
  section(
    doc,
    'Achats',
    'Le batch cooker choisi par le mandant achète les courses à la place du mandataire ' +
      '(article 1994 du Code civil) : le mandant peut agir directement contre lui. Les ' +
      'achats se font après le Verrouillage uniquement ; les produits appartiennent au ' +
      'mandant dès l’achat. Les tickets de caisse sont déposés sur la plateforme dans ' +
      'les 24 heures et rattachés à la réservation.',
  );
  // Model 2.1 (01/12): what a conforming purchase is. A 2.0 mandate reads as accepted.
  if (!input.groceries || input.groceries.mandateVersion !== '2.0') {
    section(
      doc,
      'Conformité des achats',
      'Les produits achetés sont ceux de la Liste de Courses validée, dans les quantités ' +
        'demandées. Les tickets de caisse ne portent pas le nom du mandant : ils sont ' +
        'rattachés à sa réservation, et c’est leur conformité à cette liste qui fait foi. ' +
        'Quand le format demandé n’existe pas en magasin (par exemple 150 g de riz), le ' +
        'batch cooker prend le format disponible le plus proche, et le surplus éventuel ' +
        'revient au mandant. Un produit indisponible peut être remplacé par un produit ' +
        'équivalent, de même usage et de qualité et prix comparables. Le format le plus ' +
        'proche et le remplacement équivalent sont conformes : seul un article hors de la ' +
        'liste, ou non équivalent, peut être contesté.',
    );
  }
  section(
    doc,
    'Remboursement et révocation',
    'Le montant exact des débours est prélevé sur la carte du mandant 24 heures après ' +
      'le dépôt des justificatifs ; une ligne peut être contestée sous 48 heures. Les ' +
      'débours n’ouvrent pas droit au crédit d’impôt. Le mandat est révocable librement ' +
      'et gratuitement jusqu’au Verrouillage ; ensuite, les achats déjà faits restent dus.',
  );

  // The acceptance block and the footer must not meet: a page of their own if need be.
  if (doc.y > PAGE.height - 230) doc.addPage();
  doc.y += 20;
  label(doc, 'Acceptation', COLOR.mintInk);
  doc.y += 6;
  panel(doc, COLOR.mint, COLOR.mintInk, [
    {
      label: 'Accepté en ligne le',
      value:
        `${dayTime(input.acceptedAt)} (heure de Paris), CGV version ${input.version}` +
        (input.groceries
          ? `, modèle de mandat ${input.groceries.mandateVersion}, `
          : ', ') +
        'par la case dédiée du parcours de réservation. Cette acceptation vaut signature ' +
        'du mandat et de ses conditions.',
    },
  ]);

  footer(
    doc,
    `Document établi par ${COMPANY} le ${dayTime(input.generatedAt ?? new Date())}.`,
  );
  doc.end();
  return done;
}

export interface GroceriesStatementInput {
  reference: string;
  clientName: string;
  chefName: string;
  startsAt: Date;
  budgetCents: number;
  receipts: { purchasedAt: Date }[];
  lines: {
    label: string;
    amountCents: number;
    withReceipt: boolean;
    approved: boolean;
    contested: boolean;
    /** The article contested; null: the whole line. */
    contestedCents: number | null;
    decision: 'upheld' | 'rejected' | null;
    /** What the upheld contest took off the line. */
    upheldCents: number | null;
    refundedCents: number;
  }[];
  capturedCents: number | null;
  capturedAt: Date | null;
  refundedCents: number;
  generatedAt?: Date;
}

/**
 * Recettes lot 6 (CGV 7.6): the relevé de débours of one prestation, with its receipts.
 * Off the invoice and outside the tax credit: the ingredients are not a service.
 */
export function renderGroceriesStatementPdf(
  input: GroceriesStatementInput,
): Promise<Buffer> {
  const doc = brandDocument({
    Title: `Relevé de débours ${input.reference}`,
    Author: COMPANY,
    Subject: 'Relevé de débours (courses)',
  });
  const done = toBuffer(doc);
  brandHeader(doc, 'Réservation', input.reference);
  title(
    doc,
    'Mandat de débours',
    'Relevé de débours',
    'Le prix des ingrédients achetés pour vous, au centime près, hors facture.',
  );
  panel(doc, COLOR.cream, COLOR.inkSoft, [
    { label: 'Mandant', value: input.clientName, strong: true },
    { label: 'Courses faites par', value: input.chefName },
    { label: 'Prestation', value: dayTime(input.startsAt) },
    { label: 'Budget Courses', value: euros(input.budgetCents) },
    {
      label: 'Tickets',
      value: input.receipts.length
        ? input.receipts
            .map((r, i) => `Ticket ${i + 1} : ${dayTime(r.purchasedAt)}`)
            .join('\n')
        : 'Aucun ticket',
    },
  ]);
  const lineText = (l: GroceriesStatementInput['lines'][number]) => {
    const notes = [
      !l.withReceipt &&
        (l.approved ? 'sans ticket, accepté par vous' : 'sans ticket, non remboursé'),
      l.contested &&
        !l.decision &&
        (l.contestedCents
          ? `${euros(l.contestedCents)} contestés, en cours d’examen`
          : 'contestée, en cours d’examen'),
      l.decision === 'upheld' &&
        (l.refundedCents
          ? `contestation fondée, ${euros(l.refundedCents)} remboursés`
          : `contestation fondée, ${euros(l.upheldCents ?? l.amountCents)} retirés du prélèvement`),
      l.decision === 'rejected' && 'contestation rejetée',
    ].filter(Boolean);
    return `${l.label} — ${euros(l.amountCents)}${notes.length ? ` (${notes.join(', ')})` : ''}`;
  };
  section(doc, 'Lignes', input.lines.map(lineText).join('\n') || 'Aucune ligne');
  section(
    doc,
    'Prélèvement',
    input.capturedAt
      ? `${euros(input.capturedCents ?? 0)} prélevés le ${dayTime(input.capturedAt)} sur votre ` +
          'carte ; le reste de l’empreinte a été libéré.' +
          (input.refundedCents
            ? ` ${euros(input.refundedCents)} vous ont été remboursés.`
            : '')
      : 'Pas encore prélevé : le prélèvement a lieu 24 heures après le dépôt des tickets.',
  );
  section(
    doc,
    'À savoir',
    'Les courses ne sont pas un service à la personne : elles ne figurent pas sur la ' +
      'facture et n’ouvrent pas droit au crédit d’impôt. Elles ne portent aucune commission.',
  );
  footer(
    doc,
    `Document établi par ${COMPANY} le ${dayTime(input.generatedAt ?? new Date())}.`,
  );
  doc.end();
  return done;
}
