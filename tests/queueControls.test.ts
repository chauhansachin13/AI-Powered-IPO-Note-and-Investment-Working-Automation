/**
 * The plain logic of the review queue screen: the clock counts only time on the screen with rows
 * left, a key held down or pressed while a decision is saved does nothing, and the forms start with
 * what the person has actually looked at. Made-up pages and times only.
 */
import { describe, expect, it } from 'vitest';
import { DecidedRows, clockLoad, clockReset, clockRun, clockSave, clockTotal, queueClockCounts, queueKey, searchedPages, sourcePrefill } from '../src/app/queueControls';

const press = (key: string, extra: Partial<{ repeat: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => ({ key, repeat: false, metaKey: false, ctrlKey: false, altKey: false, ...extra });
const idle = { typing: false, dialog: false, saving: false };

describe('the keys of the queue', () => {
  it('maps the queue keys, in either case', () => {
    expect(['A', 'r', 'E', 'd', 'n', 'P', 't', '1', '9'].map((k) => queueKey(press(k), idle))).toEqual(['a', 'r', 'e', 'd', 'n', 'p', 't', '1', '9']);
    expect(['x', '0', 'Enter', ' '].map((k) => queueKey(press(k), idle))).toEqual([null, null, null, null]);
  });

  it('ignores a key held down, a key with a modifier, and any key while typing, with a dialog open or while a decision is saved', () => {
    expect(queueKey(press('a', { repeat: true }), idle)).toBe(null);
    expect(queueKey(press('a', { metaKey: true }), idle)).toBe(null);
    expect(queueKey(press('a', { ctrlKey: true }), idle)).toBe(null);
    expect(queueKey(press('a', { altKey: true }), idle)).toBe(null);
    expect(queueKey(press('a'), { ...idle, typing: true })).toBe(null);
    expect(queueKey(press('a'), { ...idle, dialog: true })).toBe(null);
    expect(queueKey(press('a'), { ...idle, saving: true })).toBe(null);
  });
});

describe('the queue clock', () => {
  it('counts only while the screen counts, and goes on from where it stopped', () => {
    let c = clockLoad(null);
    c = clockRun(c, true, 1_003);
    expect(clockTotal(c, 4_006)).toBe(3_003);
    c = clockRun(c, false, 5_007);
    // time on another screen, or with the tab hidden, is not queue time
    expect(clockTotal(c, 60_017)).toBe(4_004);
    c = clockRun(c, true, 60_017);
    c = clockRun(c, true, 61_019);
    expect(clockTotal(c, 62_019)).toBe(6_006);
    expect(clockLoad(clockSave(c, 62_019))).toEqual({ spent: 6_006, since: null });
    expect(clockTotal(clockReset(false, 70_007), 90_013)).toBe(0);
    expect(clockTotal(clockReset(true, 70_007), 90_016)).toBe(20_009);
  });

  it('starts from zero on a missing or broken stored clock', () => {
    for (const raw of [null, 'not json', '{"spent":-5}', '{"spent":"9"}', '{"startedAt":1}']) expect(clockLoad(raw)).toEqual({ spent: 0, since: null });
  });
});

describe('what the forms start with', () => {
  const near = { docId: 'd1', page: 12, near: true };
  it('the Source box holds the page on the screen, but not a page near related values the person has not moved from', () => {
    expect(sourcePrefill(near, { docId: 'd1', page: 12 }, 'RHP page 12')).toBe(null);
    expect(sourcePrefill(near, { docId: 'd1', page: 13 }, 'RHP page 13')).toBe('RHP page 13');
    expect(sourcePrefill({ docId: 'd1', page: 12 }, { docId: 'd1', page: 12 }, 'RHP page 12')).toBe('RHP page 12');
    expect(sourcePrefill(null, null, null)).toBe(null);
  });

  it('the pages searched include a search again that found nothing, each once', () => {
    const item = { searched: [{ docId: 'd1', page: 5 }] };
    expect(searchedPages(item, { found: false, pages: [{ docId: 'd1', page: 5 }, { docId: 'd1', page: 6 }] })).toEqual([{ docId: 'd1', page: 5 }, { docId: 'd1', page: 6 }]);
    expect(searchedPages(item, { found: true, pages: [{ docId: 'd1', page: 6 }] })).toEqual([{ docId: 'd1', page: 5 }]);
    expect(searchedPages(item, null)).toEqual([{ docId: 'd1', page: 5 }]);
  });
});

describe('after the second review', () => {
  it('the clock counts only for a person who can decide rows, while some are left', () => {
    expect([queueClockCounts(true, 3), queueClockCounts(true, 0), queueClockCounts(false, 3)]).toEqual([true, false, false]);
  });

  it('a row accepted with "Accept all" counts as decided, so a key press before the screen redraws does not decide it again', () => {
    const done = new DecidedRows();
    const rows = [{ id: 'ai:made-up.one', stamp: 's1' }, { id: 'ai:made-up.two', stamp: 's2' }];
    done.add(rows);
    expect(rows.map((r) => done.has(r))).toEqual([true, true]);
    // the same row with a newer value is a new decision
    expect(done.has({ id: 'ai:made-up.one', stamp: 's3' })).toBe(false);
  });
});
