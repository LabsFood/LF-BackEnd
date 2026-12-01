import { existsSync } from 'node:fs';

import { PDF_SPEC_TIMEOUT, textOf } from '../../common/pdf/pdf.test-helpers';
import {
  cgvPath,
  renderDeboursMandatePdf,
  renderWithdrawalFormPdf,
} from './contract-documents';
import { CONTRACT_TERMS } from './domain/contract.rules';

jest.setTimeout(PDF_SPEC_TIMEOUT);

/** PDF text, with line breaks and runs of spaces read as one space. */
const flat = (pdf: Buffer) => textOf(pdf).replace(/\s+/g, ' ');

describe('renderWithdrawalFormPdf', () => {
  it('is the Annexe 1 form, pre-filled with the booking', async () => {
    const pdf = await renderWithdrawalFormPdf({
      reference: 'LF-2026-0042',
      chefName: 'Marie Dupont EI',
      bookedOn: new Date('2026-11-28T23:30:00.000Z'),
      clientName: 'Sophie Martin',
      clientAddress: '3 rue des Lilas, 93100 Montreuil',
    });
    const text = flat(pdf);

    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    for (const fact of [
      'Formulaire de rétractation',
      'Je vous notifie par la présente ma rétractation',
      'retractation@labsfood.fr',
      // The model form names the professional's geographic address (R.221-1).
      '200 rue de la Croix Nivert, 75015 Paris',
      'LF-2026-0042',
      'Marie Dupont EI',
      'Sophie Martin',
      '3 rue des Lilas, 93100 Montreuil',
      // The Paris day: 23:30 UTC on the 28th is the 29th there.
      '29 novembre 2026',
      'quatorze jours',
    ]) {
      expect(text).toContain(fact);
    }
  });
});

describe('renderDeboursMandatePdf', () => {
  let text: string;
  const input = {
    reference: 'LF-2026-0042',
    clientName: 'Sophie Martin',
    chefName: 'Marie Dupont EI',
    chefSiren: '443061841',
    startsAt: new Date('2026-12-10T08:00:00.000Z'),
    address: '3 rue des Lilas, 93100 Montreuil',
    meals: ['Dahl de lentilles', 'Gratin dauphinois'],
    shopping: [
      { aisle: 'Épicerie', lines: ['Lentilles corail — 500 g'] },
      {
        aisle: 'Fruits et légumes',
        lines: ['Pommes de terre — 2 kg', 'Persil — 1 botte (facultatif)'],
      },
    ],
    acceptedAt: new Date('2026-12-01T09:15:00.000Z'),
    version: '1.0',
  };

  // Rendered once: a PDF with embedded fonts is the slow part of the suite.
  beforeAll(async () => {
    text = flat(await renderDeboursMandatePdf(input));
  });

  it('names the parties, the designated buyer, the prestation and the acceptance as signature', () => {
    for (const fact of [
      'Mandat de débours',
      'Sophie Martin',
      "LAB'S FOOD - BATCHCOOKING",
      'RCS Paris 131 895 203',
      'Marie Dupont EI',
      '443061841',
      'Dahl de lentilles',
      'Lentilles corail — 500 g',
      'au centime près',
      'article 1994 du Code civil',
      '1 décembre 2026',
      'version 1.0',
      'vaut signature',
    ]) {
      expect(text).toContain(fact);
    }
  });

  it('lists the shopping by aisle, in the order given, optional lines marked', () => {
    const at = (needle: string) => text.toLowerCase().indexOf(needle.toLowerCase());
    expect(at('Épicerie')).toBeGreaterThan(at('Liste de Courses'));
    expect(at('Lentilles corail')).toBeGreaterThan(at('Épicerie'));
    expect(at('Fruits et légumes')).toBeGreaterThan(at('Lentilles corail'));
    expect(at('Pommes de terre')).toBeGreaterThan(at('Fruits et légumes'));
    expect(at('Épicerie')).toBeGreaterThan(-1);
    expect(text).toContain('(facultatif)');
  });

  it('says a purchase follows the list, in the nearest format (model 2.1)', () => {
    for (const fact of [
      'CONFORMITÉ DES ACHATS',
      'format disponible le plus proche',
      '150 g de riz',
      'produit équivalent',
    ]) {
      expect(text).toContain(fact);
    }
  });

  it('keeps a 2.0 mandate as its client accepted it', async () => {
    const groceries = {
      budgetCents: 10_000,
      mandateVersion: '2.0',
      card: null,
      holdPlacedAt: null,
      holdExpiresAt: null,
    };
    const old = flat(await renderDeboursMandatePdf({ ...input, groceries }));
    expect(old).not.toContain('CONFORMITÉ DES ACHATS');
    const current = flat(
      await renderDeboursMandatePdf({
        ...input,
        groceries: { ...groceries, mandateVersion: '2.1' },
      }),
    );
    expect(current).toContain('CONFORMITÉ DES ACHATS');
  });

  it('says where the list is while it does not exist yet', async () => {
    const text = flat(await renderDeboursMandatePdf({ ...input, shopping: [] }));
    expect(text).toContain('Liste de Courses');
    expect(text).toContain('pas encore établie');
  });
});

describe('cgvPath', () => {
  it('ships the PDF of the CGV version in force (to be dropped in by legal)', () => {
    expect(existsSync(cgvPath(CONTRACT_TERMS.version))).toBe(true);
  });
});
