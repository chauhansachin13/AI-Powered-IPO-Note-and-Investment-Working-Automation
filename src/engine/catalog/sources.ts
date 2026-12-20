// Source hierarchy and document type detection.
// Hierarchy (problem statement, Task 3): RHP -> official exchange / issuer / lead-manager filings
// -> anchor allocation filing -> investment policy -> approved public snapshots -> previous notes.

import type { Confidentiality, DocType } from '../types';

export const HIERARCHY: Record<DocType, number> = {
  RHP: 1,
  DRHP: 1,
  ABRIDGED_PROSPECTUS: 1,
  EXCHANGE_ISSUE_INFO: 2,
  PRICE_BAND_AD: 2,
  RATING_RATIONALE: 2,
  ANCHOR_ALLOCATION: 3,
  INVESTMENT_POLICY: 4,
  EXPOSURE_SUMMARY: 4,
  PUBLIC_SNAPSHOT: 5,
  PREVIOUS_NOTE: 6,
  OUTPUT_TEMPLATE: 7,
  OTHER: 8,
};

export const HIERARCHY_LABELS: Record<number, string> = {
  1: 'Offer document (RHP)',
  2: 'Official exchange / issuer / lead-manager filing',
  3: 'Anchor allocation filing',
  4: 'Bank internal (policy / exposure)',
  5: 'Approved public-data snapshot',
  6: 'Previous note',
  7: 'Template',
  8: 'Other',
};

export const DOC_TYPE_LABELS: Record<DocType, string> = {
  RHP: 'Red herring prospectus',
  DRHP: 'Draft red herring prospectus',
  ABRIDGED_PROSPECTUS: 'Abridged prospectus',
  EXCHANGE_ISSUE_INFO: 'Exchange issue information',
  PRICE_BAND_AD: 'Price band advertisement',
  RATING_RATIONALE: 'Rating rationale',
  ANCHOR_ALLOCATION: 'Anchor allocation filing',
  INVESTMENT_POLICY: 'Investment policy extract',
  EXPOSURE_SUMMARY: 'Capital market exposure summary',
  PUBLIC_SNAPSHOT: 'Public-data snapshot',
  PREVIOUS_NOTE: 'Previous IPO note',
  OUTPUT_TEMPLATE: 'Output template',
  OTHER: 'Other',
};

export const DEFAULT_CONFIDENTIALITY: Record<DocType, Confidentiality> = {
  RHP: 'PUBLIC',
  DRHP: 'PUBLIC',
  ABRIDGED_PROSPECTUS: 'PUBLIC',
  EXCHANGE_ISSUE_INFO: 'PUBLIC',
  PRICE_BAND_AD: 'PUBLIC',
  RATING_RATIONALE: 'PUBLIC',
  ANCHOR_ALLOCATION: 'PUBLIC',
  INVESTMENT_POLICY: 'CONFIDENTIAL',
  EXPOSURE_SUMMARY: 'RESTRICTED',
  PUBLIC_SNAPSHOT: 'PUBLIC',
  PREVIOUS_NOTE: 'INTERNAL',
  OUTPUT_TEMPLATE: 'INTERNAL',
  OTHER: 'INTERNAL',
};

/**
 * Guess the document type from its file name, and where the name does not say, from the text of
 * its first page (read by OCR on a scan). The name is tried first; the first page then by the
 * conventions every offer document follows:
 *   - a prospectus cover begins with its title ("RED HERRING PROSPECTUS", "DRAFT RED HERRING ...");
 *     a red herring prospectus also names the abridged prospectus on its cover, so the cover title
 *     is read before the words "abridged prospectus" are;
 *   - a price band advertisement opens with SEBI's disclaimer, "This is a public announcement for
 *     information purposes only" (OCR may run its words together);
 *   - an anchor allocation letter tells the stock exchanges of the allocation to anchor investors:
 *     it is addressed to an exchange by its company name and written as a letter (a salutation, a
 *     subject line or the listing department), which a bank's own note on the offer is not.
 * A corrigendum or addendum is a document of its own, read with the one it corrects by a person,
 * also when it is printed in a newspaper as a notice to investors.
 * With the number of pages: a file called only a prospectus, or whose cover names the red herring
 * prospectus without being one, is the abridged prospectus when it is short (a red herring
 * prospectus runs to hundreds of pages; the abridged one to a few dozen).
 * An abridged prospectus in SEBI's format often does not print its own title on its first page. The
 * format fixes what that page holds: the issuer's identity block (the Corporate Identity Number,
 * then the registered office, the contact person and the website as column heads), the names of
 * the promoters (or that there is none), and the details of the offer with a column for its
 * eligibility and share reservation. A short file whose first page has all three is the abridged
 * prospectus. A red herring prospectus cover carries them too, under its title.
 * The files an exchange publishes with an offer also hold SEBI's General Information Document and
 * the bid cum application forms. Both repeat the issuer's identity block, and a cover may link to
 * the prospectus by a QR code ("scan this QR code to view the RHP and the Abridged Prospectus"):
 * such a line names other documents, not the file's own kind, and is read past.
 */
export const ABRIDGED_MAX_PAGES = 60;
/** fewer pages than this, and a file is not taken for an abridged prospectus by its first page alone */
export const ABRIDGED_MIN_PAGES = 6;
/** how far into the first page the identity block must be complete */
const IDENTITY_SPAN = 800;
/** how far into the first page the promoters and the offer's eligibility column are looked for */
const FORMAT_SPAN = 1500;
const EXCHANGE_ADDRESSEE = /stock exchange of india (?:limited|ltd)|\bbse (?:limited|ltd)\b/;
/** the marks of a letter at its head: a salutation, a subject line, the exchange's listing department or manager */
const LETTER_FORM = /\bdear (?:sir|madam|ma.am)|\bsub(?:ject)?\.?\s*:|listing (?:department|compliance|operations)|\bthe (?:senior )?(?:general )?manager\b|\bkind(?:ly)? attn\b/;
/** how far into the first page a letter's addressee and marks are looked for */
const LETTER_HEAD = 1200;
/** the issuer's identity block at the head of a page: all five column heads (the words of "contact person" may sit in two lines) */
const identityBlock = (head: string) =>
  /corporate identi(?:ty|fication) number|\bcin\b/.test(head) && /\bregistered\b/.test(head) && /\bwebsite\b/.test(head) && /\bcontact\b/.test(head) && /\bperson\b/.test(head);
/** the first page of an abridged prospectus in SEBI's format (see detectDocType) */
const abridgedFirstPage = (page: string) =>
  identityBlock(page.slice(0, IDENTITY_SPAN)) && /\bpromoters?\b/.test(page.slice(0, FORMAT_SPAN)) && /\beligibility\b/.test(page.slice(0, FORMAT_SPAN));
/** a line that links to other documents by a QR code, as covers print it */
const QR_LINE = /\(?\s*(?:please )?scan (?:this|the) qr ?code[^)]{0,160}\)?/g;

export function detectDocType(fileName: string, firstText = '', pageCount?: number): DocType {
  const short = pageCount !== undefined && pageCount > 0 && pageCount < ABRIDGED_MAX_PAGES;
  const n = fileName.toLowerCase();
  const t = firstText.toLowerCase().replace(/\s+/g, ' ').trim();
  // the letters alone, for wording OCR may run together or break with stray marks
  const letters = t.replace(/[^a-z]/g, '');
  if (n.endsWith('.json')) return 'PUBLIC_SNAPSHOT';
  if (/(cme|exposure|capital[ _-]*market)/.test(n) && /\.(xlsx|csv|pptx)$/.test(n)) return 'EXPOSURE_SUMMARY';
  if (/template/.test(n)) return 'OUTPUT_TEMPLATE';
  if (/corrigendum|addendum/.test(n)) return 'OTHER';
  if (/policy/.test(n)) return 'INVESTMENT_POLICY';
  if (/anchor/.test(n) && !/parameter/.test(n)) return 'ANCHOR_ALLOCATION';
  if (/price\s*band|_ad_|\bad\b/.test(n)) return 'PRICE_BAND_AD';
  if (/(pre|post)anchor|parameter|issue[_ -]?info/.test(n)) return 'EXCHANGE_ISSUE_INFO';
  if (/abridged/.test(n)) return 'ABRIDGED_PROSPECTUS';
  if (/drhp/.test(n)) return 'DRHP';
  if (/rhp|red.?herring/.test(n)) return 'RHP';
  if (/prospectus/.test(n)) return short ? 'ABRIDGED_PROSPECTUS' : 'RHP';
  // SEBI's General Information Document and the bid cum application forms (R, NR, employee, ...)
  if (/(?:^|[^a-z])(?:forms?|gid)(?:[^a-z]|$)|general.?information.?document/.test(n)) return 'OTHER';
  if (/rating|rationale/.test(n)) return 'RATING_RATIONALE';
  if (/note|ic[_ -]?memo/.test(n)) return 'PREVIOUS_NOTE';
  // the first page, where the name says nothing of the kind
  if (!t) return 'OTHER';
  if (/investment policy/.test(t)) return 'INVESTMENT_POLICY';
  if (/security parameters/.test(t)) return 'EXCHANGE_ISSUE_INFO';
  const page = t.replace(QR_LINE, ' ').replace(/\s+/g, ' ').trim();
  const head = page.replace(/^[^a-z]+/, '').slice(0, 200);
  if (/^draft red herring prospectus/.test(head)) return 'DRHP';
  if (/^red herring prospectus/.test(head)) return 'RHP';
  if (/^general information document/.test(head) || /bidcum/.test(page.slice(0, 400).replace(/[^a-z]/g, ''))) return 'OTHER';
  // a corrigendum notice is printed on a newspaper page that carries other advertisements, their
  // disclaimer anywhere on it: the notice is read first
  if (/(?:corrigendum|addendum)to(?:the)?(?:draft)?redherringprospectus/.test(letters)) return 'OTHER';
  // OCR may misread a letter or two of the disclaimer ("announcernent")
  if (/publican?nounc[a-z]{2,7}for(?:an)?info/.test(letters)) return 'PRICE_BAND_AD';
  if (/^abridged prospectus/.test(head) || /abridged prospectus/.test(page.slice(0, 400))) return 'ABRIDGED_PROSPECTUS';
  if (short && pageCount! >= ABRIDGED_MIN_PAGES && abridgedFirstPage(page)) return 'ABRIDGED_PROSPECTUS';
  // a letter to an exchange: its addressee and the marks of a letter at its head
  const letterHead = page.slice(0, LETTER_HEAD);
  if (/anchor investors?/.test(t) && /allocat/.test(t) && EXCHANGE_ADDRESSEE.test(letterHead) && LETTER_FORM.test(letterHead)) return 'ANCHOR_ALLOCATION';
  if (/red herring prospectus/.test(head)) return short ? 'ABRIDGED_PROSPECTUS' : 'RHP';
  return 'OTHER';
}

/**
 * The board a prospectus is listed on, from the wording of its cover: an SME offer is made under
 * Chapter IX of the SEBI ICDR Regulations and listed on an SME platform (NSE Emerge, BSE SME).
 * null when the cover names neither, as on a main board prospectus, which names no platform.
 */
export function boardFromCover(firstText: string): 'SME' | null {
  const t = firstText.toLowerCase().replace(/\s+/g, ' ');
  return /\bemerge platform|\bnse emerge\b|\bsme platform|\bbse sme\b|chapter ix of the sebi/.test(t) ? 'SME' : null;
}
