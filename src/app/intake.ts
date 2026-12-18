// The rules of the file list on the New case screen, as plain functions of its rows (the screen,
// views/NewCase.tsx, holds the rows in React state; these say what changes and when).
//
// A row's type and class are guessed when the file is added: from its name, and from its first
// page, which for a scan is read by OCR straight away so that the guess is in the table before
// anything is ingested. A person may change either; what a person chose is never changed again.

import type { Confidentiality, DocType } from '../engine/types';
import { DEFAULT_CONFIDENTIALITY, DOC_TYPE_LABELS } from '../engine/catalog/sources';

export interface IntakeRow {
  key: string;
  name: string;
  docType: DocType;
  confidentiality: Confidentiality;
  /** a person (or the reference case) set the type / the class */
  typeSet?: boolean;
  classSet?: boolean;
  /** a first page with no text layer: waiting to be read by OCR, being read, read, or not readable */
  firstPage?: 'scanned' | 'reading' | 'ocr' | 'failed';
  /** how the first page read by OCR changed the type the name gave, for the document's notes */
  typeNote?: string;
  /** SHA-256 of the file */
  sha?: string;
}

/** The rows whose scanned first page is still to be read: Ingest waits for them. */
export const awaitingFirstPage = (rows: IntakeRow[]) => rows.filter((x) => x.firstPage === 'scanned' || x.firstPage === 'reading').length;

/**
 * A row whose type and class are given (the reference case's files, the sample bank files): they
 * are not guessed, so its first page is not read for them.
 */
export function asGiven<T extends IntakeRow>(row: T, docType: DocType, confidentiality: Confidentiality): T {
  return { ...row, docType, confidentiality, typeSet: true, classSet: true, firstPage: undefined, typeNote: undefined };
}

/**
 * The row once its scanned first page was read by OCR when the file was added and gave type `t`:
 * the type changes unless a person chose one, and the class with it unless a person chose one.
 */
export function afterFirstPage<T extends IntakeRow>(row: T, t: DocType): T {
  if (row.typeSet || t === row.docType) return { ...row, firstPage: 'ocr' };
  return {
    ...row,
    firstPage: 'ocr',
    docType: t,
    typeNote: `Type from the first page, read by OCR when the file was added: ${DOC_TYPE_LABELS[t]} (the file name gave ${DOC_TYPE_LABELS[row.docType]}).`,
    confidentiality: row.classSet ? row.confidentiality : DEFAULT_CONFIDENTIALITY[t],
  };
}

/**
 * Whether the first page as read at Ingest may replace the type shown: only for a row nobody typed
 * whose first page was not read by OCR when it was added (it could not be, or it had a text layer
 * that the ingest found to be a scanner's), and never from a page that gave no text.
 */
export const retypeAtIngest = (row: IntakeRow, firstPageText: string) => !row.typeSet && row.firstPage !== 'ocr' && firstPageText.trim().length > 0;

/**
 * The note on a document whose type changed at Ingest. Its class never opens there
 * (classAfterRetype); the note says what that means for the language model.
 */
export function retypeNote(row: IntakeRow, t: DocType, shownType: DocType, shownClass: Confidentiality, nowClass: Confidentiality): string {
  const head = `Type set from the first page as read at the ingest: ${DOC_TYPE_LABELS[t]} (the type shown before was ${DOC_TYPE_LABELS[shownType]}).`;
  if (row.classSet) return `${head} Class ${nowClass}, as a person set it.${nowClass === 'PUBLIC' ? ' Its pages may be sent to a language model.' : ''}`;
  if (nowClass === shownClass && DEFAULT_CONFIDENTIALITY[t] === 'PUBLIC' && nowClass !== 'PUBLIC')
    return `${head} Class kept at ${nowClass}, as shown before the ingest: its pages are not sent to a language model. If it is a public document, set its class to PUBLIC and ingest it again.`;
  return `${head} Class ${nowClass}.`;
}

/**
 * The files to add, without those already listed or met earlier in the same batch (the same file
 * from an archive and from its unpacked folder, say): the same file twice would count as two
 * sources that agree. Returns the files kept and a line for each one left out.
 */
export function withoutTwins<F extends { name: string; sha: string }>(listed: IntakeRow[], add: F[]): { keep: F[]; twins: string[] } {
  const seen = new Map<string, string>(listed.filter((x) => x.sha).map((x) => [x.sha!, x.name]));
  const keep: F[] = [];
  const twins: string[] = [];
  for (const f of add) {
    const first = seen.get(f.sha);
    if (first) twins.push(`${f.name}: the same file as ${first}, listed once`);
    else {
      seen.set(f.sha, f.name);
      keep.push(f);
    }
  }
  return { keep, twins };
}

/**
 * The board when the file it was set from is removed: still SME while another prospectus that
 * names an SME platform on its cover is listed, else Mainboard. A board a person chose stays.
 */
export function boardAfterRemoval(rows: (IntakeRow & { board?: 'SME' | null })[], personChose: boolean, board: 'MAINBOARD' | 'SME'): { board: 'MAINBOARD' | 'SME'; from: string | null } {
  if (personChose) return { board, from: null };
  const sme = rows.find((x) => x.board === 'SME' && (x.docType === 'RHP' || x.docType === 'DRHP' || x.docType === 'ABRIDGED_PROSPECTUS'));
  return sme ? { board: 'SME', from: sme.name } : { board: 'MAINBOARD', from: null };
}
