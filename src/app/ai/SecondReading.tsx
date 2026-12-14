// "Read single-source values again": the blind second reading of every critical value that rests
// on one source family (engine/ai/second.ts). Each value is read again by the language model from
// the page the engine cited, without the engine's value; a scanned page is sent as its page image.
// The run is recorded as one event. Nothing is accepted: in the pipeline an agreement confirms a
// single-source value (a low-confidence one stays for a person), a disagreement on a text page is
// a conflict with the engine's value proposed, and one on a page image is weighed by the checks
// (a conflict, a note, or an exception). A person keeps the engine's value, uses the AI reading,
// or enters another.
//
// As with gap filling, the run belongs to the case screen, is recorded only as the person who
// started it, and goes ahead only on a model with a list price, within its cost limit.

import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { FieldRecord } from '../../engine/types';
import { AiError } from '../../engine/ai/claude';
import { type FillProgress, costUsd, estimateTokens } from '../../engine/ai/fill';
import { type SecondSet, planSecond, readAgain, secondConflict, secondFields, secondReadingsEvent, withNeighbours } from '../../engine/ai/second';
import { periodLabel } from '../../engine/catalog/periods';
import { fmtDateTime } from '../../engine/util/dates';
import { Chip, Cite, showValue } from '../ui';
import { useWs } from '../workspace';
import { loadCorpus } from './corpus';
import type { EditorInit } from './FindValue';
import { browserPageImages } from './pageImages';
import { type Unsaved, recordRun, runGate, runSummary } from './runRecord';
import { aiCall, aiReady, modelName, outputTokensFor, readerOf, useAiPrefs } from './settings';
import { AiConnectionModal } from './ui';

interface SecondState {
  running: boolean;
  progress: FillProgress | null;
  error: string | null;
  done: string | null;
  unsaved: Unsaved | null;
  saving: boolean;
}

interface SecondApi extends SecondState {
  start: (o: { costLimitUsd: number; parallel: number; set: SecondSet }) => Promise<void>;
  stop: () => void;
  save: () => Promise<void>;
}

const Ctx = createContext<SecondApi | null>(null);

export function SecondReadingProvider({ children }: { children: ReactNode }) {
  const ws = useWs();
  const prefs = useAiPrefs();
  const latest = useRef(ws);
  latest.current = ws;
  const [state, setState] = useState<SecondState>({ running: false, progress: null, error: null, done: null, unsaved: null, saving: false });
  const abort = useRef<AbortController | null>(null);
  const unsaved = useRef<Unsaved | null>(null);
  const saving = useRef(false);
  const caseId = ws.data.caseId;

  useEffect(
    () => () => {
      abort.current?.abort();
    },
    [caseId],
  );

  const start = useCallback<SecondApi['start']>(
    async (o) => {
      if (abort.current || unsaved.current) return;
      const gate = runGate(prefs.model, String(o.costLimitUsd));
      if (!gate.ok) {
        setState((s) => ({ ...s, error: gate.why }));
        return;
      }
      const ctl = new AbortController();
      abort.current = ctl;
      setState({ running: true, progress: null, error: null, done: null, unsaved: null, saving: false });
      try {
        const w = latest.current;
        const by = w.user;
        const corpus = await loadCorpus(w.data, w.latest.docs, w.latest.state.excludedDocIds);
        const run = await readAgain(corpus, w.latest, aiCall(prefs), {
          set: o.set,
          parallel: o.parallel,
          price: gate.price,
          costLimitUsd: gate.limitUsd,
          outputTokens: outputTokensFor(prefs),
          signal: ctl.signal,
          onProgress: (p) => setState((s) => ({ ...s, progress: p })),
          pageImages: browserPageImages(w.fileUrl),
        });
        // what was read is recorded even when the run was stopped: those requests were paid for
        const now = latest.current;
        const ev = secondReadingsEvent(corpus, now.latest, run, now.data.caseId, readerOf(prefs));
        const n = (ev.fields.payload?.readings as unknown[] | undefined)?.length ?? 0;
        const kept = await recordRun(now.recordAs, by, ev, n);
        unsaved.current = kept;
        const p = run.progress;
        setState({ running: false, progress: p, error: p.stopped === 'error' ? (p.message ?? 'The run stopped on an error.') : null, done: runSummary(p), unsaved: kept, saving: false });
      } catch (e) {
        setState((s) => ({ ...s, running: false, error: e instanceof AiError || e instanceof Error ? e.message : String(e) }));
      } finally {
        abort.current = null;
      }
    },
    [prefs],
  );
  const stop = useCallback(() => abort.current?.abort(), []);
  const save = useCallback(async () => {
    const u = unsaved.current;
    if (!u || saving.current) return;
    saving.current = true;
    setState((s) => ({ ...s, saving: true }));
    try {
      const kept = await recordRun(latest.current.recordAs, u.by, u.event, u.readings);
      unsaved.current = kept;
      setState((s) => ({ ...s, unsaved: kept, saving: false }));
    } finally {
      saving.current = false;
    }
  }, []);
  const api = useMemo(() => ({ ...state, start, stop, save }), [state, start, stop, save]);
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

function useSecond(): SecondApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('No second-reading run in this screen');
  return v;
}

const usd = (x: number) => `US$${x.toFixed(2)}`;
const name = (f: FieldRecord) => `${f.label}${f.period ? ` (${periodLabel(f.period)})` : ''}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the second readings of the case did, from the fields as they are now. */
export function secondCounts(fields: FieldRecord[]) {
  const read = fields.filter((f) => f.secondReading);
  const by = (p: (f: FieldRecord) => boolean) => read.filter(p);
  const sr = (f: FieldRecord) => f.secondReading!;
  return {
    read: read.length,
    agree: by((f) => sr(f).result === 'agrees'),
    lowConfidence: by((f) => sr(f).result === 'agrees' && f.status === 'low-confidence'),
    fewer: by((f) => sr(f).result === 'fewer-digits'),
    conflicts: by((f) => secondConflict(f)),
    backed: by((f) => sr(f).effect === 'backed'),
    unconfirmed: by((f) => sr(f).effect === 'unconfirmed'),
    notFound: by((f) => sr(f).reading.outcome === 'not-found'),
    failed: by((f) => sr(f).reading.outcome === 'failed-check'),
  };
}

/** The panel above the list of fields: the run, its plan and progress, and what the readings did. */
export function SecondReadingPanel({ onOpen }: { onOpen: (fieldId: string) => void }) {
  const { latest, result, can, data, readOnly, user } = useWs();
  const prefs = useAiPrefs();
  const second = useSecond();
  const [limit, setLimit] = useState('5');
  const [set, setSet] = useState<SecondSet>('full');
  const [setup, setSetup] = useState(false);
  const [plan, setPlan] = useState<{ values: number; text: number; image: number; textRequests: number; imageRequests: number; firstUsd: number | null; mostUsd: number | null } | null>(null);
  const [planning, setPlanning] = useState(false);
  const [open, setOpen] = useState(true);

  const chosen = useMemo(() => secondFields(latest, set), [latest, set]);
  const counts = useMemo(() => secondCounts(Object.values(result.fields)), [result]);
  const gate = runGate(prefs.model, limit);
  const price = gate.price;
  const canRun = can('second-readings-recorded');

  useEffect(() => setPlan(null), [set, chosen.length]);

  // the plan is worked out from the page text, which is loaded only when someone asks for it
  const showPlan = async () => {
    setPlanning(true);
    try {
      const corpus = await loadCorpus(data, latest.docs, latest.state.excludedDocIds);
      const { requests } = planSecond(corpus, chosen);
      const text = requests.filter((q) => q.mode === 'text');
      const image = requests.filter((q) => q.mode === 'image');
      const cost = (q: Parameters<typeof estimateTokens>[0]) => (price ? (costUsd(estimateTokens(q), price) ?? 0) : 0);
      const first = requests.reduce((a, q) => a + cost(q), 0);
      const retry = text.reduce((a, q) => a + cost({ ...q, pages: withNeighbours(corpus, q.cited) }), 0);
      setPlan({
        values: chosen.length,
        text: text.reduce((a, q) => a + q.fields.length, 0),
        image: image.reduce((a, q) => a + q.fields.length, 0),
        textRequests: text.length,
        imageRequests: image.length,
        firstUsd: price ? first : null,
        mostUsd: price ? first + retry : null,
      });
    } catch {
      setPlan(null);
    } finally {
      setPlanning(false);
    }
  };

  const p = second.progress;
  const kept = second.unsaved;
  if (!chosen.length && !counts.read && !second.running && !second.done && !kept) return null;
  const links = (list: FieldRecord[]) =>
    list.slice(0, 8).map((f, i) => (
      <span key={f.id}>
        {i > 0 && ', '}
        <button type="button" className="link" onClick={() => onOpen(f.id)}>
          {name(f)}
        </button>
      </span>
    ));

  return (
    <section className="panel fill-gaps" aria-label="Read single-source values again">
      <div className="fill-head">
        <div>
          <h3>Read single-source values again</h3>
          <p className="muted small">
            {chosen.length
              ? `${plural(chosen.length, 'critical value rests', 'critical values rest')} on one source (one document, readings that only the issuer's own documents or a check confirm, or a low-confidence reading). A second reading asks the language model to read each one again from the page the engine cited, without telling it the engine's value. Only public pages are sent. The engine's values are not sent. Nothing is used until a person decides.`
              : 'No critical value rests on one source.'}
          </p>
        </div>
        <button type="button" className="btn-plain" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? 'Hide' : 'Show'}
        </button>
      </div>
      {open && (
        <>
          {chosen.length > 0 && canRun && !readOnly && (
            <div className="fill-run">
              <label className="small">
                Values
                <select value={set} disabled={second.running} onChange={(e) => setSet(e.target.value as SecondSet)} aria-label="Which values to read again">
                  <option value="full">every single-source value</option>
                  <option value="narrow">leave out those the issuer's documents confirm</option>
                </select>
              </label>
              <label className="small">
                Cost limit (US$)
                <input className="num" inputMode="decimal" value={limit} disabled={second.running || !price} onChange={(e) => setLimit(e.target.value)} aria-label="Cost limit of the second reading in US dollars" />
              </label>
              {!second.running ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!gate.ok || !!kept}
                  title={kept ? 'Save the readings of the last run first' : undefined}
                  onClick={() => {
                    if (!aiReady(prefs)) setSetup(true);
                    else if (gate.ok) {
                      setPlan(null);
                      void second.start({ costLimitUsd: gate.limitUsd, parallel: 4, set });
                    }
                  }}
                >
                  Read single-source values again
                </button>
              ) : (
                <button type="button" className="btn" onClick={second.stop}>
                  Stop
                </button>
              )}
              {!second.running && (
                <button type="button" className="btn-small" disabled={planning} onClick={showPlan}>
                  {planning ? 'Working out the plan...' : 'Show the plan first'}
                </button>
              )}
              <span className="muted small">{modelName(prefs.model)}</span>
              {!gate.ok && <span className="error small">{gate.why}</span>}
            </div>
          )}
          {plan && !second.running && (
            <p className="small">
              Plan: {plural(plan.values, 'value', 'values')}, {plan.text} on text pages in {plural(plan.textRequests, 'request', 'requests')} and {plan.image} on page images (scanned pages, sent as four parts of the page) in {plural(plan.imageRequests, 'request', 'requests')}.
              {plan.firstUsd !== null && plan.mostUsd !== null ? ` About ${usd(plan.firstUsd)} at list prices, and at most about ${usd(plan.mostUsd)} if every text request is asked again with its neighbouring pages; the run stops at your limit of ${gate.ok ? usd(gate.limitUsd) : 'the limit set'}.` : ''} Only public pages are sent. The engine's values are not sent.
            </p>
          )}
          {(second.running || p) && (
            <div className="fill-progress" role="status" aria-live="polite">
              <div className="bar" aria-hidden="true">
                <span style={{ width: `${p && p.requestsPlanned ? Math.round((p.requestsDone / p.requestsPlanned) * 100) : 0}%` }} />
              </div>
              <div className="small">
                {second.running ? (p ? `Request ${Math.min(p.requestsDone + 1, p.requestsPlanned)} of ${p.requestsPlanned}` : 'Reading the page text...') : 'Finished'}
                {p && (
                  <>
                    {' '}
                    · {p.checked} read and checked · {p.failedCheck} failed a check · {p.notFound} not found
                    {p.errors ? ` · ${p.errors} not read: the request failed` : ''}
                    {p.costUsd !== null ? ` · ${usd(p.costUsd)}${gate.ok ? ` of ${usd(gate.limitUsd)}` : ''}` : ''}
                  </>
                )}
              </div>
              {second.running && p?.firstError && <div className="muted small">First request error: {p.firstError}</div>}
            </div>
          )}
          {second.done && !second.running && <p className="small">{second.done}</p>}
          {second.error && <p className="error small">{second.error}</p>}
          {kept && (
            <div className="box box-warn small" role="alert">
              <strong>
                The {kept.readings} reading{kept.readings === 1 ? '' : 's'} of the last run {kept.readings === 1 ? 'is' : 'are'} not recorded yet
              </strong>
              : {kept.why}. {kept.readings === 1 ? 'It is' : 'They are'} kept on this screen until {kept.by.name}, who started the run, saves {kept.readings === 1 ? 'it' : 'them'}.
              <div>
                <button type="button" className="btn btn-primary" disabled={second.saving || user.id !== kept.by.id} onClick={() => void second.save()}>
                  {second.saving ? 'Saving...' : `Save the readings as ${kept.by.name}`}
                </button>
                {user.id !== kept.by.id && <span className="muted"> Sign in as {kept.by.name} to save them.</span>}
              </div>
            </div>
          )}
          {counts.read > 0 && (
            <div className="small">
              <p>
                Values with a second reading: {counts.read}. <Chip tone="ok">{counts.agree.length} agree</Chip> <Chip tone={counts.conflicts.length ? 'bad' : 'muted'}>{counts.conflicts.length} disagree: conflicts to resolve</Chip>{' '}
                <Chip tone="muted">{counts.fewer.length} consistent, fewer digits</Chip> <Chip tone="muted">{counts.notFound.length} not found</Chip> <Chip tone="muted">{counts.failed.length} failed a check</Chip>
                {counts.backed.length + counts.unconfirmed.length > 0 && (
                  <>
                    {' '}
                    <Chip tone="muted">page images: {counts.backed.length} not counted (the checks agree with the engine)</Chip> <Chip tone={counts.unconfirmed.length ? 'warn' : 'muted'}>{counts.unconfirmed.length} unconfirmed: exceptions</Chip>
                  </>
                )}
              </p>
              {counts.conflicts.length > 0 && <p>Disagreements to resolve (keep the engine's value, use the AI reading, or enter another): {links(counts.conflicts)}{counts.conflicts.length > 8 ? `, and ${counts.conflicts.length - 8} more` : ''}.</p>}
              {counts.unconfirmed.length > 0 && <p>Read from the page image, with no check to decide (look at the page): {links(counts.unconfirmed)}.</p>}
              {counts.lowConfidence.length > 0 && <p>Low-confidence values a reading agrees with, which stay low-confidence until a person confirms them: {links(counts.lowConfidence)}.</p>}
            </div>
          )}
        </>
      )}
      {setup && <AiConnectionModal onClose={() => setSetup(false)} />}
    </section>
  );
}

/** What the value editor is prefilled with when a person uses the AI reading of a second-reading conflict. */
export function secondInit(f: FieldRecord, sourceLabel: string): EditorInit | null {
  const rd = f.secondReading?.reading;
  if (!secondConflict(f) || !rd || rd.value === null || rd.value === undefined || !rd.citation) return null;
  let raw = typeof rd.value === 'number' ? String(rd.value) : String(rd.value);
  let scale: number | undefined;
  if (f.unit === 'INR' && typeof rd.value === 'number') {
    if (rd.scale && [1e7, 1e6, 1e5, 1].includes(rd.scale) && rd.printed) {
      raw = `${rd.value < 0 ? '-' : ''}${rd.printed}`;
      scale = rd.scale;
    } else scale = 1;
  }
  const image = rd.mode === 'image';
  const quote = (rd.quote ?? rd.citation.excerpt ?? '').replace(/\s+/g, ' ').slice(0, 220);
  return {
    raw,
    scale,
    source: `${sourceLabel} (second AI reading${image ? ' of the page image' : ''}, checked against the page)`,
    reason: `Second AI reading (${modelName(rd.model ?? '')})${image ? ' of the page image' : ''}: "${quote}"`,
    payload: { ai: { model: rd.model, task: 'second-reading', readingEventId: rd.eventId, batch: null, value: rd.value, citation: rd.citation, checks: rd.checks.length } },
  };
}

/** The second reading of one field, in the field's drawer, with what a person can do about it. */
export function SecondReadingBox({ f, onKeep, onUse, onEnter }: { f: FieldRecord; onKeep: (() => void) | null; onUse: (() => void) | null; onEnter: (() => void) | null }) {
  const sr = f.secondReading;
  if (!sr) return null;
  const rd = sr.reading;
  const image = rd.mode === 'image';
  const where = rd.citation ? <Cite c={rd.citation} /> : null;
  const quote = image ? rd.quote : rd.citation?.excerpt;
  const tone = sr.effect === 'confirmed' ? 'box-ok' : sr.effect === 'conflict' ? 'box-bad' : sr.effect === 'unconfirmed' || (sr.result === 'agrees' && f.status === 'low-confidence') ? 'box-warn' : '';
  return (
    <div className={`box ${tone} small`}>
      <strong>
        {sr.result === 'agrees' ? 'A second AI reading agrees' : sr.result === 'fewer-digits' ? 'A second AI reading is consistent, with fewer digits' : sr.result === 'disagrees' ? 'A second AI reading disagrees' : 'A second AI reading gave no value'}
        {sr.result && rd.value !== null ? `: ${showValue(rd.value, f.unit)}` : ''}
      </strong>{' '}
      {where}
      {sr.result !== 'agrees' && sr.result !== 'disagrees' && <div>{sr.text}.</div>}
      {sr.result === 'disagrees' && sr.effect !== 'conflict' && <div>{sr.text}.</div>}
      {quote && (
        <div className="excerpt">
          {image ? 'Printed next to the figure, read from the page image: ' : ''}
          {quote}
        </div>
      )}
      {sr.effect === 'conflict' && f.primary && (
        <div>
          The engine read {showValue(f.primary.value, f.unit)} <Cite c={f.primary.citation} />: <span className="excerpt">{f.primary.citation.excerpt}</span>
        </div>
      )}
      {sr.effect === 'conflict' && <div className="muted">Neither value is used until a person decides. Look at the page first.</div>}
      {sr.effect === 'unconfirmed' && <div className="muted">The value in use is unchanged. Look at the page, then confirm or correct the value, or accept the exception with a reason.</div>}
      {sr.result === 'agrees' && f.status === 'low-confidence' && <div className="muted">An AI agreement does not lift a low-confidence value: confirm it against the page yourself.</div>}
      {(onKeep || onUse || onEnter) && (
        <div className="actions-row">
          {onKeep && (
            <button type="button" className="btn" onClick={onKeep}>
              Keep the engine's value
            </button>
          )}
          {onUse && (
            <button type="button" className="btn btn-primary" onClick={onUse}>
              Use the AI reading
            </button>
          )}
          {onEnter && (
            <button type="button" className="btn" onClick={onEnter}>
              Enter another value
            </button>
          )}
        </div>
      )}
      <div className="muted">
        By {modelName(rd.model ?? '')} on {fmtDateTime(rd.at)}, blind: the engine's value was not sent{image ? '; read from the page image' : ''}.
      </div>
    </div>
  );
}
