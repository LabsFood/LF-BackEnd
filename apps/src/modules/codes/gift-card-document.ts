import {
  brandDocument,
  brandHeader,
  COLOR,
  FONT,
  footer,
  frenchSpaces,
  LOGO,
  MASCOT,
  PAGE,
  PARAGRAPH,
  TEXT,
  toBuffer,
} from '../../common/pdf/brand';
import { formatMoney } from '../payments/payment-invoice-document';

export interface GiftCardDocument {
  code: string;
  amountCents: number;
  recipientName: string;
  buyerName: string;
  message: string | null;
  expiresAt: Date;
}

const PARIS = { timeZone: 'Europe/Paris' } as const;
/** `23 juin 2027` */
export const longDay = (day: Date) =>
  day.toLocaleDateString('fr-FR', { ...PARIS, dateStyle: 'long' }).replace(/^1 /, '1er ');
/** `23/06/2027` */
export const shortDay = (day: Date) => day.toLocaleDateString('fr-FR', PARIS);
/** `100 €`: whole euros without cents. */
export const euros = (cents: number) =>
  formatMoney(cents, 'EUR').replace(/,00(?=\s)/, '');

const CARD = { width: 400, height: 235, pad: 26 };

/** The card to print or slip in an envelope (mockup validated by MajorD, 23/12). */
export function renderGiftCardPdf(card: GiftCardDocument): Promise<Buffer> {
  const doc = brandDocument({
    Title: `Carte cadeau pour ${card.recipientName}`,
    Author: 'Lab’s Food',
    Subject: 'Carte cadeau Lab’s Food',
  });
  const done = toBuffer(doc);
  brandHeader(doc, 'Carte cadeau', euros(card.amountCents));

  doc
    .font(FONT.strong)
    .fontSize(22)
    .fillColor(COLOR.navy)
    .text(`Une carte cadeau pour ${card.recipientName}`, PAGE.left, 130, {
      ...TEXT,
      width: PAGE.width,
    });
  doc
    .font(FONT.text)
    .fontSize(11)
    .fillColor(COLOR.inkMid)
    .text(`De la part de ${card.buyerName}`, PAGE.left, doc.y + 6, {
      ...TEXT,
      width: PAGE.width,
    });
  if (card.message) {
    doc.fillColor(COLOR.ink).text(frenchSpaces(card.message), PAGE.left, doc.y + 14, {
      ...PARAGRAPH,
      width: PAGE.width,
      lineGap: 2,
    });
  }

  const x = PAGE.left + (PAGE.width - CARD.width) / 2;
  const y = doc.y + 26;
  const inner = CARD.width - CARD.pad * 2;
  doc.save();
  doc.roundedRect(x, y, CARD.width, CARD.height, 20).clip();
  doc.rect(x, y, CARD.width, CARD.height).fill(COLOR.navy);
  doc.opacity(0.35);
  doc.image(MASCOT, x + CARD.width - 165, y + 28, { height: 180 });
  doc.opacity(1);
  doc.restore();
  doc.image(LOGO, x + CARD.pad, y + CARD.pad - 4, { height: 30 });
  doc
    .font(FONT.strong)
    .fontSize(9)
    .fillColor('#FFFFFF')
    .text('Carte cadeau', x + CARD.pad, y + CARD.pad + 4, {
      ...TEXT,
      width: inner,
      align: 'right',
    });
  doc
    .font(FONT.strong)
    .fontSize(40)
    .fillColor(COLOR.terra)
    .text(euros(card.amountCents), x + CARD.pad, y + 122, { ...TEXT, width: inner });
  doc
    .font(FONT.mono)
    .fontSize(14)
    .fillColor('#FFFFFF')
    .text(card.code, x + CARD.pad, y + CARD.height - 46, { ...TEXT, width: inner });
  doc
    .font(FONT.text)
    .fontSize(8)
    .text('Expire le', x + CARD.pad, y + CARD.height - 56, {
      ...TEXT,
      width: inner,
      align: 'right',
    });
  doc
    .font(FONT.mono)
    .fontSize(11)
    .text(shortDay(card.expiresAt), x + CARD.pad, y + CARD.height - 43, {
      ...TEXT,
      width: inner,
      align: 'right',
    });

  doc.font(FONT.text).fontSize(10.5).fillColor(COLOR.ink);
  doc.text(
    frenchSpaces(
      'Rendez-vous sur www.labsfood.fr, choisissez votre batch cooker et saisissez ce code ' +
        'au moment de réserver. La carte se déduit du prix TTC de vos sessions, en une ou ' +
        `plusieurs fois, jusqu’au ${longDay(card.expiresAt)}. Elle n’est pas échangeable ` +
        'contre de l’argent.',
    ),
    PAGE.left,
    y + CARD.height + 28,
    { ...PARAGRAPH, width: PAGE.width, lineGap: 3 },
  );
  doc
    .font(FONT.strong)
    .fontSize(12)
    .fillColor(COLOR.navy)
    .text('We create what you love!', PAGE.left, doc.y + 20, {
      ...TEXT,
      width: PAGE.width,
    });
  footer(doc, 'Lab’s Food · Batch cooking à domicile · www.labsfood.fr');
  doc.end();
  return done;
}
