// Directors and underwriting, as the offer document states them. "Our Management" prints a table
// of the board (name, designation, DIN, age) and a brief profile of each director; "General
// Information" prints the underwriting agreement, whose table is as a rule blank until the price is
// known. Everything is quoted with its page: nothing is summarised, and nothing is filled in.

import type { Line, ParsedDocument, ParsedPage, TableValue } from '../types';
import { add, confidenceForPage, lineBox, noteUnread, pagesOfOptionalChapter, type ExtractContext } from './common';

export interface Director {
  name: string;
  designation: string;
  din: string | null;
  age: number | null;
  profile: string | null;
  page: ParsedPage;
  profilePage: ParsedPage | null;
}
interface At {
  line: Line;
  page: ParsedPage;
  text: string;
}

const PROFILE_HEAD = /^(?:a\s+)?(?:brief\s+)?(?:profiles?|biograph(?:y|ies)|details)\s+of\s+(?:our\s+|the\s+)?(?:board\s+of\s+)?directors?\b\W*(?:of\s+our\s+company\W*)?$/i;
const BRIEF = /^brief\b/i;
const FOOT = /^(?:page\s+)?\d{1,3}$/i;
const LABEL = /^(?:date\s+of|address|occupation|nationality|experience|qualification|current\s+term|term|period|din\b|age\b|pan\b|designation|original|tenure|email|e-mail|father|residential|status|initially|appointed)|^(?:[sdwc]\/o\b|son\s+of|wife\s+of|daughter\s+of|husband)/i;
const HEADER_WORDS = /^(?:(?:name|designation|date|birth|of|address|experience|occupation|nationality|qualification|current|term|period|directorships?|and|din|age|in|years?|sr|s|no|other|companies|the|board|details|regarding|pan|initial|appointment|status)\b[\s.,:()/&]*)+$/i;
const TITLE = /^(?:(?:mr|mrs|ms|dr|shri|smt|prof|ca|cs|adv)\.?\s+)+/i;
const ROLE = /\b(?:director|chair(?:man|person|woman)?|managing|nominee|independent|executive|emeritus|ceo|cfo|officer)\b/i;
const key = (s: string) => s.replace(TITLE, '').toLowerCase().replace(/[^a-z]/g, '');
const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1').trim();
/** a name without its footnote marks */
const nameOf = (s: string) => tidy(s.replace(/^\d{1,2}[.)]\s*/, '').replace(/[*#^@$†‡~]+|\(\d\)/g, ' ').replace(/^name\s*:\s*/i, '')).replace(/[,;:]$/, '');
const isName = (s: string) => /^[A-Z]/.test(s) && s.length <= 60 && /[a-z]|[A-Z]{3}/.test(s) && !/\d|:/.test(s) && s.split(' ').length <= 8 && !/\b(?:directors|board|table|company|companies|shares?|name|india)\b/i.test(s);
/** "MR. ARUN RAO, WHOLE-TIME DIRECTOR": a name and its role on one line */
const TITLED = /^(?:mr|mrs|ms|dr|shri|smt)\.?\s+([^,]{4,50}),\s*(.*\b(?:director|chair\w*|officer)\b.*)$/i;
const NAMED = /^(?:\d{1,2}\s*[.)]\s*)?name\s*:\s*(\S.*)$/i;
const proper = (t: string) => (t === t.toUpperCase() ? t.toLowerCase().replace(/(^|[\s.'’-])([a-z])/g, (_, a, b) => a + b.toUpperCase()) : t);

const pagesOf = (P: ParsedDocument) => {
  const own = pagesOfOptionalChapter(P, /^OUR MANAGEMENT$/i);
  return own.length ? own : pagesOfOptionalChapter(P, /OUR MANAGEMENT|BOARD OF DIRECTORS/i);
};

export function readDirectors(P: ParsedDocument): Director[] {
  const all = pagesOf(P).flatMap((page) => page.lines.map((line): At => ({ line, page, text: line.text.trim() }))).filter((a) => a.text && !FOOT.test(a.text));
  const heads = all.map((a, i) => (PROFILE_HEAD.test(a.text) ? i : -1)).filter((i) => i >= 0);
  const profileAt = heads.find((i) => BRIEF.test(all[i].text)) ?? heads.find((i) => !/^details/i.test(all[i].text)) ?? -1;

  // the board table: each entry ends (or, with the age under it, nearly ends) with its DIN
  const table = all.slice(0, profileAt > 0 ? profileAt : 400);
  const dins = table.flatMap((a, i) => a.line.cells.filter((c) => /^DIN\b/i.test(c.text.trim())).map((c) => {
    const m = /\bDIN\b\D{0,25}(\d{7,8})\b/i.exec(`${a.line.cells.filter((x) => x.x0 >= c.x0).map((x) => x.text).join(' ')} ${table[i + 1]?.text ?? ''}`);
    return { i, x: c.x0, din: m ? m[1].padStart(8, '0') : null };
  })).filter((d) => d.din);
  const out: Director[] = [];
  if (dins.length) {
    const xs = dins.map((d) => d.x).sort((a, b) => a - b);
    const x = xs[Math.floor(xs.length / 2)];
    // where the next column starts: the place most lines have a cell at, well to the right
    const right = new Map<number, number>();
    for (const a of table.slice(0, dins[dins.length - 1].i)) for (const c of a.line.cells) if (c.x0 > x + 120) right.set(Math.round(c.x0 / 4) * 4, (right.get(Math.round(c.x0 / 4) * 4) ?? 0) + 1);
    const often = [...right].filter(([, n]) => n >= Math.max(3, dins.length)).map(([p]) => p);
    const edge = often.length ? Math.min(...often) - 4 : x + 260;
    const until = Math.min(table.length, dins[dins.length - 1].i + 12);
    const inCol = (a: At) => tidy(a.line.cells.filter((c) => c.x0 >= x - 8 && c.x0 < edge).map((c) => c.text).join(' '));
    const col = table.slice(0, until).map((a, i) => ({ a, i, t: inCol(a) })).filter((e) => e.t && !HEADER_WORDS.test(e.t));
    const enough = Math.max(1, dins.length * 0.6);
    // Where each entry starts. Documents order its lines differently, so the place of the name is
    // taken from the table itself: printed as "Name: ...", or with the role on one line, or as the
    // line above the label that opens every entry (a designation, a DIN, "S/o ...").
    let starts: { i: number; a: At; name: string; role: string }[] = [];
    const named = table.slice(0, until).flatMap((a, i) => { const m = NAMED.exec(a.text) ?? NAMED.exec(inCol(a)); return m ? [{ i, a, name: nameOf(NAMED.exec(inCol(a))?.[1] ?? m[1]), role: '' }] : []; });
    const titled = table.slice(0, until).flatMap((a, i) => { const m = TITLED.exec(a.text); return m ? [{ i, a, name: proper(nameOf(m[1])), role: proper(m[2]) }] : []; });
    if (named.length >= enough) starts = named;
    else if (titled.length >= enough) starts = titled;
    else {
      const kind = (t: string) => LABEL.exec(t)?.[0].toLowerCase().replace(/[^a-z/]/g, '').replace(/^[dwcs]\/o$|^(?:son|wife|daughter)of$/, 's/o') ?? null;
      const above = new Map<string, { i: number; a: At; name: string; role: string }[]>();
      col.forEach((e, k) => {
        const next = col[k + 1] && kind(col[k + 1].t);
        const name = nameOf(e.t);
        if (!next || kind(e.t) || !isName(name) || ROLE.test(name)) return;
        // a long name wraps: its last word stands alone on the second line
        const prev = col[k - 1];
        const wrapped = name.split(' ').length === 1 && prev && !kind(prev.t) && isName(nameOf(prev.t)) && !ROLE.test(prev.t) && e.i - prev.i === 1;
        above.set(next, [...(above.get(next) ?? []), { i: wrapped ? prev.i : e.i, a: wrapped ? prev.a : e.a, name: wrapped ? `${nameOf(prev.t)} ${name}` : name, role: '' }]);
      });
      // the label that opens an entry is the one that comes first in the table
      const open = [...above].filter(([, v]) => v.length >= enough).sort((p, q) => p[1][0].i - q[1][0].i)[0];
      if (open) starts = open[1];
      else
        // no label at all: a name with its role on one of the next lines
        starts = col.filter((e, k) => isName(nameOf(e.t)) && !LABEL.test(e.t) && !ROLE.test(e.t) && col[k + 1] && ROLE.test(col[k + 1].t)).map((e) => ({ i: e.i, a: e.a, name: nameOf(e.t), role: '' }));
    }
    for (const d of dins) {
      const k = starts.reduce((b, st, n) => (st.i <= d.i ? n : b), -1);
      // one name to one DIN: a DIN with no name of its own before it is not given its neighbour's
      if (k < 0 || dins.some((o) => o.i < d.i && o.i >= starts[k].i && o.din !== d.din) || out.some((o) => o.din === d.din)) continue;
      const st = starts[k];
      const end = Math.min(starts[k + 1]?.i ?? until, until);
      const lines = col.filter((e) => e.i > st.i && e.i < end);
      // "Designation | Independent Director": the label in one column, the value in the next
      const beside = table.slice(st.i, end).map((a) => /^designation\s*[:–-]?\s*(\S.*)$/i.exec(a.text)?.[1]).find((v) => v && ROLE.test(v));
      const di = lines.findIndex((e) => /^designation\b/i.test(e.t));
      let desig = '';
      if (di >= 0) {
        const rest = (e: { a: At; t: string }) => e.t.replace(/^designation\s*[:–-]*\s*/i, '');
        desig = rest(lines[di]);
        // a label column: the value stands in the next one
        if (!desig && /^designation\s+\S/i.test(lines[di].a.text)) desig = tidy(lines[di].a.text.replace(/^.*?designation\s*[:–-]*\s*/i, ''));
        else
          for (const e of lines.slice(di + 1, di + 5)) {
            if (LABEL.test(e.t) || /^[A-Z][A-Za-z /]{2,40}:/.test(e.t)) break;
            desig += ` ${e.t}`;
          }
      } else if (beside || st.role) desig = beside ?? st.role;
      else
        for (const e of lines.slice(0, 5)) {
          if (LABEL.test(e.t) || /^[A-Z][A-Za-z /]{2,40}:/.test(e.t)) break;
          desig += ` ${e.t}`;
        }
      const near = table.slice(st.i, end);
      const own = near.flatMap((a) => a.line.cells).find((c) => c.x0 > x + 100 && /^\d{2}(?:\s*(?:years|yrs)\.?)?$/i.test(c.text.trim()));
      const said = near.map((a) => /\bAge\s*[:–-]?\s*(\d{2})\b/i.exec(a.text)?.[1]).find(Boolean);
      const age = Number(said ?? own?.text.trim().slice(0, 2) ?? NaN);
      out.push({ name: st.name, designation: tidy(desig.replace(/\s\((?:[ivx]{1,4}|[a-z])\)(?=\s|$)/g, ' ')).replace(/[*#^@$†‡~,;:\s]+$/, ''), din: d.din, age: age >= 18 && age <= 99 ? age : null, profile: null, page: st.a.page, profilePage: null });
    }
  }

  // the profiles: each starts with the director's name, at the start of a line
  if (profileAt >= 0) {
    const rest = all.slice(profileAt + 1);
    const keys = out.map((d) => key(d.name)).filter((k) => k.length >= 5);
    const starts: { i: number; d: Director }[] = [];
    rest.forEach((a, i) => {
      const k = key(a.text.replace(/^\d{1,2}\.\s*/, ''));
      const n = keys.findIndex((x) => k.startsWith(x));
      const d = n >= 0 ? out.find((z) => key(z.name) === keys[n])! : null;
      if (d && !starts.some((s) => s.d === d) && (i === 0 || /[.:”")\d]$|^[^a-z]*$/.test(rest[i - 1].text) || rest[i - 1].line.x1 < a.line.x1 - 40 || PROFILE_HEAD.test(rest[i - 1].text))) starts.push({ i, d });
    });
    const widest = Math.max(...rest.slice(0, 200).map((a) => a.line.x1), 0);
    starts.forEach((s, n) => {
      const to = Math.min(starts[n + 1]?.i ?? s.i + 25, s.i + 25);
      let text = '';
      // the name alone on a line heads the paragraph: left out where the paragraph repeats it
      const first = key(rest[s.i].text.replace(/^\d{1,2}\.\s*/, '')) === key(s.d.name) && key(rest[s.i + 1]?.text ?? '').startsWith(key(s.d.name)) ? s.i + 1 : s.i;
      for (let i = first; i < to; i++) {
        text += ` ${rest[i].text}`;
        // a paragraph ends where a line that closes a sentence stops short of the margin
        if (/[.]["”)]?$/.test(rest[i].text) && rest[i].line.x1 < widest - 25 && tidy(text).length > 120) break;
      }
      text = tidy(text).replace(/^\d{1,2}\.\s*/, '');
      if (text.length < 60) return;
      s.d.profile = text.length > 700 ? `${text.slice(0, 700).replace(/([.!?])\s[^.!?]*$/, '$1')} [...]` : text;
      s.d.profilePage = rest[s.i].page;
    });
  }
  return out;
}

const COUNT: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15 };
/** The size of the board as the document states it ("our Board has nine Directors"), to check the table read. */
export function statedBoardSize(P: ParsedDocument): number | null {
  const t = pagesOf(P).slice(0, 3).flatMap((p) => p.lines.map((l) => l.text)).join(' ').replace(/\s+/g, ' ');
  const n = `(${Object.keys(COUNT).join('|')}|\\d{1,2})`;
  const m = new RegExp(String.raw`\b(?:Board|Company|we)\b(?:(?!minimum|maximum|less\s+than|more\s+than|up\s+to)[^.]){0,60}?\b(?:has|have|had|compris(?:es|ed|ing)|consists?|constituted|composed)\s+(?:of\s+)?${n}\s*(?:\(\s*\w+\s*\)\s*)?directors?\b`, 'i').exec(t);
  return m ? COUNT[m[1].toLowerCase()] ?? Number(m[1]) : null;
}

export interface Underwriting {
  rows: { name: string; shares: number; line: Line; page: ParsedPage }[];
  /** the sentence that says the table is left blank, or that the agreement is to be signed */
  says: string | null;
  page: ParsedPage;
  lines: Line[];
}

export function readUnderwriting(P: ParsedDocument): Underwriting | null {
  const pages = pagesOfOptionalChapter(P, /GENERAL INFORMATION/i);
  const all = (pages.length ? pages : P.pages).flatMap((page) => page.lines.map((line): At => ({ line, page, text: line.text.trim() }))).filter((a) => a.text && !FOOT.test(a.text));
  const at = all.findIndex((a, i) => /^(?:\d+\.\s*)?(?:details\s+of\s+)?(?:the\s+)?underwrit(?:ing|ers?)(?:\s+(?:agreement|arrangements?|of\s+the\s+(?:offer|issue)))?\s*:?$/i.test(a.text) && all.slice(i + 1, i + 12).some((b) => /underwrit/i.test(b.text)));
  if (at < 0) return null;
  const end = all.findIndex((a, i) => i > at + 3 && /^(?:changes?\s+in|capital\s+structure|market\s+making|details\s+of\s+(?:the\s+)?market|filing\s+of|withdrawal|book\s+building|statement\s+of)/i.test(a.text) && a.text.length < 90);
  const body = all.slice(at + 1, Math.min(end > 0 ? end : at + 70, at + 70));
  const rows: Underwriting['rows'] = [];
  body.forEach((a, i) => {
    const c = a.line.cells;
    const at = c.findIndex((y, k) => /^(?:up\s?to\s+)?\d[\d,]{3,}(?:\s+(?:equity\s+)?shares)?[*#^]*$/i.test(y.text.trim()) && (k > 0 || y.x0 > a.page.width * 0.35));
    if (at < 0) return;
    // the name is what stands left of the number, with the lines it wraps from or onto
    const leftOf = (b: At | undefined) => (b ? nameOf(b.line.cells.filter((y) => y.x0 < c[at].x0 - 15).map((y) => y.text).join(' ')) : '');
    const firm = /\b(?:limited|ltd\.?|llp)\)?$/i;
    let name = nameOf(c.slice(0, at).map((y) => y.text).join(' '));
    const up = leftOf(body[i - 1]);
    const down = leftOf(body[i + 1]);
    if (!name) name = /^[A-Z]/.test(up) && !/:/.test(up) ? up : '';
    else if (/^(?:private|pvt|limited|ltd|llp)\b/i.test(name) || (name.includes(')') && !name.includes('('))) name = `${up} ${name}`;
    if (down && firm.test(down) && down.split(' ').length <= 3 && (!firm.test(name) || (name.match(/\(/g) ?? []).length > (name.match(/\)/g) ?? []).length)) name = `${name} ${down}`;
    if (!/^[A-Z]/.test(name) || /:|^total\b/i.test(name)) return;
    rows.push({ name, shares: Number(c[at].text.replace(/[^\d]/g, '')), line: a.line, page: a.page });
  });
  const flat = tidy(body.map((a) => a.text).join(' '));
  const pick = (re: RegExp) => flat.split(/(?<=[.)])\s+(?=[A-Z(])/).find((s) => re.test(s));
  const says = pick(/left\s+blank/i) ?? pick(/\b(?:will|shall|intends?\s+to|propose[sd]?\s+to)\s+(?:be\s+)?enter/i) ?? pick(/\bhundred\b|100\s*%/i) ?? pick(/\bunderwrit/i) ?? null;
  return { rows, says: says ? says.replace(/^\(|\)$/g, '').slice(0, 500) : null, page: all[at].page, lines: all.slice(at, at + 4).map((a) => a.line) };
}

export function extractManagement(ctx: ExtractContext): void {
  const P = ctx.parsed;
  const dirs = readDirectors(P);
  if (dirs.length) {
    const t: TableValue = { columns: ['Director', 'Designation', 'DIN', 'Age', 'Profile, as the offer document words it', 'Page'], rows: dirs.map((d) => [d.name, d.designation || null, d.din, d.age, d.profile, (d.profilePage ?? d.page).pageNo]) };
    const size = statedBoardSize(P);
    const board = dirs.filter((d) => !/emeritus/i.test(d.designation)).length;
    const short = size !== null && size !== board;
    const bare = dirs.filter((d) => !d.profile).map((d) => d.name);
    add(ctx, 'issuer.directors', t, {
      raw: `${dirs.length} directors`,
      page: dirs[0].page,
      excerpt: dirs.map((d) => `${d.name} (${d.designation})`).join('; ').slice(0, 400),
      locator: 'Our Management: board of directors and their profiles',
      confidence: confidenceForPage(dirs[0].page, short ? 0.6 : bare.length ? 0.8 : 0.9),
      method: 'pattern',
      basedOn: [...new Set(dirs.flatMap((d) => [d.page, ...(d.profilePage ? [d.profilePage] : [])]))].filter((p) => p !== dirs[0].page),
      notes: ['In the words of the offer document, each with its page', ...(short ? [`The document states a board of ${size}, and ${board} were read: check the table`] : []), ...(bare.length ? [`No profile read for ${bare.join(', ')}`] : [])],
    });
  } else if (pagesOf(P).length) noteUnread(ctx, ['issuer.directors'], 'The table of directors in "Our Management" was not read');
  const u = readUnderwriting(P);
  if (!u) return;
  if (u.rows.length)
    add(ctx, 'issue.underwriters', { columns: ['Underwriter', 'Shares underwritten', 'Page'], rows: u.rows.map((r) => [r.name, r.shares, r.page.pageNo]) } as TableValue, {
      raw: u.rows.map((r) => r.line.text).join('; '), page: u.rows[0].page, excerpt: u.rows.map((r) => r.line.text).join('; ').slice(0, 400), bbox: lineBox(u.rows.filter((r) => r.page === u.rows[0].page).map((r) => r.line)), locator: 'General Information: underwriting', confidence: confidenceForPage(u.rows[0].page, 0.9), method: 'pattern' });
  if (u.says)
    add(ctx, 'issue.underwriting', u.says, { raw: u.says, page: u.page, excerpt: u.says, bbox: lineBox(u.lines), locator: 'General Information: underwriting', confidence: confidenceForPage(u.page, 0.9), method: 'pattern', notes: u.rows.length ? undefined : ['The offer document names no underwriter with a number of shares: its table is completed in the Prospectus, after the price is known'] });
}
