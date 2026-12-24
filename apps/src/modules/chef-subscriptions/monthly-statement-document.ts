import {
  brandDocument,
  brandHeader,
  COLOR,
  FONT,
  footer,
  frenchSpaces,
  label,
  PAGE,
  panel,
  rule,
  section,
  TEXT,
  toBuffer,
} from '../../common/pdf/brand';
import { formatMoney } from '../payments/payment-invoice-document';
import { firstDay, type StatementSnapshot } from './domain/monthly-statement.rules';

const AMOUNT_WIDTH = 145;

const day = (iso: string) => {
  const text = new Date(iso).toLocaleDateString('fr-FR', {
    timeZone: 'Europe/Paris',
    dateStyle: 'long',
  });
  return text.replace(/^1 /, '1er ');
};

/** `décembre 2026`. */
export const monthLabel = (month: string) =>
  firstDay(month).toLocaleDateString('fr-FR', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  });

/** « de décembre », « d’avril ». */
const ofMonth = (month: string) => {
  const text = monthLabel(month);
  return /^[ao]/.test(text) ? `d’${text}` : `de ${text}`;
};

const percent = (bps: number) =>
  `${(bps / 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %`;
const money = (cents: number) => formatMoney(cents, 'EUR');
const less = (cents: number) => `− ${money(cents)}`;

/** `numbers`: the invoice of each charge, by id, when it is known. */
export function renderMonthlyStatementPdf(
  s: StatementSnapshot,
  numbers: ReadonlyMap<string, string>,
): Promise<Buffer> {
  const name = monthLabel(s.month);
  const title = `Relevé ${ofMonth(s.month)}`;
  const doc = brandDocument({
    Title: title,
    Author: 'Lab’s Food',
    Subject: `Relevé mensuel de ${s.chef.name}`,
  });
  const done = toBuffer(doc);

  const line = (
    text: string,
    amount: string,
    { sub, total = false }: { sub?: string; total?: boolean } = {},
  ) => {
    const y = doc.y;
    const left = PAGE.width - AMOUNT_WIDTH;
    doc
      .font(total ? FONT.strong : FONT.text)
      .fontSize(total ? 13 : 10)
      .fillColor(total ? COLOR.navy : COLOR.ink)
      .text(text, PAGE.left, y, { ...TEXT, width: left })
      .text(amount, PAGE.left + left, y, {
        ...TEXT,
        width: AMOUNT_WIDTH,
        align: 'right',
      });
    if (sub) small(sub, y + 14);
    doc.y = y + (total ? 23 : 20) + (sub ? 13 : 0);
  };
  const small = (text: string, y: number) =>
    doc
      .font(FONT.text)
      .fontSize(8.5)
      .fillColor(COLOR.inkSoft)
      .text(text, PAGE.left, y, { ...TEXT, width: PAGE.width - AMOUNT_WIDTH });
  const heading = (text: string) => {
    doc.y += 20;
    label(doc, text, COLOR.terra);
    doc.y += 8;
  };
  const total = (text: string, cents: number) => {
    rule(doc, doc.y);
    doc.y += 9;
    line(text, money(cents), { total: true });
  };

  brandHeader(doc, 'Relevé mensuel', name.charAt(0).toUpperCase() + name.slice(1));
  doc.y = 122;
  label(doc, `Établi le ${day(s.issuedAt)}`, COLOR.terra);
  doc.y += 6;
  doc
    .font(FONT.display)
    .fontSize(22)
    .fillColor(COLOR.navy)
    .text(title, PAGE.left, doc.y, TEXT);
  doc.y += 2;
  doc
    .font(FONT.text)
    .fontSize(10)
    .fillColor(COLOR.inkMid)
    .text('Vos prestations, notre commission et votre abonnement', TEXT);

  const { sessions, subscription } = s;
  const last = subscription.at(-1);
  doc.y += 16;
  panel(doc, COLOR.cream, COLOR.inkSoft, [
    {
      label: 'Batch cooker',
      value: [s.chef.name, s.chef.siren && `SIREN ${s.chef.siren}`, s.chef.address]
        .filter(Boolean)
        .join('\n'),
      strong: true,
    },
    { label: 'Palier', value: last ? last.tierLabel : 'Sans abonnement' },
  ]);

  heading('Vos prestations');
  if (sessions.count === 0) {
    line('Aucune prestation versée ce mois-ci', money(0));
  } else {
    line(
      sessions.count === 1
        ? '1 prestation, payée par votre client'
        : `${sessions.count} prestations, payées par vos clients`,
      money(sessions.amountTtcCents),
      { sub: 'Prix TTC' },
    );
    for (const vat of sessions.vat) {
      line(`TVA ${percent(vat.rateBps)}`, less(vat.amountCents));
    }
    for (const c of sessions.commissions) {
      line('Commission Lab’s Food', less(c.commissionCents), {
        sub: `${percent(c.rateBps)} du prix HT (${money(c.amountHtCents)})`,
      });
    }
    if (sessions.discountHtCents) {
      line('Réductions offertes par Lab’s Food', `+ ${money(sessions.discountHtCents)}`, {
        sub: 'Codes promo de vos clients : votre net ne change pas',
      });
    }
    if (sessions.cesuFeeCents > 0) line('Frais CESU', less(sessions.cesuFeeCents));
    total('Net versé', sessions.netCents);
  }

  if (subscription.length > 0) {
    heading('Votre abonnement');
    for (const c of subscription) {
      line(
        `Palier ${c.tierLabel}, ` +
          (c.plan === 'committed' ? 'engagement de 12 mois' : 'sans engagement'),
        money(c.amountHtCents),
        { sub: 'Prix HT' },
      );
      line(`TVA ${percent(c.vatRateBps)}`, money(c.amountVatCents));
    }
    total(
      'Total TTC',
      subscription.reduce((cents, c) => cents + c.amountTtcCents, 0),
    );
    for (const c of subscription) {
      const number = numbers.get(c.id);
      small(
        `Payé par carte le ${day(c.paidAt)}${number ? `, facture ${number}` : ''}`,
        doc.y - 2,
      );
      doc.y += 4;
    }
    doc.y += 10;
  }

  const paidOut = sessions.count > 0;
  section(
    doc,
    'À savoir',
    frenchSpaces(
      'Ce relevé est un récapitulatif : il ne vaut pas facture. ' +
        (paidOut
          ? 'La commission est déjà déduite du net versé, vous n’avez rien à régler. '
          : '') +
        `Pour votre comptabilité, utilisez ${[
          subscription.length > 0 && 'votre facture d’abonnement',
          paidOut && 'vos autofactures',
        ]
          .filter(Boolean)
          .join(' et ')}.`,
    ),
  );
  footer(doc, `Lab’s Food · relevé ${ofMonth(s.month)} · ${s.chef.name}`);
  doc.end();
  return done;
}
