// The standard chapter a heading names, by approximate matching.
//
// Readers ask for a chapter by the wordings of its title they know ("BASIS FOR OFFER PRICE"), and a
// new prospectus may word it another way ("Summary of Offer Document", "Capitalization Statement",
// "Outstanding Litigations and Material Developments"). Work on reading tables and forms compares
// labels after normalising them and accepts the closest of a fixed vocabulary when it is close
// enough (rule-based interpretation with fuzzy and regular-expression matching: Flexible Table
// Recognition and Semantic Interpretation System, arXiv 2105.11879; label normalisation before
// comparison: EntiTables, arXiv 1708.08721; a canonical vocabulary that varied wordings map to,
// arXiv 2604.05966). The vocabulary here is the list of chapters SEBI's ICDR Regulations 2018 set
// for an offer document, in its "Offer" and "Issue" forms. The heading as printed is never changed:
// the standard title is only a second form a reader's pattern is tried against.

const CHAPTERS = [
  'Definitions and Abbreviations',
  'Certain Conventions, Presentation of Financial, Industry and Market Data and Currency of Presentation',
  'Forward-Looking Statements',
  'Summary of the Offer Document',
  'Risk Factors',
  'The Offer',
  'Summary of Financial Information',
  'General Information',
  'Capital Structure',
  'Objects of the Offer',
  'Basis for Offer Price',
  'Statement of Special Tax Benefits',
  'Industry Overview',
  'Our Business',
  'Key Regulations and Policies',
  'History and Certain Corporate Matters',
  'Our Subsidiaries',
  'Our Management',
  'Our Promoters and Promoter Group',
  'Our Group Companies',
  'Dividend Policy',
  'Financial Information',
  'Restated Financial Information',
  'Other Financial Information',
  'Related Party Transactions',
  "Management's Discussion and Analysis of Financial Condition and Results of Operations",
  'Capitalisation Statement',
  'Financial Indebtedness',
  'Outstanding Litigation and Material Developments',
  'Government and Other Approvals',
  'Other Regulatory and Statutory Disclosures',
  'Terms of the Offer',
  'Offer Structure',
  'Offer Procedure',
  'Restrictions on Foreign Ownership of Indian Securities',
  'Main Provisions of the Articles of Association',
  'Material Contracts and Documents for Inspection',
  'Declaration',
];

/** The standard titles: each chapter as an offer ("Objects of the Offer") and as an issue ("Objects of the Issue"). */
export const STANDARD_TITLES: readonly string[] = [...new Set([...CHAPTERS, ...CHAPTERS.map((c) => c.replace(/\bOffer\b/g, 'Issue'))])];

/** Small words that carry no meaning in a title. */
const SMALL = new Set(['the', 'a', 'an', 'of', 'for', 'our', 'to', 'in', 'on', 'its', 'and']);
/** A heading takes a standard title only at this similarity or more ... */
export const MIN_SIMILARITY = 0.88;
/** ... and only when no other title comes within this much of it. */
export const MIN_MARGIN = 0.04;
/** The heading with its small words kept must still be this close to the title ("Subsidiaries" is not "Our Subsidiaries"). */
export const MIN_PLAIN_SIMILARITY = 0.8;
const MAX_WORDS = 14;

/** Letters and digits only, in small letters, with "&" read as "and". */
function plain(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’‘`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** The words that carry the meaning, in one spelling and in the singular. */
export function titleWords(s: string): string {
  return plain(s)
    .replace(/iz(?=ation|e\b|ing)/g, 'is')
    .split(' ')
    .filter((t) => t && !SMALL.has(t))
    .map((t) => (t.length > 4 && t.endsWith('ies') ? `${t.slice(0, -3)}y` : t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t))
    .join(' ');
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** 1 for the same text, falling towards 0 as more characters must change. */
export function similarity(a: string, b: string): number {
  if (!a.length && !b.length) return 1;
  return 1 - editDistance(a, b) / Math.max(a.length, b.length);
}

const VOCAB = STANDARD_TITLES.map((title) => ({ title, words: titleWords(title), plain: plain(title) }));
const memo = new Map<string, string | null>();

/**
 * The standard title a heading stands for when it is worded differently, or null: when it is not a
 * heading (it starts in small letters, ends in a stop or a comma, holds a figure or a quotation mark, or
 * runs long), when
 * it already reads as the standard title, when no title is close enough, or when two are.
 */
export function standardChapter(heading: string): string | null {
  const t = heading.replace(/\s+/g, ' ').trim();
  const hit = memo.get(t);
  if (hit !== undefined) return hit;
  const out = match(t);
  if (memo.size > 5000) memo.clear();
  memo.set(t, out);
  return out;
}

function match(t: string): string | null {
  // a sentence that names chapters in quotation marks ("see “Our Business” and ...") is not a heading
  if (!/^[A-Z]/.test(t) || /[.,;:]$/.test(t) || /[“”"]/.test(t) || /\d/.test(t) || t.split(' ').length > MAX_WORDS) return null;
  const words = titleWords(t);
  if (words.length < 4) return null;
  let best: (typeof VOCAB)[number] | null = null;
  let bestR = 0;
  let second = 0;
  for (const v of VOCAB) {
    const r = similarity(words, v.words);
    if (r > bestR) {
      second = bestR;
      bestR = r;
      best = v;
    } else if (r > second) second = r;
  }
  if (!best || bestR < MIN_SIMILARITY || bestR - second < MIN_MARGIN) return null;
  const p = plain(t);
  if (p === best.plain || similarity(p, best.plain) < MIN_PLAIN_SIMILARITY) return null;
  return best.title;
}

/** Whether a chapter pattern takes a section title as printed or, failing that, as its standard title. */
export function chapterMatches(pattern: RegExp, title: string): boolean {
  if (pattern.test(title)) return true;
  const std = standardChapter(title);
  return std !== null && pattern.test(std);
}
