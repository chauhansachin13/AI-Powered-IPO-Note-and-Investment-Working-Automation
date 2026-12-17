// A renderer-neutral model of the IC note: the Word and PDF exports both draw the same blocks,
// so the two files always carry the same content, labels and citations. Masking for the
// exporting user's role is applied before the model is built.

import type { Citation, Confidentiality, ContentLabel, NoteItem, NoteTable, Role, SourceDocument } from '../types';
import type { CaseResult } from '../pipeline';
import { AccessIndex, canSee, classificationFor, maskNote, maskText, ROLE_LABELS } from '../security/access';
import { DOC_TYPE_LABELS } from '../catalog/sources';
import { fmtDate, fmtDateTime } from '../util/dates';

export type Tone = 'fact' | 'calc' | 'narr' | 'analyst' | 'policy' | 'muted' | 'warn' | 'danger' | 'ok' | 'normal';

/** Plain, print-safe colours (hex without #). */
export const TONE_COLOR: Record<Tone, string> = {
  fact: '1F4E79',
  calc: '2E6B30',
  narr: '8A5A00',
  analyst: '5B2C83',
  policy: '3F3F3F',
  muted: '6B6B6B',
  warn: '8A5A00',
  danger: 'A12622',
  ok: '2E6B30',
  normal: '1A1A1A',
};
export const TONE_FILL: Partial<Record<Tone, string>> = { warn: 'FFF6E5', danger: 'FBEAEA', muted: 'F3F3F3', normal: 'F5F7FA' };
export const HEADER_FILL = 'E8EDF3';
export const EMPHASIS_FILL = 'FBEAEA';

export const LABEL_TONE: Record<ContentLabel, Tone> = {
  'extracted-fact': 'fact',
  'system-calculation': 'calc',
  'ai-narrative': 'narr',
  'analyst-input': 'analyst',
  'policy-check': 'policy',
};
export const LABEL_NAME: Record<ContentLabel, string> = {
  'extracted-fact': 'Extracted fact',
  'system-calculation': 'System calculation',
  'ai-narrative': 'Drafted narrative',
  'analyst-input': 'Analyst input',
  'policy-check': 'Policy check',
};

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  tone?: Tone;
  small?: boolean;
}

export interface TRow {
  cells: (string | Run[])[];
  emphasis?: boolean;
}

export type Block =
  | { kind: 'title'; text: string; sub: string; line: string }
  | { kind: 'h1'; text: string }
  | { kind: 'h2'; text: string }
  | { kind: 'p'; runs: Run[] }
  | { kind: 'list'; items: Run[][] }
  | { kind: 'table'; columns: string[]; widths: number[]; rows: TRow[]; caption?: string; footnote?: string; small?: boolean }
  | { kind: 'kv'; rows: [string, string][] }
  | { kind: 'box'; tone: Tone; title: string; lines: string[] };

export interface NoteDoc {
  fileStem: string;
  title: string;
  /** what the file is, for the file's own properties: a draft until the note is approved */
  subject: string;
  headerText: string;
  footerText: string;
  classification: Confidentiality;
  blocks: Block[];
}

export interface ExportUser {
  id: string;
  name: string;
  role: Role;
}

/** Short keys for source documents (S1, S2, ...) in the order of the source register. */
export function sourceKeys(docs: SourceDocument[]): Map<string, string> {
  const m = new Map<string, string>();
  docs.forEach((d, i) => m.set(d.docId, `S${i + 1}`));
  return m;
}

export function citeLabel(c: Citation, keys: Map<string, string>): string {
  if (c.docId === 'review') return 'Reviewer input';
  const k = keys.get(c.docId) ?? c.fileName;
  if (c.page !== null && c.page !== undefined) return `${k} p.${c.page}`;
  if (c.locator) return `${k} ${c.locator}`;
  return k;
}

export function citeList(cs: Citation[], keys: Map<string, string>, max = 3): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of cs) {
    const l = citeLabel(c, keys);
    if (seen.has(l)) continue;
    seen.add(l);
    out.push(l);
  }
  return out.length > max ? `${out.slice(0, max).join('; ')}; +${out.length - max}` : out.join('; ');
}

const STATUS_TEXT: Record<string, string> = {
  validated: 'Validated',
  'single-source': 'Single source',
  'low-confidence': 'Low confidence',
  'reviewer-corrected': 'Corrected by reviewer',
  'reviewer-resolved': 'Selected by reviewer',
  'analyst-input': 'Analyst input',
  'conflict - unresolved': 'Conflict: not confirmed',
  ok: 'Computed',
};

/**
 * The source of a value a person entered: their reason and source, then the page the value was
 * read from when it was accepted from a checked AI reading (the reviewer entry is found by its
 * document id, never by its place among the citations).
 */
export function reviewerSource(it: Pick<NoteItem, 'citations'>, keys: Map<string, string>): string {
  const review = it.citations.find((c) => c.docId === 'review');
  const pages = citeList(it.citations.filter((c) => c.docId !== 'review'), keys, 2);
  return [`Reviewer input: ${review?.excerpt ?? ''}`, pages ? `read on ${pages}` : null].filter(Boolean).join('; ');
}

function narrativeRuns(it: NoteItem, keys: Map<string, string>): Run[] {
  const tag = it.label === 'analyst-input' ? 'Analyst text' : 'Drafted narrative';
  const runs: Run[] = [
    { text: `${tag}: `, bold: true, small: true, tone: LABEL_TONE[it.label] },
    { text: it.text },
  ];
  const cites = citeList(it.citations, keys, 4);
  if (cites) runs.push({ text: `  [${cites}]`, small: true, tone: 'muted' });
  if (it.status && it.label === 'analyst-input') runs.push({ text: `  (${it.status})`, small: true, tone: 'muted', italic: true });
  return runs;
}

const cellText = (c: string | Run[]) => (typeof c === 'string' ? c : c.map((r) => r.text).join(''));
const longestWord = (s: string) => s.split(/\s+/).reduce((m, w) => Math.max(m, w.length), 0);

/**
 * Column widths from content: every column gets at least its longest word, long text columns
 * take the rest and give way first when the table is too wide for the page.
 */
export function autoWidths(columns: string[], rows: (string | Run[])[][], budget = 110): number[] {
  const want: number[] = [];
  const min: number[] = [];
  columns.forEach((h, i) => {
    const cells = rows.map((r) => cellText(r[i] ?? ''));
    const lens = cells.map((c) => c.length).sort((a, b) => a - b);
    const p80 = lens.length ? lens[Math.min(lens.length - 1, Math.floor(lens.length * 0.8))] : 0;
    const word = Math.max(longestWord(h), ...cells.map(longestWord), 1);
    min.push(Math.min(word, 22) + 1.5);
    want.push(Math.max(Math.min(word, 22), Math.min(Math.max(p80, h.length * 0.7), 60)) + 1.5);
  });
  // a narrow column ("Age", "Page") keeps its heading, set in bold, on one line
  columns.forEach((h, i) => {
    if (h.length <= 6) {
      min[i] = Math.max(min[i], h.length + 3);
      want[i] = Math.max(want[i], h.length + 3);
    }
  });
  const total = want.reduce((a, b) => a + b, 0);
  if (total <= budget) return want;
  const slack = want.map((w, i) => w - min[i]);
  const totalSlack = slack.reduce((a, b) => a + b, 0);
  const excess = Math.min(total - budget, totalSlack);
  return want.map((w, i) => (totalSlack ? w - (excess * slack[i]) / totalSlack : w));
}

function tableBlock(t: NoteTable, keys: Map<string, string>): Block {
  const n = t.columns.length;
  const withSource = t.rows.some((r) => r.citations && r.citations.length) && t.id !== 'sources';
  const columns = withSource ? [...t.columns, 'Source'] : t.columns;
  const rows = t.rows.map((r) => ({
    cells: withSource ? [...r.cells, citeList(r.citations ?? [], keys, 1)] : r.cells,
    emphasis: r.emphasis,
  }));
  return { kind: 'table', caption: t.title, columns, widths: autoWidths(columns, rows.map((r) => r.cells)), small: n > 5, rows, footnote: t.note };
}

function registerBlock(docs: SourceDocument[], keys: Map<string, string>, role: Role): Block {
  const columns = ['Key', 'Document', 'Type', 'Version or data as of', 'Owner', 'Rank', 'Class', 'SHA-256 (first 16)'];
  const rows = docs.map((d) => {
    const ok = canSee(role, d.confidentiality);
    const ver = d.docType === 'PUBLIC_SNAPSHOT' ? `Data ${fmtDateTime(d.dataAsOf)}; retrieved ${fmtDateTime(d.retrievedAt)}${d.approvalStatus ? `; ${d.approvalStatus}` : ''}` : `${d.versionLabel}${d.versionDate ? `, ${fmtDate(d.versionDate)}` : ''}`;
    return { cells: [keys.get(d.docId) ?? '', ok ? d.title : `Document withheld ${maskText(d.confidentiality)}`, DOC_TYPE_LABELS[d.docType], ok ? ver : '', ok ? d.sourceOwner : '', String(d.hierarchyRank), d.confidentiality, ok ? d.checksumSha256.slice(0, 16) : ''] as (string | Run[])[] };
  });
  return {
    kind: 'table',
    caption: 'Source register (hierarchy rank 1 is the highest authority)',
    columns,
    widths: autoWidths(columns, rows.map((r) => r.cells), 118),
    small: true,
    rows,
    footnote: 'Checksums identify the exact file used; full SHA-256 values, ingestion times and OCR pages are in the IPO Working and the audit export.',
  };
}

export function buildNoteDoc(result: CaseResult, user: ExportUser, generatedAt: string): NoteDoc {
  const idx = new AccessIndex(result);
  const note = maskNote(result.note, idx, user.role);
  const keys = sourceKeys(result.docs);
  const classification = classificationFor(user.role, result.docs);
  const issuer = typeof result.fields['issuer.name']?.value === 'string' ? (result.fields['issuer.name'].value as string) : 'Issuer';
  const blocks: Block[] = [];

  const st = note.status;
  const statusText =
    st.status === 'draft' ? 'Draft, not yet submitted for review' : `${st.status[0].toUpperCase()}${st.status.slice(1)} by ${st.by ?? ''}${st.at ? ` on ${fmtDateTime(st.at)}` : ''}${st.comment ? `: ${st.comment}` : ''}`;

  // The note is a draft until the approver signs it off at this case version; a later change to
  // the case returns it to draft, so "approved" here always means approved as it stands.
  const approved = st.status === 'approved';
  const heading = approved ? 'Investment Committee note' : 'Investment Committee note (draft)';
  blocks.push({ kind: 'title', text: heading, sub: `${issuer}: initial public offer`, line: note.subtitle });
  blocks.push({
    kind: 'kv',
    rows: [
      ['Appraisal as of', `${fmtDate(note.appraisalDate)} (data after 23:59 IST on that day is set aside)`],
      ['Template', `${note.template.name}, version ${note.template.version}`],
      ['Case and version', `${result.data.caseId}, case version ${note.caseVersion}`],
      ['Note status', statusText],
      ['Generated', `${fmtDateTime(generatedAt)} by ${user.name} (${ROLE_LABELS[user.role]}) with VeriIPO engine ${result.engineVersion}`],
      ['Classification', classification],
    ],
  });
  blocks.push({ kind: 'box', tone: 'warn', title: approved ? 'About this note' : 'About this draft', lines: note.disclaimer });
  blocks.push({
    kind: 'table',
    caption: 'How to read this note',
    columns: ['Label', 'Meaning'],
    widths: [1, 3.2],
    rows: (Object.keys(note.legend) as ContentLabel[]).map((l) => ({ cells: [[{ text: LABEL_NAME[l], bold: true, tone: LABEL_TONE[l] }], note.legend[l].replace(/^[^:]+:\s*/, '')] })),
    footnote: 'Source references such as "S1 p.229" point to the source register in the last section; page numbers are PDF page numbers.',
  });
  const outcome = canSee(user.role, 'CONFIDENTIAL') ? result.policy.summary.indicativeOutcome : maskText('CONFIDENTIAL');
  blocks.push({ kind: 'box', tone: result.policy.summary.conclusionBlocked || result.policy.records.some((r) => r.status === 'fail') ? 'danger' : 'normal', title: 'Policy outcome (indicative; the decision rests with the Investment Committee)', lines: [outcome] });

  let n = 0;
  for (const s of note.sections) {
    n++;
    blocks.push({ kind: 'h1', text: `${n}. ${s.title}` });
    const sec = result.state.sections[s.id];
    blocks.push({ kind: 'p', runs: [{ text: sec ? `Reviewer: ${sec.status} by ${sec.by} on ${fmtDateTime(sec.at)}${sec.note ? ` (${sec.note})` : ''}` : 'Reviewer: not yet reviewed', small: true, italic: true, tone: sec?.status === 'approved' ? 'ok' : sec?.status === 'returned' ? 'danger' : 'muted' }] });
    if (!s.applicable) {
      blocks.push({ kind: 'p', runs: [{ text: s.missing[0] ?? 'Not applicable', italic: true, tone: 'muted' }] });
      continue;
    }
    for (const it of s.narrative) blocks.push({ kind: 'p', runs: narrativeRuns(it, keys) });
    if (s.verifiedFacts.length)
      blocks.push({
        kind: 'table',
        columns: ['Extracted fact', 'Value', 'Source', 'Status'],
        widths: [2.2, 2.6, 1.3, 1],
        rows: s.verifiedFacts.map((it) => ({
          cells: [
            [{ text: it.parts?.name ?? it.text, tone: LABEL_TONE[it.label] }],
            it.parts?.value ?? '',
            it.label === 'analyst-input' ? reviewerSource(it, keys) : citeList(it.citations, keys, 2),
            STATUS_TEXT[it.status ?? ''] ?? it.status ?? '',
          ],
          emphasis: it.status === 'conflict - unresolved' || it.status === 'low-confidence',
        })),
        small: true,
      });
    const calcs = s.calculatedFacts.filter((it) => it.label === 'system-calculation');
    if (calcs.length)
      blocks.push({
        kind: 'table',
        columns: ['System calculation', 'Value', 'Formula', 'Inputs from'],
        widths: [2, 1.3, 3, 1.2],
        rows: calcs.map((it) => ({ cells: [[{ text: it.parts?.name ?? it.text, tone: 'calc' }], it.parts?.value ?? '', it.parts?.formula ?? '', citeList(it.citations, keys, 2)], emphasis: it.status !== 'ok' })),
        small: true,
      });
    for (const it of s.calculatedFacts.filter((x) => x.label === 'policy-check')) blocks.push({ kind: 'p', runs: [{ text: 'Policy check: ', bold: true, small: true, tone: 'policy' }, { text: it.text }] });
    for (const t of s.tables) blocks.push(t.id === 'sources' ? registerBlock(result.docs, keys, user.role) : tableBlock(t, keys));
    const missing = s.missing.filter((m) => !/^Not applicable/.test(m));
    if (missing.length) blocks.push({ kind: 'box', tone: missing.some((m) => /\(critical\)/.test(m)) ? 'danger' : 'warn', title: 'Not available or open', lines: missing });
  }

  const stem = `IC_Note_${issuer.replace(/[^A-Za-z0-9]+/g, '_').replace(/_+$/, '')}_${note.appraisalDate}_v${note.caseVersion}`;
  return {
    fileStem: stem,
    title: approved ? note.title : `${note.title} (draft)`,
    subject: approved ? 'Investment Committee note' : 'Draft Investment Committee note',
    headerText: `${heading} | ${issuer} IPO`,
    footerText: `${result.data.caseId} | case version ${note.caseVersion} | ${classification}`,
    classification,
    blocks,
  };
}
