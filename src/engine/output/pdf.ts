// PDF export of the IC note (pdfmake document definition), drawn from the shared note model.
// The platform renders the definition: pdfmake with file fonts in Node, the bundled virtual
// font store in the browser.

import type { Block, NoteDoc, Run, TRow } from './noteModel';
import { EMPHASIS_FILL, HEADER_FILL, TONE_COLOR, TONE_FILL } from './noteModel';
import { platform } from '../platform';

const hex = (c: string) => `#${c}`;
const BASE = 8.8;
const SMALL = 7.4;

function runs(rs: Run[], size = BASE): any[] {
  return rs.map((r) => ({ text: r.text, bold: !!r.bold, italics: !!r.italic, color: r.tone ? hex(TONE_COLOR[r.tone]) : undefined, fontSize: r.small ? Math.min(size, SMALL) : size }));
}

function cell(c: string | Run[], size: number, bold = false, fill?: string): any {
  const base = typeof c === 'string' ? { text: c, bold } : { text: runs(c, size).map((x) => ({ ...x, bold: x.bold || bold })) };
  return { ...base, fontSize: size, fillColor: fill ? hex(fill) : undefined };
}

const tableLayout = {
  hLineWidth: (i: number, node: any) => (i === 0 || i === 1 || i === node.table.body.length ? 0.7 : 0.3),
  vLineWidth: () => 0,
  hLineColor: () => '#C8C8C8',
  paddingLeft: () => 4,
  paddingRight: () => 4,
  paddingTop: () => 2.2,
  paddingBottom: () => 2.2,
};

function tableDef(columns: string[], widths: number[], rows: TRow[], small?: boolean, header = true): any {
  const size = small ? SMALL : BASE - 0.4;
  const total = widths.reduce((a, b) => a + b, 0);
  const body = [
    ...(header ? [columns.map((c) => cell(c, size, true, HEADER_FILL))] : []),
    ...rows.map((r) => r.cells.map((c) => cell(c, size, false, r.emphasis ? EMPHASIS_FILL : undefined))),
  ];
  return { table: { headerRows: header ? 1 : 0, dontBreakRows: true, widths: widths.map((w) => `${((w / total) * 100).toFixed(2)}%`), body }, layout: tableLayout };
}

function blockDef(b: Block): any[] {
  switch (b.kind) {
    case 'title':
      return [
        { text: b.text, fontSize: 17, bold: true, margin: [0, 0, 0, 3] },
        { text: b.sub, fontSize: 13, color: hex('1F4E79'), margin: [0, 0, 0, 2] },
        { text: b.line, fontSize: BASE, color: hex(TONE_COLOR.muted), margin: [0, 0, 0, 8] },
      ];
    case 'h1':
      return [
        {
          stack: [
            { text: b.text, fontSize: 12.5, bold: true, margin: [0, 12, 0, 2] },
            { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 495, y2: 0, lineWidth: 0.6, lineColor: '#BFC8D4' }], margin: [0, 0, 0, 4] },
          ],
          unbreakable: true,
        },
      ];
    case 'h2':
      return [{ text: b.text, fontSize: 10.5, bold: true, margin: [0, 8, 0, 3] }];
    case 'p':
      return [{ text: runs(b.runs), margin: [0, 1, 0, 4], lineHeight: 1.15 }];
    case 'list':
      return [{ ul: b.items.map((it) => ({ text: runs(it) })), margin: [0, 0, 0, 4] }];
    case 'kv':
      return [{ ...tableDef(['', ''], [1, 3.4], b.rows.map(([k, v]) => ({ cells: [[{ text: k, bold: true }], v] })), false, false), margin: [0, 0, 0, 8] }];
    case 'box':
      return [
        {
          table: {
            widths: ['*'],
            body: [[{ stack: [{ text: b.title, bold: true, color: hex(TONE_COLOR[b.tone]), margin: [0, 0, 0, 2] }, ...b.lines.map((l) => ({ text: l, fontSize: BASE - 0.4, margin: [0, 0, 0, 1] }))], fillColor: hex(TONE_FILL[b.tone] ?? 'F5F7FA') }]],
          },
          layout: { hLineWidth: () => 0, vLineWidth: (i: number) => (i === 0 ? 2.5 : 0), vLineColor: () => hex(TONE_COLOR[b.tone]), paddingLeft: () => 7, paddingRight: () => 6, paddingTop: () => 4, paddingBottom: () => 4 },
          margin: [0, 2, 0, 8],
          unbreakable: true,
        },
      ];
    case 'table': {
      const out: any[] = [];
      const t = tableDef(b.columns, b.widths, b.rows, b.small);
      if (b.caption) out.push({ text: b.caption, bold: true, margin: [0, 5, 0, 2], keepWithNext: true });
      out.push({ ...t, margin: [0, 0, 0, b.footnote ? 1 : 6] });
      if (b.footnote) out.push({ text: b.footnote, italics: true, fontSize: SMALL, color: hex(TONE_COLOR.muted), margin: [0, 1, 0, 6] });
      return out;
    }
  }
}

export function noteDocDefinition(doc: NoteDoc): any {
  return {
    pageSize: 'A4',
    pageMargins: [50, 52, 50, 46],
    info: { title: doc.title, creator: 'VeriIPO', subject: 'Draft Investment Committee note' },
    defaultStyle: { font: 'Roboto', fontSize: BASE, color: '#1A1A1A', lineHeight: 1.1 },
    header: () => ({ columns: [{ text: doc.headerText }, { text: doc.classification, alignment: 'right', bold: true }], margin: [50, 24, 50, 0], fontSize: 7.2, color: hex(TONE_COLOR.muted) }),
    footer: (current: number, count: number) => ({ columns: [{ text: doc.footerText }, { text: `Page ${current} of ${count}`, alignment: 'right' }], margin: [50, 14, 50, 0], fontSize: 7.2, color: hex(TONE_COLOR.muted) }),
    content: doc.blocks.flatMap(blockDef),
  };
}

export async function renderNotePdf(doc: NoteDoc): Promise<Uint8Array> {
  const p = platform();
  if (!p.renderPdf) throw new Error('PDF rendering is not available on this platform');
  return p.renderPdf(noteDocDefinition(doc));
}
