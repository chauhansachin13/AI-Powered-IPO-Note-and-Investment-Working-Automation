// Unit tests for the pieces the rest of the engine relies on: number parsing for Indian offer
// documents, formatting, rating order, OCR date repair, precision-aware agreement, the review
// event log (replay, maker-checker, approvals going out of date), the audit hash chain, the
// checks on typed parameters and uploaded snapshot files, and the wording helpers.

import { describe, expect, it } from 'vitest';
import { agreesAtPrecision, fmtCrore, fmtIndian, fmtPct, parseNumber, round } from '../src/engine/util/numbers';
import { checkWeekdayDate } from '../src/engine/util/dates';
import { fmtValue, oneDigitApart } from '../src/engine/resolve/reconcile';
import { ratingRank } from '../src/engine/policy/engine';
import { DEMO_USERS, can, makeEvent, makerCheckerConflict, replay } from '../src/engine/review/events';
import { DEFAULT_PARAMS, checkParameters, describeParameters, formatParam } from '../src/engine/params';
import { periodFromHeader, periodName } from '../src/engine/catalog/periods';
import { matchLabel, plural, sentences, tokens } from '../src/engine/util/text';
import { computeMetrics } from '../src/engine/calc/metrics';
import { ocrLanguageFor, parseDocument } from '../src/engine/ingest/parse';
import { canonicalJson, hashChain, recordedOnEarlierCopy, sealEvents, verifyChain, verifyStoredChain } from '../src/engine/output/audit';
import { canSee, maxLevel } from '../src/engine/security/access';
import type { ParsedPage, ReviewEvent, SourceDocument } from '../src/engine/types';
import type { OcrLine, OcrWord } from '../src/engine/platform';
import { dropRepeatedWords } from '../src/engine/ocr/tesseractResult';
import { ocrToLines, textLayerNeedsOcr } from '../src/engine/pdf/load';
import { detectPrintedPage } from '../src/engine/pdf/layout';
import { STATEMENT_RULES } from '../src/engine/extract/statements';
import { parseToc } from '../src/engine/pdf/sections';
import { readTables } from '../src/engine/pdf/tables';
import { pickItems } from '../src/cli/pickItems';
import type { Cell, Line } from '../src/engine/types';

const [analyst, reviewer, approver, auditor, viewer] = DEMO_USERS;

describe('number parsing', () => {
  it('reads Indian and western digit grouping', () => {
    expect(parseNumber('1,21,74,046').value).toBe(12174046);
    expect(parseNumber('12,174,046').value).toBe(12174046);
    expect(parseNumber('3,743.49').value).toBe(3743.49);
  });
  it('reads brackets as negatives, dashes as nil and keeps the disclosed decimals', () => {
    const n = parseNumber('(177.37)');
    expect(n.value).toBe(-177.37);
    expect(n.negative).toBe(true);
    expect(n.decimals).toBe(2);
    expect(parseNumber('-').isDash).toBe(true);
    expect(parseNumber('N.A.').isNA).toBe(true);
    expect(parseNumber('N.A.').value).toBeNull();
  });
  it('strips currency and footnote markers', () => {
    expect(parseNumber('₹ 700').value).toBe(700);
    expect(parseNumber('508.80*').value).toBe(508.8);
    expect(parseNumber('28.85%').isPercent).toBe(true);
    expect(parseNumber('28.85%').value).toBe(28.85);
  });
});

describe('formatting', () => {
  it('rounds half away from zero without binary artefacts', () => {
    expect(round(2.675, 2)).toBe(2.68);
    expect(round(-2.675, 2)).toBe(-2.68);
  });
  it('formats rupees in crore with Indian grouping and negatives in brackets', () => {
    expect(fmtCrore(40097500000)).toBe('₹4,009.75 cr');
    expect(fmtIndian(-1773700000 / 1e7)).toBe('(177.37)');
    expect(fmtPct(0.49883, 4)).toBe('0.4988%');
  });
  it('shows a computed value in exception text without long decimals or a sign after the rupee mark', () => {
    expect(fmtValue(14.564061024299038, 'PCT')).toBe('14.5641%');
    expect(fmtValue(15, 'PCT')).toBe('15%');
    expect(fmtValue(81.62, 'TIMES')).toBe('81.62x');
    expect(fmtValue(-130370000, 'INR')).toBe('-₹13.037 cr');
    expect(fmtValue(320000000, 'INR')).toBe('₹32 cr');
  });
});

describe('precision-aware agreement', () => {
  it('treats figures as equal at the coarser disclosed precision', () => {
    // ₹852.09 crore vs ₹8,520.92 million: 852.09 vs 852.092 at 2 decimals
    expect(agreesAtPrecision(852.09, 852.092, 2, 3)).toBe(true);
    expect(agreesAtPrecision(81.62, 84.62, 2, 2)).toBe(false);
  });
});

describe('credit rating order', () => {
  it('orders the long-term scale and reads agency prefixes', () => {
    const bbbMinus = ratingRank('BBB-')!;
    expect(ratingRank('CRISIL BBB+/Stable')!).toBeLessThan(bbbMinus);
    expect(ratingRank('ICRA A-')!).toBeLessThan(bbbMinus);
    expect(ratingRank('BB+')!).toBeGreaterThan(bbbMinus);
    expect(ratingRank('IND AA')).toBe(2);
    expect(ratingRank('not rated')).toBeNull();
  });
});

describe('OCR date repair with the printed weekday', () => {
  it('accepts a date that falls on its weekday', () => {
    const r = checkWeekdayDate('BID/OFFER OPENS ON THURSDAY, OCTOBER 15, 2026');
    expect(r.iso).toBe('2026-10-15');
    expect(r.consistent).toBe(true);
  });
  it('repairs a single misread digit only when exactly one correction fits', () => {
    // "OCTOBER 13" printed with WEDNESDAY: only the 14th is a Wednesday one edit away
    const r = checkWeekdayDate('ANCHOR BID DATE: WEDNESDAY, OCTOBER 13, 2026');
    expect(r.consistent).toBe(false);
    expect(r.iso).toBe('2026-10-14');
  });
});

describe('roles and access', () => {
  it('limits actions by role', () => {
    expect(can('analyst', 'conflict-resolved')).toBe(true);
    expect(can('analyst', 'section-approved')).toBe(false);
    expect(can('reviewer', 'section-approved')).toBe(true);
    expect(can('approver', 'note-approved')).toBe(true);
    expect(can('auditor', 'field-corrected')).toBe(false);
    expect(can('viewer', 'export')).toBe(false);
  });
  it('lets the business viewer see public and internal data only', () => {
    expect(canSee('viewer', 'INTERNAL')).toBe(true);
    expect(canSee('viewer', 'CONFIDENTIAL')).toBe(false);
    expect(canSee('analyst', 'RESTRICTED')).toBe(true);
    expect(maxLevel('PUBLIC', 'CONFIDENTIAL', 'INTERNAL')).toBe('CONFIDENTIAL');
  });
});

function log(): ReviewEvent[] {
  const ev: ReviewEvent[] = [];
  const add = (type: ReviewEvent['type'], who: (typeof DEMO_USERS)[number], fields: Partial<ReviewEvent>) => ev.push(makeEvent(ev, type, who, { at: `2026-10-14T1${ev.length % 10}:00:00+05:30`, ...fields }));
  add('conflict-resolved', analyst, { target: { kind: 'field', id: 'val.peerPeAvg' }, after: 81.62, reason: 'Recomputed from the peer table', payload: { unit: 'TIMES', candidateId: 'c1' } });
  add('narrative-edited', analyst, { target: { kind: 'section', id: 'recommendation' }, after: 'Apply for 18 crore', reason: 'Recommendation' });
  add('note-submitted', analyst, { target: { kind: 'note', id: 'case' } });
  add('section-approved', reviewer, { target: { kind: 'section', id: 'valuation' } });
  add('note-approved', approver, { target: { kind: 'note', id: 'case' } });
  return ev;
}

describe('review event log', () => {
  it('rebuilds the case state by replaying events', () => {
    const s = replay(DEFAULT_PARAMS, log());
    expect(s.overrides['val.peerPeAvg'].kind).toBe('selection');
    expect(s.overrides['val.peerPeAvg'].by).toBe(analyst.name);
    expect(s.narrative['recommendation'].text).toBe('Apply for 18 crore');
    expect(s.sections['valuation'].status).toBe('approved');
    expect(s.note.status).toBe('approved');
    expect(s.version).toBe(5);
  });
  it('flags maker-checker: whoever changed a value cannot approve the section using it', () => {
    const ev = log();
    expect(makerCheckerConflict(ev, analyst.id, ['val.peerPeAvg'])).toEqual(['val.peerPeAvg']);
    expect(makerCheckerConflict(ev, reviewer.id, ['val.peerPeAvg'])).toEqual([]);
  });
  it('returns an approved note to draft when its content changes', () => {
    const ev = log();
    ev.push(makeEvent(ev, 'field-corrected', reviewer, { target: { kind: 'field', id: 'fin.pat@FY2026' }, after: 508800000, reason: 'test' }));
    const s = replay(DEFAULT_PARAMS, ev);
    expect(s.note.status).toBe('draft');
    expect(s.note.comment).toMatch(/Changed after approval/);
    expect(s.changes.fields['fin.pat@FY2026']).toBe(6);
  });
  it('keeps the note approved for comments and exports', () => {
    const ev = log();
    ev.push(makeEvent(ev, 'comment-added', auditor, { reason: 'Reviewed' }));
    ev.push(makeEvent(ev, 'export', auditor, {}));
    expect(replay(DEFAULT_PARAMS, ev).note.status).toBe('approved');
  });
  it('removes a reviewer value when its exception is reopened', () => {
    const ev = log();
    ev.push(makeEvent(ev, 'exception-reopened', reviewer, { target: { kind: 'exception', id: 'conflict:val.peerPeAvg' }, reason: 'Recheck', payload: { fieldId: 'val.peerPeAvg' } }));
    expect(replay(DEFAULT_PARAMS, ev).overrides['val.peerPeAvg']).toBeUndefined();
  });
});

describe('case versions', () => {
  it('moves the case version on a change but not when outputs are generated', () => {
    const ev = log();
    const v = ev[ev.length - 1].version;
    ev.push(makeEvent(ev, 'outputs-generated', analyst, { target: { kind: 'case', id: 'c' } }));
    ev.push(makeEvent(ev, 'export', analyst, { target: { kind: 'case', id: 'c' } }));
    expect(ev.slice(-2).map((e) => e.version)).toEqual([v, v]);
    expect(ev.slice(-2).map((e) => e.seq)).toEqual([ev.length - 1, ev.length]);
    ev.push(makeEvent(ev, 'comment-added', reviewer, { reason: 'Check the peers' }));
    expect(ev[ev.length - 1].version).toBe(v + 1);
    expect(replay(DEFAULT_PARAMS, ev).version).toBe(v + 1);
  });
});

describe('audit hash chain', () => {
  it('canonical JSON does not depend on key order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } })).toBe(canonicalJson({ a: { c: [3, { e: 2, f: 1 }], d: 2 }, b: 1 }));
  });
  it('verifies an intact chain and finds the first altered event', async () => {
    const chain = await hashChain(log());
    expect(chain[0].prevHash).toBe('0'.repeat(64));
    expect(chain[1].prevHash).toBe(chain[0].hash);
    expect((await verifyChain(chain)).ok).toBe(true);
    const tampered = chain.map((c) => ({ ...c, event: { ...c.event } }));
    tampered[2].event.reason = 'edited later';
    const v = await verifyChain(tampered);
    expect(v.ok).toBe(false);
    expect(v.brokenAt).toBe(tampered[2].event.seq); // reported as the event's sequence number
  });
  it('detects a removed event', async () => {
    const chain = await hashChain(log());
    const v = await verifyChain([chain[0], ...chain.slice(2)]);
    expect(v.ok).toBe(false);
  });

  // The audit view checks the links stored when each event was recorded. Working the chain out
  // again from the stored events and checking it against itself would pass whatever was edited.
  it('stores a link on each event when it is recorded, over the event without its link', async () => {
    const events = log();
    const sealed = await sealEvents([], events);
    const chain = await hashChain(events);
    expect(sealed.map((e) => e.seal)).toEqual(chain.map((c) => ({ prevHash: c.prevHash, hash: c.hash })));
    expect((await verifyStoredChain(sealed)).ok).toBe(true);
    // appending one more event continues the stored chain
    const more = makeEvent(sealed, 'comment-added', reviewer, { at: '2026-10-15T10:00:00+05:30', reason: 'Looks fine' });
    const [next] = await sealEvents(sealed, [more]);
    expect(next.seal!.prevHash).toBe(sealed[sealed.length - 1].seal!.hash);
    expect((await verifyStoredChain([...sealed, next])).ok).toBe(true);
  });
  it('finds an event edited after it was recorded', async () => {
    const sealed = await sealEvents([], log());
    const edited = sealed.map((e) => ({ ...e }));
    edited[2].reason = 'edited later';
    const v = await verifyStoredChain(edited);
    expect(v).toEqual({ ok: false, brokenAt: edited[2].seq, unsealed: [] });
    // a later event added on top of the edited log does not hide the edit
    const [next] = await sealEvents(edited, [makeEvent(edited, 'comment-added', reviewer, { at: '2026-10-15T10:00:00+05:30' })]);
    expect((await verifyStoredChain([...edited, next])).brokenAt).toBe(edited[2].seq);
  });
  it('finds an event removed after it was recorded', async () => {
    const sealed = await sealEvents([], log());
    const v = await verifyStoredChain([...sealed.slice(0, 2), ...sealed.slice(3)]);
    expect(v.ok).toBe(false);
    expect(v.brokenAt).toBe(sealed[3].seq);
  });
  it('reports events that have no stored link instead of passing them', async () => {
    const sealed = await sealEvents([], log());
    const { seal: _drop, ...bare } = sealed[4];
    const v = await verifyStoredChain([...sealed.slice(0, 4), bare]);
    expect(v).toEqual({ ok: false, brokenAt: bare.seq, unsealed: [bare.seq] });
  });

  // The published reference case is built again when its documents are read again; a browser may
  // hold actions recorded on the earlier copy. Those must not be reported as an edited log.
  describe('actions recorded on an earlier copy of a published case', () => {
    const caseEvents = (values: number) => log().slice(0, 3).map((e, i) => (i === 0 ? { ...e, payload: { ...e.payload, values } } : e));
    const recordOn = async (base: ReviewEvent[], n: number) => {
      const out: ReviewEvent[] = [];
      for (let i = 0; i < n; i++) {
        const all = [...base, ...out];
        const [e] = await sealEvents(all, [makeEvent(all, 'comment-added', reviewer, { at: `2026-10-15T1${i}:00:00+05:30`, reason: `Note ${i + 1}` })]);
        out.push(e);
      }
      return out;
    };

    it('tells actions recorded on the old copy apart from an edit', async () => {
      const old = await sealEvents([], caseEvents(635));
      const rebuilt = await sealEvents([], caseEvents(641)); // the same events, one count changed
      const local = await recordOn(old, 3);
      expect((await verifyStoredChain([...old, ...local])).ok).toBe(true);
      // against the rebuilt copy the log breaks at the first action, but nothing was edited
      expect((await verifyStoredChain([...rebuilt, ...local])).brokenAt).toBe(local[0].seq);
      expect(await recordedOnEarlierCopy(rebuilt, local)).toBe(true);
      // on the copy they were recorded on, they are simply the log
      expect(await recordedOnEarlierCopy(old, local)).toBe(false);
    });

    it('still reports an action edited or removed in storage', async () => {
      const old = await sealEvents([], caseEvents(635));
      const rebuilt = await sealEvents([], caseEvents(641));
      const local = await recordOn(old, 3);
      const edited = local.map((e, i) => (i === 1 ? { ...e, reason: 'edited later' } : e));
      expect(await recordedOnEarlierCopy(rebuilt, edited)).toBe(false);
      // the first action removed: the rest still link to one another, but the numbering has a gap
      expect(await recordedOnEarlierCopy(rebuilt, local.slice(1))).toBe(false);
      expect(await recordedOnEarlierCopy(old, local.slice(1))).toBe(false);
      // actions without stored links cannot be placed at all
      const bare = local.map(({ seal: _s, ...e }) => e);
      expect(await recordedOnEarlierCopy(rebuilt, bare)).toBe(false);
    });
  });
});

describe('case parameters as typed', () => {
  const ok = { appraisalDate: '2026-10-14', amountCrore: '20' };

  it('accepts a real date with an amount above zero, or no amount yet', () => {
    expect(checkParameters(ok)).toEqual([]);
    expect(checkParameters({ ...ok, amountCrore: '' })).toEqual([]);
    expect(checkParameters({ ...ok, bidPrice: '', acquisitionPrice: '' })).toEqual([]);
  });

  it('refuses a blank or impossible date and amounts that are not above zero', () => {
    expect(checkParameters({ ...ok, appraisalDate: '' })).toHaveLength(1);
    expect(checkParameters({ ...ok, appraisalDate: '2026-02-30' })).toHaveLength(1);
    expect(checkParameters({ ...ok, appraisalDate: '1999-12-31' })).toHaveLength(1);
    expect(checkParameters({ ...ok, amountCrore: '-5' })[0]).toMatch(/more than zero/);
    expect(checkParameters({ ...ok, amountCrore: '0' })).toHaveLength(1);
    expect(checkParameters({ ...ok, amountCrore: 'abc' })).toHaveLength(1);
    expect(checkParameters({ ...ok, acquisitionPrice: '-1' })).toHaveLength(1);
    expect(checkParameters({ appraisalDate: '', amountCrore: '-5', bidPrice: '0', acquisitionPrice: '0' })).toHaveLength(4);
  });

  it('keeps a bid price inside the price band when the band is known', () => {
    const band = { low: 666, high: 700 };
    expect(checkParameters({ ...ok, bidPrice: '680' }, band)).toEqual([]);
    expect(checkParameters({ ...ok, bidPrice: '700' }, band)).toEqual([]);
    expect(checkParameters({ ...ok, bidPrice: '701' }, band)[0]).toMatch(/within the price band/);
    expect(checkParameters({ ...ok, bidPrice: '650' }, band)).toHaveLength(1);
    // band not read from the sources: only the sign can be checked
    expect(checkParameters({ ...ok, bidPrice: '650' }, { low: null, high: null })).toEqual([]);
    expect(checkParameters({ ...ok, bidPrice: '0' })).toHaveLength(1);
  });

  it('names a parameter change in words for the audit trail', () => {
    expect(describeParameters({ proposedAmountInr: 150000000 })).toBe('Proposed investment ₹15.00 cr');
    expect(describeParameters({ appraisalDate: '2026-12-04', acquisitionPrice: 700 })).toBe('Appraisal date 4 Dec 2026; Acquisition price ₹700.00');
    expect(formatParam('bidPrice', null)).toBe('cap of the price band');
    expect(formatParam('board', 'SME')).toBe('SME');
    // anything that is not a set of parameters is left to the caller
    expect(describeParameters({ somethingElse: 1 })).toBeNull();
    expect(describeParameters('text')).toBeNull();
    expect(describeParameters(null)).toBeNull();
  });
});

describe('wording', () => {
  it('joins fragments as sentences with one full stop each', () => {
    expect(sentences(['a limit is set..', 'Confirm or correct'])).toBe('a limit is set. Confirm or correct.');
    expect(sentences(['Is it final?', '', null, 'Yes'])).toBe('Is it final? Yes.');
    expect(sentences(['one; '])).toBe('one.');
  });

  it('counts with the right plural', () => {
    expect(plural(1, 'value')).toBe('1 value');
    expect(plural(26, 'value')).toBe('26 values');
  });

  it('spells a part-year period out and leaves a financial year as it is', () => {
    expect(periodName('FY2026')).toBe('FY2026');
    expect(periodName('3M2026-06')).toBe('3 months to Jun 2026');
    expect(periodName('4M2026-07')).toBe('4 months to Jul 2026');
    expect(periodName(null)).toBe('');
  });

  it('describes a part-year calculation by its own length and names missing inputs', () => {
    // a four-month period with no figures at all: every message has to be built without a field record
    const m = computeMetrics({}, { annual: ['FY2025', 'FY2026'], stub: ['4M2026-07'], latestAnnual: 'FY2026' }, DEFAULT_PARAMS).metrics;
    const ebitda = m['ebitda@4M2026-07'];
    expect(ebitda.status).toBe('missing-input');
    expect(ebitda.messages[0]).toBe('4-month figure, not annualised');
    expect(ebitda.messages.join(' ')).toContain('Profit before exceptional items and tax (4 months to Jul 2026)');
    expect(ebitda.messages.join(' ')).not.toMatch(/fin\.|@/);
    const growth = m['revenueGrowth@4M2026-07'];
    expect(growth.status).toBe('non-comparable-period');
    expect(growth.messages.join(' ')).toMatch(/4 months to Jul 2025.*4-month period/);
  });
});

describe('public-data snapshot files', () => {
  const doc = (): SourceDocument => ({
    docId: 'd1', fileName: 'x.json', docType: 'PUBLIC_SNAPSHOT', title: 'x', versionLabel: '', versionDate: null, sourceOwner: '', confidentiality: 'PUBLIC', checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/json', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount: 0, ocrPages: [], hierarchyRank: 5,
  });
  const bytes = (v: unknown) => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v));

  it('reads a complete snapshot and takes its times from the file', async () => {
    const d = doc();
    await parseDocument(d, bytes({ kind: 'public-snapshot', retrievedAt: '2026-10-14T09:00:00+05:30', dataAsOf: '2026-10-14T08:00:00+05:30', fields: [] }));
    expect(d.retrievedAt).toBe('2026-10-14T09:00:00+05:30');
    expect(d.dataAsOf).toBe('2026-10-14T08:00:00+05:30');
  });

  it('refuses a file that is not JSON, is not a snapshot, or lacks its retrieval time or values', async () => {
    await expect(parseDocument(doc(), bytes('{not json'))).rejects.toThrow(/not valid JSON/);
    await expect(parseDocument(doc(), bytes({ name: 'package', version: '1.0.0' }))).rejects.toThrow(/Not a public-data snapshot/);
    await expect(parseDocument(doc(), bytes({ kind: 'public-snapshot', fields: [] }))).rejects.toThrow(/retrieval time/);
    await expect(parseDocument(doc(), bytes({ kind: 'public-snapshot', retrievedAt: 'yesterday', fields: [] }))).rejects.toThrow(/retrieval time/);
    await expect(parseDocument(doc(), bytes({ kind: 'public-snapshot', retrievedAt: '2026-10-14T09:00:00+05:30' }))).rejects.toThrow(/no values/);
  });
});

describe('OCR language by newspaper edition', () => {
  it('reads Kannada editions with Kannada and English data, and Hindi and other regional editions with English', () => {
    expect(ocrLanguageFor('TIIL_Price Band Ad_FE_12.10.2026.pdf')).toEqual({ lang: 'eng', note: null });
    // Hindi OCR read "15.73 TIMES" in an English advertisement as "5.73" (the 1 taken for the danda)
    for (const f of ['TIIL_Price Band Ad_Jansatta_12.10.2026.pdf', 'Delhi-20261123_4 hindi.pdf']) {
      expect(ocrLanguageFor(f).lang, f).toBe('eng');
      expect(ocrLanguageFor(f).note, f).toMatch(/English OCR/);
    }
    expect(ocrLanguageFor('TIIL_Price Band Ad_Vishwavani_12.10.2026_compressed.pdf').lang).toBe('kan+eng');
    // these papers print the advertisement in English under a Marathi or Gujarati masthead
    for (const f of ['NAVSHAKTI-MUMBAI-MARATHI-EAAA INDIA ALTERNATIVES LTD-PRICE BAND AD-21.10.2026.pdf', 'FE Gujarati-271026-FEG-AHD.pdf']) {
      const r = ocrLanguageFor(f);
      expect(r.lang, f).toBe('eng');
      expect(r.note, f).toMatch(/English OCR/);
    }
  });
});

describe('OCR words to text', () => {
  const word = (text: string, x0: number, x1: number, y0 = 850, y1 = 882, conf = 96): OcrWord => ({ text, conf, x0, y0, x1, y1 });
  const line = (words: OcrWord[]): OcrLine => ({
    text: words.map((w) => w.text).join(' '),
    conf: 90,
    x0: Math.min(...words.map((w) => w.x0)),
    y0: Math.min(...words.map((w) => w.y0)),
    x1: Math.max(...words.map((w) => w.x1)),
    y1: Math.max(...words.map((w) => w.y1)),
    words,
  });
  it('drops a line Tesseract read a second time inside words it had already read', () => {
    const text = line([word('Capital', 317, 444), word('market', 461, 586), word('exposure:', 599, 774)]);
    // the descenders of the two letters "p", read again as a line of their own
    const repeat = line([word('P', 367, 386, 862, 895, 69), word('P', 643, 662, 860, 893, 81)]);
    const kept = dropRepeatedWords([text, repeat]);
    expect(kept).toHaveLength(1);
    expect(kept[0].text).toBe('Capital market exposure:');
    // a short word beside a longer one, not inside it, stays
    const footnote = line([word('(1)', 446, 470, 840, 860)]);
    expect(dropRepeatedWords([text, footnote])).toHaveLength(2);
  });
  it('keeps the space between words whose boxes touch', () => {
    const page = { width: 2381, height: 3368, confidence: 95, text: '', lines: [line([word('40%', 1196, 1279), word('of', 1294, 1327), word('net', 1327, 1398, 848), word('worth.', 1413, 1525)])] };
    expect(ocrToLines(page, 4, 842).map((l) => l.text)).toEqual(['40% of net worth.']);
  });
});

describe('table of contents', () => {
  const page = (text: string, pageNo = 3) => ({ pageNo, text, lines: [] }) as unknown as ParsedPage;
  it('reads a contents page headed "Table of Content", with section numbers after a dash', () => {
    const toc = parseToc([
      page(
        [
          'Table of Content',
          'SECTION I – GENERAL.......................................1',
          'SECTION – III INTRODUCTION................................54',
          'SUMMARY OF FINANCIAL INFORMATION ..........................56',
          'SECTION VII- ISSUE RELATED INFORMATION ...................370',
        ].join('\n'),
      ),
    ]);
    expect(toc.map((e) => [e.title, e.printed, e.level])).toEqual([
      ['SECTION I – GENERAL', 1, 1],
      ['SECTION – III INTRODUCTION', 54, 1],
      ['SUMMARY OF FINANCIAL INFORMATION', 56, 2],
      ['SECTION VII- ISSUE RELATED INFORMATION', 370, 1],
    ]);
  });
});

describe('statement tables', () => {
  // one line of a statement page: the label at the left, figures right-aligned in three columns
  const RIGHTS = [360, 450, 540];
  const ln = (y: number, label: string, figures: string[] = []): Line => {
    const cells: Cell[] = [];
    if (label) cells.push({ text: label, x0: 40, x1: 40 + label.length * 5, y, h: 9 });
    figures.forEach((f, k) => cells.push({ text: f, x0: RIGHTS[k] - f.length * 5, x1: RIGHTS[k], y, h: 9 }));
    return { y, h: 9, x0: Math.min(...cells.map((c) => c.x0)), x1: Math.max(...cells.map((c) => c.x1)), text: cells.map((c) => c.text).join(' '), cells };
  };
  const header = (y: number, cells: [string, number, number][]): Line => ({
    y,
    h: 9,
    x0: Math.min(...cells.map((c) => c[1])),
    x1: Math.max(...cells.map((c) => c[2])),
    text: cells.map((c) => c[0]).join(' '),
    cells: cells.map(([text, x0, x1]) => ({ text, x0, x1, y, h: 9 })),
  });
  const page = (lines: Line[]) => ({ pageNo: 94, printedPage: '90', width: 600, height: 800, lines, text: '(in ₹ million)' }) as unknown as ParsedPage;

  it('reads numeric dates in column headers in day, month, year order', () => {
    expect(periodFromHeader('30.09.2026', '')?.key).toBe('6M2026-09');
    expect(periodFromHeader('As at 31.03.2026', '')?.key).toBe('FY2026');
    expect(periodFromHeader('31/03/2024', '')?.key).toBe('FY2024');
  });

  it('reads a date whose year is printed in two figures, and a financial year printed as its two years', () => {
    // "As At 30-09-26 | 31-03-26 | 31-03-25": the restated statements of some SME offer documents
    expect(periodFromHeader('30-09-26', 'As At')?.key).toBe('6M2026-09');
    expect(periodFromHeader('31-03-26', 'As At')?.key).toBe('FY2026');
    expect(periodFromHeader('31.03.25', 'For the year ended')?.key).toBe('FY2025');
    expect(periodFromHeader('30/09/26', 'For the period ended')?.key).toBe('6M2026-09');
    // a financial year is the year that ends on 31 March of its second year: 2023-24 is FY2024
    expect(periodFromHeader('2023-24', '')?.key).toBe('FY2024');
    expect(periodFromHeader('FY 2023-24', '')?.key).toBe('FY2024');
    expect(periodFromHeader('Fiscal 2025-26', '')?.key).toBe('FY2026');
    expect(periodFromHeader('F.Y. 2024-2025', '')?.key).toBe('FY2025');
    expect(periodFromHeader('FY 25-26', '')?.key).toBe('FY2026');
    expect(periodFromHeader('23-24', 'For The Year Ended')?.key).toBe('FY2024');
    // two figures that are not a financial year stay unread; two years that do not follow each other are not a range
    expect(periodFromHeader('23-24', '')).toBeNull();
    expect(periodFromHeader('2023-25', '')?.key).toBe('FY2023');
    expect(periodFromHeader('31-13-26', 'As At')).toBeNull();
    // the prefix may be printed against the years: the same year as with a space
    expect(periodFromHeader('FY2024-25', '')?.key).toBe('FY2025');
    expect(periodFromHeader('FY24-25', '')?.key).toBe('FY2025');
    // a projected or estimated year is no period of the accounts; a quarter or half without its month cannot be placed
    expect(periodFromHeader('2027-28P', '')).toBeNull();
    expect(periodFromHeader('2027-28 (E)', '')).toBeNull();
    expect(periodFromHeader('Q1 FY 2027-28', '')).toBeNull();
    expect(periodFromHeader('H1 FY 27-28', '')).toBeNull();
    // a part of the year keeps its own end
    expect(periodFromHeader('2027-28 (upto Sep 2027)', '', { column: true })?.key).toBe('6M2027-09');
    expect(periodFromHeader('FY 2027-28 (till July 2027)', '', { column: true })?.key).toBe('4M2027-07');
    // a date with a two-figure year is a period end only at a month's end, never where it takes effect
    expect(periodFromHeader('01-04-27', 'As at')).toBeNull();
    expect(periodFromHeader('w.e.f. 15.11.27 For The Period Ended', '')).toBeNull();
    expect(periodFromHeader('12.5-15.0', '')).toBeNull();
  });

  it('keeps a label wrapped over several lines in one table, and splits a header printed over two columns', () => {
    const tables = readTables(
      page([
        header(700, [['Particulars', 40, 95], ['September 30, 2026 September 30, 2025', 310, 452], ['March 31, 2026', 480, 542]]),
        ln(680, 'Profit before tax', ['100.00', '90.00', '200.00']),
        ln(668, 'Cash flows from', ['64.10', '60.40', '132.50']),
        ln(656, 'operating activities'),
        ln(644, 'before changes in'),
        ln(632, 'following assets and'),
        ln(620, 'liabilities'),
        ln(608, 'Trade receivables', ['(4.25)', '(6.11)', '(10.67)']),
        ln(596, 'Net cash flow generated/(used) in', ['89.97', '24.35', '124.77']),
        ln(584, 'Investing activities (B)'),
        ln(572, 'Inventories', ['9.82', '1.11', '(3.56)']),
      ]),
    );
    expect(tables).toHaveLength(1);
    expect(tables[0].columns.map((c) => c.period?.key)).toEqual(['6M2026-09', '6M2025-09', 'FY2026']);
    expect(tables[0].rows.map((r) => r.label)).toEqual([
      'Profit before tax',
      'Cash flows from operating activities before changes in following assets and liabilities',
      'Trade receivables',
      'Net cash flow generated/(used) in Investing activities (B)',
      'Inventories',
    ]);
  });

  it('reads a slash-separated list of words as words, and keeps a ratio of two as one', () => {
    expect(tokens('Depreciation/Amortization/Impairment')).toEqual(['depreciation', 'amortisation', 'impairment']);
    expect(tokens('Debt/Equity')).toEqual(['debt/equity']);
  });

  it('reads a possessive, a plural, "taxation" and an annexure line reference in a caption as the plain words', () => {
    expect(tokens("Total Shareholder's Funds")).toEqual(['total', 'shareholder', 'fund']);
    expect(tokens('Total Equity & Liabilities')).toEqual(['total', 'equity', 'liability']);
    expect(tokens('Financial Charges II.VI')).toEqual(['financial', 'charges']);
    expect(tokens('- Basic II.X')).toEqual(['basic']);
    expect(tokens('Net Cash Generated/(Used) from Operating Activities')).toEqual(['net', 'cash', 'generated', 'used', 'operating', 'activities']);
    expect(tokens('Profit Before Taxation')).toEqual(['profit', 'before', 'tax']);
    expect(tokens('Net Profit after taxes')).toEqual(['net', 'profit', 'after', 'tax']);
  });

  it('takes an Indian GAAP total of shareholders funds for total equity, but never the total of equity and liabilities', () => {
    const spec = (key: string) => STATEMENT_RULES.find((r) => r.key === key)!.spec;
    expect(matchLabel("Total Shareholder's Funds", spec('fin.totalEquity'))).toBe(1);
    expect(matchLabel('Total Equity & Liability', spec('fin.totalEquity'))).toBe(0);
    expect(matchLabel('Financial Charges II.VI', spec('fin.financeCost'))).toBe(1);
  });

  it('reads a heading wrapped over three lines, with a word printed between two columns', () => {
    // "For the period / ended 30th June, / 2026" over a column narrower than its heading: "June,"
    // sits in the gap before the next column and carries on the words to its left
    const tables = readTables(
      page([
        header(720, [['Particulars', 40, 95], ['For the period', 318, 362], ['For the year ended', 400, 452], ['For the year ended', 490, 542]]),
        header(710, [['ended 30th', 318, 358], ['June,', 366, 380], ['March 31,', 410, 452], ['March 31,', 500, 542]]),
        header(700, [['2026', 340, 360], ['2026', 430, 450], ['2025', 520, 540]]),
        ln(680, 'Revenue from operations', ['1,000.00', '3,900.00', '3,500.00']),
        ln(668, 'Other income', ['10.00', '35.00', '30.00']),
      ]),
    );
    expect(tables).toHaveLength(1);
    expect(tables[0].columns.map((c) => c.period?.key)).toEqual(['3M2026-06', 'FY2026', 'FY2025']);
    // a day without its month is not taken for a 31 March year end
    expect(periodFromHeader('For the period ended 30th 2026', '')).toBeNull();
    expect(periodFromHeader('For the period ended 30th June, 2026', '')?.key).toBe('3M2026-06');
    expect(periodFromHeader('As at 31st March, 2026', '')?.key).toBe('FY2026');
  });
});

describe('page layout', () => {
  it('reads the page number in each of the forms a footer prints it', () => {
    const footer = (text: string, y = 780): Line => ({ y, h: 9, x0: 280, x1: 320, text, cells: [{ text, x0: 280, x1: 320, y, h: 9 }] });
    for (const t of ['92', 'Page 92', 'Page 92 of 400', 'Page | 92', 'Page: 92', 'P a g e | 92', '92 | Page', '- 92 -']) expect(detectPrintedPage([footer(t)], 800), t).toBe('92');
    // a line in the body of the page, or a footer line that is not a page number, gives none
    expect(detectPrintedPage([footer('Page 92', 400)], 800)).toBeNull();
    expect(detectPrintedPage([footer('Page 92 to 95 of the RHP')], 800)).toBeNull();
  });

  it('reads a page by OCR when its text layer is little more than one letter repeated', () => {
    // a scanned newspaper page whose text layer is its masthead and a line of "bbbb..."
    expect(textLayerNeedsOcr(`THE FINANCIAL EXPRESS\n${'b'.repeat(400)}`)).toBe(true);
    expect(textLayerNeedsOcr('The Company was incorporated as a private limited company under the Companies Act, 1956, and converted into a public company.')).toBe(false);
  });
});

describe('OCR readings outvoted', () => {
  it('treats figures one digit apart as a possible misread, and others as different figures', () => {
    expect(oneDigitApart(8094830000, 8084830000)).toBe(true);
    expect(oneDigitApart(81.62, 8.62)).toBe(true);
    expect(oneDigitApart(81.62, 74.57)).toBe(false);
    expect(oneDigitApart(100, 100)).toBe(false);
    expect(oneDigitApart(-5, 5)).toBe(false);
    expect(oneDigitApart('8094.83', 8084.83)).toBe(false);
  });
});

void viewer;

describe('live check: sending only the requests named (eval:ai --item)', () => {
  const plan = [
    { task: 'ask' as const, item: 'What is the price band of the offer?' },
    { task: 'ask' as const, item: 'What is the minimum bid lot, in equity shares?' },
    { task: 'find' as const, item: 'cap.preIssueShares' },
    { task: 'find' as const, item: 'cap.postIssueShares' },
    { task: 'find' as const, item: 'anchor.price' },
    { task: 'draft' as const, item: 'Valuation' },
  ];

  it('sends everything when no request is named', () => {
    expect(pickItems([], plan)).toBeNull();
  });

  it('names a request by its id, or a question by words in it', () => {
    const keys = pickItems(['find:cap.preIssueShares', 'ask:Price Band', 'draft:valuation', 'find:anchor.price'], plan);
    expect([...keys!].sort()).toEqual(['ask\nWhat is the price band of the offer?', 'draft\nValuation', 'find\nanchor.price', 'find\ncap.preIssueShares']);
  });

  it('refuses a selector that names no request, more than one, or no task', () => {
    expect(() => pickItems(['find:cap.'], plan)).toThrow(/names 2 requests/);
    expect(() => pickItems(['ask:credit rating'], plan)).toThrow(/names no request/);
    expect(() => pickItems(['ask:cap.preIssueShares'], plan)).toThrow(/names no request/);
    expect(() => pickItems(['price band'], plan)).toThrow(/takes task:item/);
  });
});
