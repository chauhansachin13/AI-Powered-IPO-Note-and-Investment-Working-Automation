// Typography that carries no meaning is written one way when a page's cells are built, so that no
// reader depends on the form a printer chose. Made-up strings only.
import { describe, expect, it } from 'vitest';
import { plainTypography, retypeset } from '../src/engine/pdf/layout';
import type { Line } from '../src/engine/types';

describe('plainTypography', () => {
  it('writes a hyphen in its other forms, and an en dash inside a word, as "-"', () => {
    expect(plainTypography('Non\u2013Institutional Bidders')).toBe('Non-Institutional Bidders');
    expect(plainTypography('Paid\u2011up capital')).toBe('Paid-up capital');
    expect(plainTypography('Post\u2010Offer')).toBe('Post-Offer');
  });

  it('writes a minus sign, and a dash printed against the figure it negates, as "-"', () => {
    expect(plainTypography('\u22124.21')).toBe('-4.21');
    expect(plainTypography('Loss per share \u20134.21')).toBe('Loss per share -4.21');
    expect(plainTypography('(\u20147.5)')).toBe('(-7.5)');
  });

  it('leaves a range, a nil in a table and the dash of a sentence as printed', () => {
    expect(plainTypography('2024\u201325')).toBe('2024\u201325');
    expect(plainTypography('18 \u2013 22')).toBe('18 \u2013 22');
    expect(plainTypography('\u2013')).toBe('\u2013');
    expect(plainTypography('timely figures\u2014such as orders')).toBe('timely figures\u2014such as orders');
  });

  it('drops soft hyphens and zero-width characters, and writes a ligature as its letters', () => {
    expect(plainTypography('Regis\u00ADtrar')).toBe('Registrar');
    expect(plainTypography('Book\u200B Running')).toBe('Book Running');
    expect(plainTypography('O\uFB03ce pro\uFB01t cash \uFB02ow')).toBe('Office profit cash flow');
  });

  it('returns the same string when there is nothing to change', () => {
    const s = 'Net asset value per share 41.20';
    expect(plainTypography(s)).toBe(s);
  });
});

describe('retypeset', () => {
  const cell = (text: string, x0: number) => ({ text, x0, x1: x0 + 10 });
  const line = (...texts: string[]): Line => ({ text: texts.join(' '), cells: texts.map((t, i) => cell(t, i * 20)), x0: 0, x1: 100, y: 10, yTop: 20 }) as unknown as Line;

  it('puts every cell through the rule and joins the line again', () => {
    const out = retypeset([line('Basic EPS', '\u22124.21', '3.10')]);
    expect(out[0].cells.map((c) => c.text)).toEqual(['Basic EPS', '-4.21', '3.10']);
    expect(out[0].text).toBe('Basic EPS -4.21 3.10');
  });

  it('returns the same array when no cell changes', () => {
    const lines = [line('Revenue from operations', '120.50')];
    expect(retypeset(lines)).toBe(lines);
  });
});
