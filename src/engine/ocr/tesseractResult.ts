// Convert Tesseract.js "blocks" output into the platform OcrPage shape.

import type { OcrLine, OcrPage, OcrWord } from '../platform';

export function tesseractToOcrPage(data: any, width: number, height: number): OcrPage {
  const lines: OcrLine[] = [];
  for (const b of data?.blocks ?? []) {
    for (const p of b.paragraphs ?? []) {
      for (const l of p.lines ?? []) {
        const words: OcrWord[] = (l.words ?? [])
          .filter((w: any) => (w.text ?? '').trim())
          .map((w: any) => ({ text: w.text, conf: w.confidence ?? 0, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 }));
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
  return { width, height, confidence: data?.confidence ?? 0, text: data?.text ?? lines.map((l) => l.text).join('\n'), lines };
}
