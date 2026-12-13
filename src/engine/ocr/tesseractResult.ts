// Convert Tesseract.js "blocks" output into the platform OcrPage shape.

import type { OcrLine, OcrPage, OcrWord } from '../platform';

export function tesseractToOcrPage(data: any, width: number, height: number): OcrPage {
  const lines: OcrLine[] = [];
  for (const b of data?.blocks ?? []) {
    for (const p of b.paragraphs ?? []) {
      for (const l of p.lines ?? []) {
        const words: OcrWord[] = (l.words ?? [])
          .filter((w: any) => (w.text ?? '').trim())
          .map((w: any) => ({
            text: w.text,
            conf: w.confidence ?? 0,
            x0: w.bbox.x0,
            y0: w.bbox.y0,
            x1: w.bbox.x1,
            y1: w.bbox.y1,
            ...(Array.isArray(w.symbols) && w.symbols.length ? { symbols: w.symbols.map((c: any) => ({ text: c.text ?? '', conf: c.confidence ?? 0 })) } : {}),
          }));
        if (!words.length) continue;
        lines.push({
          text: (l.text ?? '').trim(),
          conf: l.confidence ?? 0,
          x0: l.bbox.x0,
          y0: l.bbox.y0,
          x1: l.bbox.x1,
          y1: l.bbox.y1,
          words,
        });
      }
    }
  }
  const kept = dropRepeatedWords(lines);
  return { width, height, confidence: data?.confidence ?? 0, text: kept.length === lines.length && data?.text ? data.text : kept.map((l) => l.text).join('\n'), lines: kept };
}

const area = (w: OcrWord) => Math.max(1, (w.x1 - w.x0) * (w.y1 - w.y0));
const overlap = (a: OcrWord, b: OcrWord) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/**
 * Tesseract sometimes reads part of a line a second time as a line of its own: in some layouts the
 * descenders of "p" in "Capital market exposure" come back as a line "P P P p" whose words lie
 * inside the words already read, and they would be merged into the text ("CapitalP market"). A word
 * lying mostly inside a larger word of another line is such a repeat and is dropped, with any line
 * left empty.
 */
export function dropRepeatedWords(lines: OcrLine[]): OcrLine[] {
  const all = lines.flatMap((l, li) => l.words.map((w) => ({ w, li })));
  const repeat = (w: OcrWord, li: number) => all.some((o) => o.li !== li && area(o.w) > area(w) && overlap(w, o.w) >= 0.6 * area(w));
  const out: OcrLine[] = [];
  lines.forEach((l, li) => {
    const words = l.words.filter((w) => !repeat(w, li));
    if (words.length === l.words.length) out.push(l);
    else if (words.length) out.push({ ...l, text: words.map((w) => w.text).join(' '), words });
  });
  return out;
}
