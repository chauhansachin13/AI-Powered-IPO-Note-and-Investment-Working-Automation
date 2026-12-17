import { useMemo, useState } from 'react';
import { useWs } from '../workspace';
import { Chip, Cite, Empty, FieldValueText, Modal, ReadOnlyNote, Row, StatusChip, showValue, useAccess } from '../ui';
import { GROUP_LABELS, FIELD_MAP } from '../../engine/catalog/fields';
import { periodLabel } from '../../engine/catalog/periods';
import { fmtDateTime } from '../../engine/util/dates';
import { maskText } from '../../engine/security/access';
import { citeLabel, sourceKeys } from '../../engine/output/noteModel';
import type { Candidate, FieldRecord, FieldValue, TableValue, Unit } from '../../engine/types';
import { findable } from '../../engine/ai/tasks';
import { valueKey } from '../../engine/util/hash';
import { type EditorInit, FindWithAi, readingInit } from '../ai/FindValue';
import { AiReadingBox, FillGapsPanel } from '../ai/FillGaps';
import { SecondReadingBox, SecondReadingPanel, secondInit } from '../ai/SecondReading';
import { secondConflict } from '../../engine/ai/second';
import { METHOD_WORDS, SET_ASIDE_WORDS } from '../../engine/catalog/words';
import { RULES } from '../../engine/policy/engine';

/** the thresholds of the policy checks: set with their clause on the Policy screen, never here */
const POLICY_THRESHOLDS = new Set(RULES.flatMap((r) => [...r.params, ...(r.share ? [r.share] : []), ...(r.relaxed ? [r.relaxed] : [])]));

const METHOD: Record<string, string> = METHOD_WORDS;
const SET_ASIDE: Record<string, string> = SET_ASIDE_WORDS;

export function parseInput(raw: string, unit: Unit, scale: number): FieldValue | undefined {
  const t = raw.trim();
  if (!t) return undefined;
  if (unit === 'TEXT' || unit === 'DATE') return t;
  const n = Number(t.replace(/,/g, ''));
  if (!Number.isFinite(n)) return undefined;
  return unit === 'INR' ? Math.round(n * scale * 100) / 100 : n;
}

/** How the value box names its unit. */
export const UNIT_WORDS: Partial<Record<Unit, string>> = { INR_PER_SHARE: '₹ per share', SHARES: 'number of shares', PCT: '%', TIMES: 'times', DAYS: 'days', COUNT: 'count', DATE: 'date', TEXT: 'text' };

function ValueEditor({ f, mode, init, onClose }: { f: FieldRecord; mode: 'correct' | 'input'; init?: EditorInit | null; onClose: () => void }) {
  const { record } = useWs();
  const [raw, setRaw] = useState(init ? init.raw : f.value !== null && typeof f.value !== 'object' ? (f.unit === 'INR' && typeof f.value === 'number' ? String(f.value / 1e7) : String(f.value)) : '');
  const [scale, setScale] = useState(init?.scale ?? 1e7);
  const [reason, setReason] = useState(init?.reason ?? '');
  const [source, setSource] = useState(init?.source ?? '');
  const value = parseInput(raw, f.unit, scale);
  const ok = value !== undefined && reason.trim().length >= 5 && source.trim().length >= 3;
  return (
    <Modal
      title={mode === 'correct' ? `Correct: ${f.label}${f.period ? ` (${periodLabel(f.period)})` : ''}` : `Enter value: ${f.label}${f.period ? ` (${periodLabel(f.period)})` : ''}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!ok}
            onClick={async () => {
              await record(mode === 'correct' ? 'field-corrected' : 'analyst-input', { target: { kind: 'field', id: f.id }, before: (typeof f.value === 'object' && f.value !== null && !Array.isArray(f.value) ? null : f.value) as FieldValue, after: value!, reason, source, payload: { unit: f.unit, ...(init?.payload ?? {}) } });
              onClose();
            }}
          >
            Record value
          </button>
        </>
      }
    >
      <p className="hint">The extracted readings stay on record; this value is used from now on and is labelled as reviewer input in every output.</p>
      {init && <p className="hint">Prefilled from the checked AI proposal. Compare it with the page before recording; you can change any of it.</p>}
      <Row label={`Value${UNIT_WORDS[f.unit] ? ` (${UNIT_WORDS[f.unit]})` : ''}`}>
        <div className="inline">
          <input type={f.unit === 'DATE' ? 'date' : 'text'} value={raw} onChange={(e) => setRaw(e.target.value)} />
          {f.unit === 'INR' && (
            <select value={scale} onChange={(e) => setScale(Number(e.target.value))}>
              <option value={1e7}>₹ crore</option>
              <option value={1e6}>₹ million</option>
              <option value={1e5}>₹ lakh</option>
              <option value={1}>₹</option>
            </select>
          )}
        </div>
      </Row>
      {value !== undefined && <p className="muted small">Will be recorded as {showValue(value, f.unit)}</p>}
      <Row label="Source" hint="Document and page, or the person or system the value comes from.">
        <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="e.g. RHP page 94, restated statement of profit and loss" />
      </Row>
      <Row label="Reason">
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why the value is corrected or entered" />
      </Row>
    </Modal>
  );
}

function SelectModal({ f, c, onClose }: { f: FieldRecord; c: Candidate; onClose: () => void }) {
  const { record, result } = useWs();
  const keys = sourceKeys(result.docs);
  const [reason, setReason] = useState(f.status === 'conflict' ? '' : 'Confirmed against the source');
  return (
    <Modal
      title={f.status === 'conflict' ? 'Resolve conflict' : 'Confirm value'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={reason.trim().length < 5}
            onClick={async () => {
              await record('conflict-resolved', {
                target: { kind: 'field', id: f.id },
                before: (f.status === 'conflict' ? null : typeof f.value === 'object' && f.value !== null && !Array.isArray(f.value) ? null : f.value) as FieldValue,
                after: (typeof c.value === 'object' && c.value !== null && !Array.isArray(c.value) ? null : c.value) as FieldValue,
                reason,
                source: `${citeLabel(c.citation, keys)} (${result.docs.find((d) => d.docId === c.citation.docId)?.title ?? c.citation.fileName})`,
                // a table is not written into the trail; its fingerprint is, so a later change of it shows
                payload: { candidateId: c.id, unit: f.unit, confirm: f.status !== 'conflict', ...(typeof c.value === 'object' && c.value !== null && !Array.isArray(c.value) ? { valueKey: valueKey(c.value) } : {}) },
              });
              onClose();
            }}
          >
            Use this value
          </button>
        </>
      }
    >
      <p>
        <strong>{f.label}</strong>
        {f.period ? ` (${periodLabel(f.period)})` : ''}: <strong>{showValue(c.value, f.unit)}</strong> from {citeLabel(c.citation, keys)}
      </p>
      <p className="excerpt">{c.citation.excerpt}</p>
      <Row label="Rationale" hint="Required. Recorded with your name and the time.">
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Recomputed from the peer table; the Hindi advertisement OCR misread 81 as 84" />
      </Row>
    </Modal>
  );
}

/** A field in conflict has no value yet: show the disagreeing readings side by side. */
function ConflictValues({ f }: { f: FieldRecord }) {
  const { idx, see } = useAccess();
  const lvl = idx.field(f.id);
  if (!see(lvl)) return <span className="masked">{maskText(lvl)}</span>;
  return <span className="bad">{f.conflict!.values.map((v) => showValue(v.value, f.unit)).join(' vs ')}</span>;
}

/** Record that the documents do not disclose a value, with the pages checked and a reason (or withdraw that record). */
function NotDisclosedModal({ f, withdraw, onClose }: { f: FieldRecord; withdraw: boolean; onClose: () => void }) {
  const { record } = useWs();
  const [pages, setPages] = useState('');
  const [reason, setReason] = useState('');
  const ok = reason.trim().length >= 5 && (withdraw || pages.trim().length >= 3);
  return (
    <Modal
      title={`${withdraw ? 'Withdraw the record' : 'Record as not disclosed'}: ${f.label}${f.period ? ` (${periodLabel(f.period)})` : ''}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!ok}
            onClick={async () => {
              await record('field-not-disclosed', { target: { kind: 'field', id: f.id }, reason, payload: withdraw ? { withdraw: true } : { pages: pages.trim() } });
              onClose();
            }}
          >
            {withdraw ? 'Withdraw' : 'Record'}
          </button>
        </>
      }
    >
      {withdraw ? (
        <p className="hint">The value becomes a gap again, and its section counts it as missing.</p>
      ) : (
        <>
          <p className="hint">Use this when the engine and the AI search found nothing and you have checked the documents yourself. The value stays empty: calculations and policy checks treat it as missing. The note shows this line in the section. A critical value's exception closes when a reviewer records this or accepts the exception.</p>
          <Row label="Pages checked" hint="Required. The document and pages you read.">
            <input value={pages} onChange={(e) => setPages(e.target.value)} placeholder="e.g. RHP pages 110 and 225 (General Information; Financial Indebtedness)" />
          </Row>
        </>
      )}
      <Row label="Reason" hint="Required. Recorded with your name and the time.">
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={withdraw ? 'Why the record is withdrawn' : 'e.g. The RHP says only that no rating is required for the offer'} />
      </Row>
    </Modal>
  );
}

/**
 * AI readings of this field a person turned down: rejected before anyone accepted them, or accepted
 * and then removed by a reviewer reopening the value. Never offered again.
 */
function DeclinedReadings({ f }: { f: FieldRecord }) {
  const { result } = useWs();
  const all = result.state.declinedReadings[f.id] ?? [];
  // the first entry of each decision is the decision; later ones are the same value read again
  const decisions = all.filter((d, i) => all.findIndex((x) => x.eventId === d.eventId) === i);
  if (!decisions.length) return null;
  return (
    <>
      {decisions.map((d) => {
        const again = all.filter((x) => x.eventId === d.eventId).length - 1;
        return (
          <div key={d.eventId} className="box box-warn small">
            <strong>
              An AI reading was {d.acceptedBy ? 'accepted and then turned down' : 'rejected'}: {showValue(d.reading.value, f.unit)}
            </strong>{' '}
            {d.reading.citation && <Cite c={d.reading.citation} />}
            <div>
              {d.acceptedBy ? `Accepted by ${d.acceptedBy}${d.acceptedAt ? ` on ${fmtDateTime(d.acceptedAt)}` : ''}; turned down` : 'Rejected'} by {d.by} on {fmtDateTime(d.at)}: {d.reason}
            </div>
            <div className="muted">
              It is not offered again{again ? `, although a later AI search read the same value ${again === 1 ? 'again' : `${again} more times`}` : ''}. Read the page, and enter the value by hand if it is right.
            </div>
          </div>
        );
      })}
    </>
  );
}

export function FieldPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { result, can } = useWs();
  const { idx, see } = useAccess();
  const keys = useMemo(() => sourceKeys(result.docs), [result.docs]);
  const f = result.fields[id];
  const [edit, setEdit] = useState<'correct' | 'input' | null>(null);
  const [init, setInit] = useState<EditorInit | null>(null);
  const [pick, setPick] = useState<Candidate | null>(null);
  const [nd, setNd] = useState<'record' | 'withdraw' | null>(null);
  if (!f) return null;
  const lvl = idx.field(f.id);
  const visible = see(lvl);
  const def = FIELD_MAP[f.fieldKey];
  const aside = new Map((f.setAside ?? []).map((s) => [s.candidateId, s]));
  const canSelect = can('conflict-resolved');
  const canCorrect = can('field-corrected');
  const canInput = can('analyst-input');
  const table = f.unit === 'TABLE' && f.value && typeof f.value === 'object' && !Array.isArray(f.value) ? (f.value as TableValue) : null;

  return (
    <aside className="drawer">
      <div className="drawer-head">
        <div>
          <h3>
            {f.label}
            {f.period ? ` (${periodLabel(f.period)})` : ''}
          </h3>
          <div className="muted small mono">{f.id}</div>
        </div>
        <button type="button" className="btn-plain" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="drawer-body">
        <div className="field-value">{f.status === 'conflict' && f.conflict && visible ? <ConflictValues f={f} /> : <FieldValueText f={f} />}</div>
        <div className="chips">
          <StatusChip status={f.notDisclosed ? 'not-disclosed' : f.status} />
          <Chip tone={def?.mandatory === 'critical' ? 'bad' : def?.mandatory === 'non-critical' ? 'warn' : 'muted'}>{def?.mandatory ?? 'optional'}</Chip>
          <Chip tone="muted">{lvl}</Chip>
          {f.status !== 'missing' && f.status !== 'not-applicable' && <Chip tone="muted">confidence {Math.round(f.confidence * 100)}%</Chip>}
          {f.stale && f.stale.status !== 'fresh' && <Chip tone={f.stale.status === 'stale' ? 'warn' : 'muted'}>{f.stale.status}</Chip>}
        </div>
        {def?.description && <p className="muted small">{def.description}</p>}
        {f.applicability && <p className="hint">Not applicable: {f.applicability}</p>}
        {f.stale && f.stale.status !== 'fresh' && <p className="hint">{f.stale.message}</p>}
        {f.override && (
          <div className="box box-violet">
            <strong>{f.override.kind === 'selection' ? 'Selected' : f.override.kind === 'correction' ? 'Corrected' : 'Entered'} by {f.override.by}</strong> on {fmtDateTime(f.override.at)}
            <div>Reason: {f.override.reason}</div>
            {f.override.source && <div>Source: {f.override.source}</div>}
            {f.override.citation && (
              <div>
                Read from <Cite c={f.override.citation} />: <span className="excerpt">{f.override.citation.excerpt}</span>
              </div>
            )}
            {f.override.ai && !f.override.citation && <div className="muted">Started from an AI reading; the value was changed before it was recorded, so no page is cited for it.</div>}
          </div>
        )}
        {visible && (
          <AiReadingBox
            f={f}
            onRecord={
              canInput && f.aiReading
                ? () => {
                    setInit(readingInit(f.aiReading!, f, `${citeLabel(f.aiReading!.citation!, keys)} (${result.docs.find((d) => d.docId === f.aiReading!.citation!.docId)?.title ?? f.aiReading!.citation!.fileName})`));
                    setEdit('input');
                  }
                : null
            }
          />
        )}
        {f.notDisclosed && (
          <div className="box box-violet">
            <strong>Not disclosed in the documents</strong>: recorded by {f.notDisclosed.by} on {fmtDateTime(f.notDisclosed.at)}
            <div>Pages checked: {f.notDisclosed.pages}</div>
            <div>Reason: {f.notDisclosed.reason}</div>
            {can('field-not-disclosed') && (
              <div className="actions-row">
                <button type="button" className="btn-small" onClick={() => setNd('withdraw')}>
                  Withdraw the record
                </button>
              </div>
            )}
          </div>
        )}
        {visible && f.status === 'missing' && <DeclinedReadings f={f} />}
        {visible && f.secondReading && (
          <SecondReadingBox
            f={f}
            onKeep={
              canSelect && secondConflict(f)
                ? () => {
                    const engine = f.candidates.find((c) => c.id === f.conflict?.proposedCandidateId) ?? f.primary;
                    if (engine) setPick(engine);
                  }
                : null
            }
            onUse={
              canInput && secondConflict(f) && f.secondReading.reading.citation
                ? () => {
                    const c = f.secondReading!.reading.citation!;
                    const init = secondInit(f, `${citeLabel(c, keys)} (${result.docs.find((d) => d.docId === c.docId)?.title ?? c.fileName})`);
                    if (!init) return;
                    setInit(init);
                    setEdit('input');
                  }
                : null
            }
            onEnter={
              canInput && secondConflict(f)
                ? () => {
                    setInit(null);
                    setEdit('input');
                  }
                : null
            }
          />
        )}
        {f.conflict && f.status === 'conflict' && (
          <div className="box box-bad">
            <strong>Sources disagree.</strong> {f.conflict.explanation ?? 'The source hierarchy would propose one value, but it is not applied until a reviewer selects it.'}
          </div>
        )}
        {(f.notes?.length ?? 0) > 0 && (
          <ul className="notes small">
            {f.notes!.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        )}
        {f.validation.messages.length > 0 && (
          <ul className="notes small">
            {f.validation.messages.map((n, i) => (
              <li key={i}>
                Check ({f.validation.status}): {n}
              </li>
            ))}
          </ul>
        )}

        {visible && table && (
          <div className="table-scroll">
            <table className="grid small">
              <thead>
                <tr>
                  {table.columns.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.slice(0, 60).map((r, i) => (
                  <tr key={i}>
                    {r.map((x, j) => (
                      <td key={j}>{x === null ? '' : String(x)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {POLICY_THRESHOLDS.has(f.fieldKey) && (canCorrect || canInput) && (
          <p className="hint">
            A policy threshold is confirmed, entered or corrected on the <a href={`#/case/${result.data.caseId}/policy`}>Policy checks</a> screen, with the clause and page it is in.
          </p>
        )}
        <div className="actions-row">
          {canCorrect && f.status !== 'missing' && f.unit !== 'TABLE' && !POLICY_THRESHOLDS.has(f.fieldKey) && (
            <button type="button" className="btn" onClick={() => setEdit('correct')}>
              Correct value
            </button>
          )}
          {canInput && (f.status === 'missing' || f.status === 'conflict') && f.unit !== 'TABLE' && !POLICY_THRESHOLDS.has(f.fieldKey) && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setInit(null);
                setEdit('input');
              }}
            >
              Enter value
            </button>
          )}
          {canSelect && f.status === 'low-confidence' && f.primary && (
            <button type="button" className="btn" onClick={() => setPick(f.primary!)}>
              Confirm value
            </button>
          )}
          {can('field-not-disclosed') && f.status === 'missing' && !f.notDisclosed && def?.mandatory !== 'optional' && !POLICY_THRESHOLDS.has(f.fieldKey) && (
            <button type="button" className="btn" onClick={() => setNd('record')}>
              Record as not disclosed
            </button>
          )}
        </div>
        {!canCorrect && !canSelect && <ReadOnlyNote action="change values" />}
        {f.status === 'missing' && findable(f) && lvl === 'PUBLIC' && (canInput || canSelect) && (
          <FindWithAi
            key={f.id}
            f={f}
            onRecord={
              canInput
                ? (i) => {
                    setInit(i);
                    setEdit('input');
                  }
                : null
            }
          />
        )}

        <h4>
          Readings from the sources ({f.candidates.length})
        </h4>
        {!visible ? (
          <p className="masked">{maskText(lvl)}</p>
        ) : f.candidates.length === 0 ? (
          <p className="muted">No source states this value.</p>
        ) : (
          <div className="cands">
            {[...f.candidates]
              .sort((a, b) => a.hierarchyRank - b.hierarchyRank || b.confidence - a.confidence)
              .map((c) => {
                const sa = aside.get(c.id);
                const primary = f.primary?.id === c.id && !f.override;
                return (
                  <div key={c.id} className={`cand ${primary ? 'cand-primary' : ''} ${sa ? 'cand-aside' : ''}`}>
                    <div className="cand-top">
                      <strong>{showValue(c.value, c.unit)}</strong>
                      <Cite c={c.citation} rawText={c.rawText} />
                      {primary && (f.status === 'conflict' ? <Chip tone="warn">proposed by hierarchy, not applied</Chip> : <Chip tone="ok">used</Chip>)}
                      {sa && <Chip tone="muted">{SET_ASIDE[sa.reason] ?? sa.reason}</Chip>}
                    </div>
                    <div className="muted small">
                      {result.docs.find((d) => d.docId === c.citation.docId)?.title ?? c.citation.fileName} · rank {c.hierarchyRank} · {METHOD[c.method] ?? c.method} · confidence {Math.round(c.confidence * 100)}%
                      {c.observedAt ? ` · as of ${fmtDateTime(c.observedAt)}` : ''}
                    </div>
                    {c.citation.excerpt && <div className="excerpt small">{c.citation.excerpt}</div>}
                    {sa && <div className="muted small">{sa.detail}</div>}
                    {(c.notes?.length ?? 0) > 0 && <div className="muted small">{c.notes!.join('; ')}</div>}
                    {canSelect && !sa && f.override?.candidateId !== c.id && (f.status === 'conflict' || (!primary && f.status !== 'missing')) && (
                      <button type="button" className="btn-small" onClick={() => setPick(c)}>
                        Use this value
                      </button>
                    )}
                  </div>
                );
              })}
          </div>
        )}
      </div>
      {edit && (
        <ValueEditor
          f={f}
          mode={edit}
          init={edit === 'input' ? init : null}
          onClose={() => {
            setEdit(null);
            setInit(null);
          }}
        />
      )}
      {pick && <SelectModal f={f} c={pick} onClose={() => setPick(null)} />}
      {nd && <NotDisclosedModal f={f} withdraw={nd === 'withdraw'} onClose={() => setNd(null)} />}
    </aside>
  );
}

const FILTERS: [string, string][] = [
  ['all', 'All fields'],
  ['attention', 'Needs attention'],
  ['conflict', 'Conflicts'],
  ['missing', 'Missing'],
  ['low-confidence', 'Low confidence'],
  ['ai-reading', 'AI readings to accept'],
  ['reviewed', 'Reviewer values'],
  ['validated', 'Validated'],
  ['single-source', 'Single source'],
  ['not-applicable', 'Not applicable'],
];

/** The filters shown as buttons above the table; the others are in the "Other statuses" menu. */
const QUICK = ['all', 'attention', 'conflict', 'missing', 'low-confidence'];

/** Whether a field belongs under a status filter; the list and the counts in the menu both use it. */
function inFilter(f: FieldRecord, k: string): boolean {
  if (k === 'all') return true;
  // a field the template marks optional needs nobody's attention when no source states it
  const missing = f.status === 'missing' && f.mandatory !== 'optional';
  if (k === 'attention') return f.status === 'conflict' || f.status === 'low-confidence' || missing;
  if (k === 'reviewed') return ['reviewer-corrected', 'reviewer-resolved', 'analyst-input'].includes(f.status);
  if (k === 'missing') return missing;
  if (k === 'ai-reading') return f.status === 'missing' && f.aiReading?.outcome === 'checked';
  return f.status === k;
}

export function Fields({ initial }: { initial?: string }) {
  const { result } = useWs();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState(initial && FILTERS.some(([k]) => k === initial) ? initial : 'all');
  const [group, setGroup] = useState('all');
  const [sel, setSel] = useState<string | null>(initial && result.fields[initial] ? initial : null);
  const rows = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return Object.values(result.fields).filter((f) => {
      if (group !== 'all' && f.group !== group) return false;
      if (!inFilter(f, status)) return false;
      if (ql && !`${f.label} ${f.id}`.toLowerCase().includes(ql)) return false;
      return true;
    });
  }, [result, q, status, group]);
  const groups = Object.keys(GROUP_LABELS) as (keyof typeof GROUP_LABELS)[];
  const count = (k: string) => Object.values(result.fields).filter((f) => inFilter(f, k)).length;

  return (
    <div className={`page ${sel ? 'with-drawer' : ''}`}>
      <div className="page-head">
        <div>
          <h2>Extracted fields</h2>
          <p className="muted">
            Each value shows its status, confidence and source page. Open a row to see every reading, why one was used or set aside, and to resolve, confirm or correct it.
          </p>
        </div>
      </div>
      <FillGapsPanel onOpen={setSel} />
      <SecondReadingPanel onOpen={setSel} />
      <div className="filters">
        <div className="seg" role="group" aria-label="Show fields">
          {FILTERS.filter(([k]) => QUICK.includes(k)).map(([k, l]) => (
            <button key={k} type="button" className={status === k ? 'on' : ''} aria-pressed={status === k} onClick={() => setStatus(k)}>
              {l}
              <span className="seg-count">{count(k)}</span>
            </button>
          ))}
        </div>
        <span className="muted small">{rows.length} shown</span>
      </div>
      <div className="filters">
        <input className="search" placeholder="Search fields" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Field group">
          <option value="all">All groups</option>
          {groups.map((g) => (
            <option key={g} value={g}>
              {GROUP_LABELS[g]}
            </option>
          ))}
        </select>
        <select value={QUICK.includes(status) ? '' : status} onChange={(e) => setStatus(e.target.value || 'all')} aria-label="Other statuses">
          <option value="">Other statuses</option>
          {FILTERS.filter(([k]) => !QUICK.includes(k)).map(([k, l]) => (
            <option key={k} value={k}>
              {l} ({count(k)})
            </option>
          ))}
        </select>
      </div>
      {rows.length === 0 ? (
        <Empty>No fields match.</Empty>
      ) : (
        <div className="table-scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>Field</th>
                <th>Period</th>
                <th>Value</th>
                <th>Status</th>
                <th>Conf.</th>
                <th>Source</th>
                <th>Readings</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((f) => (
                <tr key={f.id} className={`clickable ${sel === f.id ? 'selected' : ''}`} onClick={() => setSel(f.id)}>
                  <td>
                    <div>{f.label}</div>
                    <div className="muted small">{GROUP_LABELS[f.group]}</div>
                  </td>
                  <td>{f.period ? periodLabel(f.period) : ''}</td>
                  <td className="val">
                    <div className="clamp">
                      {f.status === 'missing' ? (
                        f.aiReading?.outcome === 'checked' ? (
                          <span className="muted">not found · AI reading to accept: {showValue(f.aiReading.value, f.unit)}</span>
                        ) : (
                          <span className="muted">not found</span>
                        )
                      ) : f.status === 'not-applicable' ? <span className="muted">n/a</span> : f.status === 'conflict' && f.conflict ? <ConflictValues f={f} /> : <FieldValueText f={f} />}
                    </div>
                  </td>
                  <td>
                    <StatusChip status={f.notDisclosed ? 'not-disclosed' : f.status} />
                  </td>
                  <td>{f.status === 'missing' || f.status === 'not-applicable' ? '' : `${Math.round(f.confidence * 100)}%`}</td>
                  <td>{f.override ? <span className="muted small">{f.override.by}</span> : f.primary ? <Cite c={f.primary.citation} rawText={f.primary.rawText} /> : null}</td>
                  <td>{f.candidates.length || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sel && <FieldPanel id={sel} onClose={() => setSel(null)} />}
    </div>
  );
}
