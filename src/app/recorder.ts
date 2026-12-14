// The event log of a case as this browser records it. Events are recorded one call after another:
// each call builds its numbers and hash links on the log as the calls before it left it, not on the
// log of the last screen update, so a run that ends while a person's action is being saved cannot
// give two events the same number or drop one. An event is recorded only as the person it is
// recorded for, and only while that person is signed in; a call that is refused says why.

import type { ReviewEvent, ReviewEventType, User } from '../engine/types';
import { can, makeEvent } from '../engine/review/events';
import { sealEvents } from '../engine/output/audit';
import { ROLE_LABELS } from '../engine/security/access';

export type EventItem = { type: ReviewEventType; fields: Partial<Omit<ReviewEvent, 'id' | 'seq' | 'type' | 'actor' | 'version'>> };
export type Recorded = { ok: true; events: ReviewEvent[] } | { ok: false; why: string };

/** Who is signed in, and what holds recording back, as they are when a call is carried out. */
export interface RecorderNow {
  user: User;
  /** an event no longer matches the hash stored when it was recorded */
  logBroken: boolean;
  /** events recorded here on an earlier copy of the case, set aside */
  earlier: number;
}

export interface RecorderIo {
  now: () => RecorderNow;
  /** the events recorded here, each time they change: for the screen */
  show: (local: ReviewEvent[]) => void;
  save: (local: ReviewEvent[]) => Promise<void>;
  clear: () => Promise<void>;
}

/** Why the events cannot be recorded for this person now, or null when they can. */
export function whyNotRecorded(now: RecorderNow, items: EventItem[], as: User): string | null {
  if (now.user.id !== as.id) return `it is recorded only as ${as.name}, and ${now.user.name} is signed in now`;
  if (items.some((it) => !can(as.role, it.type))) return `${as.name}, as ${ROLE_LABELS[as.role]}, may not record this`;
  if (now.logBroken) return 'an event of this case no longer matches the hash stored when it was recorded, so nothing more is recorded on it';
  if (now.earlier) return 'actions recorded here on an earlier copy of this case are set aside, and nothing new is recorded until they are cleared';
  return null;
}

export class EventRecorder {
  /** the events recorded in this browser: changed only by the call being carried out */
  private local: ReviewEvent[];
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly base: ReviewEvent[],
    local: ReviewEvent[],
    private readonly io: RecorderIo,
  ) {
    this.local = local;
  }

  /** the whole log as recorded so far: the case file's events, then those recorded here */
  get events(): ReviewEvent[] {
    return [...this.base, ...this.local];
  }

  /** Calls are carried out one after another, in the order they were made; one that fails does not hold up the next. */
  private queue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * Several events recorded together as `as`, in the order given: all of them or none. Refused, with
   * the reason, when someone else is signed in by the time the call is carried out, when that
   * person's role may not record one of them, or while the log may not be added to.
   */
  record(items: EventItem[], as: User): Promise<Recorded> {
    return this.queue(async () => {
      const why = whyNotRecorded(this.io.now(), items, as);
      if (why) return { ok: false, why };
      const log = this.events;
      const all = [...log];
      const fresh: ReviewEvent[] = [];
      const at = new Date().toISOString();
      for (const it of items) {
        const e = makeEvent(all, it.type, as, { at, ...it.fields });
        all.push(e);
        fresh.push(e);
      }
      const sealed = await sealEvents(log, fresh);
      const next = [...this.local, ...sealed];
      // stored first: when storage refuses them, nothing is recorded
      await this.io.save(next);
      this.local = next;
      this.io.show(next);
      return { ok: true, events: sealed };
    });
  }

  /** Every event recorded here is cleared, once the calls made before are carried out. */
  reset(): Promise<void> {
    return this.queue(async () => {
      await this.io.clear();
      this.local = [];
      this.io.show([]);
    });
  }
}
