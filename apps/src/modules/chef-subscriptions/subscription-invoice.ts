import {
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
import { formatMoney } from '../payments/payment-invoice-document';

/** The invoice of one month of subscription, frozen when it is paid. */
export interface SubscriptionInvoiceSnapshot {
  number: string;
  /** ISO instants: the snapshot lives in a JSON column. */
  paidAt: string;
  periodStart: string;
  periodEnd: string;
  tierLabel: string;
  plan: 'committed' | 'monthly';
  monthlyTtcCents: number;
  /** Unused days of the former tier, taken off. */
  creditTtcCents: number;
  amountTtcCents: number;
  amountHtCents: number;
  amountVatCents: number;
  vatRateBps: number;
  buyer: {
    name: string;
    siren: string | null;
    address: string | null;
    vatNumber: string | null;
  };
  seller: {
    name: string;
    siren: string | null;
    address: string | null;
    vatNumber: string | null;
    /** « Lab’s Food est le nom commercial de … ». */
    legalMention: string;
  };
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('fr-FR', {
    timeZone: 'Europe/Paris',
    dateStyle: 'long',
  });

const lines = (...values: (string | null)[]) => values.filter(Boolean).join('\n');

export function renderSubscriptionInvoicePdf(
  s: SubscriptionInvoiceSnapshot,
): Promise<Buffer> {
  const doc = brandDocument({
    Title: `Facture ${s.number}`,
    Author: s.seller.name,
    Subject: `Abonnement ${s.tierLabel} de ${s.buyer.name}`,
  });
  const done = toBuffer(doc);
  const money = (cents: number) => formatMoney(cents, 'EUR');
  const rate = (s.vatRateBps / 100).toLocaleString('fr-FR', {
    maximumFractionDigits: 2,
  });

  brandHeader(doc, 'Facture', s.number);
  doc.y = 122;
  label(doc, `Émise le ${day(s.paidAt)}`, COLOR.terra);
  doc.y += 6;
  doc
    .font(FONT.display)
    .fontSize(22)
    .fillColor(COLOR.navy)
    .text(`Abonnement ${s.tierLabel}`, PAGE.left, doc.y, TEXT);
  doc.y += 2;
  doc
    .font(FONT.text)
    .fontSize(10)
    .fillColor(COLOR.inkMid)
    .text(`Du ${day(s.periodStart)} au ${day(s.periodEnd)}`, TEXT);

  doc.y += 16;
  panel(doc, COLOR.cream, COLOR.inkSoft, [
    {
      label: 'Vendeur',
      value: lines(
        s.seller.name,
        s.seller.siren && `SIREN ${s.seller.siren}`,
        s.seller.vatNumber && `TVA ${s.seller.vatNumber}`,
        s.seller.address,
      ),
      strong: true,
    },
    {
      label: 'Client',
      value: lines(
        s.buyer.name,
        s.buyer.siren && `SIREN ${s.buyer.siren}`,
        s.buyer.vatNumber && `TVA ${s.buyer.vatNumber}`,
        s.buyer.address,
      ),
    },
  ]);

  doc.y += 18;
  label(doc, 'Détail', COLOR.terra);
  doc.y += 6;
  panel(doc, COLOR.cream, COLOR.inkSoft, [
    {
      label: 'Abonnement',
      value:
        `Palier ${s.tierLabel}, ` +
        `${s.plan === 'committed' ? 'engagement de 12 mois' : 'sans engagement'} · ` +
        `${money(s.monthlyTtcCents)} TTC par mois`,
    },
    ...(s.creditTtcCents > 0
      ? [
          {
            label: 'Déduction',
            value: `Jours non utilisés du palier précédent · −${money(s.creditTtcCents)} TTC`,
          },
        ]
      : []),
    { label: 'Total HT', value: money(s.amountHtCents) },
    { label: `TVA ${rate} %`, value: money(s.amountVatCents) },
    { label: 'Total TTC', value: money(s.amountTtcCents), strong: true },
  ]);

  section(
    doc,
    'Règlement',
    `Payée par carte bancaire le ${day(s.paidAt)}. ${s.seller.legalMention}`,
  );
  footer(doc, `${s.seller.name} · facture ${s.number} · ${s.buyer.name}`);
  doc.end();
  return done;
}
