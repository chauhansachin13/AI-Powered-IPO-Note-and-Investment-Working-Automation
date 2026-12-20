/** Exposure summaries as PowerPoint decks: what is stated is read, and what is not is left to a person. */
import { describe, expect, it } from 'vitest';
import { readDeck, scoreDecks } from './slideBench/run';
import { readSlides } from '../src/engine/ingest/slides';
import { extractExposureSlides } from '../src/engine/extract/exposureSlides';
import { newContext } from '../src/engine/extract/common';
import type { ParsedDocument, SourceDocument } from '../src/engine/types';

describe('exposure decks', () => {
  it('reads the practice decks with nothing wrong or invented', async () => {
    const t = await scoreDecks('D');
    expect([t.right, t.wrong, t.invented, t.missed]).toEqual([t.n, 0, 0, 0]);
  });
  it('cites the cell, and says which cell is blank', async () => {
    const d2 = (await readDeck('D2')).ctx.out.find((c) => c.fieldKey === 'exp.aggregateCme')!;
    expect([d2.citation.locator, d2.citation.excerpt]).toEqual(["'Slide 1'!D7", 'Slide 1: Total, Aggregate CME | 1,065.00 (Rs. crore)']);
    expect((await readDeck('D3')).ctx.fieldNotes!.map((n) => n.text).join(' ')).toMatch(/"Total" under "Direct" is blank/);
  });
  it('takes no date for the deck from a line that dates a figure of its own', () => {
    const line = (r: number, text: string) => ({ r, cells: [{ c: 1, addr: `A${r}`, v: text, text }] });
    const ctx = newContext({ docId: 'e', key: 'S1', fileName: 'e.pptx', docType: 'EXPOSURE_SUMMARY' } as unknown as SourceDocument, { pages: [], warnings: [] } as unknown as ParsedDocument);
    extractExposureSlides(ctx, { kind: 'workbook', slides: true, sheets: [{ name: 'Slide 1', rows: [line(1, 'Exposure as on Aug 2026'), line(3, 'Exposure as on May 31, 2026 415.20 crore')] }] }, []);
    expect(ctx.out.map((c) => [c.fieldKey, c.value, c.confidence])).toEqual([['exp.asOf', '2026-08-31', 0.7]]);
    expect(ctx.fieldNotes![0].keys).toEqual(['exp.directCme', 'exp.aggregateCme']);
  });
  it('says what to do with a file that is not a .pptx', async () => {
    await expect(readSlides(new Uint8Array([1, 2, 3]))).rejects.toThrow(/saved again as \.pptx/);
  });
});
