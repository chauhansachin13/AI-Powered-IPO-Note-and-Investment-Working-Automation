// All exports for a case result, for the exporting user's role. The same function serves the
// browser (downloads) and the CLI (files on disk). Sources are never modified: each export is a
// new file named with the case version.

import type { CaseResult } from '../pipeline';
import { buildNoteDoc, type ExportUser } from './noteModel';
import { renderNoteDocx } from './docx';
import { renderNotePdf } from './pdf';
import { buildIpoWorkingXlsx } from './xlsx';
import { buildAuditExport, eventsCsv, exceptionsCsv } from './audit';
import { sha256Hex } from '../util/hash';
import type { VersionComparison } from '../review/compare';

export interface OutputFile {
  kind: 'ipo-working' | 'ic-note-docx' | 'ic-note-pdf' | 'exception-report' | 'audit-json' | 'audit-events';
  name: string;
  mime: string;
  bytes: Uint8Array;
  sha256: string;
}

export type OutputKind = OutputFile['kind'];
export const ALL_OUTPUTS: OutputKind[] = ['ipo-working', 'ic-note-docx', 'ic-note-pdf', 'exception-report', 'audit-json', 'audit-events'];

const enc = new TextEncoder();

/** `comparison`: two versions compared on the Audit screen, written into the audit export. */
export async function generateOutputs(result: CaseResult, user: ExportUser, generatedAt: string, kinds: OutputKind[] = ALL_OUTPUTS, o: { comparison?: VersionComparison } = {}): Promise<OutputFile[]> {
  const issuer = typeof result.fields['issuer.name']?.value === 'string' ? (result.fields['issuer.name'].value as string) : 'Issuer';
  const stem = `${issuer.replace(/[^A-Za-z0-9]+/g, '_').replace(/_+$/, '')}_${result.params.appraisalDate}_v${result.version}`;
  const out: OutputFile[] = [];
  const add = async (kind: OutputKind, name: string, mime: string, bytes: Uint8Array) => out.push({ kind, name, mime, bytes, sha256: await sha256Hex(bytes) });
  const want = new Set(kinds);
  if (want.has('ipo-working')) await add('ipo-working', `IPO_Working_${stem}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', await buildIpoWorkingXlsx(result, user, generatedAt));
  if (want.has('ic-note-docx') || want.has('ic-note-pdf')) {
    const doc = buildNoteDoc(result, user, generatedAt);
    if (want.has('ic-note-docx')) await add('ic-note-docx', `${doc.fileStem}.docx`, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', await renderNoteDocx(doc));
    if (want.has('ic-note-pdf')) await add('ic-note-pdf', `${doc.fileStem}.pdf`, 'application/pdf', await renderNotePdf(doc));
  }
  if (want.has('exception-report')) await add('exception-report', `Exception_Report_${stem}.csv`, 'text/csv', enc.encode(exceptionsCsv(result, user)));
  if (want.has('audit-json')) {
    const name = o.comparison ? `Audit_Export_${stem}_compare_v${o.comparison.from}_v${o.comparison.to}.json` : `Audit_Export_${stem}.json`;
    await add('audit-json', name, 'application/json', enc.encode(JSON.stringify(await buildAuditExport(result, user, generatedAt, o.comparison), null, 2)));
  }
  if (want.has('audit-events')) await add('audit-events', `Audit_Events_${stem}.csv`, 'text/csv', enc.encode(eventsCsv(result, user)));
  return out;
}
