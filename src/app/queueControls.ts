// The plain logic of the review queue screen (src/app/views/Queue.tsx), kept apart from React so it
// is tested without a browser: the clock, which key presses count, and what the forms start with.

import { rowKey, type PageRef, type QueueItem } from '../engine/review/queue';

/**
 * The queue clock: the time spent on the queue screen while it is open, in view and has rows left.
 * `spent` is the time of earlier spans; `since` is when the running span started (null: stopped).
 */
export interface ClockState {
  spent: number;
  since: number | null;
}

export const clockTotal = (c: ClockState, now: number): number => c.spent + (c.since === null ? 0 : Math.max(0, now - c.since));

/** The clock after the screen starts (on) or stops (off) counting at `now`. */
export const clockRun = (c: ClockState, on: boolean, now: number): ClockState => (on ? (c.since === null ? { spent: c.spent, since: now } : c) : c.since === null ? c : { spent: clockTotal(c, now), since: null });

/** A clock set back to zero, counting at once when it is on. */
export const clockReset = (on: boolean, now: number): ClockState => ({ spent: 0, since: on ? now : null });

/** The clock as stored in the tab: the time spent so far, stopped (it starts again when the screen counts). */
export function clockLoad(raw: string | null): ClockState {
  try {
    const v = JSON.parse(raw ?? 'null') as { spent?: unknown } | null;
    return { spent: typeof v?.spent === 'number' && Number.isFinite(v.spent) && v.spent >= 0 ? v.spent : 0, since: null };
  } catch {
    return { spent: 0, since: null };
  }
}

export const clockSave = (c: ClockState, now: number): string => JSON.stringify({ spent: clockTotal(c, now) });

/** A key press on the screen, as the browser reports it. */
export interface KeyPress {
  key: string;
  repeat: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

/**
 * The queue key a press means, or null when it must do nothing: a key held down (the repeats would
 * decide row after row unseen), a press with a modifier, while the person types in a box, while a
 * dialog is open, or while a decision is still being saved.
 */
export function queueKey(e: KeyPress, ctx: { typing: boolean; dialog: boolean; saving: boolean }): string | null {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return null;
  if (ctx.typing || ctx.dialog || ctx.saving) return null;
  const key = e.key.toLowerCase();
  return /^[arednpt1-9]$/.test(key) ? key : null;
}

/** The page on the screen beside a row. */
export interface ShownPage {
  docId: string;
  page: number | null;
}

/**
 * What the Source box of the entry form starts with: the page on the screen, unless it is only a
 * page near related values, or a page an AI search read without finding the value, that the person
 * has not moved from (nothing of the value was read there).
 */
export function sourcePrefill(page: PageRef | null, shown: ShownPage | null, label: string | null): string | null {
  if (!label || !shown) return null;
  if ((page?.near || page?.searched) && shown.docId === page.docId && shown.page === page.page) return null;
  return label;
}

/**
 * The pages an AI search read for a missing value: the "Fill gaps with AI" run's, then those of a
 * search again from the queue that found nothing, each once.
 */
export function searchedPages(item: Pick<QueueItem, 'searched'>, again: { found: boolean; pages: { docId: string; page: number }[] } | null): { docId: string; page: number }[] {
  const out = [...item.searched];
  if (again && !again.found) for (const p of again.pages) if (!out.some((x) => x.docId === p.docId && x.page === p.page)) out.push(p);
  return out;
}

/** The clock counts only for a person who can decide rows here, while some are left. */
export const queueClockCounts = (actor: boolean, rowsLeft: number): boolean => actor && rowsLeft > 0;

/**
 * The rows decided in this sitting, by row key (its id and stamp). A row is decided once, also when a
 * key press lands after the decision was saved and before the screen has redrawn.
 */
export class DecidedRows {
  private keys = new Set<string>();
  has(item: Pick<QueueItem, 'id' | 'stamp'>): boolean {
    return this.keys.has(rowKey(item));
  }
  /** every row of a decision, one row or the rows of "Accept all" */
  add(items: Pick<QueueItem, 'id' | 'stamp'>[]): void {
    for (const it of items) this.keys.add(rowKey(it));
  }
}
