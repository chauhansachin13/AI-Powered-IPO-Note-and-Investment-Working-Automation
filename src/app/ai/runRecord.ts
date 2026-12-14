// What the "Fill gaps with AI" screen decides around a run, kept apart from React so it can be
// tested: whether a run may start (a model with a list price and a cost limit), what the screen says
// when it ends, and the record of the run, which is made only as the person who started it. When it
// cannot be recorded (someone else is signed in, the log may not be added to, storage refused it),
// the readings are kept with the reason, for that person to save.

import type { User } from '../../engine/types';
import { modelName } from '../../engine/ai/claude';
import { PRICES, type FillProgress } from '../../engine/ai/fill';
import type { EventItem, Recorded } from '../recorder';

/** The record of a run that could not be recorded when it ended: kept on the case screen until the person who started the run saves it. */
export interface Unsaved {
  /** who started the run: the only person it is recorded as */
  by: User;
  event: EventItem;
  /** the readings it holds */
  readings: number;
  /** why it was not recorded */
  why: string;
}

export type RunGate = { ok: true; price: [number, number]; limitUsd: number } | { ok: false; price: [number, number] | null; why: string };

/**
 * A run goes ahead only on a model with a list price (PRICES), with a cost limit above zero: the
 * spend of a model with no known price cannot be counted, so the run could not be held to a limit.
 */
export function runGate(model: string, limitText: string): RunGate {
  const price = PRICES[model] ?? null;
  if (!price) return { ok: false, price, why: `No list price is known here for ${modelName(model)}, so a run could not be held to a cost limit and is not started. Choose a model with a list price in the AI connection settings.` };
  const limitUsd = Number(limitText.trim() || NaN);
  if (!Number.isFinite(limitUsd) || limitUsd <= 0) return { ok: false, price, why: 'Set a cost limit above zero (US$).' };
  return { ok: true, price, limitUsd };
}

/** What the run read so far, the values whose request failed included, with the first error. */
export function runCounts(p: FillProgress): string {
  const failed = p.errors ? `, ${p.errors} not read: the request failed (${p.firstError ?? 'an error'})` : '';
  return `${p.checked} read and checked, ${p.failedCheck} failed a check, ${p.notFound} not found${failed}`;
}

/** The line the screen shows when a run ends. */
export function runSummary(p: FillProgress): string {
  const stopped = p.stopped === 'cost-limit' ? ' The cost limit was reached before every value was asked.' : p.stopped === 'stopped' ? ' The run was stopped before every value was asked.' : '';
  return `${runCounts(p)}, of ${p.fields} values asked for.${stopped}`;
}

/**
 * Record the event of a run as the person who started it, or keep it, with the reason, when it
 * cannot be recorded now. A run that read nothing records nothing.
 */
export async function recordRun(recordAs: (as: User, items: EventItem[]) => Promise<Recorded>, by: User, event: EventItem, readings: number): Promise<Unsaved | null> {
  if (!readings) return null;
  let why: string;
  try {
    const r = await recordAs(by, [event]);
    if (r.ok) return null;
    why = r.why;
  } catch (e) {
    why = `saving them failed (${e instanceof Error ? e.message : String(e)})`;
  }
  return { by, event, readings, why };
}
