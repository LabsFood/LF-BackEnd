import { PDF_SPEC_TIMEOUT, textOf } from '../../common/pdf/pdf.test-helpers';
import { renderShoppingListPdf, shoppingListFilename } from './shopping-list-document';

jest.setTimeout(PDF_SPEC_TIMEOUT);

const flat = (pdf: Buffer) => textOf(pdf).replace(/\s+/g, ' ');

describe('the shopping list as a PDF (MajorD 06/12)', () => {
  let text: string;

  beforeAll(async () => {
    const pdf = await renderShoppingListPdf({
      reference: 'LF-2026-0025',
      day: 'samedi 5 décembre 2026 à 14:00',
      persons: 3,
      version: 'Version finale du 3 décembre',
      budget: '100,00 € maximum, tickets de caisse refacturés au centime près',
      aisles: [
        {
          label: 'Fruits et légumes',
          lines: [
            {
              name: 'Pommes de terre grenaille',
              quantity: '500 g',
              have: '300 g déjà chez le client',
              comment: 'Bio si possible',
              reply: 'Pas trouvé en bio, je prends le classique.',
            },
            { name: 'Persil', quantity: '1 botte', optional: true },
          ],
        },
        { label: 'Épicerie', lines: [{ name: 'Lentilles corail', quantity: '500 g' }] },
      ],
      alreadyHave: ['Ail — 4 gousses'],
      providedByChef: ['Sel fin — 10 g'],
    });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    text = flat(pdf);
  });

  it('lays the lines out by aisle, in the order given, with what is left to buy', () => {
    const at = (needle: string) => text.indexOf(needle);
    expect(at('FRUITS ET LÉGUMES')).toBeGreaterThan(-1);
    expect(at('Pommes de terre grenaille')).toBeGreaterThan(at('FRUITS ET LÉGUMES'));
    expect(at('ÉPICERIE')).toBeGreaterThan(at('Pommes de terre grenaille'));
    expect(text).toContain('500 g');
    expect(text).toContain('Persil (facultatif)');
  });

  it('keeps the client’s remark, the answer and the Budget Courses', () => {
    for (const fact of [
      '300 g déjà chez le client',
      'Remarque du client : Bio si possible',
      'Réponse du batch cooker : Pas trouvé en bio',
      'BUDGET COURSES',
      '100,00 € maximum',
      'Version finale du 3 décembre',
      '3 personnes',
    ]) {
      expect(text).toContain(fact);
    }
  });

  it('sets apart what the client has and what the batch cooker brings', () => {
    expect(text).toContain('DÉJÀ CHEZ LE CLIENT');
    expect(text).toContain('Ail — 4 gousses');
    expect(text).toContain('APPORTÉ PAR LE BATCH COOKER');
    expect(text).toContain('Sel fin — 10 g');
  });

  it('names the file after the prestation', () => {
    expect(shoppingListFilename('LF-2026-0025')).toBe(
      'liste-de-courses-LF-2026-0025.pdf',
    );
  });
});
