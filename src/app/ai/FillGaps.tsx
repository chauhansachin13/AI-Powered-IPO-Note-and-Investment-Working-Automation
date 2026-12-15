// "Fill gaps with AI" for the whole case. One run looks for every value the readers left empty
// (the critical ones, then the others the note uses) in the public pages, a few requests at a
// time, and records what it read as one event. Nothing in the case changes with that: a reading
// that passed every check is offered here as a suggestion ("AI reading, checked"), and becomes a
// value only when a person accepts it, one at a time or all together with one recorded reason.
// A reading that failed a check stays with the field's exception, with the model's answer shown.
//
// The run belongs to the case screen, not to this view, so moving to another view while it runs
// does not lose it; leaving the case stops it. Its record is made only as the person who started it:
// when that cannot be done as it ends (someone else is signed in, the log may not be added to,
// storage refused it), the readings are kept here, with the reason, until that person saves them.
// A run goes ahead only on a model with a list price, so that it can be held to its cost limit.

import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { AiReading, FieldRecord } from '../../engine/types';
import { AiError } from '../../engine/ai/claude';
import { type FillProgress, acceptanceEvents, costUsd, estimateTokens, fieldsToAsk, gapFields, hasCheckedReading, planRequests, readingsEvent } from '../../engine/ai/fill';
import { fillWithTable, planAnchorTable } from '../../engine/ai/anchorTable';
import { periodLabel } from '../../engine/catalog/periods';
import { citeLabel } from '../../engine/output/noteModel';
import { Chip, Cite, Row, showValue, useKeys } from '../ui';
import { useWs } from '../workspace';
import { loadCorpus } from './corpus';
import { browserPageImages } from './pageImages';
import { aiCall, aiReady, modelName, outputTokensFor, useAiPrefs } from './settings';
import { AiConnectionModal } from './ui';
import { type Unsaved, recordRun, runGate, runSummary } from './runRecord';

interface FillState {
  running: boolean;
  progress: FillProgress | null;
  error: string | null;
  /** what the last run of this screen left, in one line */
  done: string | null;
  /** the record of the last run, when it could not be recorded as it ended */
  unsaved: Unsaved | null;
  saving: boolean;
}

interface FillApi extends FillState {
  start: (o: { costLimitUsd: number; parallel: number }) => Promise<void>;
  stop: () => void;
  /** record the kept readings of the last run, as the person who started it */
  save: () => Promise<void>;
}

const Ctx = createContext<FillApi | null>(null);

export function FillGapsProvider({ children }: { children: ReactNode }) {
  const ws = useWs();
  const prefs = useAiPrefs();
  // the run ends long after it starts: its record goes through the workspace as it is then, as the person who started it
  const latest = useRef(ws);
  latest.current = ws;
  const [state, setState] = useState<FillState>({ running: false, progress: null, error: null, done: null, unsaved: null, saving: false });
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

  const start = useCallback<FillApi['start']>(
    async (o) => {
      // the readings of the last run are saved first: a new run would ask the same values again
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
        // the anchor table of a scanned letter is copied from its page images when the count is still missing
        const run = await fillWithTable(corpus, w.latest, aiCall(prefs), {
          pageImages: browserPageImages(w.fileUrl),
          // a value whose checked reading still waits for a person is not asked again
          fields: fieldsToAsk(w.latest),
          parallel: o.parallel,
          price: gate.price,
          costLimitUsd: gate.limitUsd,
          outputTokens: outputTokensFor(prefs),
          signal: ctl.signal,
          onProgress: (p) => setState((s) => ({ ...s, progress: p })),
        });
        // what was read is recorded even when the run was stopped: those requests were paid for
        const now = latest.current;
        const ev = readingsEvent(corpus, now.latest, run, now.data.caseId);
        const n = (ev.fields.payload?.readings as unknown[] | undefined)?.length ?? 0;
        const kept = await recordRun(now.recordAs, by, ev, n);
        unsaved.current = kept;
        const p = run.progress;
        setState({
          running: false,
          progress: p,
          error: p.stopped === 'error' ? (p.message ?? 'The run stopped on an error.') : null,
          done: runSummary(p),
          unsaved: kept,
          saving: false,
        });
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

function useFill(): FillApi {
  const v = useContext(Ctx);
  if (!v) throw new Error('No gap-filling run in this screen');
  return v;
}

const usd = (x: number) => `US$${x.toFixed(2)}`;
const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const name = (f: FieldRecord) => `${f.label}${f.period ? ` (${periodLabel(f.period)})` : ''}`;

/** The panel above the list of fields: the run, its progress, and the checked readings that wait for a person. */
export function FillGapsPanel({ onOpen }: { onOpen: (fieldId: string) => void }) {
  const { latest, result, can, recordMany, data, readOnly, user } = useWs();
  const prefs = useAiPrefs();
  const keys = useKeys();
  const fill = useFill();
  const [limit, setLimit] = useState('5');
  const [parallel, setParallel] = useState('4');
  const [setup, setSetup] = useState(false);
  const [plan, setPlan] = useState<{ requests: number; pages: number; usd: number | null; table: number } | null>(null);
  const [planning, setPlanning] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(true);

  const gaps = useMemo(() => gapFields(latest), [latest]);
  // what a run asks for, and what its plan is worked out for: the gaps with no checked reading waiting
  const toAsk = useMemo(() => fieldsToAsk(latest), [latest]);
  const critical = gaps.filter((f) => f.mandatory === 'critical').length;
  const waiting = useMemo(() => Object.values(result.fields).filter(hasCheckedReading), [result]);
  const failed = useMemo(() => Object.values(result.fields).filter((f) => f.status === 'missing' && f.aiReading?.outcome === 'failed-check'), [result]);
  // a run goes ahead only on a model with a list price, with a cost limit above zero
  const gate = runGate(prefs.model, limit);
  const price = gate.price;
  const canRun = can('ai-readings-recorded');
  const canAccept = can('analyst-input');
  const parallelN = Math.min(8, Math.max(1, Math.round(Number(parallel)) || 4));

  // the plan is worked out from the page text, which is loaded only when someone asks for it
  const showPlan = async () => {
    setPlanning(true);
    try {
      const corpus = await loadCorpus(data, latest.docs, latest.state.excludedDocIds);
      const table = planAnchorTable(corpus, latest.fields, toAsk);
      const first = [...planRequests(corpus, toAsk, latest.fields).requests, ...(table?.requests ?? [])];
      const est = price ? first.reduce((a, q) => a + (costUsd(estimateTokens(q), price) ?? 0), 0) : null;
      setPlan({ requests: first.length, pages: first.reduce((a, q) => a + (q.pages.length || q.hits.length), 0), usd: est, table: table?.pages.length ?? 0 });
    } catch {
      setPlan(null);
    } finally {
      setPlanning(false);
    }
  };

  const accept = async (fields: FieldRecord[]) => {
    if (!fields.length || reason.trim().length < 5) return;
    setBusy(true);
    try {
      const batch = fields.length > 1 ? `b-${Date.now().toString(36)}` : null;
      const title = (docId: string, fileName: string) => result.docs.find((d) => d.docId === docId)?.title ?? fileName;
      await recordMany(acceptanceEvents(fields, reason.trim(), (c) => `${citeLabel(c, keys)} (${title(c.docId, c.fileName)})`, batch));
    } finally {
      setBusy(false);
    }
  };

  const p = fill.progress;
  const kept = fill.unsaved;
  if (!gaps.length && !waiting.length && !failed.length && !fill.running && !fill.done && !kept) return null;

  return (
    <section className="panel fill-gaps" aria-label="Fill gaps with AI">
      <div className="fill-head">
        <div>
          <h3>Fill gaps with AI</h3>
          <p className="muted small">
            {gaps.length
              ? `${gaps.length} value${gaps.length === 1 ? ' is' : 's are'} missing (${critical} critical, ${gaps.length - critical} other${gaps.length - critical === 1 ? '' : 's'} the note uses).${toAsk.length < gaps.length ? ` ${gaps.length - toAsk.length} of them ${gaps.length - toAsk.length === 1 ? 'has a checked reading' : 'have checked readings'} waiting below, so a run asks for the other ${toAsk.length}.` : ''} The language model looks for them in the public pages only. Each answer is checked against the page, and nothing is used until a person accepts it.`
              : 'No value the note uses is missing.'}
          </p>
        </div>
        <button type="button" className="btn-plain" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? 'Hide' : 'Show'}
        </button>
      </div>
      {open && (
        <>
          {gaps.length > 0 && canRun && !readOnly && (
            <div className="fill-run">
              <label className="small">
                Cost limit (US$)
                <input className="num" inputMode="decimal" value={limit} disabled={fill.running || !price} onChange={(e) => setLimit(e.target.value)} aria-label="Cost limit in US dollars" />
              </label>
              <label className="small">
                Requests at one time
                <input className="num" inputMode="numeric" value={parallel} disabled={fill.running} onChange={(e) => setParallel(e.target.value)} aria-label="Requests at one time" />
              </label>
              {!fill.running ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!gate.ok || !!kept || !toAsk.length}
                  title={kept ? 'Save the readings of the last run first' : !toAsk.length ? 'Every missing value has a checked reading waiting below' : undefined}
                  onClick={() => {
                    if (!aiReady(prefs)) setSetup(true);
                    else if (gate.ok) void fill.start({ costLimitUsd: gate.limitUsd, parallel: parallelN });
                  }}
                >
                  Fill gaps with AI
                </button>
              ) : (
                <button type="button" className="btn" onClick={fill.stop}>
                  Stop
                </button>
              )}
              {!fill.running && (
                <button type="button" className="btn-small" disabled={planning} onClick={showPlan}>
                  {planning ? 'Working out the plan...' : 'Show the plan first'}
                </button>
              )}
              <span className="muted small">{modelName(prefs.model)}</span>
              {!gate.ok && <span className="error small">{gate.why}</span>}
            </div>
          )}
          {plan && !fill.running && (
            <p className="small">
              Plan: {plan.requests} request{plan.requests === 1 ? '' : 's'} carrying {plan.pages} pages{plan.usd !== null ? `, about ${usd(plan.usd)} at list prices` : ''}. A value that is not found, or whose answer fails a check, is asked once more with the pages of its whole chapter, which can
              about double this.
              {plan.table > 0 &&
                ` The plan includes ${plan.table} page image${plan.table === 1 ? '' : 's'} of the scanned anchor letter, sent only if the search leaves the number of anchor investors unread: the model copies the allocation table, and the count is taken only if the rows add up.`}
            </p>
          )}
          {(fill.running || p) && (
            <div className="fill-progress" role="status" aria-live="polite">
              <div className="bar" aria-hidden="true">
                <span style={{ width: `${p && p.requestsPlanned ? Math.round((p.requestsDone / p.requestsPlanned) * 100) : 0}%` }} />
              </div>
              <div className="small">
                {fill.running ? (p ? `Request ${Math.min(p.requestsDone + 1, p.requestsPlanned)} of ${p.requestsPlanned}` : 'Reading the page text...') : 'Finished'}
                {p && (
                  <>
                    {' '}
                    · {p.checked} checked · {p.failedCheck} failed a check · {p.notFound} not found
                    {p.errors ? ` · ${p.errors} not read: the request failed` : ''} · {clock(p.elapsedMs)}
                    {p.costUsd !== null ? ` · ${usd(p.costUsd)}${gate.ok ? ` of ${usd(gate.limitUsd)}` : ''}` : ` · ${(p.inputTokens + p.outputTokens).toLocaleString('en-IN')} tokens`}
                  </>
                )}
              </div>
              {fill.running && p?.firstError && <div className="muted small">First request error: {p.firstError}</div>}
            </div>
          )}
          {fill.done && !fill.running && <p className="small">{fill.done}</p>}
          {fill.error && <p className="error small">{fill.error}</p>}
          {kept && (
            <div className="box box-warn small" role="alert">
              <strong>
                The {kept.readings} reading{kept.readings === 1 ? '' : 's'} of the last run {kept.readings === 1 ? 'is' : 'are'} not recorded yet
              </strong>
              : {kept.why}. {kept.readings === 1 ? 'It is' : 'They are'} kept on this screen until {kept.by.name}, who started the run, saves {kept.readings === 1 ? 'it' : 'them'}. Leaving the case drops {kept.readings === 1 ? 'it' : 'them'}, and no new run starts until then.
              <div>
                <button type="button" className="btn btn-primary" disabled={fill.saving || user.id !== kept.by.id} onClick={() => void fill.save()}>
                  {fill.saving ? 'Saving...' : `Save the readings as ${kept.by.name}`}
                </button>
                {user.id !== kept.by.id && <span className="muted"> Sign in as {kept.by.name} to save them.</span>}
              </div>
            </div>
          )}

          {waiting.length > 0 && (
            <div className="fill-waiting">
              <h4>
                AI readings, checked ({waiting.length}) <span className="muted small">suggestions: not used until accepted</span>
              </h4>
              {canAccept && !readOnly && (
                <Row label="Reason" hint="Recorded with your name on every reading you accept here.">
                  <div className="inline">
                    <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Read against the cited page; the figure and the period match" />
                    <button type="button" className="btn btn-primary" disabled={busy || reason.trim().length < 5} onClick={() => accept(waiting)}>
                      Accept all {waiting.length}
                    </button>
                  </div>
                </Row>
              )}
              <div className="table-scroll">
                <table className="grid small">
                  <thead>
                    <tr>
                      <th>Field</th>
                      <th>Value read</th>
                      <th>Page</th>
                      <th>Quoted passage</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {waiting.map((f) => {
                      const rd = f.aiReading as AiReading;
                      return (
                        <tr key={f.id}>
                          <td>
                            <button type="button" className="link" onClick={() => onOpen(f.id)}>
                              {name(f)}
                            </button>
                            {f.mandatory === 'critical' && (
                              <>
                                {' '}
                                <Chip tone="bad">critical</Chip>
                              </>
                            )}
                          </td>
                          <td className="val">{showValue(rd.value, f.unit)}</td>
                          <td>{rd.citation && <Cite c={rd.citation} />}</td>
                          <td className="excerpt">{rd.citation?.excerpt}</td>
                          <td>
                            {canAccept && !readOnly && (
                              <button type="button" className="btn-small" disabled={busy || reason.trim().length < 5} title={reason.trim().length < 5 ? 'Write the reason first' : undefined} onClick={() => accept([f])}>
                                Accept
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {failed.length > 0 && (
            <p className="small">
              {failed.length} reading{failed.length === 1 ? '' : 's'} failed a check and {failed.length === 1 ? 'is' : 'are'} not offered:{' '}
              {failed.slice(0, 8).map((f, i) => (
                <span key={f.id}>
                  {i > 0 && ', '}
                  <button type="button" className="link" onClick={() => onOpen(f.id)}>
                    {name(f)}
                  </button>
                </span>
              ))}
              {failed.length > 8 ? `, and ${failed.length - 8} more` : ''}. Each stays an exception with the model's answer shown.
            </p>
          )}
        </>
      )}
      {setup && <AiConnectionModal onClose={() => setSetup(false)} />}
    </section>
  );
}

/** What the model read for one field, in the field's drawer. */
export function AiReadingBox({ f, onRecord }: { f: FieldRecord; onRecord: (() => void) | null }) {
  const rd = f.aiReading;
  if (!rd || f.status !== 'missing') return null;
  const failed = rd.checks.filter((c) => !c.ok);
  return (
    <div className={`box ${rd.outcome === 'checked' ? 'box-ok' : rd.outcome === 'failed-check' ? 'box-warn' : ''} small`}>
      {rd.outcome === 'checked' ? (
        <>
          <strong>AI reading, checked: {showValue(rd.value, f.unit)}</strong> {rd.citation && <Cite c={rd.citation} />}
          <div className="excerpt">{rd.citation?.excerpt}</div>
          <ul className="checks">
            {rd.checks.map((c, i) => (
              <li key={i}>
                <Chip tone="ok">pass</Chip> {c.text}
              </li>
            ))}
          </ul>
          <div className="muted">A suggestion by {modelName(rd.model ?? '')}: it is not used until a person accepts it.</div>
          {onRecord && (
            <button type="button" className="btn btn-primary" onClick={onRecord}>
              Review and record
            </button>
          )}
        </>
      ) : rd.outcome === 'failed-check' ? (
        <>
          <strong>An AI reading failed a check and is not offered.</strong> The model's answer: {rd.answer.value ?? 'none'}
          {rd.answer.unit && !/^none$/i.test(rd.answer.unit) ? ` ${rd.answer.unit}` : ''} {rd.citation && <Cite c={rd.citation} />}
          {rd.answer.where && <div className="muted">{rd.answer.where}</div>}
          <ul className="checks">
            {failed.map((c, i) => (
              <li key={i}>
                <Chip tone="bad">fail</Chip> {c.text}
              </li>
            ))}
          </ul>
          <div>Read the page, and enter the value by hand if it is right.</div>
        </>
      ) : (
        <>
          <strong>Not found by the AI search</strong> in the {rd.pages.length} public page{rd.pages.length === 1 ? '' : 's'} it read{rd.attempts > 1 ? ', asked twice' : ''}. The documents may not state this value.
        </>
      )}
    </div>
  );
}
