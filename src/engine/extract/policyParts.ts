// Which part of the Investment Policy a line stands in. Many policies set one list of limits for
// mainboard issues and another for SME issues. A value read in the part for one board is never used
// for an issue on the other: it is set aside by name, and shown as such (resolve/reconcile.ts).
// A part is opened by a heading that names its board, and closed by the next heading of the same
// level or a higher one. A line under no such heading belongs to both.

import type { Line, ParsedPage } from '../types';

export type PolicyBoard = 'MAINBOARD' | 'SME';

const SME = /\bSMEs?\b|\bsmall\s+and\s+medium\b/i;
const MAIN = /\bmain[\s-]*(?:board|line)\b/i;
const PUBLIC_ISSUE = /\bIPOs?\b|initial\s+public|public\s+(?:issues?|offers?|offerings?)|primary\s+(?:market|issues?|issuance)/i;

/** The board a text names, "both" when it names both, null when it names none. */
export function boardNamed(text: string): PolicyBoard | 'both' | null {
  const [s, m] = [SME.test(text), MAIN.test(text)];
  return s && m ? 'both' : s ? 'SME' : m ? 'MAINBOARD' : null;
}

/** how far out a heading's number stands: "Part II", "II.", "B.", "3.", "3.1", "b)", "ii." */
const LEVELS: [RegExp, string, number][] = [
  [/^(?:part|section|chapter|annex(?:ure)?|schedule)\s+[-–—]?\s*[\dA-Z]{1,4}\b[.:)]?\s*/i, 'word', 0],
  [/^(?:[IVX]{1,5}|[Il1|]{2,3})[.)]\s+/, 'ROMAN', 1],
  [/^\(?[A-Z][.)]\s+/, 'LETTER', 2],
  [/^\d{1,2}[.)]?\s+(?=[A-Z])/, 'number', 3],
  [/^\d{1,2}(?:\.\d{1,2})+[.)]?\s+/, 'decimal', 4],
  [/^\(?(?:[ivx]{1,5}|[VX][ivx]{0,4})[.)]\s+/, 'roman', 5],
  [/^\(?[a-z][.)]\s+/, 'letter', 5],
];

interface Heading {
  text: string;
  style: string | null;
  level: number;
  caps: boolean;
}

/** A short line that titles what follows: no figure, no verb of a rule, no full stop, not cut off mid-sentence. */
export function headingOf(raw: string): Heading | null {
  const t = raw.replace(/^[^A-Za-z0-9(]+/, '').trim();
  const l = LEVELS.find(([re]) => re.test(t));
  const text = (l ? t.replace(l[0], '') : t).replace(/^[^A-Za-z0-9(]+/, '').replace(/\s*:\s*$/, '').trim();
  if (text.length < 3 || text.length > 80 || /[.;,]$/.test(text) || !/^["'(]?[A-Z]/.test(text)) return null;
  if (/\d\s*%|per\s?cent|\d\s*(?:crores?|crs?\b|lakhs?)/i.test(text)) return null;
  if (text.split(/\s+/).length > 10 || /\b(?:shall|should|must|will|would|may|can|is|are|was|has|have|had|be|been|apply|applies)\b/i.test(text)) return null;
  if (/\b(?:of|the|a|an|and|or|for|to|in|on|by|with|which|that|any|each|single)$/i.test(text)) return null;
  return { text, style: l?.[1] ?? null, level: l?.[2] ?? 9, caps: text === text.toUpperCase() };
}

/** a body or an officer is named, not a part of the policy: "SME IPO Committee" */
const BODY = /\b(?:committee|members?|head|officer|department|desk|team)\b/i;

export interface PolicyParts {
  /** lines in a part for one board */
  boards: Map<Line, PolicyBoard>;
  /** the headings that open or close a part */
  starts: Set<Line>;
}

export function policyParts(pages: ParsedPage[]): PolicyParts {
  const boards = new Map<Line, PolicyBoard>();
  const starts = new Set<Line>();
  const flat = pages.flatMap((p) => p.lines.map((line) => ({ line, h: headingOf(line.text) })));
  // a header with a column for each board is read with its table (policyRows.ts), not as a part
  const named = flat.map(({ h }) => (h && !BODY.test(h.text) ? boardNamed(h.text) : null));
  const smeStyles = new Set(flat.filter((_, i) => named[i] === 'SME').map(({ h }) => h!.style));
  if (!smeStyles.size) return { boards, starts };
  let open: { board: PolicyBoard | null; h: Heading } | null = null;
  flat.forEach(({ line, h }, i) => {
    if (h) {
      const b = named[i];
      // a heading on public issues beside a numbered one on SME issues is the other board's part
      const sibling = !b && h.style !== null && smeStyles.has(h.style) && PUBLIC_ISSUE.test(h.text);
      if (b || sibling) {
        open = b === 'both' ? null : { board: b ?? 'MAINBOARD', h };
        starts.add(line);
      } else if (open) {
        const closes = open.h.style ? h.style !== null && (h.style === open.h.style || h.level < open.h.level) : (h.style !== null && h.level <= 2) || (open.h.caps && h.caps && h.style === null);
        if (closes) {
          open = null;
          starts.add(line);
        }
      }
    }
    if (open?.board) boards.set(line, open.board);
  });
  return { boards, starts };
}
