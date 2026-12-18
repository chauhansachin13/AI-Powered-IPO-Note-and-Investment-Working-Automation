// Synthetic tests for Round 6 ROVER sparse-vs-line reconciliation:
// complete un-split number over fragment (deduplicated, rupee-prefix guarded),
// same-digits decimal-dot restoration, and extended dot-left-of-comma invariant.

import { describe, expect, it } from 'vitest';
import {
  fuseScaledOcrReadings,
  reconcileSparseWithLinePass,
  repairOcrNumericPunctuation,
} from '../src/engine/ocr/punct';
import type { OcrPage } from '../src/engine/platform';

function makePage(words: { text: string; conf: number; x0: number; y0: number; x1: number; y1: number }[], width = 2600, height = 3900): OcrPage {
  return {
    width,
    height,
    confidence: 88,
    text: words.map((w) => w.text).join(' '),
    lines: [
      {
        text: words.map((w) => w.text).join(' '),
        conf: 88,
        x0: Math.min(...words.map((w) => w.x0)),
        y0: Math.min(...words.map((w) => w.y0)),
        x1: Math.max(...words.map((w) => w.x1)),
        y1: Math.max(...words.map((w) => w.y1)),
        words,
      },
    ],
  };
}

describe('Round 6: extended dot-left-of-comma invariant', () => {
  it('repairs dots strictly left of internal commas while leaving dates and trailing commas alone', () => {
    expect(repairOcrNumericPunctuation('2,05.80,000')).toBe('2,05,80,000');
    expect(repairOcrNumericPunctuation('1.02.90,000')).toBe('1,02,90,000');
    expect(repairOcrNumericPunctuation('1.45,44,000')).toBe('1,45,44,000');
    expect(repairOcrNumericPunctuation('30.11.2026,')).toBe('30.11.2026,');
    expect(repairOcrNumericPunctuation('22.914,')).toBe('22.914,');
    expect(repairOcrNumericPunctuation('3.558,')).toBe('3.558,');
  });
});

describe('Round 6: reconcileSparseWithLinePass', () => {
  it('restores complete un-split number once when PSM 11 fragments it and restores dropped decimal dot', () => {
    const linePass = makePage([
      { text: '24,66,000', conf: 62, x0: 100, y0: 100, x1: 220, y1: 120 },
      { text: '4.31%', conf: 82, x0: 300, y0: 100, x1: 370, y1: 120 },
      { text: '75,000.00', conf: 90, x0: 500, y0: 100, x1: 620, y1: 120 },
    ]);
    const sparse = makePage([
      { text: '24', conf: 58, x0: 100, y0: 100, x1: 130, y1: 120 },
      { text: '66,000', conf: 60, x0: 135, y0: 100, x1: 220, y1: 120 },
      { text: '431%', conf: 88, x0: 300, y0: 100, x1: 370, y1: 120 },
      // Clean amount whose overlapping linePass token has a rupee-lookalike "7" prefix -> MUST NOT overwrite!
      { text: '5,000.00', conf: 80, x0: 500, y0: 100, x1: 620, y1: 120 },
    ]);
    const out = reconcileSparseWithLinePass(sparse, linePass);
    expect(out.lines[0].words.map((w) => w.text)).toEqual(['24,66,000', '4.31%', '5,000.00']);
  });

  it('guards against rupee-lookalike bare integer prefixes in fuseScaledOcrReadings', () => {
    const base = makePage([
      { text: '03180', conf: 60, x0: 100, y0: 100, x1: 160, y1: 118 },
      { text: '2400', conf: 65, x0: 250, y0: 100, x1: 310, y1: 118 },
      { text: '12,34,000', conf: 48, x0: 400, y0: 100, x1: 540, y1: 118 },
    ]);
    const scaled = makePage(
      [
        { text: '180', conf: 55, x0: 150, y0: 150, x1: 240, y1: 177 },
        { text: '400', conf: 62, x0: 375, y0: 150, x1: 465, y1: 177 },
        { text: '12,34', conf: 50, x0: 600, y0: 150, x1: 700, y1: 177 },
        { text: '000', conf: 50, x0: 705, y0: 150, x1: 810, y1: 177 },
      ],
      3900,
      5850,
    );
    const fused = fuseScaledOcrReadings(base, scaled, 1.5);
    expect(fused.lines[0].words.map((w) => w.text)).toEqual(['180', '400', '12,34,000']);
  });
});
