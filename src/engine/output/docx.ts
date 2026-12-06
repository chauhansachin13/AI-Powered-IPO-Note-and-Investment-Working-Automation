// Word export of the IC note, drawn from the shared note model.

import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { Block, NoteDoc, Run, TRow } from './noteModel';
import { EMPHASIS_FILL, HEADER_FILL, TONE_COLOR, TONE_FILL } from './noteModel';

const PAGE_W = 11906; // A4 in twips
const MARGIN = 1000;
const CONTENT_W = PAGE_W - 2 * MARGIN;
const FONT = 'Calibri';
const BASE = 19; // half-points (9.5 pt)
const SMALL = 16;

const thin = { style: BorderStyle.SINGLE, size: 2, color: 'C8C8C8' };
const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };

function runOf(r: Run, size = BASE): TextRun {
  return new TextRun({ text: r.text, bold: r.bold, italics: r.italic, color: r.tone ? TONE_COLOR[r.tone] : undefined, size: r.small ? Math.min(size, SMALL) : size, font: FONT });
}

function cellParas(c: string | Run[], size: number, bold = false): Paragraph[] {
  if (typeof c === 'string') {
    const lines = c.split('\n');
    return lines.map((l) => new Paragraph({ spacing: { before: 0, after: 0 }, children: [new TextRun({ text: l, size, bold, font: FONT })] }));
  }
  return [new Paragraph({ spacing: { before: 0, after: 0 }, children: c.map((r) => runOf({ ...r, bold: r.bold || bold }, size)) })];
}

function table(columns: string[], widths: number[], rows: TRow[], small?: boolean, header = true): Table {
  const total = widths.reduce((a, b) => a + b, 0);
  const tw = widths.map((w) => Math.round((w / total) * CONTENT_W));
  const size = small ? SMALL : BASE - 1;
  const mk = (cells: (string | Run[])[], fill: string | null, bold: boolean) =>
    new TableRow({
      cantSplit: true,
      tableHeader: bold && header,
      children: cells.map(
        (c, i) =>
          new TableCell({
            width: { size: tw[i], type: WidthType.DXA },
            shading: fill ? { type: ShadingType.CLEAR, color: 'auto', fill } : undefined,
            margins: { top: 40, bottom: 40, left: 80, right: 80 },
            children: cellParas(c, size, bold),
          }),
      ),
    });
  return new Table({
    width: { size: CONTENT_W, type: WidthType.DXA },
    columnWidths: tw,
    layout: TableLayoutType.FIXED,
    borders: { top: thin, bottom: thin, left: none, right: none, insideHorizontal: thin, insideVertical: none },
    rows: [...(header ? [mk(columns, HEADER_FILL, true)] : []), ...rows.map((r) => mk(r.cells, r.emphasis ? EMPHASIS_FILL : null, false))],
  });
}

function blockToDocx(b: Block): (Paragraph | Table)[] {
  switch (b.kind) {
    case 'title':
      return [
        new Paragraph({ heading: HeadingLevel.TITLE, spacing: { after: 60 }, children: [new TextRun({ text: b.text, bold: true, size: 34, font: FONT, color: '1A1A1A' })] }),
        new Paragraph({ spacing: { after: 40 }, children: [new TextRun({ text: b.sub, size: 26, font: FONT, color: '1F4E79' })] }),
        new Paragraph({ spacing: { after: 160 }, children: [new TextRun({ text: b.line, size: BASE, font: FONT, color: TONE_COLOR.muted })] }),
      ];
    case 'h1':
      return [new Paragraph({ heading: HeadingLevel.HEADING_1, keepNext: true, spacing: { before: 280, after: 80 }, border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: 'BFC8D4', space: 2 } }, children: [new TextRun({ text: b.text, bold: true, size: 26, font: FONT, color: '1A1A1A' })] })];
    case 'h2':
      return [new Paragraph({ heading: HeadingLevel.HEADING_2, keepNext: true, spacing: { before: 160, after: 60 }, children: [new TextRun({ text: b.text, bold: true, size: 21, font: FONT, color: '1A1A1A' })] })];
    case 'p':
      return [new Paragraph({ spacing: { before: 40, after: 80 }, children: b.runs.map((r) => runOf(r)) })];
    case 'list':
      return b.items.map((it) => new Paragraph({ bullet: { level: 0 }, spacing: { after: 40 }, children: it.map((r) => runOf(r)) }));
    case 'kv':
      return [table(['', ''], [1, 3.4], b.rows.map(([k, v]) => ({ cells: [[{ text: k, bold: true }], v] })), false, false), new Paragraph({ spacing: { after: 120 }, children: [] })];
    case 'box': {
      const fill = TONE_FILL[b.tone] ?? 'F5F7FA';
      const color = TONE_COLOR[b.tone];
      const cell = new TableCell({
        width: { size: CONTENT_W, type: WidthType.DXA },
        shading: { type: ShadingType.CLEAR, color: 'auto', fill },
        margins: { top: 80, bottom: 80, left: 120, right: 120 },
        borders: { left: { style: BorderStyle.SINGLE, size: 18, color }, top: none, bottom: none, right: none },
        children: [
          new Paragraph({ spacing: { after: 40 }, children: [new TextRun({ text: b.title, bold: true, size: BASE, font: FONT, color })] }),
          ...b.lines.map((l) => new Paragraph({ spacing: { after: 20 }, children: [new TextRun({ text: l, size: BASE - 1, font: FONT })] })),
        ],
      });
      return [new Table({ width: { size: CONTENT_W, type: WidthType.DXA }, columnWidths: [CONTENT_W], layout: TableLayoutType.FIXED, rows: [new TableRow({ cantSplit: true, children: [cell] })] }), new Paragraph({ spacing: { after: 100 }, children: [] })];
    }
    case 'table': {
      const out: (Paragraph | Table)[] = [];
      if (b.caption) out.push(new Paragraph({ keepNext: true, spacing: { before: 120, after: 40 }, children: [new TextRun({ text: b.caption, bold: true, size: BASE, font: FONT })] }));
      out.push(table(b.columns, b.widths, b.rows, b.small));
      if (b.footnote) out.push(new Paragraph({ spacing: { before: 30, after: 100 }, children: [new TextRun({ text: b.footnote, italics: true, size: SMALL, font: FONT, color: TONE_COLOR.muted })] }));
      else out.push(new Paragraph({ spacing: { after: 80 }, children: [] }));
      return out;
    }
  }
}

export async function renderNoteDocx(doc: NoteDoc): Promise<Uint8Array> {
  const children = doc.blocks.flatMap(blockToDocx);
  const d = new Document({
    creator: 'VeriIPO',
    lastModifiedBy: 'VeriIPO',
    title: doc.title,
    subject: doc.subject,
    description: `${doc.subject} generated by VeriIPO`,
    // The title and the section headings use Word's own Title and Heading styles, so the note has
    // an outline (navigation pane, screen readers, a table of contents if one is added) and the
    // styles look the same as the text does here.
    styles: {
      default: {
        document: { run: { font: FONT, size: BASE } },
        title: { run: { font: FONT, size: 34, bold: true, color: '1A1A1A' }, paragraph: { spacing: { after: 60 } } },
        heading1: { run: { font: FONT, size: 26, bold: true, color: '1A1A1A' }, paragraph: { keepNext: true, spacing: { before: 280, after: 80 } } },
        heading2: { run: { font: FONT, size: 21, bold: true, color: '1A1A1A' }, paragraph: { keepNext: true, spacing: { before: 160, after: 60 } } },
      },
    },
    sections: [
      {
        properties: { page: { size: { width: PAGE_W, height: 16838 }, margin: { top: 1100, bottom: 1000, left: MARGIN, right: MARGIN, header: 500, footer: 500 } } },
        headers: {
          default: new Header({
            children: [new Paragraph({ alignment: AlignmentType.LEFT, children: [new TextRun({ text: `${doc.headerText}    ${doc.classification}`, size: 15, font: FONT, color: TONE_COLOR.muted })] })],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.LEFT,
                children: [new TextRun({ children: [`${doc.footerText}    Page `, PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], size: 15, font: FONT, color: TONE_COLOR.muted })],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });
  const ab = await Packer.toArrayBuffer(d);
  return new Uint8Array(ab);
}
