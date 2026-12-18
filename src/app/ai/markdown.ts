// Lightweight markdown parser for language-model answers in the UI.
// Turns headings, bullet/numbered lists, bold, italic and inline code into a plain AST so the
// renderer emits pure React elements (no HTML strings, no dangerouslySetInnerHTML), while keeping
// inline citation markers pinned to the exact character offsets of the source blocks.

export interface MarkedBlock {
  text: string;
  refs: number[];
}

export interface RefMarker {
  pos: number;
  refs: number[];
}

export type InlineStyle = 'plain' | 'bold' | 'italic' | 'code';

export interface InlinePart {
  style: InlineStyle;
  text: string;
  /** Citation markers immediately following chunks inside this part, keyed by offset in `text`. */
  markers: RefMarker[];
}

export type MdBlock =
  | { kind: 'heading'; level: number; parts: InlinePart[] }
  | { kind: 'paragraph'; lines: InlinePart[][] }
  | { kind: 'ul'; items: InlinePart[][] }
  | { kind: 'ol'; items: InlinePart[][] }
  | { kind: 'table'; head: InlinePart[][]; rows: InlinePart[][][] };

/** Join cited blocks into a single text plus the positions where each block's citations attach. */
export function flattenBlocks(blocks: MarkedBlock[]): { text: string; markers: RefMarker[] } {
  let text = '';
  const markers: RefMarker[] = [];
  for (const b of blocks) {
    text += b.text;
    if (b.refs.length) markers.push({ pos: text.length, refs: [...b.refs] });
  }
  return { text, markers };
}

/** Pull markers whose offset lies in [start, end] (or (start, end] when skipStart is true). */
function sliceMarkers(markers: RefMarker[], start: number, end: number, includeStart: boolean): RefMarker[] {
  const out: RefMarker[] = [];
  for (const m of markers) {
    if ((includeStart ? m.pos >= start : m.pos > start) && m.pos <= end) out.push({ pos: m.pos - start, refs: m.refs });
  }
  return out;
}

/** Append an inline part, slicing any citation markers inside [start, end]. */
function pushPart(out: InlinePart[], style: InlineStyle, full: string, markers: RefMarker[], start: number, end: number, includeStart: boolean): void {
  if (end <= start && !markers.some((m) => (includeStart ? m.pos >= start : m.pos > start) && m.pos <= end)) return;
  const text = full.slice(start, end);
  out.push({ style, text, markers: sliceMarkers(markers, start, end, includeStart) });
}

/**
 * Parse inline markdown (**bold**, __bold__, *italic*, `code`) over `full[rangeStart..rangeEnd]`.
 * Unmatched markers stay literal except an unclosed trailing `**` during live streaming.
 */
export function parseInline(full: string, rangeStart: number, rangeEnd: number, markers: RefMarker[], streaming = false): InlinePart[] {
  const out: InlinePart[] = [];
  let i = rangeStart;
  let plainStart = rangeStart;
  let first = true;

  const emitExact = (pos: number) => {
    const exact = sliceMarkers(markers, pos, pos, true);
    if (exact.length) out.push({ style: 'plain', text: '', markers: exact });
  };

  const flushPlain = (end: number) => {
    if (end > plainStart || (first && sliceMarkers(markers, plainStart, end, true).length > 0)) {
      pushPart(out, 'plain', full, markers, plainStart, end, first);
      first = false;
    }
  };

  while (i < rangeEnd) {
    // Escaped markdown char like \*
    if (full[i] === '\\' && i + 1 < rangeEnd && /[*_`]/.test(full[i + 1])) {
      flushPlain(i);
      pushPart(out, 'plain', full, markers, i + 1, i + 2, first);
      first = false;
      i += 2;
      plainStart = i;
      continue;
    }

    // Inline code: `...`
    if (full[i] === '`') {
      const close = full.indexOf('`', i + 1);
      if (close > i + 1 && close < rangeEnd) {
        flushPlain(i);
        pushPart(out, 'code', full, markers, i + 1, close, false);
        first = false;
        emitExact(close + 1);
        i = close + 1;
        plainStart = i;
        continue;
      }
    }

    // Bold: **...** or __...__
    if ((full[i] === '*' && full[i + 1] === '*') || (full[i] === '_' && full[i + 1] === '_')) {
      const delim = full[i] + full[i + 1];
      const next = full[i + 2];
      // Require non-whitespace after opening delimiter so `2 ** 3` stays literal.
      if (i + 2 < rangeEnd && !/\s/.test(next)) {
        let close = full.indexOf(delim, i + 2);
        while (close > i + 2 && close + 2 <= rangeEnd && /\s/.test(full[close - 1])) {
          close = full.indexOf(delim, close + 2);
        }
        if (close > i + 2 && close + 2 <= rangeEnd) {
          flushPlain(i);
          pushPart(out, 'bold', full, markers, i + 2, close, false);
          first = false;
          emitExact(close + 2);
          i = close + 2;
          plainStart = i;
          continue;
        }
        if (streaming && i + 2 <= rangeEnd) {
          // Hide an unclosed ** while streaming so stars do not flash before closing arrives.
          flushPlain(i);
          pushPart(out, 'bold', full, markers, i + 2, rangeEnd, false);
          return out;
        }
      }
    }

    // Single *italic* (skip footnote stars like `Shares*` and bullets)
    if (full[i] === '*' && full[i + 1] !== '*') {
      const prev = i > rangeStart ? full[i - 1] : '';
      const next = i + 1 < rangeEnd ? full[i + 1] : '';
      if (next && !/\s/.test(next) && (!prev || /[\s([{"']/.test(prev))) {
        let close = full.indexOf('*', i + 1);
        while (close > i + 1 && close < rangeEnd) {
          if (full[close + 1] !== '*' && !/\s/.test(full[close - 1])) break;
          close = full.indexOf('*', close + 1);
        }
        if (close > i + 1 && close < rangeEnd) {
          flushPlain(i);
          pushPart(out, 'italic', full, markers, i + 1, close, false);
          first = false;
          emitExact(close + 1);
          i = close + 1;
          plainStart = i;
          continue;
        }
      }
    }

    i++;
  }

  flushPlain(rangeEnd);
  return out;
}

const HEADING_RE = /^(#{1,4})\s+(.*)$/;
const UL_RE = /^\s*[-*•]\s+(.*)$/;
const OL_RE = /^\s*\d+[.)]\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function isTableRow(line: string): boolean {
  const t = line.trim();
  return t.includes('|') && t.replace(/\|/g, '').trim().length > 0;
}

function splitTableCells(line: string, lineStart: number): { start: number; end: number }[] {
  const trimmedLeft = line.length - line.trimStart().length;
  let s = trimmedLeft;
  let e = line.trimEnd().length;
  if (line[s] === '|') s++;
  if (e > s && line[e - 1] === '|') e--;
  const cells: { start: number; end: number }[] = [];
  let cur = s;
  for (let i = s; i <= e; i++) {
    if (i === e || line[i] === '|') {
      let cs = cur;
      let ce = i;
      while (cs < ce && /\s/.test(line[cs])) cs++;
      while (ce > cs && /\s/.test(line[ce - 1])) ce--;
      cells.push({ start: lineStart + cs, end: lineStart + ce });
      cur = i + 1;
    }
  }
  return cells;
}

/** Parse markdown text (or flattened cited blocks) into structural blocks preserving ref markers. */
export function parseMarkdown(blocks: MarkedBlock[], streaming = false): MdBlock[] {
  const { text, markers } = flattenBlocks(blocks);
  if (!text) return [];

  const lines: { start: number; end: number; raw: string }[] = [];
  let pos = 0;
  while (pos <= text.length) {
    const nl = text.indexOf('\n', pos);
    const end = nl < 0 ? text.length : nl;
    lines.push({ start: pos, end, raw: text.slice(pos, end) });
    if (nl < 0) break;
    pos = nl + 1;
  }

  const out: MdBlock[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const ln = lines[idx];
    if (!ln.raw.trim()) {
      idx++;
      continue;
    }

    // Heading
    const hm = HEADING_RE.exec(ln.raw);
    if (hm) {
      const contentStart = ln.start + hm[0].length - hm[2].length;
      out.push({ kind: 'heading', level: hm[1].length, parts: parseInline(text, contentStart, ln.end, markers, streaming) });
      idx++;
      continue;
    }

    // Pipe table (header row + separator row)
    if (idx + 1 < lines.length && isTableRow(ln.raw) && TABLE_SEP_RE.test(lines[idx + 1].raw)) {
      const head = splitTableCells(ln.raw, ln.start).map((c) => parseInline(text, c.start, c.end, markers, streaming));
      idx += 2;
      const rows: InlinePart[][][] = [];
      while (idx < lines.length && isTableRow(lines[idx].raw) && lines[idx].raw.trim()) {
        rows.push(splitTableCells(lines[idx].raw, lines[idx].start).map((c) => parseInline(text, c.start, c.end, markers, streaming)));
        idx++;
      }
      out.push({ kind: 'table', head, rows });
      continue;
    }

    // Unordered list
    if (UL_RE.test(ln.raw)) {
      const items: InlinePart[][] = [];
      while (idx < lines.length) {
        const m = UL_RE.exec(lines[idx].raw);
        if (!m) break;
        const contentStart = lines[idx].start + m[0].length - m[1].length;
        items.push(parseInline(text, contentStart, lines[idx].end, markers, streaming));
        idx++;
      }
      out.push({ kind: 'ul', items });
      continue;
    }

    // Ordered list
    if (OL_RE.test(ln.raw)) {
      const items: InlinePart[][] = [];
      while (idx < lines.length) {
        const m = OL_RE.exec(lines[idx].raw);
        if (!m) break;
        const contentStart = lines[idx].start + m[0].length - m[1].length;
        items.push(parseInline(text, contentStart, lines[idx].end, markers, streaming));
        idx++;
      }
      out.push({ kind: 'ol', items });
      continue;
    }

    // Paragraph (consecutive non-blank, non-block lines)
    const pLines: InlinePart[][] = [];
    while (idx < lines.length) {
      const cur = lines[idx];
      if (!cur.raw.trim() || HEADING_RE.test(cur.raw) || UL_RE.test(cur.raw) || OL_RE.test(cur.raw)) break;
      if (idx + 1 < lines.length && isTableRow(cur.raw) && TABLE_SEP_RE.test(lines[idx + 1].raw)) break;
      pLines.push(parseInline(text, cur.start, cur.end, markers, streaming));
      idx++;
    }
    if (pLines.length) out.push({ kind: 'paragraph', lines: pLines });
  }

  return out;
}
