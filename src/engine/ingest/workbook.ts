// Spreadsheet inputs (exposure summaries, previous workings) are read into a plain grid with
// cell addresses, so extracted values can cite "Sheet!B7".

import ExcelJS from 'exceljs';

export interface WbCell {
  c: number;
  addr: string;
  v: string | number | boolean | null;
  text: string;
  numFmt?: string;
}
export interface WbRow {
  r: number;
  cells: WbCell[];
}
export interface WbSheet {
  name: string;
  rows: WbRow[];
}
export interface WorkbookData {
  kind: 'workbook';
  /** read from a PowerPoint deck: each sheet is a slide */
  slides?: boolean;
  sheets: WbSheet[];
  creator?: string | null;
  modified?: string | null;
}

function cellValue(v: ExcelJS.CellValue): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const o = v as any;
  if ('result' in o) return cellValue(o.result);
  if ('richText' in o) return (o.richText as { text: string }[]).map((t) => t.text).join('');
  if ('text' in o) return String(o.text);
  return String(v);
}

export async function readWorkbook(bytes: Uint8Array): Promise<WorkbookData> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const sheets: WbSheet[] = [];
  wb.eachSheet((ws) => {
    const rows: WbRow[] = [];
    ws.eachRow({ includeEmpty: false }, (row, r) => {
      const cells: WbCell[] = [];
      row.eachCell({ includeEmpty: false }, (cell, c) => {
        const v = cellValue(cell.value);
        if (v === null || v === '') return;
        cells.push({ c, addr: cell.address, v, text: typeof v === 'number' ? String(v) : String(v).trim(), numFmt: cell.numFmt || undefined });
      });
      if (cells.length) rows.push({ r, cells });
    });
    sheets.push({ name: ws.name, rows });
  });
  return {
    kind: 'workbook',
    sheets,
    creator: wb.creator ?? null,
    modified: wb.modified ? new Date(wb.modified).toISOString() : null,
  };
}

/** Plain text rendering of a workbook (search, previews, audit). */
export function workbookText(wb: WorkbookData): string {
  return wb.sheets
    .map((s) => `## ${s.name}\n` + s.rows.map((r) => r.cells.map((c) => c.text).join(' | ')).join('\n'))
    .join('\n\n');
}
