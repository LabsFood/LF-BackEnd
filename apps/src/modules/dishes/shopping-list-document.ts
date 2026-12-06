import {
  brandDocument,
  brandHeader,
  COLOR,
  FONT,
  label,
  PAGE,
  panel,
  TEXT,
  toBuffer,
} from '../../common/pdf/brand';

/**
 * The Liste de Courses as a PDF (MajorD 06/12), in place of the `.txt` the spaces
 * exported: the same list for the client and the batch cooker, ready to print and
 * tick in store. One block per aisle in store order, a box per line; what the
 * client already has and what the batch cooker brings are set apart, unboxed.
 */
export interface ShoppingListDocumentInput {
  reference: string;
  /** The prestation's day, as printed: "vendredi 20 novembre 2026 à 9 h". */
  day: string;
  persons: number | null;
  /** "Version finale du 18 novembre", "Version 2 envoyée le 17 novembre"… */
  version: string | null;
  /** The Budget Courses, when the batch cooker shops and a card is saved. */
  budget: string | null;
  aisles: { label: string; lines: ListLineInput[] }[];
  /** Lines the client said they have, whole. */
  alreadyHave: string[];
  /** Lines the batch cooker brings (salt, oil…): never bought for the client. */
  providedByChef: string[];
}

export interface ListLineInput {
  name: string;
  /** What is left to buy, as printed: "500 g". */
  quantity: string;
  optional?: boolean;
  /** "300 g déjà chez le client". */
  have?: string | null;
  /** The client's word on the line, and the batch cooker's answer. */
  comment?: string | null;
  reply?: string | null;
}

const BOX = 9;
const QTY_WIDTH = 110;

export function renderShoppingListPdf(input: ShoppingListDocumentInput): Promise<Buffer> {
  const doc = brandDocument({
    Title: `Liste de courses ${input.reference}`,
    Author: "Lab's Food",
    Subject: 'Liste de Courses',
  });
  const done = toBuffer(doc);

  brandHeader(doc, 'Liste de Courses', input.reference);
  doc.y = 122;
  label(doc, 'Prestation', COLOR.terra);
  doc.y += 6;
  doc
    .font(FONT.display)
    .fontSize(22)
    .fillColor(COLOR.navy)
    .text('Liste de Courses', PAGE.left, doc.y, { ...TEXT, width: PAGE.width });
  doc.y += 8;

  panel(doc, COLOR.cream, COLOR.inkSoft, [
    { label: 'Date', value: input.day, strong: true },
    ...(input.persons
      ? [
          {
            label: 'Personnes',
            value: `${input.persons} ${input.persons > 1 ? 'personnes' : 'personne'}`,
          },
        ]
      : []),
    ...(input.version ? [{ label: 'Version', value: input.version }] : []),
    ...(input.budget
      ? [{ label: 'Budget Courses', value: input.budget, strong: true }]
      : []),
  ]);

  if (!input.aisles.length) {
    doc.y += 24;
    doc
      .font(FONT.text)
      .fontSize(10.5)
      .fillColor(COLOR.inkMid)
      .text(
        'Rien à acheter : tout est déjà chez le client ou apporté par le batch cooker.',
        {
          ...TEXT,
          width: PAGE.width,
        },
      );
  }

  for (const aisle of input.aisles) {
    doc.y += 20;
    ensureRoom(doc, 60);
    label(doc, aisle.label, COLOR.terra);
    doc.y += 4;
    for (const line of aisle.lines) lineRow(doc, line);
  }

  aside(doc, 'Déjà chez le client', input.alreadyHave);
  aside(doc, 'Apporté par le batch cooker', input.providedByChef);

  doc.end();
  return done;
}

/** A line never splits across pages: start a new one when it would not fit. */
function ensureRoom(doc: PDFKit.PDFDocument, height: number) {
  if (doc.y > PAGE.height - 60 - height) {
    doc.addPage();
    doc.y = 60;
  }
}

function lineRow(doc: PDFKit.PDFDocument, line: ListLineInput) {
  const notes = [
    line.have,
    line.comment && `Remarque du client : ${line.comment}`,
    line.reply && `Réponse du batch cooker : ${line.reply}`,
  ].filter((note): note is string => Boolean(note));
  ensureRoom(doc, 22 + notes.length * 12);

  const top = doc.y + 6;
  const nameX = PAGE.left + BOX + 10;
  const nameWidth = PAGE.width - BOX - 10 - QTY_WIDTH - 8;
  doc
    .lineWidth(1)
    .strokeColor(COLOR.inkSoft)
    .roundedRect(PAGE.left, top + 1.5, BOX, BOX, 2)
    .stroke();
  doc
    .font(FONT.text)
    .fontSize(10.5)
    .fillColor(COLOR.ink)
    .text(`${line.name}${line.optional ? ' (facultatif)' : ''}`, nameX, top, {
      ...TEXT,
      width: nameWidth,
    });
  const nameBottom = doc.y;
  doc
    .font(FONT.text)
    .fontSize(10.5)
    .fillColor(COLOR.navy)
    .text(line.quantity, PAGE.left + PAGE.width - QTY_WIDTH, top, {
      ...TEXT,
      width: QTY_WIDTH,
      align: 'right',
    });
  doc.y = Math.max(nameBottom, doc.y);
  for (const note of notes) {
    doc
      .font(FONT.text)
      .fontSize(8.5)
      .fillColor(COLOR.inkMid)
      .text(note, nameX, doc.y + 1, { ...TEXT, width: nameWidth });
  }
  doc
    .lineWidth(0.5)
    .strokeColor(COLOR.rule)
    .moveTo(PAGE.left, doc.y + 5)
    .lineTo(PAGE.left + PAGE.width, doc.y + 5)
    .stroke();
  doc.y += 5;
}

function aside(doc: PDFKit.PDFDocument, title: string, lines: string[]) {
  if (!lines.length) return;
  doc.y += 22;
  ensureRoom(doc, 40);
  label(doc, title, COLOR.inkSoft);
  doc.y += 4;
  doc
    .font(FONT.text)
    .fontSize(9.5)
    .fillColor(COLOR.inkMid)
    .text(lines.join('\n'), PAGE.left, doc.y, { ...TEXT, width: PAGE.width, lineGap: 2 });
}

/** `liste-de-courses-LF-2026-0025.pdf` */
export const shoppingListFilename = (reference: string) =>
  `liste-de-courses-${reference}.pdf`;
