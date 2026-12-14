// "Find with AI" for a field the extractors did not find: the language model searches the public
// pages, and its answer is only offered for recording when the checks pass (the quoted passage is
// on the cited page, the value is in the passage, an amount's scale is stated on the page). The
// analyst still records the value; it is never filled in automatically.

import { useEffect, useRef, useState } from 'react';
import type { AiReading, FieldRecord } from '../../engine/types';
import { type FindResult, findFieldValue } from '../../engine/ai/tasks';
import { AiError } from '../../engine/ai/claude';
import { useWs } from '../workspace';
import { showValue, useKeys } from '../ui';
import { aiCall, aiReady, useAiPrefs, modelName } from './settings';
import { useCaseCorpus } from './corpus';
import { AiConnectionModal, Checks, Quotes, UsageLine } from './ui';

export interface EditorInit {
  raw: string;
  scale?: number;
  source: string;
  reason: string;
  payload?: Record<string, unknown>;
}

const results = new Map<string, FindResult>();

/** The last one-field search of a field in this tab (the review queue lists the pages it read). */
export const lastFind = (caseId: string, fieldId: string): FindResult | null => results.get(`${caseId}:${fieldId}`) ?? null;

/** What the value editor is prefilled with when the analyst chooses to record a checked proposal. */
export function editorInit(r: FindResult, f: FieldRecord, sourceLabel: string): EditorInit {
  const quote = r.sources.find((s) => s.found)?.quote ?? '';
  let raw = typeof r.value === 'number' ? String(r.value) : String(r.value ?? '');
  let scale: number | undefined;
  if (f.unit === 'INR' && typeof r.value === 'number') {
    if (r.scale && [1e7, 1e6, 1e5, 1].includes(r.scale) && r.printed) {
      raw = `${r.value < 0 ? '-' : ''}${r.printed}`;
      scale = r.scale;
    } else scale = 1;
  }
  return {
    raw,
    scale,
    source: `${sourceLabel} (found by AI page search; the quoted passage was checked on the page)`,
    reason: `Found by AI page search (${modelName(r.model)}) and checked against the page: "${quote.replace(/\s+/g, ' ').slice(0, 220)}"`,
    payload: { ai: { model: r.model, task: 'find-value', docId: r.sources[0]?.docId ?? null, page: r.sources[0]?.page ?? null, quote: quote.slice(0, 500), checks: r.checks.length } },
  };
}

/**
 * The same for a reading recorded by "Fill gaps with AI". The page citation is kept with the value
 * only when the value is recorded as it was read (review/events.ts).
 */
export function readingInit(rd: AiReading, f: FieldRecord, sourceLabel: string): EditorInit {
  const quote = rd.citation?.excerpt ?? '';
  let raw = typeof rd.value === 'number' ? String(rd.value) : String(rd.value ?? '');
  let scale: number | undefined;
  if (f.unit === 'INR' && typeof rd.value === 'number') {
    if (rd.scale && [1e7, 1e6, 1e5, 1].includes(rd.scale) && rd.printed) {
      raw = `${rd.value < 0 ? '-' : ''}${rd.printed}`;
      scale = rd.scale;
    } else scale = 1;
  }
  return {
    raw,
    scale,
    source: `${sourceLabel} (AI reading, checked against the page)`,
    reason: `AI reading (${modelName(rd.model ?? '')}), checked against the page: "${quote.replace(/\s+/g, ' ').slice(0, 220)}"`,
    payload: { ai: { model: rd.model, task: 'fill-gaps', readingEventId: rd.eventId, batch: null, value: rd.value, citation: rd.citation, checks: rd.checks.length } },
  };
}

/**
 * `k` pages are read (more than the first search when asked to try again); a change of `trigger`
 * starts a search, so a key can start it.
 */
export function FindWithAi({ f, onRecord, k, label: buttonLabel, trigger }: { f: FieldRecord; onRecord: ((init: EditorInit) => void) | null; k?: number; label?: string; trigger?: number }) {
  const { result } = useWs();
  const keys = useKeys();
  const prefs = useAiPrefs();
  const { ensure } = useCaseCorpus();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [r, setR] = useState<FindResult | null>(() => results.get(`${result.data.caseId}:${f.id}`) ?? null);
  const [setup, setSetup] = useState(false);
  const abort = useRef<AbortController | null>(null);

  const run = async () => {
    if (!aiReady(prefs)) {
      setSetup(true);
      return;
    }
    setBusy(true);
    setErr(null);
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      const corpus = await ensure();
      const siblings = Object.values(result.fields).filter((x) => x.fieldKey === f.fieldKey && x.id !== f.id);
      const out = await findFieldValue(corpus, f, siblings, aiCall(prefs), { signal: ctl.signal, ...(k ? { k } : {}) });
      results.set(`${result.data.caseId}:${f.id}`, out);
      setR(out);
    } catch (e) {
      setErr(e instanceof AiError || e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      abort.current = null;
    }
  };

  // a key press elsewhere starts a search (the first value of `trigger` does not)
  const seen = useRef(trigger);
  useEffect(() => {
    if (trigger === undefined || trigger === seen.current) return;
    seen.current = trigger;
    if (!busy) void run();
  }, [trigger]); // eslint-disable-line react-hooks/exhaustive-deps

  const doc = r?.sources[0] ? result.docs.find((d) => d.docId === r.sources[0].docId) : undefined;
  const label = r?.sources[0] ? `${keys.get(r.sources[0].docId) ?? ''} ${doc?.title ?? ''}, page ${r.sources[0].page}`.trim() : '';

  return (
    <div className="ai-find">
      <div className="inline">
        <button type="button" className="btn" disabled={busy} onClick={run}>
          {busy ? 'Searching the pages...' : buttonLabel ?? (r ? 'Search again with AI' : 'Find with AI')}
        </button>
        {busy && (
          <button type="button" className="btn-small" onClick={() => abort.current?.abort()}>
            Stop
          </button>
        )}
        {!busy && !r && <span className="muted small">Searches the public pages with a language model; the answer is checked against the page before it can be recorded.</span>}
      </div>
      {err && <p className="error small">{err}</p>}
      {r && !busy && (
        <div className={`box ${r.verified ? 'box-ok' : r.found ? 'box-warn' : ''} small`}>
          {!r.found ? (
            <>
              <strong>Not found</strong> in the {r.pages.length === 1 ? 'page' : `${r.pages.length} pages`} searched ({r.pages.map((p) => `${keys.get(p.docId) ?? p.docId} p.${p.page}`).join(', ')}). The documents may not state this value; if you have it from another source, enter it by hand with
              that source.
              {r.answer.where && <div className="muted">Model's note: {r.answer.where}</div>}
            </>
          ) : (
            <>
              <div>
                <strong>Proposed value: {r.value !== null ? showValue(r.value, f.unit) : r.answer.value}</strong>
                {r.answer.unit && r.answer.unit.toLowerCase() !== 'none' ? <span className="muted"> (printed as {r.answer.value} {r.answer.unit})</span> : null}
              </div>
              {r.answer.where && <div className="muted">{r.answer.where}</div>}
              <Quotes sources={r.sources} idPrefix={`find-${f.id}`} />
              <Checks checks={r.checks} />
              {r.verified ? (
                onRecord ? (
                  <button type="button" className="btn btn-primary" onClick={() => onRecord(editorInit(r, f, label))}>
                    Review and record
                  </button>
                ) : (
                  <p className="muted">The checks pass. An analyst can record this value.</p>
                )
              ) : (
                <p>Not offered for recording because a check failed. Read the page, and enter the value by hand if it is right.</p>
              )}
            </>
          )}
          <UsageLine model={r.model} fallback={r.fallback} usage={r.usage} />
        </div>
      )}
      {setup && <AiConnectionModal onClose={() => setSetup(false)} />}
    </div>
  );
}
