import { htOf } from './payouts/net-price';
import { serviceVatRateBps } from './payouts/service-vat';

const euros = (cents: number) =>
  (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

/**
 * The HT, VAT rate and VAT of a VAT-inclusive prestation amount, formatted for an
 * email. Split the way the invoices split it (`htOf`, rate in force), so an email
 * never shows another figure than the invoice that follows.
 */
export function vatBreakdown(amountTtcCents: number, vatRateBps = serviceVatRateBps()) {
  const htCents = htOf(amountTtcCents, vatRateBps);
  return {
    ht: euros(htCents),
    vat: euros(Math.max(0, amountTtcCents) - htCents),
    rate: `${(vatRateBps / 100).toLocaleString('fr-FR')} %`,
  };
}
