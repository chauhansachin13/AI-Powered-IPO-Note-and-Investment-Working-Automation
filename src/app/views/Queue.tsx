// The review queue: one screen with everything a person must decide on the case (src/engine/review/
// queue.ts), each row beside the page it was read from with the line marked. Keys: A accepts the
// row's proposal, R rejects it, E edits with a reason, D records "not disclosed", T searches again
// with more pages, 1 to 9 pick a reading, N and P move between rows. Every decision is recorded as
// an event with the person's reason; only checked AI suggestions are accepted all at once.

import { type FormEvent, type KeyboardEvent as KeyEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useWs } from '../workspace';
import { Chip, Cite, Empty, Modal, ReadOnlyNote, Row, showValue, useAccess, useKeys } from '../ui';
import { PdfPage } from '../DocViewer';
import { citeLabel } from '../../engine/output/noteModel';
import { KIND_LABELS, QueueError, StaleRowError, acceptAllEvents, decide, reviewQueue, type Decision, type QueueItem, type QueueReading } from '../../engine/review/queue';
import { canSee, maskText } from '../../engine/security/access';
import type { Citation, FieldValue } from '../../engine/types';
import { FindWithAi, lastFind, readingInit, type EditorInit } from '../ai/FindValue';
import { UNIT_WORDS, parseInput } from './Fields';
import { DecidedRows, clockLoad, clockReset, clockRun, clockSave, clockTotal, queueClockCounts, queueKey, searchedPages, sourcePrefill, type ClockState } from '../queueControls';

/** Enter in any box of a dialog records it (a browser does this by itself only for a form with one box). */
const enterSubmits = (submit: () => void) => (e: KeyEvent<HTMLFormElement>) => {
  if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
    e.preventDefault();
    submit();
  }
};

const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const TARGET_MS = 15 * 60 * 1000;

/**
 * The time spent on the queue in this browser tab, for this case and person: it counts only while the
 * screen is open, in view and has rows left (time on other screens is not queue time), and goes on
 * from where it stopped when the person comes back.
 */
function useQueueTimer(key: string, rowsLeft: boolean) {
  const clock = useRef<ClockState>(clockLoad(sessionStorage.getItem(key)));
  const [, tick] = useState(0);
  const [inView, setInView] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const on = () => setInView(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  const on = rowsLeft && inView;
  useEffect(() => {
    clock.current = clockRun(clock.current, on, Date.now());
    tick((x) => x + 1);
    if (!on) return;
    const id = setInterval(() => {
      sessionStorage.setItem(key, clockSave(clock.current, Date.now()));
      tick((x) => x + 1);
    }, 1000);
    return () => {
      clearInterval(id);
      // the span ends when the screen stops counting or closes
      clock.current = clockRun(clock.current, false, Date.now());
      sessionStorage.setItem(key, clockSave(clock.current, Date.now()));
    };
  }, [on, key]);
  return {
    elapsed: clockTotal(clock.current, Date.now()),
    reset: () => {
      clock.current = clockReset(on, Date.now());
      sessionStorage.setItem(key, clockSave(clock.current, Date.now()));
      tick((x) => x + 1);
    },
  };
}

interface Shown {
  docId: string;
  /** null for a source without pages, such as a spreadsheet */
  page: number | null;
}

/** A dialog is for the row it was opened on: its decision is refused if that row changed meanwhile. */
type Dialog = { item: QueueItem } & (
  | { kind: 'reason'; title: string; what: string; min: number; make: (reason: string) => Decision }
  | { kind: 'value'; title: string; init: EditorInit | null; empty?: boolean }
  | { kind: 'not-disclosed'; searched: string }
);

/** A short reason dialog: what will be recorded, and the reason (Enter records). */
function ReasonDialog({ title, what, min, onSubmit, onClose }: { title: string; what: string; min: number; onSubmit: (reason: string) => Promise<boolean>; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const ok = reason.trim().length >= min && !busy;
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!ok) return;
    setBusy(true);
    if (await onSubmit(reason.trim())) onClose();
    else setBusy(false);
  };
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!ok} onClick={() => void submit()}>
            Record
          </button>
        </>
      }
    >
      <form onSubmit={submit}>
        <p>{what}</p>
        <Row label="Reason" hint={`Required${min > 5 ? `, at least ${min} characters` : ''}. Recorded with your name and the time.`}>
          <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why, in a few words" />
        </Row>
      </form>
    </Modal>
  );
}

/** E: a value with its source and a reason; the source starts as the page on the screen. */
function ValueDialog({ title, unit, init, empty, current, pageLabel, onSubmit, onClose }: { title: string; unit: QueueItem['unit']; init: EditorInit | null; empty?: boolean; current: FieldValue; pageLabel: string | null; onSubmit: (value: FieldValue, source: string, reason: string, payload?: Record<string, unknown>) => Promise<boolean>; onClose: () => void }) {
  const start = init ? init.raw : !empty && current !== null && typeof current !== 'object' ? (unit === 'INR' && typeof current === 'number' ? String(current / 1e7) : String(current)) : '';
  const [raw, setRaw] = useState(start);
  const [scale, setScale] = useState(init?.scale ?? 1e7);
  const [source, setSource] = useState(init?.source ?? pageLabel ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const value = parseInput(raw, unit, scale);
  const ok = value !== undefined && reason.trim().length >= 5 && source.trim().length >= 3 && !busy;
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!ok) return;
    setBusy(true);
    if (await onSubmit(value!, source, reason, init?.payload)) onClose();
    else setBusy(false);
  };
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!ok} onClick={() => void submit()}>
            Record value
          </button>
        </>
      }
    >
      <form onSubmit={submit} onKeyDown={enterSubmits(() => void submit())}>
        <p className="hint">The readings stay on record; this value is used from now on and is labelled as reviewer input in every output.</p>
        <Row label={`Value${UNIT_WORDS[unit] ? ` (${UNIT_WORDS[unit]})` : ''}`}>
          <div className="inline">
            <input autoFocus type={unit === 'DATE' ? 'date' : 'text'} value={raw} onChange={(e) => setRaw(e.target.value)} />
            {unit === 'INR' && (
              <select value={scale} onChange={(e) => setScale(Number(e.target.value))}>
                <option value={1e7}>₹ crore</option>
                <option value={1e6}>₹ million</option>
                <option value={1e5}>₹ lakh</option>
                <option value={1}>₹</option>
              </select>
            )}
          </div>
        </Row>
        {value !== undefined && <p className="muted small">Will be recorded as {showValue(value, unit)}</p>}
        <Row label="Source" hint="The document and page the value is printed on. It starts as the page on the screen.">
          <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="e.g. RHP page 94" />
        </Row>
        <Row label="Reason" hint="Required. Recorded with your name and the time.">
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why the value is entered or corrected" />
        </Row>
      </form>
    </Modal>
  );
}

/** D: the pages checked and a reason. */
function NotDisclosedDialog({ item, pageLabel, searched, onSubmit, onClose }: { item: QueueItem; pageLabel: string | null; searched: string; onSubmit: (pages: string, reason: string) => Promise<boolean>; onClose: () => void }) {
  const [pages, setPages] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const ok = pages.trim().length >= 3 && reason.trim().length >= 5 && !busy;
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!ok) return;
    setBusy(true);
    if (await onSubmit(pages, reason)) onClose();
    else setBusy(false);
  };
  return (
    <Modal
      title={`Record as not disclosed: ${item.label}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!ok} onClick={() => void submit()}>
            Record
          </button>
        </>
      }
    >
      <form onSubmit={submit} onKeyDown={enterSubmits(() => void submit())}>
        <p className="hint">
          The value stays empty: calculations and policy checks treat it as missing, and the note shows this line.{item.checker ? ' A reviewer confirms the record before the gap is closed.' : ''}
        </p>
        {searched && <p className="muted small">The AI search read: {searched}.</p>}
        <Row label="Pages you checked" hint="Required. The document and the pages you read yourself.">
          <div className="inline">
            <input autoFocus value={pages} onChange={(e) => setPages(e.target.value)} placeholder="e.g. RHP pages 110 and 225" />
            {pageLabel && (
              <button type="button" className="btn-small" onClick={() => setPages((p) => (p.trim() ? `${p.trim()}; ${pageLabel}` : pageLabel))}>
                Add the page on the screen
              </button>
            )}
          </div>
        </Row>
        <Row label="Reason" hint="Required. Recorded with your name and the time.">
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. The RHP says only that no rating is required" />
        </Row>
      </form>
    </Modal>
  );
}

/** The page beside the row: any page of any document the person may see, the reading's line marked. */
function PagePane({ shown, setShown, mark }: { shown: Shown | null; setShown: (s: Shown) => void; mark: Citation | null }) {
  const { result, fileUrl, user, openSource } = useWs();
  const keys = useKeys();
  const [url, setUrl] = useState<string | null>(null);
  const [pages, setPages] = useState(0);
  const docs = result.docs.filter((d) => !result.state.excludedDocIds.includes(d.docId) && !result.state.removedDocIds.includes(d.docId));
  const doc = shown ? docs.find((d) => d.docId === shown.docId) ?? null : null;
  const visible = !!doc && canSee(user.role, doc.confidentiality);
  useEffect(() => {
    let alive = true;
    setUrl(null);
    if (doc && visible) void fileUrl(doc.docId).then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [doc?.docId, visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const pdf = doc?.mediaType === 'application/pdf';
  const pg = shown?.page ?? 1;
  const bbox = mark && shown && mark.docId === shown.docId && mark.page === pg ? mark.bbox ?? null : null;
  // where in a source without pages the reading is (a sheet and cell, a table)
  const where = mark && shown && mark.docId === shown.docId ? mark.locator ?? null : null;
  return (
    <div className="queue-page">
      <div className="pager">
        <select value={shown?.docId ?? ''} onChange={(e) => setShown({ docId: e.target.value, page: 1 })} aria-label="Document">
          {!shown && <option value="">Choose a document</option>}
          {docs.map((d) => (
            <option key={d.docId} value={d.docId}>
              {keys.get(d.docId) ?? ''} {d.title}
            </option>
          ))}
        </select>
        {shown && pdf && (
          <>
            <button type="button" className="btn-small" disabled={pg <= 1} onClick={() => setShown({ ...shown, page: pg - 1 })}>
              Previous page
            </button>
            <span>
              Page <input className="page-input" type="number" min={1} max={pages || undefined} value={pg} onChange={(e) => setShown({ ...shown, page: Math.max(1, Math.min(pages || 9999, Number(e.target.value) || 1)) })} aria-label="Page" /> of {pages || '...'}
            </span>
            <button type="button" className="btn-small" disabled={pages > 0 && pg >= pages} onClick={() => setShown({ ...shown, page: pg + 1 })}>
              Next page
            </button>
          </>
        )}
      </div>
      {!shown ? (
        <p className="muted">No page is known for this value. Choose the document and page where it should be printed.</p>
      ) : !visible ? (
        <p className="masked">{doc ? `This document is ${doc.confidentiality.toLowerCase()} and is not shown to your role ${maskText(doc.confidentiality)}.` : 'This document is not in the case.'}</p>
      ) : !pdf ? (
        <p>
          This source has no pages to show here{where ? `; the reading is at ${where}` : ''}.{' '}
          <button type="button" className="btn-small" onClick={() => openSource(shown.docId, shown.page, { excerpt: where ? mark?.excerpt : undefined, locator: where ?? undefined })}>
            Open the source
          </button>
        </p>
      ) : !url ? (
        <p className="muted">The source file is not available in this browser.</p>
      ) : (
        <PdfPage url={url} page={pg} bbox={bbox} onPages={setPages} />
      )}
    </div>
  );
}

const Kbd = ({ k }: { k: string }) => <kbd className="kbd">{k}</kbd>;

export function Queue({ go }: { go: (tab: string, q?: string) => void }) {
  const { result, user, recordMany, readOnly, data } = useWs();
  const keys = useKeys();
  const { idx, see } = useAccess();
  const q = useMemo(() => reviewQueue(result, user.role), [result, user.role]);
  const actor = !readOnly && (user.role === 'analyst' || user.role === 'reviewer');
  const rows = actor ? q.open : q.items;
  const waiting = actor ? q.items.filter((i) => i.waitingFor) : [];
  const timer = useQueueTimer(`veriipo.queue.${data.caseId}.${user.id}`, queueClockCounts(actor, rows.length));

  // the row in hand: after it is decided, the next row of the earlier order that is still open
  const [curId, setCurId] = useState<string | null>(null);
  const order = useRef<string[]>([]);
  const cur = useMemo(() => {
    const ids = rows.map((r) => r.id);
    if (curId && ids.includes(curId)) return rows.find((r) => r.id === curId)!;
    if (curId) {
      const prev = order.current;
      for (const id of prev.slice(prev.indexOf(curId) + 1)) if (ids.includes(id)) return rows.find((r) => r.id === id)!;
    }
    return rows[0] ?? null;
  }, [rows, curId]);
  useEffect(() => {
    order.current = rows.map((r) => r.id);
  }, [rows]);
  useEffect(() => {
    if (cur && cur.id !== curId) setCurId(cur.id);
  }, [cur]); // eslint-disable-line react-hooks/exhaustive-deps

  // the page beside the row, and the reading whose line is marked on it
  const [shown, setShown] = useState<Shown | null>(null);
  const [mark, setMark] = useState<Citation | null>(null);
  useEffect(() => {
    const first = cur?.readings.find((r) => r.proposed) ?? cur?.readings[0];
    setMark(first?.citation ?? null);
    setShown(cur?.page ? { docId: cur.page.docId, page: cur.page.page } : null);
  }, [cur?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // the reason for A stays while this tab is open, for this case and this person only
  const reasonKey = `veriipo.queue.reason.${data.caseId}.${user.id}`;
  const [reason, setReason] = useState(() => sessionStorage.getItem(reasonKey) ?? '');
  useEffect(() => setReason(sessionStorage.getItem(reasonKey) ?? ''), [reasonKey]);
  const keepReason = (v: string) => {
    setReason(v);
    sessionStorage.setItem(reasonKey, v);
  };
  const reasonRef = useRef<HTMLInputElement>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [decided, setDecided] = useState(0);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  // a decision being saved, and the showings of rows already decided: until the case is worked out
  // again with the new events, the same row is not decided twice
  const saving = useRef(false);
  const done = useRef(new DecidedRows());

  const title = (docId: string, fileName: string) => result.docs.find((d) => d.docId === docId)?.title ?? fileName;
  const sourceLabel = (c: Citation) => `${citeLabel(c, keys)} (${title(c.docId, c.fileName)})`;
  const shownDoc = shown ? result.docs.find((d) => d.docId === shown.docId) : undefined;
  const at = shown?.page ? `, page ${shown.page}` : mark && shown && mark.docId === shown.docId && mark.locator ? `, ${mark.locator}` : '';
  const pageLabel = shown && shownDoc ? `${keys.get(shown.docId) ?? ''} ${shownDoc.title}${at}`.trim() : null;
  const f = cur ? result.fields[cur.fieldId] : null;
  const visible = cur ? see(idx.field(cur.fieldId)) : false;

  const record = async (item: QueueItem, d: Decision, what: string): Promise<boolean> => {
    if (saving.current) return false;
    if (done.current.has(item)) {
      setMsg({ ok: false, text: `${item.label} is already decided: the case is being worked out again.` });
      return false;
    }
    saving.current = true;
    setBusy(true);
    try {
      const evs = decide(result, item, d, user.role, sourceLabel);
      const ok = await recordMany(evs);
      if (!ok) {
        setMsg({ ok: false, text: 'Not recorded: the case log cannot be added to just now (see the banner above).' });
        return false;
      }
      done.current.add([item]);
      setDecided((n) => n + 1);
      setMsg({ ok: true, text: `${what}: ${item.label}. Recorded in the audit trail.` });
      return true;
    } catch (e) {
      if (!(e instanceof QueueError)) throw e;
      setMsg({ ok: false, text: e.message });
      // the row changed under the dialog: close it, so the person looks at the row again
      if (e instanceof StaleRowError) setDialog(null);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const needReason = () => {
    setMsg({ ok: false, text: 'Write the reason for A in the box above first: it is recorded with each value you accept or confirm.' });
    reasonRef.current?.focus();
  };

  const act = (key: string) => {
    if (!cur || !actor || saving.current) return;
    const k = cur.keys;
    const value = (r: QueueReading) => (visible ? showValue(r.value, cur.unit) : maskText(idx.field(cur.fieldId)));
    if (key === 'n') return setCurId(rows[(rows.indexOf(cur) + 1) % rows.length]?.id ?? null);
    if (key === 'p') return setCurId(rows[(rows.indexOf(cur) - 1 + rows.length) % rows.length]?.id ?? null);
    if (key === 'a' && k.accept) {
      if (cur.kind === 'ai-suggestion' || cur.kind === 'low-confidence') {
        if (reason.trim().length < 5) return needReason();
        void record(cur, { action: 'accept', reason }, cur.kind === 'ai-suggestion' ? 'Accepted' : 'Confirmed');
        return;
      }
      if (cur.kind === 'not-disclosed') return notDisclosed(cur);
      const p = cur.readings.find((r) => r.proposed);
      if (cur.kind === 'conflict' && p) return setDialog({ item: cur, kind: 'reason', title: `${k.accept}: ${cur.label}`, what: `Use ${value(p)}${p.citation ? ` from ${citeLabel(p.citation, keys)}` : ''}. The other readings stay on record.`, min: 5, make: (r) => ({ action: 'accept', reason: r }) });
      if (cur.kind === 'confirm-not-disclosed') return setDialog({ item: cur, kind: 'reason', title: `Confirm the record: ${cur.label}`, what: 'Accept the exception: the documents do not disclose this value, as recorded.', min: 10, make: (r) => ({ action: 'accept', reason: r }) });
    }
    if (key === 'r' && k.reject) {
      if (cur.kind === 'ai-suggestion') return setDialog({ item: cur, kind: 'reason', title: `Reject the AI reading: ${cur.label}`, what: `Turn down ${value(cur.readings[0])}. It is kept for the record and never offered again; the value stays missing.`, min: 5, make: (r) => ({ action: 'reject', reason: r }) });
      if (cur.kind === 'conflict') {
        const o = cur.readings.find((r) => !r.proposed)!;
        return setDialog({ item: cur, kind: 'reason', title: `${k.reject}: ${cur.label}`, what: `Use ${value(o)}${o.citation ? ` from ${citeLabel(o.citation, keys)}` : ''} instead of the proposed value.`, min: 5, make: (r) => ({ action: 'reject', reason: r }) });
      }
      if (cur.kind === 'low-confidence') return setDialog({ item: cur, kind: 'value', title: `The value is wrong: ${cur.label}`, init: null, empty: true });
      if (cur.kind === 'confirm-not-disclosed') return setDialog({ item: cur, kind: 'reason', title: `Withdraw the record: ${cur.label}`, what: 'The value becomes a gap again.', min: 5, make: (r) => ({ action: 'reject', reason: r }) });
    }
    if (key === 'e' && k.edit) {
      const init = cur.kind === 'ai-suggestion' && f?.aiReading ? { ...readingInit(f.aiReading, f, sourceLabel(f.aiReading.citation!)), reason: '' } : null;
      return setDialog({ item: cur, kind: 'value', title: `${k.edit}: ${cur.label}`, init });
    }
    if (key === 'd' && (k.notDisclosed || (cur.kind === 'not-disclosed' && k.accept))) return notDisclosed(cur);
    if (key === 't' && k.retry) return setRetry((n) => n + 1);
    if (/^[1-9]$/.test(key) && k.pick) {
      const r = cur.readings[Number(key) - 1];
      if (r?.usable) return setDialog({ item: cur, kind: 'reason', title: `Use reading ${key}: ${cur.label}`, what: `Use ${value(r)}${r.citation ? ` from ${citeLabel(r.citation, keys)}` : ''}. The other readings stay on record.`, min: 5, make: (x) => ({ action: 'pick', reading: Number(key) - 1, reason: x }) });
    }
  };
  // D: the pages the AI searches read, the search again from here included
  const notDisclosed = (item: QueueItem) =>
    setDialog({ item, kind: 'not-disclosed', searched: searchedPages(item, lastFind(data.caseId, item.fieldId)).map((p) => `${keys.get(p.docId) ?? p.docId} p.${p.page}`).join(', ') });

  // the keys work anywhere on the screen, except while typing or while a dialog is open
  const actRef = useRef(act);
  actRef.current = act;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      const key = queueKey(e, { typing, dialog: !!document.querySelector('.modal-back'), saving: saving.current });
      if (!key) return;
      e.preventDefault();
      actRef.current(key);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const suggestions = rows.filter((r) => r.kind === 'ai-suggestion' && r.keys.accept);
  const acceptAll = async () => {
    if (reason.trim().length < 5) return needReason();
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const evs = acceptAllEvents(result, suggestions, reason, sourceLabel, `b-${Date.now().toString(36)}`);
      const ok = await recordMany(evs);
      if (ok) {
        // the rows accepted: a key press before the screen redraws must not decide one of them again
        done.current.add(suggestions);
        setDecided((n) => n + evs.length);
        setMsg({ ok: true, text: `Accepted ${evs.length} checked AI suggestion${evs.length === 1 ? '' : 's'} with one reason. Recorded in the audit trail.` });
      } else setMsg({ ok: false, text: 'Not recorded: the case log cannot be added to just now.' });
    } catch (e) {
      if (!(e instanceof QueueError)) throw e;
      setMsg({ ok: false, text: e.message });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const keyButton = (k: string, label: string | null) =>
    label ? (
      <button type="button" className="btn" disabled={busy} onClick={() => act(k)}>
        <Kbd k={k.toUpperCase()} /> {label}
      </button>
    ) : null;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Review queue</h2>
          <p className="muted">Everything a person must decide on this case, one row at a time, beside the page it was read from. Every decision is recorded in the audit trail with your reason.</p>
        </div>
        <div className="queue-clock" role="status" aria-live="polite">
          <div className={`queue-time ${timer.elapsed > TARGET_MS ? 'bad' : ''}`}>{clock(timer.elapsed)}</div>
          <div className="muted small">
            {rows.length ? `${rows.length} row${rows.length === 1 ? '' : 's'} left` : 'No rows left'} · {decided} decided here · target 15:00
          </div>
          <button type="button" className="btn-plain small" onClick={timer.reset}>
            Restart the clock
          </button>
        </div>
      </div>

      {!actor && <ReadOnlyNote action="decide rows in the queue" />}
      {actor && (
        <div className="panel queue-bulk">
          <Row label="Reason for A on AI suggestions and confirmations" hint="Recorded with your name on each value you accept or confirm with A, and on Accept all. A conflict always asks for its own reason.">
            <div className="inline">
              <input ref={reasonRef} value={reason} onChange={(e) => keepReason(e.target.value)} placeholder="e.g. Checked against the marked line on the page" />
              {suggestions.length > 0 && (
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void acceptAll()}>
                  Accept all {suggestions.length} checked AI suggestion{suggestions.length === 1 ? '' : 's'}
                </button>
              )}
            </div>
          </Row>
          <p className="muted small">
            Keys: <Kbd k="A" /> accept · <Kbd k="R" /> reject · <Kbd k="E" /> edit with a reason · <Kbd k="D" /> not disclosed · <Kbd k="T" /> try again with more pages · <Kbd k="1" />–<Kbd k="9" /> pick a reading · <Kbd k="N" /> next · <Kbd k="P" /> previous. Conflicts are never accepted all at once.
          </p>
        </div>
      )}
      {msg && <p className={msg.ok ? 'ok small' : 'error small'}>{msg.text}</p>}
      {q.unsearched > 0 && (
        <p className="small">
          {q.unsearched} other value{q.unsearched === 1 ? '' : 's'} the note uses {q.unsearched === 1 ? 'is' : 'are'} missing and not yet searched for.{' '}
          <button type="button" className="link" onClick={() => go('fields')}>
            Fill gaps with AI on the Extracted fields screen
          </button>{' '}
          first; what it reads, or does not find, comes back here.
        </p>
      )}

      {!rows.length ? (
        <Empty>{actor ? `Nothing is left for you to decide. ${timer.elapsed ? `Cleared in ${clock(timer.elapsed)}.` : ''}` : 'Nothing waits for a decision.'}</Empty>
      ) : (
        <div className="queue-grid">
          <ol className="queue-list" aria-label="Rows to decide">
            {rows.map((r, i) => (
              <li key={r.id}>
                <button type="button" className={`queue-row ${cur?.id === r.id ? 'on' : ''}`} onClick={() => setCurId(r.id)} aria-current={cur?.id === r.id}>
                  <span className="muted small">{i + 1}</span> <Chip tone={r.kind === 'conflict' ? 'bad' : r.kind === 'ai-suggestion' ? 'violet' : r.kind === 'low-confidence' ? 'warn' : 'muted'}>{KIND_LABELS[r.kind]}</Chip> {r.label}
                  {r.critical && (
                    <>
                      {' '}
                      <Chip tone="bad">critical</Chip>
                    </>
                  )}
                </button>
              </li>
            ))}
          </ol>
          {cur && f && (
            <section className="queue-detail" aria-label="The row in hand">
              <div className="queue-detail-head">
                <h3>
                  {cur.label} {cur.critical && <Chip tone="bad">critical</Chip>} <Chip tone="muted">{KIND_LABELS[cur.kind]}</Chip>
                </h3>
                <p className="small">{cur.why}</p>
              </div>
              {cur.readings.length > 0 && (
                <ol className="queue-readings">
                  {cur.readings.map((r, i) => (
                    <li key={i} className={r.proposed ? 'proposed' : ''}>
                      <div className="cand-top">
                        {cur.keys.pick && r.usable && <Kbd k={String(i + 1)} />}
                        <strong>{visible ? showValue(r.value, cur.unit) : maskText(idx.field(cur.fieldId))}</strong>
                        {r.citation && <Cite c={r.citation} />}
                        {r.proposed && <Chip tone="info">{cur.kind === 'conflict' && f.status === 'conflict' ? 'proposed, not applied' : cur.kind === 'ai-suggestion' ? 'suggestion, not used yet' : 'in use'}</Chip>}
                        {r.origin !== 'source' && <Chip tone="violet">{r.origin === 'ai' ? 'AI reading, checked' : 'second AI reading'}</Chip>}
                        {r.confidence !== null && <span className="muted small">confidence {Math.round(r.confidence * 100)}%</span>}
                        {r.citation && r.citation.docId !== 'review' && (
                          <button
                            type="button"
                            className="btn-small"
                            onClick={() => {
                              setMark(r.citation);
                              setShown({ docId: r.citation!.docId, page: r.citation!.page ?? null });
                            }}
                          >
                            Show its source
                          </button>
                        )}
                      </div>
                      {visible && (r.quote || r.citation?.excerpt) && <div className="excerpt small">{r.quote ?? r.citation?.excerpt}</div>}
                      {actor && r.origin === 'second-reading' && !r.usable && <p className="muted small">{user.role === 'analyst' ? 'This reading has no quote or page to cite: to use its value, enter it with E and the page as its source.' : 'An analyst records the value of a second reading.'}</p>}
                    </li>
                  ))}
                </ol>
              )}
              {(cur.page?.near || cur.page?.searched) && shown?.docId === cur.page.docId && shown.page === cur.page.page && (
                <p className="muted small">
                  Nothing of this value was read: this is {cur.page.near ? 'a page where related values were read' : 'the first page the AI search read'}. Move to the page that prints it before you enter it.
                </p>
              )}
              {actor && (
                <div className="actions-row">
                  {cur.keys.policy ? (
                    <button type="button" className="btn btn-primary" onClick={() => go('policy')}>
                      {cur.keys.policy}
                    </button>
                  ) : (
                    <>
                      {keyButton('a', cur.keys.accept)}
                      {keyButton('r', cur.keys.reject)}
                      {keyButton('e', cur.keys.edit)}
                      {keyButton('d', cur.keys.notDisclosed)}
                    </>
                  )}
                  {keyButton('n', rows.length > 1 ? 'Next row' : null)}
                  <button type="button" className="btn-plain small" onClick={() => go('fields', cur.fieldId)}>
                    Open in Extracted fields
                  </button>
                </div>
              )}
              {cur.waitingFor && <p className="muted small">An {cur.waitingFor} decides this row.</p>}
              {actor && cur.keys.retry && (
                <div className="queue-retry">
                  <span className="muted small">
                    <Kbd k="T" /> searches the public pages again with more pages than the first search. A value is offered only when the checks pass.
                  </span>
                  <FindWithAi key={cur.fieldId} f={f} k={14} label="Try again with more pages" trigger={retry} onRecord={(init) => setDialog({ item: cur, kind: 'value', title: `Record the value found: ${cur.label}`, init: { ...init, reason: '' } })} />
                </div>
              )}
              <PagePane shown={shown} setShown={setShown} mark={mark} />
            </section>
          )}
        </div>
      )}

      {waiting.length > 0 && (
        <details className="queue-waiting">
          <summary>
            {waiting.length} row{waiting.length === 1 ? '' : 's'} wait{waiting.length === 1 ? 's' : ''} for another person
          </summary>
          <ul className="small">
            {waiting.map((w) => (
              <li key={w.id}>
                {w.label}: {KIND_LABELS[w.kind]}, decided by {w.waitingFor === 'reviewer' ? 'a reviewer' : 'an analyst'}
              </li>
            ))}
          </ul>
        </details>
      )}

      {dialog?.kind === 'reason' && <ReasonDialog key={`${dialog.item.id}-r`} title={dialog.title} what={dialog.what} min={dialog.min} onClose={() => setDialog(null)} onSubmit={(r) => record(dialog.item, dialog.make(r), 'Recorded')} />}
      {dialog?.kind === 'value' && (
        <ValueDialog
          key={`${dialog.item.id}-v`}
          title={dialog.title}
          unit={dialog.item.unit}
          init={dialog.init}
          empty={dialog.empty}
          current={result.fields[dialog.item.fieldId]?.value ?? null}
          pageLabel={sourcePrefill(dialog.item.page, shown, pageLabel)}
          onClose={() => setDialog(null)}
          onSubmit={(value, source, why, payload) => record(dialog.item, { action: 'enter', value, source, reason: why, payload }, 'Value recorded')}
        />
      )}
      {dialog?.kind === 'not-disclosed' && (
        <NotDisclosedDialog
          key={`${dialog.item.id}-d`}
          item={dialog.item}
          pageLabel={pageLabel}
          searched={dialog.searched}
          onClose={() => setDialog(null)}
          onSubmit={(pages, why) => record(dialog.item, dialog.item.kind === 'not-disclosed' && !dialog.item.keys.notDisclosed ? { action: 'accept', reason: why, pages } : { action: 'not-disclosed', reason: why, pages }, 'Recorded as not disclosed')}
        />
      )}
    </div>
  );
}
