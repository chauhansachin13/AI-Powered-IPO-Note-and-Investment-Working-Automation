// A second reader for the Investment Policy, apart from the clause reader (policy.ts). Many policies
// state their limits in a table ("Free float | Minimum 10%") or in loose sentences, with no clause
// numbers. This reader cuts the pages into statements (a table row, or one sentence), decides which
// one parameter each statement is about, and reads the figure of that parameter's kind from it.
// A statement that names another asset class ("bonds rated AA- or better") gives way to one that
// does not. A heading alone never hides a limit: the values are then all kept, and a person picks. Words a scan misreads ("lssuer", "stab1e") are put right before matching; the citation keeps
// the page's own text.

import type { Line, ParsedDocument, ParsedPage } from '../types';
import { parseDate } from '../util/dates';
import { boardNamed, type PolicyBoard, type PolicyParts } from './policyParts';

export interface RowRead {
  key: string;
  value: number | string;
  precision?: number;
  /** what else the statement says of the figure: "Share of: net worth", "Whichever: higher" */
  notes?: string[];
  page: ParsedPage;
  lines: Line[];
  /** the statement as printed */
  raw: string;
  /** "Row: Free float" or "Page 3" */
  locator: string;
  /** it stands under a heading on another asset class */
  outside: boolean;
  /** the statement itself is on another asset class ("bonds rated AA- or better") */
  other: boolean;
  /** its label was taken from the line below it: a person confirms */
  joined: boolean;
  /** the board it is stated for, by its part, its column, its label or its own words; null for both */
  board: PolicyBoard | null;
}

/** limits on the bank itself: they hold for issues on either board, wherever the policy prints them */
const ANY_BOARD = new Set(['pol.maxStatHolding', 'pol.entityEquityPct', 'pol.allEquityPct', 'pol.singleBorrowerPct', 'pol.groupBorrowerPct']);

/** something a statement says that sets no value by itself */
export interface RowNote {
  keys: string[];
  text: string;
  board?: PolicyBoard | null;
  /** a rule was seen and its figure was not read: never "not in this policy" */
  seen?: boolean;
}

// ------------------------------------------------------------------------------- scan noise

const LEXICON = `above acquisition after aggregate allotment allotted annual applicable at bank below bills bond bonds book business capital capitalisation capitalization care class clause
  company companies consecutive credit crisil crore crores date decline direct each effective eligibility eligible equity excluding exit exposure fall financial float group holding holdings icra in industry industries
  initial instrument internal investment investments investor ipo is issue issued issuer issuers last least less limit limits listed listing long loss mainboard market maximum minimum net norms not offer outlook
  paid per percent policy portfolio position positive post preceding price primary profit profitability profitable profits public purchase rating rated regulatory restricted scrip secondary shareholding shares
  single size stable act banking borrower borrowers connected counterparties counterparty defaulter defaulters regulation section statutory technology wilful stake stock stop subscription term than total trading value version will with within worth year years yearly`.split(/\s+/);
const fold = (w: string) => w.toLowerCase().replace(/[il1|!]/g, 'i').replace(/0/g, 'o').replace(/5/g, 's');
const BY_FOLD = new Map(LEXICON.map((w) => [fold(w), w]));

/** The text with the scan's common misreadings put right. Used for matching only. */
export function cleanScan(text: string): string {
  return text
    .replace(/[“”„]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[A-Za-z][A-Za-z01|!]+|[l1|!][A-Za-z][A-Za-z01|!]*/g, (w) => {
      if (LEXICON.includes(w.toLowerCase())) return w;
      const r = BY_FOLD.get(fold(w));
      if (!r) return w;
      return w === w.toUpperCase() && w.length > 2 ? r.toUpperCase() : /^[A-Z]/.test(w) || /^[l1|]/.test(w) ? r[0].toUpperCase() + r.slice(1) : r;
    })
    .replace(/\s+([,.;:%)])/g, '$1')
    .replace(/(\d)\s*,\s*(?=\d{2,3}\b)/g, '$1,')
    .replace(/(\d)\.\s+(?=\d+\s*%)/g, '$1.')
    .replace(/(\w)\s+'s\b/g, "$1's")
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// ------------------------------------------------------------------------------- statements

interface Cell {
  col: number;
  text: string;
}
interface Unit {
  /** the figures of one statement were joined to the label on the line below it: a person confirms */
  joined?: boolean;
  label: string;
  body: string;
  table: boolean;
  page: ParsedPage;
  lines: Line[];
  /** the board of its column or its part */
  board?: PolicyBoard | null;
}

const MARK = /^(?:\(?(?:[a-z]|[ivx]{1,5}|[IVX]{1,5}|\d{1,2})[.)]\)?|\([A-Z]\)|[A-Z]\.|[A-Z]\d{1,2}[.)]?|\d{1,2}(?:\.\d{1,2}){1,3}[.)]?|(?:Para|Clause|Section|Article|Rule|Part)\s+[\dA-Z]{1,3}[.):]?)\s+(?=\S)/;
const SERIAL = /^\(?(?:\d{1,2}|[a-z]|[ivx]{1,5})[.)]?\)?$/;
const markStyle = (t: string): string | null => {
  const m = MARK.exec(t);
  return m ? m[0].trim().replace(/\d+/g, '#').replace(/\b[ivx]+\b/g, 'r').replace(/\b[IVX]{2,}\b/g, 'R').replace(/\b[A-Z]\b/g, 'L').replace(/\b[a-z]\b/g, 'l') : null;
};
/** a bullet, or what a scan makes of one ("e", "o", "¢", "«") before a word in capitals or a figure */
const BULLET = /^(?:[•·●○◦▪■□◆➢➤►>*«»¢©®°§~+=–—-]{1,2}|[eo0](?=\s+["'(]?[A-Z]))(?:\s+|$)/;
const BULLET_CELL = /^(?:[•·●○◦▪■□◆➢➤►>*«»¢©®°§~+=–—-]{1,2}|[eo0v])$/;
const HAS_FIGURE = /\d\s*%|per\s?cent|\d\s*(?:crores?|crs?\b|lakhs?|lacs?|million|billion|mn\b|bn\b)|\b(?:AAA|AA|A|BBB|BB)\s?[+-]/i;

const IPO_PART = /\bIPOs?\b|initial\s+public|public\s+(?:issues?|offers?|offerings?)|primary\s+(?:market|issues?)/i;
const OTHER_PART =
  /\b(?:bonds?|debentures?|NCDs?|mutual\s+funds?|government\s+securities|g-?\s?secs?|SDLs?|treasury\s+bills?|t-?bills?|SLR|secondary\s+market|money\s+market|commercial\s+papers?|certificates?\s+of\s+deposits?|derivatives?|foreign\s+exchange|forex|preference\s+shares?|venture\s+capital|AIFs?|REITs?|InvITs?|security\s+receipts?|pass[\s-]through|securiti[sz]ation|repo)\b/i;

/** a statement on another asset class by its own words, and not on public issues */
export const namesOther = (t: string) => OTHER_PART.test(t) && !IPO_PART.test(t);

/** a heading: short, no figure, no full stop, not a sentence */
function isHeading(t: string): boolean {
  const body = t.replace(MARK, '').replace(/^[^A-Za-z0-9"'(]+/, '').trim();
  if (!body || body.length > 80 || /[.;,]$/.test(body) || HAS_FIGURE.test(body)) return false;
  const words = body.split(/\s+/);
  if (words.length > 10 || !/^["'(]?[A-Z]/.test(body)) return false;
  return !/\b(?:shall|should|must|will|may|is|are|has|have)\b/.test(body);
}

/** Columns of a page by the places its cells start, left to right. */
function columnsOf(page: ParsedPage): number[] {
  const xs = page.lines.filter((l) => l.cells.length >= 2).flatMap((l) => l.cells.map((c) => c.x0)).sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const x of xs) {
    const g = groups[groups.length - 1];
    if (g && x - g[g.length - 1] <= 9) g.push(x);
    else groups.push([x]);
  }
  const need = Math.max(2, Math.ceil(page.lines.filter((l) => l.cells.length >= 2).length * 0.2));
  return groups.filter((g) => g.length >= need).map((g) => Math.min(...g));
}

/**
 * The column a cell stands in: the last one that starts at or before it. A cell that is not the
 * first of its line and starts nearer to the next column belongs to that one (a scan reads a few
 * points of white or a stray mark as the start of the cell).
 */
const colOf = (cols: number[], x: number, first: boolean): number => {
  let k = 0;
  for (let i = 0; i < cols.length; i++) if (x >= cols[i] - 10) k = i;
  if (!first && k + 1 < cols.length && cols[k + 1] - x < x - cols[k]) k++;
  return k;
};

/**
 * The statements of the policy in reading order, and the lines under a heading on another asset
 * class when the policy also has a heading on public issues.
 */
export function readUnits(doc: ParsedDocument, parts?: PolicyParts): { units: Unit[]; outside: Set<Line> } {
  const units: Unit[] = [];
  const outside = new Set<Line>();
  const heads = doc.pages.flatMap((p) => p.lines.map((l) => cleanScan(l.text))).filter(isHeading);
  const scoped = heads.some((t) => IPO_PART.test(t) && !OTHER_PART.test(t)) && heads.some((t) => OTHER_PART.test(t) && !IPO_PART.test(t));
  let away = false;
  let ipo = false;
  let awayStyle: string | null = null;
  let wasOut = false;
  for (const page of doc.pages) {
    const cols = columnsOf(page);
    const serialCol = cols.length >= 2 && page.lines.filter((l) => l.cells.length >= 2 && SERIAL.test(l.cells[0].text.trim())).length >= 2;
    const labelCol = serialCol ? 1 : 0;
    const gaps = page.lines.slice(1).map((l, i) => page.lines[i].y - l.y).filter((g) => g > 2).sort((a, b) => a - b);
    const pitch = gaps[Math.floor(gaps.length / 2)] ?? 0;
    let lastY: number | null = null;
    const ends = page.lines.map((l) => l.x1).sort((a, b) => b - a);
    const edge = ends[Math.floor(ends.length * 0.1)] ?? 0;
    const justified = page.lines.length >= 15 && ends.filter((x) => Math.abs(x - edge) <= 4).length >= page.lines.length * 0.3;
    let shortEnd = false;
    let row: { cells: Cell[]; lines: Line[]; serial: boolean } | null = null;
    let prose: { text: string; lines: Line[] } | null = null;
    // a table with a column for each board: the board of each column
    let byColumn: Map<number, PolicyBoard> | null = null;
    const boardOfLines = (ls: Line[]) => parts?.boards.get(ls[0]) ?? null;
    const endRow = () => {
      if (row) {
        const at = (f: (c: Cell) => boolean) => row!.cells.filter(f).map((c) => c.text).join(' ').trim();
        // a row without a serial number in a numbered table has its label in its first cell
        const upTo = row.serial || !serialCol ? labelCol : Math.min(...row.cells.map((c) => c.col));
        const label = at((c) => c.col <= upTo && !(c.col === 0 && serialCol && SERIAL.test(c.text)));
        const body = at((c) => c.col > upTo);
        const split = byColumn ? [...byColumn].map(([col, board]) => ({ board, text: at((c) => c.col === col) })) : [];
        if (split.length && split.every((x) => x.text)) for (const x of split) units.push({ label: at((c) => c.col < Math.min(...byColumn!.keys()) && !(c.col === 0 && serialCol && SERIAL.test(c.text))), body: x.text, table: true, page, lines: row.lines, board: x.board });
        else if (label || body) units.push({ label, body, table: true, page, lines: row.lines, board: boardOfLines(row.lines) });
      }
      row = null;
    };
    const endProse = () => {
      if (prose) units.push({ label: '', body: prose.text, table: false, page, lines: prose.lines, board: boardOfLines(prose.lines) });
      prose = null;
    };
    for (const line of page.lines) {
      const t = cleanScan(line.text);
      if (!/[A-Za-z0-9]/.test(t)) continue;
      // a bullet or a clause mark set apart from its text is the start of that text; a bullet is
      // kept as "•", where a new statement starts
      const cells: { x0: number; text: string }[] = [];
      let lead: { x0: number; text: string } | null = null;
      line.cells.forEach((c, i) => {
        const raw = c.text.trim();
        const text = BULLET.test(raw) && !BULLET_CELL.test(raw) ? `• ${cleanScan(raw.replace(BULLET, ''))}` : cleanScan(raw);
        const next = line.cells[i + 1];
        if (next && (BULLET_CELL.test(raw) || (line.cells.length === 2 && i === 0 && SERIAL.test(raw)))) lead = { x0: c.x0, text: BULLET_CELL.test(raw) ? '•' : text };
        else {
          cells.push({ x0: c.x0, text: lead ? `${lead.text} ${text}` : text });
          lead = null;
        }
      });
      const placed: Cell[] = cells.map((c, i) => ({ col: cols.length >= 2 ? colOf(cols, c.x0, i === 0) : 0, text: c.text }));
      // in justified text, a line that stops short of the margin ends its paragraph, so a capital
      // at the start of the next line starts a new one (a list whose bullets the scan lost)
      const tail = placed.length - 1;
      if (justified && shortEnd && /^["'(]?[A-Z]/.test(placed[tail].text) && (placed[tail].col > 0 || placed.length === 1)) placed[tail].text = `• ${placed[tail].text}`;
      shortEnd = line.x1 < edge - 8;
      const bulleted = /^•/.test(placed[0].text);
      // more white than between the lines of a paragraph: a new statement
      const gap: number = lastY === null ? 0 : lastY - line.y;
      lastY = line.y;
      const apart = pitch > 0 && gap > pitch * 1.45;
      const wide = new Set(placed.map((c) => c.col)).size;
      if (wide < 2 && isHeading(t)) {
        // a heading: does the part it opens belong to public issues?
        const style = markStyle(t);
        const strong = !!style || t === t.toUpperCase();
        if (strong && OTHER_PART.test(t) && !IPO_PART.test(t)) [away, ipo, awayStyle] = [true, false, style];
        else if (IPO_PART.test(t)) [away, ipo, awayStyle] = [false, true, style];
        else if ((away || ipo) && style && style === awayStyle) away = ipo = false;
      }
      const heads = wide >= 2 && !HAS_FIGURE.test(t) ? placed.map((c) => ({ col: c.col, b: boardNamed(c.text) })) : [];
      if (heads.some((x) => x.b === 'SME') && heads.some((x) => x.b === 'MAINBOARD')) {
        endRow();
        endProse();
        byColumn = new Map(heads.flatMap((x) => (x.b === 'SME' || x.b === 'MAINBOARD' ? [[x.col, x.b] as const] : [])));
        continue;
      }
      // a part of the policy starts here: what stood open before it has ended
      if (parts?.starts.has(line)) {
        endRow();
        endProse();
        byColumn = null;
      }
      const out = scoped && away;
      if (out) outside.add(line);
      if (out !== wasOut) {
        endRow();
        endProse();
        wasOut = out;
      }
      const first = placed[0];
      const startsSerial = serialCol && first.col === 0 && SERIAL.test(first.text);
      const lower = /^[a-z(•]/.test(first.text) && !MARK.test(first.text);
      if (wide >= 2) {
        endProse();
        const opens = serialCol ? startsSerial || !row?.serial : first.col <= labelCol && !(row && lower);
        if (opens || !row) {
          endRow();
          row = { cells: [], lines: [], serial: startsSerial };
        }
        row!.cells.push(...placed);
        row!.lines.push(line);
        continue;
      }
      // one cell on the line: it carries on an open row when it stands under a later column, or
      // under the label without starting a new statement
      if (row && (first.col > labelCol || (first.col === labelCol && (lower || serialCol)))) {
        row.cells.push(...placed);
        row.lines.push(line);
        continue;
      }
      endRow();
      if (MARK.test(t) || bulleted || apart || isHeading(t) || !prose) {
        endProse();
        prose = { text: placed.map((c) => c.text).join(' '), lines: [line] };
        if (isHeading(t)) endProse();
      } else {
        prose = prose as { text: string; lines: Line[] };
        prose.text += ` ${placed.map((c) => c.text).join(' ')}`;
        prose.lines.push(line);
      }
    }
    endRow();
    endProse();
  }
  return { units: joinBelow(units), outside };
}

/**
 * A label set beside the middle of its value, or wrapped under it, ends up on the line below the
 * figure ("Minimum Rs. 900 crore" over "Market capitalisation"). Where a row has a rupee amount and
 * names no subject of its own, the short label right below it is tried as its label.
 */
function joinBelow(units: Unit[]): Unit[] {
  const out: Unit[] = [...units];
  units.forEach((u, i) => {
    const n = units[i + 1];
    if (!n || n.page !== u.page || !HAS_AMOUNT.test(`${u.label} ${u.body}`)) return;
    const below = n.table ? n.label : n.body;
    if (below.length > 45 || HAS_FIGURE.test(below)) return;
    const own = sentences(u.body).filter((x) => HAS_AMOUNT.test(x));
    for (const x of own) if (!ANY_LIMIT.test(x) && !ANY_LIMIT.test(u.label)) out.push({ label: below, body: x, table: true, page: u.page, lines: [...u.lines, ...n.lines.slice(0, 1)], joined: true, board: u.board });
  });
  return out;
}

// ------------------------------------------------------------------------------- figures

const WORDS: Record<string, number> = { half: 0.5, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, 'twenty five': 25, 'twenty-five': 25, thirty: 30, forty: 40, fifty: 50 };
const NUM_WORD = Object.keys(WORDS).sort((a, b) => b.length - a.length).join('|');
interface Fig {
  value: number;
  precision: number;
  at: number;
  end: number;
  text: string;
}
const places = (s: string) => (s.includes('.') ? Math.pow(10, -s.split('.')[1].length) : 1);

/** Shares ("10%", "ten per cent (10%)"), without those of a bank's net worth or capital funds. */
/** what a percentage of another limit is followed by */
export const OF_A_LIMIT = /^\s*of\s+(?:the\s+|any\s+|its\s+)?(?:[A-Za-z-]+\s+){0,5}(?:limits?|thresholds?)\b/i;
type Share = Fig & { ofFunds: boolean; base: 'net worth' | 'capital' | 'capital and reserves' | null };
function percents(t: string): Share[] {
  const re = new RegExp(String.raw`\b(\d{1,3}(?:\.\d+)?|${NUM_WORD})\s*(?:%|per\s?cent\b|percent\b)(?:\s*\(\s*\d{1,3}(?:\.\d+)?\s*%?\s*\))?`, 'gi');
  // "75% of the stop loss limits" is an alert level on another limit, not a limit
  return [...t.matchAll(re)].filter((m) => !OF_A_LIMIT.test(t.slice(m.index! + m[0].length))).map((m) => {
    const value = WORDS[m[1].toLowerCase()] ?? Number(m[1]);
    const after = t.slice(m.index! + m[0].length, m.index! + m[0].length + 70);
    const of = /^\s*(?:of\s+)?(?:the\s+)?(?:bank's\s+|our\s+|its\s+)?(?:own\s+)?(?:(net\s*worth)|(capital\s+funds?|(?:eligible\s+)?capital\s+base|tier)|paid[\s–—-]*up\s+(?:share\s+|equity\s+)?capital\s+(?:and|&)\s+(?:free\s+)?reserves)/i.exec(after);
    return { value, precision: places(m[1]), at: m.index!, end: m.index! + m[0].length, text: m[0], ofFunds: !!of, base: !of ? null : of[1] ? 'net worth' : of[2] ? 'capital' : 'capital and reserves' };
  });
}

const SCALE: [RegExp, number][] = [[/^cr/i, 1e7], [/^la[ck]/i, 1e5], [/^m/i, 1e6], [/^b/i, 1e9]];
function amounts(t: string): Fig[] {
  const re = /(?:(?:Rs\.?|₹|INR|Rupees)\s*)?(\d[\d,]*(?:\.\d+)?)\s*(?:\/-\s*)?(crores?|crs?\.?|lakhs?|lacs?|millions?|mn|billions?|bn)(?![a-z])/gi;
  return [...t.matchAll(re)].map((m) => {
    const u = SCALE.find(([r]) => r.test(m[2]))![1];
    const n = m[1].replace(/,/g, '');
    return { value: Math.round(Number(n) * u * 100) / 100, precision: places(n) * u, at: m.index!, end: m.index! + m[0].length, text: m[0] };
  });
}

const RATING = /(?:^|[\s"'(/:])((?:AAA|AA|BBB|BB|A)\s?(?:\(\s?[+\-–—−]\s?\)|[+\-–—−_~](?!\w))?|AAA|AA|BBB|BB)(?=$|[\s"'),./;:])/g;
const GRADE_LEAD = /(?:than|least|minimum|of|is|be|below|rated|grade|rating|issuer)\s*[:"']?\s*$/i;
/**
 * Ratings in a text. A bare "A", or an "A" with white before its sign, counts only after a word that
 * leads to a grade: "ANNEX A - RATING SCALE" and "A fall of 5%" state none.
 */
function ratings(t: string): { value: string; at: number; end: number }[] {
  return [...t.matchAll(RATING)]
    .map((m) => {
      const at = m.index! + m[0].indexOf(m[1]);
      return { value: m[1].toUpperCase().replace(/[\s()]/g, '').replace(/[–—−_~]/g, '-'), at, end: at + m[1].length, printed: m[1].trim() };
    })
    .filter((r) => !/^A(?:$|\s)/.test(r.printed) || (GRADE_LEAD.test(t.slice(0, r.at)) && /^\s*(?:$|["'),./;:]|with|or|and)/i.test(t.slice(r.end))));
}

// ------------------------------------------------------------------------------- subjects

const MARKET_VALUE = /market\s+(?:cap\b|value\b)|\bcapitali[sz]ation\b|\bm-?cap\b/i;
const FLOAT = /free[\s-]*float|public\s+(?:float|(?:share)?holding)|(?:held|owned)\s+by\s+(?:the\s+)?public|non-?\s?promoters?\b/i;
const STOP = /stop[\s-]*loss|(?:exit|loss|sell)\s+(?:trigger|limit|level)|cut[\s-]*loss/i;
const DROP = /\b(?:falls?|fallen|drops?|dropped|declines?|declined|lost|loses?|loss|below|erosion|down)\b/i;
const COST = /\b(?:cost|acquisition|purchase|allot(?:ted|ment)|issue\s+price|buying|book\s+value)\b/i;
const HOLDS = /\b(?:hold(?:s|ing|ings)?|shareholding|stake|own(?:s|ership)?)\b|\bshare\s+(?:of|in)\s+the\s+(?:issuer|company)/i;
const GROUPING = /\bindustr(?:y|ies)\b|\bsectors?\b|\b(?:business\s+)?groups?\b/i;
const ONE_ISSUER = /\b(?:single|one|each|any|per|an?)\s+(?:single\s+|one\s+)?(?:SME\s+)?(?:IPO\s+)?(?:issuer|company|scrip|script|entity|issue|stock|IPO)\b|\bissuer\s+(?:limit|cap|ceiling)\b/i;
const YEARLY = /\b(?:annual|yearly|per\s+annum|financial\s+year|fiscal|(?:for|in|during|of)\s+(?:the|a|any)\s+year)\b/i;
const BOOK = /\b(?:outstanding|IPO\s+(?:book|portfolio)|at\s+any\s+(?:time|point))\b/i;
const CAPITAL_MARKET = /capital\s+markets?|\bCME\b/i;
const OTHER_AMOUNT = /\b(?:issue|offer)\s+size\b|\bsize\s+of\s+the\s+(?:issue|offer)\b|\bturnover\b|\brevenues?\b|\bsales\b|\bapplication\s+(?:size|amount|money)\b|\bapprov(?:al|ing|ed\s+by)\b|\bsanction|\bdelegat|\bauthority\b/i;
const HAS_AMOUNT = /\d\s*(?:crores?|crs?\b|lakhs?|lacs?)/i;
const ANY_LIMIT = new RegExp([MARKET_VALUE, GROUPING, ONE_ISSUER, YEARLY, BOOK, OTHER_AMOUNT].map((x) => x.source).join('|'), 'i');
/** who the general rule is relaxed for: a person applies the exception, it is not the rule */
const RELAXED_FOR = /\b(?:tech(?:nology)?\w*|start-?ups?|digital|new[\s-]+(?:age|economy)|platform)\b[^.;]{0,40}\b(?:compan(?:y|ies)|issuers?|issues?|entit(?:y|ies)|IPOs?|firms?|led|platforms?)\b/i;

const BORROWER = /\b(?:borrowers?|counterpart(?:y|ies)|obligors?)\b/i;
const TECH = /\b(?:tech(?:nology)?\w*|start-?ups?|digital|new[\s-]+(?:age|economy)|platform)\b/i;
const SINGLE_BORROWER = /\b(?:single|individual|one|any|each|per)\s+(?:single\s+|individual\s+)?(?:borrowers?|counterpart(?:y|ies)|obligors?)\b|\b(?:single|individual)\s*(?:and|or|\/)\s*group\s+(?:borrowers?|counterpart)/i;
const GROUP_BORROWER = /\bgroups?\s+(?:of\s+)?(?:(?:connected|related)\s+)?(?:borrowers?|counterpart(?:y|ies)|obligors?)\b|\bborrower\s+groups?\b|\b(?:borrowers?|counterparties)\s+(?:belonging\s+to|of|in)\s+(?:the\s+|a\s+|one\s+|any\s+)?(?:same\s+|single\s+)?group\b|\bconnected\s+(?:borrowers|counterparties)\b/i;
const DEFAULTER = /\bdefaulters?\b|\bcaution\s+(?:list|advice)/i;
/** the bank's own profit, a condition on the bank and not on the issuer */
export const BANK_PROFIT = /\bbank(?:'s)?\s+(?:(?:shall|should|must|has|have|had|itself|also|to|be|is|was)\s+){0,4}(?:(?:reported|earned|made|posted|shown)\b[^.;]{0,20}profit|profitable|net\s+profits?)/i;
/** a stake that needs the regulator's approval: a step of the procedure, not the bank's own limit */
export const NEEDS_APPROVAL = /\b(?:without|prior)\s+(?:the\s+)?(?:prior\s+)?approval\b[^.;]{0,40}\b(?:Reserve\s+Bank|RBI)\b|\b(?:Reserve\s+Bank|RBI)\b[^.;]{0,30}\bapproval\b|\bwithout\s+prior\s+approval\b/i;
/** a stake in one of the bank's own ventures, not in an issuer */
export const SPECIAL_ENTITY = /\basset\s+reconstruction\b|\bARCs?\b|\bsubsidiar(?:y|ies)\b|\bjoint\s+ventures?\b/i;
/** years in business or of a good record, apart from years of profit */
export const TRACK = /\btrack\s+record\b|\brecord\s+of\s+(?:operations?|business)\b|\b(?:operating|business)\s+(?:history|record)\b|\b(?:in\s+(?:operation|existence|business)|operational)\s+for\b/i;
const NEG = /\b(?:not|no|nor|never|without|free\s+(?:of|from))\b/i;
const DEFAULTED = /\bdefault(?:ed|s)?\b/i;
const NO_DEFAULT = /\b(?:not|no|never)\b[^.;]{0,30}\bdefault(?:ed|s)?\b/i;
const LITIGATION = /\blitigations?\b|\blegal\s+(?:cases?|proceedings?|actions?|disputes?)\b|\bcriminal\s+(?:cases?|proceedings?)\b/i;
const CONFLICT = /\bconflicts?\s+of\s+interests?\b/i;
/** a conflict of interest of people of the bank is a rule of conduct, not a condition on the issuer */
const PEOPLE = /\b(?:members?|committee|employees?|staff|officers?|officials?|dealers?|analysts?|vote|recuse)\b/i;
const LISTING = /\b(?:shall|should|must|will|to|are\s+to|is\s+to)\s+be\s+listed\b[^.;]*\bexchanges?\b|(?<!\bnot\s)\blist(?:ed|ing)\s+on\s+(?:a|any|one)\s+(?:recogni[sz]ed|registered)\b/i;
const ALL_ENTITIES = /\ball\b|\baggregate\b|\btogether\b|\btotal\b/i;
/** the conditions a policy sets on the issuer that a person has to look into */
const noLitigation = (t: string) => LITIGATION.test(t) && /\b(?:not|no|nor|never|without|free\s+(?:of|from))\b[^.;]{0,40}\b(?:litigation|legal|criminal)/i.test(t);
const noConflict = (t: string) => CONFLICT.test(t) && NEG.test(t) && !PEOPLE.test(t);

/** the holding limit of the banking law, apart from the bank's own, lower one */
export const STATUTORY = /\bsection\s*19\b|\bbanking\s+regulation\b|\bB\.?\s?R\.?\s+Act\b|\bpledgee\b|\bmortgagee\b|\bstatutory\s+(?:limit\s+on\s+)?(?:share)?holding/i;
export const statutoryHolding = (t: string) => /\bshare|\bhold/i.test(t) && (STATUTORY.test(t) || (/\bpaid[\s-]*up\b/i.test(t) && /\bwhichever\b/i.test(t) && percents(t).length >= 2));

/** The checks made only where the policy states them: what each is about, in any wording. */
export const STATED_ONLY: { key: string; label: string; topic: RegExp }[] = [
  { key: 'pol.maxStatHolding', label: 'statutory limit on the holding in a company', topic: /\bsection\s*19\b|\bpledgee\b|\bmortgagee\b|\bstatutory\s+(?:limit\s+on\s+)?(?:share)?holding/i },
  { key: 'pol.singleBorrowerPct', label: 'single borrower limit', topic: SINGLE_BORROWER },
  { key: 'pol.groupBorrowerPct', label: 'group borrower limit', topic: GROUP_BORROWER },
  { key: 'pol.defaulterCheck', label: 'defaulter list check', topic: DEFAULTER },
  { key: 'pol.trackRecordYears', label: 'rule on the years of track record', topic: /\btrack\s+record\b[^.;]{0,40}\byears?\b|\byears?['’]?\s+(?:of\s+)?track\s+record\b/i },
  { key: 'pol.noLitigation', label: 'condition on legal cases against the issuer', topic: /\b(?:not|no)\b[^.;]{0,20}\bmaterial\s+(?:litigation|legal)/i },
  { key: 'pol.defaultYears', label: 'condition on past defaults of the issuer', topic: NO_DEFAULT },
  { key: 'pol.noConflict', label: 'condition on conflicts of interest with the issuer', topic: /\b(?:issuer|company|investee)\b[^.;]{0,40}\b(?:not|no)\b[^.;]{0,20}\bconflicts?\s+of\s+interest/i },
  { key: 'pol.listing', label: 'condition on the listing of the shares', topic: LISTING },
  { key: 'pol.entityEquityPct', label: "ceiling on the equity investment in one entity, as a share of the bank's capital and reserves", topic: /\bequity\s+investments?\b[^.;]{0,60}\b(?:any|one|single)\s+(?:one\s+|single\s+)?entity\b/i },
  { key: 'pol.allEquityPct', label: "ceiling on all equity investments, as a share of the bank's capital and reserves", topic: /\baggregate\s+(?:of\s+(?:all\s+)?)?equity\s+investments?\b/i },
];

/** A rule with its exception in brackets ("... (other than start-ups, ...)"): the rule, and the exception as a statement of its own */
const EXCEPTION = /\(\s*((?:excluding|except(?:ing)?|other\s+than|save\s+for|barring)\b[^()]*(?:\([^()]*\)[^()]*)*)\)/gi;

/** one statement each: at ";" and at the end of a sentence (never at "Rs." or "No.") */
function sentences(t: string): string[] {
  const apart = [...t.matchAll(EXCEPTION)].map((m) => m[1]);
  if (apart.length) return [...sentences(t.replace(EXCEPTION, '')), ...apart];
  return t
    .split(/\s*•\s*|;\s*|(?<=[a-z0-9%)\]"'+\-]|[A-Z]{3})(?<!\b(?:Rs|No|Nos|Sr|Cr|Crs|Cl|viz|approx|Ltd|Pvt|Co|e\.g|i\.e))\.\s+(?=["(]?[A-Z])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const yearsIn = (t: string): Fig[] =>
  [...t.matchAll(new RegExp(String.raw`\b(\d{1,2}|${NUM_WORD})\b(?:\s*\(\s*\w+\s*\))?\s+(?:(?:immediately|consecutive|completed|full|preceding|previous|past|last|financial|fiscal)\s+){0,3}years?\b`, 'gi'))].map((m) => ({ value: WORDS[m[1].toLowerCase()] ?? Number(m[1]), precision: 1, at: m.index!, end: m.index! + m[0].length, text: m[0] }));

const MIN_ONLY = /\b(?:at\s+least|not\s+(?:be\s+)?(?:less|lower|below)|no\s+(?:less|lower)|minimum)\b/i;
const MAX_ONLY = /\b(?:not\s+(?:exceed|be\s+more|more|above|hold\s+more)|maximum|up\s?to|no\s+more|restricted\s+to|limited\s+to|capped)\b/i;

/**
 * A sentence with several figures can set several limits ("Rs. 315 crore in a financial year and not
 * more than Rs. 23 crore per issuer"): it is cut at the "and", "with" or "but" after each figure
 * that has another figure behind it, so each figure is read with its own words.
 */
function limitsOf(s: string, join = true): string[] {
  const figs = [...percents(s), ...amounts(s)].sort((a, b) => a.at - b.at);
  const cuts: number[] = [];
  for (let i = 0; i + 1 < figs.length; i++) {
    const m = /,?\s+(?:(?:out\s+)?of\s+which|and(?!\s+(?:free\s+)?reserves)|with|but|while|whereas)\s+/i.exec(s.slice(figs[i].end, figs[i + 1].at));
    if (m) cuts.push(figs[i].end + m.index);
  }
  if (/\brespectively\b/i.test(s)) return [s];
  const parts = [...cuts, s.length].map((to, i) => s.slice(i ? cuts[i - 1] : 0, to).replace(/^,?\s+(?:(?:out\s+)?of\s+which|and|with|but|while|whereas)\s+/i, '').trim()).filter(Boolean);
  // "Rs. 200 crore and 1% of net worth": a share of the bank's funds with no subject of its own is
  // a second limit on the subject before it
  const out: string[] = [];
  for (const p of parts) {
    const bare = join && out.length && percents(p).some((x) => x.ofFunds) && !ANY_LIMIT.test(p) && !BORROWER.test(p) && !CAPITAL_MARKET.test(p) && !HOLDS.test(p);
    if (bare) out[out.length - 1] += ` and ${p}`;
    else out.push(p);
  }
  return out;
}

/** "where the holding is below 6%, no report is needed": a figure in a condition sets no limit */
const inCondition = (t: string, f: Fig) => /\b(?:where|when|if|unless)\b[^,;]*$/i.test(t.slice(0, f.at));

/** what one statement says: the parameter it is about and its figures of that parameter's kind */
interface Said {
  key: string;
  value: number | string;
  precision?: number;
  notes?: string[];
}
function statementReads(label: string, s: string): Said[] {
  const out: Said[] = [];
  const t = label ? `${label}: ${s}` : s;
  const pct = percents(t);
  const own = pct.filter((p) => !p.ofFunds);
  const funds = pct.filter((p) => p.ofFunds);
  const amt = amounts(t);
  const each = (key: string, figs: Fig[]) => figs.forEach((f) => out.push({ key, value: f.value, precision: f.precision }));

  const share = (key: string, f: Share, more: string[] = []) => out.push({ key, value: f.value, precision: f.precision, notes: [...(f.base ? [`Share of: ${f.base}`] : []), ...more] });

  if (DEFAULTER.test(t)) return [{ key: 'pol.defaulterCheck', value: 'Required' }];
  // one statement can set several conditions on the issuer
  if (NO_DEFAULT.test(t)) each('pol.defaultYears', yearsIn(t));
  if (noLitigation(t)) out.push({ key: 'pol.noLitigation', value: 'Required' });
  if (noConflict(t)) out.push({ key: 'pol.noConflict', value: 'Required' });
  if (LISTING.test(t)) out.push({ key: 'pol.listing', value: 'Required' });
  if (out.length || NO_DEFAULT.test(t)) return out;
  if (BANK_PROFIT.test(t)) return out;
  if (TRACK.test(t) && !/\bprofit/i.test(t)) {
    each('pol.trackRecordYears', yearsIn(t));
    return out;
  }
  if (statutoryHolding(t) && own.length) {
    own.filter((f) => !inCondition(t, f)).forEach((f) => share('pol.maxStatHolding', f, funds.length ? [`Own funds: ${funds[0].value}`] : []));
    return out;
  }
  if (HOLDS.test(t) && (NEEDS_APPROVAL.test(t) || SPECIAL_ENTITY.test(t))) return out;
  const single = SINGLE_BORROWER.test(t);
  const group = GROUP_BORROWER.test(t);
  if ((single || group) && pct.length) {
    // "a further 5% with the Board's approval" is no part of the ordinary limit
    const figs = pct.filter((f) => !inCondition(t, f) && !/\b(?:additional|further|extra)\b[^%]{0,30}$/i.test(t.slice(0, f.at)));
    const order = t.search(SINGLE_BORROWER) <= t.search(GROUP_BORROWER) ? ['pol.singleBorrowerPct', 'pol.groupBorrowerPct'] : ['pol.groupBorrowerPct', 'pol.singleBorrowerPct'];
    if (single && group && figs.length === 2) {
      const base = figs[1].base;
      figs.forEach((f, i) => share(order[i], { ...f, base: f.base ?? base }));
    } else if (single !== group) figs.forEach((f) => share(single ? 'pol.singleBorrowerPct' : 'pol.groupBorrowerPct', f));
    return out;
  }

  // rating and outlook: the only subject with two parameters in one statement
  if (/\brat(?:ing|ings|ed)\b|investment\s+grade/i.test(t) && !/\brated?\s+(?:of|at)\s+interest/i.test(t)) {
    for (const r of ratings(t)) out.push({ key: 'pol.minRating', value: r.value });
    const o = /\b(stable|positive)\b/i.exec(t);
    if (o) out.push({ key: 'pol.minOutlook', value: o[1][0].toUpperCase() + o[1].slice(1).toLowerCase() });
    // a row can hold the rating and the market capitalisation together
    if (MARKET_VALUE.test(t)) each('pol.minMcap', amt);
    if (out.length) return out;
  }
  if (CAPITAL_MARKET.test(t) && pct.length) {
    const direct = /\bdirect\b/i.test(t);
    const all = /\b(?:aggregate|total|overall|all\s+forms)\b/i.test(t);
    if (direct !== all) each(direct ? 'pol.cmeDirectPct' : 'pol.cmeAggregatePct', pct);
    return out;
  }
  if (own.length && (STOP.test(t) || (DROP.test(t) && COST.test(t) && !HOLDS.test(t.replace(/\ba\s+holding\b/i, ''))))) {
    each('pol.stopLossPct', own);
    return out;
  }
  if (own.length && FLOAT.test(t) && !/\bbank(?:'s)?\b/i.test(t)) {
    if (!(MAX_ONLY.test(t) && !MIN_ONLY.test(t))) each('pol.minFreeFloat', own.filter((f) => !inCondition(t, f)));
    return out;
  }
  if (own.length && HOLDS.test(t) && !/promoter|pledg|lock-?in/i.test(t) && (/\bbank(?:'s)?\b/i.test(t) || /\bequity\b|post[\s-]*issue/i.test(t))) {
    if (!(MIN_ONLY.test(t) && !MAX_ONLY.test(t))) each('pol.maxBankHolding', own.filter((f) => !inCondition(t, f)));
    return out;
  }
  if (MARKET_VALUE.test(t) && amt.length) {
    each('pol.minMcap', amt);
    return out;
  }
  if (/\bprofit/i.test(t) && !amt.length) {
    each('pol.profitYears', yearsIn(t));
    return out;
  }
  if (OTHER_AMOUNT.test(t)) return out;
  const key = GROUPING.test(t) ? 'pol.maxIndustryGroup' : ONE_ISSUER.test(t) ? 'pol.maxIssuer' : BOOK.test(t) ? 'pol.ipoSubLimit' : YEARLY.test(t) ? 'pol.annualLimit' : null;
  if (!key) return out;
  if (amt.length && !MIN_ONLY.test(t)) each(key, amt.filter((f) => !inCondition(t, f)));
  // a share of the bank's funds, alone or beside the amount: "whichever is lower" unless it says higher
  if (funds.length && !MIN_ONLY.test(t)) {
    const which = /whichever\s+is\s+(?:the\s+)?(?:higher|greater|more)|higher\s+of|greater\s+of/i.test(t) ? ['Whichever: higher'] : [];
    funds.filter((f) => !inCondition(t, f)).forEach((f) => share(`${key}Pct`, f, which));
  }
  return out;
}

/** "SME platform" names a board, not a technology platform */
const noSme = (t: string) => t.replace(/\b(?:SMEs?|small\s+and\s+medium\s+enterprises?)(?:\s*\(SMEs?\))?(?:\s+(?:platforms?|boards?|exchange))?/gi, ' ');

/** The short name of a row or the page, for the citation. */
const locatorOf = (u: Unit): string => (u.table && u.label ? `Row "${u.label.length > 60 ? `${u.label.slice(0, 57)}...` : u.label}"` : `Page ${u.page.pageNo}`);

/**
 * "The investment in the equity of any one entity shall not exceed 12% of the Bank's paid-up share
 * capital and reserves, and in all entities 25%": ceilings on the bank's equity book, apart from its
 * own limits for public issues. Null when the statement sets none.
 */
function equityCeilings(s: string): Said[] | null {
  if (!/\bequity\b|\bshares\b/i.test(s) || statutoryHolding(s)) return null;
  const parts = limitsOf(s, false);
  if (!parts.some((p) => percents(p).some((x) => x.base === 'capital and reserves'))) return null;
  const whole = parts.length === 1;
  return parts.flatMap((p) =>
    percents(p)
      .filter((f) => (whole || f.ofFunds || ALL_ENTITIES.test(p)) && !inCondition(p, f))
      .map((f) => ({ key: ALL_ENTITIES.test(p) ? 'pol.allEquityPct' : 'pol.entityEquityPct', value: f.value, precision: f.precision, notes: ['Share of: capital and reserves'] })),
  );
}

export function readPolicyRows(doc: ParsedDocument, parts?: PolicyParts): { reads: RowRead[]; notes: RowNote[]; outside: Set<Line> } {
  const { units, outside } = readUnits(doc, parts);
  const reads: RowRead[] = [];
  const notes: RowNote[] = [];
  for (const u of units) {
    const raw = u.lines.map((l) => l.text).join(' ');
    if (/\bmeans\b|\bis\s+defined\s+as\b/i.test(u.body)) continue;
    const label = u.label.replace(MARK, '');
    // the board its own words name goes before that of its label, its column or its part
    const named = (t: string) => boardNamed(t);
    const boardFor = (s: string): PolicyBoard | null => {
      const b = named(s) ?? named(label) ?? u.board ?? null;
      return b === 'both' ? null : b;
    };
    // every sentence of a row stands under the row's label
    for (const s of sentences(u.body.replace(MARK, '') || label)) {
      // a row whose label names technology-led issuers relaxes the profit rule only: any other limit in it stays
      if (RELAXED_FOR.test(noSme(s)) || (RELAXED_FOR.test(noSme(label)) && /\bprofit/i.test(s) && !HAS_FIGURE.test(s))) {
        // what the policy asks of a technology-led issuer in place of the ordinary profit rule, in its own words
        if (/\bprofit/i.test(`${label} ${s}`) && TECH.test(noSme(`${label} ${s}`))) reads.push({ key: 'pol.techProfitRule', value: (RELAXED_FOR.test(s) || !label ? s : `${label}: ${s}`).slice(0, 300), page: u.page, lines: u.lines, raw, locator: locatorOf(u), outside: false, other: false, joined: false, board: boardFor(s) });
        if (HAS_FIGURE.test(s) || yearsIn(s).length) {
          const keys = [...new Set(statementReads(label, s).map((r) => r.key))];
          if (keys.length) notes.push({ keys, text: `The policy relaxes or changes a rule for some issuers (page ${u.page.pageNo}): "${s.slice(0, 160)}". A person decides whether it applies` });
        }
        continue;
      }
      // a condition whose words are there and whose figure the scan lost: a person reads the page
      if (NO_DEFAULT.test(s) && !yearsIn(s).length) notes.push({ keys: ['pol.defaultYears'], text: `The policy sets a condition on past defaults on page ${u.page.pageNo}, and no number of years was read for it`, board: boardFor(s), seen: true });
      if (/\bgood\s+track\s+record\b/i.test(s) && !yearsIn(s).length) notes.push({ keys: ['pol.trackRecordYears'], text: `The policy asks for a good track record on page ${u.page.pageNo}, and no number of years was read for it`, board: boardFor(s), seen: true });
      for (const r of equityCeilings(label ? `${label}: ${s}` : s) ?? limitsOf(s).flatMap((part) => statementReads(label, part))) {
        reads.push({ key: r.key, value: r.value, precision: r.precision, notes: r.notes, page: u.page, lines: u.lines, raw, locator: locatorOf(u), outside: outside.has(u.lines[0]) && !IPO_PART.test(`${label} ${s}`), other: namesOther(s), joined: !!u.joined, board: ANY_BOARD.has(r.key) ? null : boardFor(s) });
      }
    }
  }
  return { reads, notes, outside };
}

/** The policy's version and effective date, in wordings the clause reader does not take. */
export function readPolicyHead(pages: ParsedPage[]): { version?: { value: string; line: Line; page: ParsedPage }; effective?: { value: string; line: Line; page: ParsedPage } } {
  const out: ReturnType<typeof readPolicyHead> = {};
  const DATE = String.raw`(\d{1,2}(?:st|nd|rd|th)?[\s\-/.]+(?:[A-Za-z]{3,9}|\d{1,2})[\s\-/.,]+\d{4}|[A-Za-z]{3,9}\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})`;
  const V = /\b(?:version|ver\.|edition)(?:\s*(?:no\.?|number))?\s*[:.\-]?\s*v?(\d{1,2}(?:\.\d{1,2}){0,2})\b/i;
  const E = new RegExp(String.raw`\b(?:effective|applicable|w\.?\s?e\.?\s?f\.?|with\s+effect|in(?:to)?\s+force)(?:\s+(?:date|from|since|on|as\s+of))*\s*[:\-]?\s*${DATE}`, 'i');
  for (const page of pages.slice(0, 3))
    for (const line of page.lines) {
      const t = cleanScan(line.text);
      const v = V.exec(t);
      if (v && !out.version) out.version = { value: v[1], line, page };
      const e = E.exec(t);
      const iso = e ? parseDate(e[1].replace(/(\d)\.(?=\d)/g, '$1/').replace(/-(?=\d{1,2}-)/g, '/').replace(/,/g, '')) ?? parseDate(e[1]) : null;
      if (iso && !out.effective) out.effective = { value: iso, line, page };
    }
  return out;
}
