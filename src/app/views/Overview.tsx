import { useState } from 'react';
import { useWs } from '../workspace';
import { Chip, Modal, Row, StatusChip, download, useAccess } from '../ui';
import { fmtCrore, fmtRupees } from '../../engine/util/numbers';
import { fmtDate, fmtDateTime } from '../../engine/util/dates';
import { maskText } from '../../engine/security/access';
import { generateOutputs, type OutputKind } from '../../engine/output';
import { EXCEPTION_TYPE_LABELS } from '../../engine/exceptions/build';
import type { CaseParameters } from '../../engine/types';
import { documentHealth, type HealthLevel } from '../../engine/health';
import { PARAM_LABELS, checkParameters, formatParam } from '../../engine/params';
import { IpoSummary, RedFlagPanel } from './RedFlags';
import type { VersionComparison } from '../../engine/review/compare';

export function ParametersModal({ onClose }: { onClose: () => void }) {
  const { result, data, record } = useWs();
  const p = result.params;
  const [date, setDate] = useState(p.appraisalDate);
  const [amount, setAmount] = useState(p.proposedAmountInr ? String(p.proposedAmountInr / 1e7) : '');
  const [bid, setBid] = useState(p.bidPrice ? String(p.bidPrice) : '');
  const [acq, setAcq] = useState(p.acquisitionPrice ? String(p.acquisitionPrice) : '');
  const [board, setBoard] = useState(p.board);
  const [reason, setReason] = useState('');
  const after: Partial<CaseParameters> = {
    appraisalDate: date,
    proposedAmountInr: amount ? Math.round(Number(amount) * 1e7) : null,
    bidPrice: bid ? Number(bid) : null,
    acquisitionPrice: acq ? Number(acq) : null,
    board,
  };
  const changed = Object.entries(after).filter(([k, v]) => (p as any)[k] !== v && !((p as any)[k] == null && v == null));
  const stated = (id: string) => (typeof result.fields[id]?.value === 'number' ? (result.fields[id].value as number) : null);
  const problems = checkParameters({ appraisalDate: date, amountCrore: amount, bidPrice: bid, acquisitionPrice: acq }, { low: stated('issue.priceBandLow'), high: stated('issue.priceBandHigh') });
  const save = async () => {
    const before = Object.fromEntries(changed.map(([k]) => [k, (p as any)[k] ?? null]));
    await record('parameter-changed', { target: { kind: 'parameter', id: changed.map(([k]) => k).join(',') }, before, after: Object.fromEntries(changed), reason });
    onClose();
  };
  return (
    <Modal
      title="Case parameters"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!changed.length || problems.length > 0 || reason.trim().length < 5} onClick={save}>
            Record change
          </button>
        </>
      }
    >
      {data.scenarios && data.scenarios.length > 0 && (
        <div className="preset">
          <span className="form-label">Prepared scenarios</span>
          {data.scenarios.map((s) => (
            <button
              key={s.id}
              type="button"
              className="btn-small"
              onClick={() => {
                setDate(s.appraisalDate);
                setAcq(s.acquisitionPrice ? String(s.acquisitionPrice) : '');
                setReason(`Scenario: ${s.label}`);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
      <Row label="Appraisal date" hint="Data published after 23:59 IST on this date is set aside.">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Row>
      <Row label="Proposed investment (₹ crore)">
        <input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </Row>
      <Row label="Bid price (₹ per share)" hint="Blank: the cap of the price band.">
        <input type="number" step="0.01" value={bid} onChange={(e) => setBid(e.target.value)} />
      </Row>
      <Row label="Acquisition price (₹ per share)" hint="Blank: the final issue price if known, else the bid price. Used for the stop-loss.">
        <input type="number" step="0.01" value={acq} onChange={(e) => setAcq(e.target.value)} />
      </Row>
      <Row label="Board">
        <select value={board} onChange={(e) => setBoard(e.target.value as CaseParameters['board'])}>
          <option value="MAINBOARD">Mainboard</option>
          <option value="SME">SME</option>
        </select>
      </Row>
      <Row label="Reason for the change" hint="Recorded in the audit trail.">
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Appraisal re-run after allotment" />
      </Row>
      {problems.map((x) => (
        <p key={x} className="error small">
          {x}
        </p>
      ))}
      {changed.length > 0 && problems.length === 0 && (
        <p className="hint">Changes: {changed.map(([k, v]) => `${PARAM_LABELS[k] ?? k} from ${formatParam(k, (p as any)[k])} to ${formatParam(k, v)}`).join('; ')}</p>
      )}
    </Modal>
  );
}

const EXPORTS: { kind: OutputKind; label: string; note: string }[] = [
  { kind: 'ipo-working', label: 'IPO Working (.xlsx)', note: 'Inputs with sources, live formulas, policy checks, exceptions, audit' },
  { kind: 'ic-note-docx', label: 'IC note (.docx)', note: 'Draft note from the board template, labelled and cited' },
  { kind: 'ic-note-pdf', label: 'IC note (.pdf)', note: 'Same content as the Word file' },
  { kind: 'exception-report', label: 'Exception report (.csv)', note: 'All exceptions with resolution and rationale' },
  { kind: 'audit-json', label: 'Audit export (.json)', note: 'Documents, events with hash chain, values and outcome' },
  { kind: 'audit-events', label: 'Event log (.csv)', note: 'Every review action in order' },
];

export function ExportPanel({ kinds, title = 'Outputs', comparison }: { kinds?: OutputKind[]; title?: string; comparison?: VersionComparison } = {}) {
  const { result, user, record, can, asOfVersion, logBroken, earlier } = useWs();
  const list = kinds ? EXPORTS.filter((x) => kinds.includes(x.kind)) : EXPORTS;
  // while the log fails its integrity check, only the files an auditor needs to look into it are
  // produced; while actions recorded on an old copy wait to be cleared, nothing can be recorded, so
  // no export is produced (each one is recorded in the audit trail)
  const held = (kind: OutputKind) => (logBroken && kind !== 'audit-json' && kind !== 'audit-events') || earlier.length > 0;
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const allowed = user.role !== 'viewer';
  const go = async (kind: OutputKind) => {
    setBusy(kind);
    setErr(null);
    try {
      const at = new Date().toISOString();
      const files = await generateOutputs(result, user, at, [kind], { comparison });
      for (const f of files) download(f.bytes, f.name, f.mime);
      const t = can('outputs-generated') ? 'outputs-generated' : can('export') ? 'export' : null;
      if (t && asOfVersion === null) await record(t, { target: { kind: 'case', id: result.data.caseId }, payload: { files: files.map((f) => ({ name: f.name, sha256: f.sha256, bytes: f.bytes.length })), caseVersion: result.version, role: user.role } });
    } catch (e) {
      setErr(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="panel">
      <h3>{title}</h3>
      {!allowed && <p className="hint">The business viewer reads the case on screen; exports are for the desk, review and audit roles.</p>}
      <div className="exports">
        {list.map((x) => (
          <div key={x.kind} className="export-row">
            <button type="button" className="btn" disabled={!allowed || busy !== null || held(x.kind)} onClick={() => go(x.kind)}>
              {busy === x.kind ? 'Preparing...' : x.label}
            </button>
            <span className="muted small">{x.note}</span>
          </div>
        ))}
      </div>
      {err && <p className="error">{err}</p>}
      {logBroken && list.some((x) => held(x.kind)) && <p className="error small">The review log failed its integrity check. Until that is resolved only the audit export and the event log can be produced; the audit export states where the log breaks.</p>}
      {!logBroken && earlier.length > 0 && allowed && <p className="hint">Every export is recorded in the audit trail, so exports wait until the actions recorded on the old copy of this case are cleared (see the note at the top).</p>}
      <p className="hint">
        Files are generated in your browser from case version {result.version}{asOfVersion !== null ? ' (earlier version)' : ''}. Values above your role's clearance are masked. Each export is recorded in the audit trail with its checksum.
      </p>
    </section>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The one thing to do next on this case, in the order the review is done. */
function nextStep(result: ReturnType<typeof useWs>['result'], seePolicy: boolean): { text: string; tab?: string; q?: string; label?: string } {
  const s = result.stats;
  if (s.conflictsOpen > 0) return { text: `${plural(s.conflictsOpen, 'value has sources that disagree', 'values have sources that disagree')}. Choose the right reading for each.`, tab: 'fields', q: 'conflict', label: 'Open the conflicts' };
  if (s.missingCritical > 0)
    return { text: `${plural(s.missingCritical, 'critical value was', 'critical values were')} not found in the documents. Add the missing document, enter the value with its source page, or use Find with AI.`, tab: 'fields', q: 'missing', label: 'Open the missing values' };
  if (s.lowConfidence > 0) return { text: `${plural(s.lowConfidence, 'value was', 'values were')} read with low confidence. Confirm or correct ${s.lowConfidence === 1 ? 'it' : 'them'} against the source page.`, tab: 'fields', q: 'low-confidence', label: 'Open these values' };
  const serious = result.exceptions.filter((e) => e.status === 'open' && (e.severity === 'critical' || e.severity === 'high')).length;
  if (serious > 0) return { text: `${plural(serious, 'critical or high exception is', 'critical or high exceptions are')} open. Resolve or accept each one with a reason.`, tab: 'exceptions', label: 'Open the exceptions' };
  const policy = result.policy.records.filter((r) => r.status === 'fail' || r.status === 'manual-review').length;
  if (seePolicy && policy > 0) return { text: `${plural(policy, 'policy check fails or needs', 'policy checks fail or need')} a manual review. Record the decision or the approval needed.`, tab: 'policy', label: 'Open the policy checks' };
  const note = result.state.note.status;
  if (note === 'returned') return { text: 'The reviewer returned the IC note. Read the comments, correct the note and submit it again.', tab: 'note', label: 'Open the IC note' };
  if (note === 'submitted') return { text: 'The IC note has been submitted and is waiting for the reviewer.', tab: 'note', label: 'Open the IC note' };
  if (note === 'approved') return { text: 'The IC note is approved. Download the IPO Working and the IC note under Outputs below.' };
  return { text: 'The values and checks are in order. Read the IC note and submit it for review.', tab: 'note', label: 'Open the IC note' };
}

const HEALTH_CHIP: Record<HealthLevel, ['ok' | 'warn' | 'bad', string]> = { ok: ['ok', 'In order'], check: ['warn', 'Check'], problem: ['bad', 'Problem'] };

export function Overview({ go }: { go: (tab: string, q?: string) => void }) {
  const { result, can } = useWs();
  const { see, idx } = useAccess();
  const [editing, setEditing] = useState(false);
  const s = result.stats;
  const p = result.params;
  const pol = result.policy;
  const fails = pol.records.filter((r) => r.status === 'fail');
  const tone = pol.summary.conclusionBlocked ? 'warn' : fails.length ? 'bad' : 'ok';
  const open = result.exceptions.filter((e) => e.status === 'open');
  const issuer = String(result.fields['issuer.name']?.value ?? result.data.title);
  const sec = result.note.sections.filter((x) => x.applicable);
  const next = nextStep(result, see('CONFIDENTIAL'));
  // a document the role may not see is not named in the health lines either
  const health = documentHealth({ docs: result.docs.map((d) => (see(d.confidentiality) ? d : { ...d, fileName: 'a withheld document' })), fields: result.fields, periods: result.resolved.periods, stats: s });
  const unhealthy = health.lines.filter((l) => l.level === 'problem');

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>{issuer}</h2>
          <p className="muted">
            Appraisal as of {fmtDate(p.appraisalDate)} · {p.board === 'SME' ? 'SME' : 'Mainboard'} · proposed {p.proposedAmountInr ? fmtCrore(p.proposedAmountInr) : 'amount not set'} in the {p.bidCategory} category
            {p.bidPrice ? ` at ${fmtRupees(p.bidPrice)}` : ' at the cap price'}
            {p.acquisitionPrice ? ` · acquisition price ${fmtRupees(p.acquisitionPrice)}` : ''}
          </p>
        </div>
        {can('parameter-changed') && (
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            Change parameters
          </button>
        )}
      </div>

      <div className="next-step">
        <span className="next-step-label">Next step</span>
        <span className="next-step-text">{next.text}</span>
        {next.tab && (
          <button type="button" className="btn btn-primary" onClick={() => go(next.tab!, next.q)}>
            {next.label}
          </button>
        )}
      </div>

      {unhealthy.length > 0 && (
        <div className="banner banner-bad">
          {unhealthy.every((l) => l.id === 'coverage') ? (
            <>
              <strong>Many values are still missing.</strong> The documents were read in order; what they do not state (often the price band, the lot size and the rating) comes from another document: add it, or enter the value with its source.
            </>
          ) : (
            <>
              <strong>The documents were not read as expected.</strong> {unhealthy.map((l) => l.label).join(', ')}: see Document health below before relying on any value.
            </>
          )}
        </div>
      )}

      <div className={`banner banner-${tone}`}>
        <strong>Policy outcome (indicative):</strong> {see('CONFIDENTIAL') ? pol.summary.indicativeOutcome : maskText('CONFIDENTIAL')}
        {see('CONFIDENTIAL') && pol.summary.blockReasons.length > 1 && (
          <ul>
            {pol.summary.blockReasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="cols">
        <IpoSummary />
        <RedFlagPanel go={go} />
      </div>

      <div className="tiles">
        <button type="button" className="tile" onClick={() => go('fields', 'missing')}>
          <span className="tile-num">{s.mandatoryCoveragePct.toFixed(1)}%</span>
          <span className="tile-label">Mandatory fields with a value</span>
          <span className="tile-sub">
            {s.missingCritical} critical and {s.missingNonCritical} non-critical missing
          </span>
        </button>
        <button type="button" className="tile" onClick={() => go('fields')}>
          <span className="tile-num">{s.traceabilityPct.toFixed(1)}%</span>
          <span className="tile-label">Values traceable to a source page</span>
          <span className="tile-sub">
            {s.withValue} values, {s.validated} validated ({s.validatedIndependent} by independent sources)
          </span>
        </button>
        <button type="button" className="tile" onClick={() => go('calculations')}>
          <span className="tile-num">
            {s.reportedWithin}/{s.reportedChecked}
          </span>
          <span className="tile-label">Issuer KPIs matched by recalculation</span>
          <span className="tile-sub">
            {s.metricsOk} of {s.metricsTotal} calculations computed
          </span>
        </button>
        <button type="button" className="tile" onClick={() => go('fields')}>
          <span className="tile-num">
            {s.crossChecksPassed}/{s.crossChecksRun}
          </span>
          <span className="tile-label">Cross-checks passed</span>
          <span className="tile-sub">Balance sheet ties, issue arithmetic, P/E</span>
        </button>
        <button type="button" className="tile" onClick={() => go('note')}>
          <span className="tile-num">{s.sectionsPopulatedPct.toFixed(0)}%</span>
          <span className="tile-label">Note sections populated</span>
          <span className="tile-sub">
            {sec.filter((x) => x.populated).length} of {sec.length} applicable sections
          </span>
        </button>
        <button type="button" className={`tile ${open.some((e) => e.severity === 'critical') ? 'tile-bad' : ''}`} onClick={() => go('exceptions')}>
          <span className="tile-num">{s.exceptionsOpen}</span>
          <span className="tile-label">Open exceptions</span>
          <span className="tile-sub">
            {['critical', 'high', 'medium', 'low']
              .map((k) => `${s.exceptionsBySeverity[k] ?? 0} ${k}`)
              .join(', ')}
          </span>
        </button>
      </div>

      <section className="panel">
        <h3>Document health</h3>
        <table className="grid">
          <tbody>
            {health.lines.map((l) => (
              <tr key={l.id} className="clickable" onClick={() => go(l.id === 'coverage' ? 'fields' : l.id === 'periods' ? 'fields' : 'documents', l.id === 'coverage' ? 'missing' : undefined)}>
                <td style={{ width: 170 }}>{l.label}</td>
                <td style={{ width: 90 }}>
                  <Chip tone={HEALTH_CHIP[l.level][0]}>{HEALTH_CHIP[l.level][1]}</Chip>
                </td>
                <td>{l.text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className="cols">
        <section className="panel">
          <h3>Open items</h3>
          {open.length === 0 ? (
            <p className="muted">No open exceptions.</p>
          ) : (
            <table className="grid">
              <tbody>
                {open.slice(0, 9).map((e) => (
                  <tr key={e.id} className="clickable" onClick={() => go('exceptions', e.id)}>
                    <td style={{ width: 90 }}>
                      <StatusChip status={e.severity} />
                    </td>
                    <td>
                      <div>{see(idx.exception(e)) ? e.title : `${EXCEPTION_TYPE_LABELS[e.type]} ${maskText(idx.exception(e))}`}</div>
                      <div className="muted small">{EXCEPTION_TYPE_LABELS[e.type]}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {open.length > 9 && (
            <button type="button" className="btn-plain" onClick={() => go('exceptions')}>
              All {open.length} open exceptions
            </button>
          )}
        </section>
        <section className="panel">
          <h3>Policy checks</h3>
          <table className="grid">
            <tbody>
              {pol.records.map((r) => (
                <tr key={r.ruleId} className="clickable" onClick={() => go('policy', r.ruleId)}>
                  <td className="mono" style={{ width: 40 }}>
                    {r.ruleId}
                  </td>
                  <td>{r.rule}</td>
                  <td style={{ width: 120 }}>{see('CONFIDENTIAL') ? <StatusChip status={r.status} /> : <span className="masked">masked</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      <div className="cols">
        <ExportPanel />
        <section className="panel">
          <h3>Case</h3>
          <dl className="kv">
            <dt>Case ID</dt>
            <dd className="mono">{result.data.caseId}</dd>
            <dt>Version</dt>
            <dd>
              {result.version} ({result.events.length} events)
            </dd>
            <dt>Created</dt>
            <dd>{fmtDateTime(result.data.createdAt)}</dd>
            <dt>Documents</dt>
            <dd>{result.docs.length}</dd>
            <dt>Note template</dt>
            <dd>
              {result.note.template.name} v{result.note.template.version}
            </dd>
            <dt>Note status</dt>
            <dd>
              <StatusChip status={result.state.note.status} />
            </dd>
            <dt>Engine</dt>
            <dd>{result.engineVersion}</dd>
          </dl>
          {result.docs.some((d) => /synthetic/i.test(`${d.fileName} ${d.title}`)) && (
            <p className="hint">
              <Chip tone="info">Synthetic</Chip> The Investment Policy and the exposure summary in this case are synthetic samples built for the demonstration. The offer documents and market snapshots are public.
            </p>
          )}
        </section>
      </div>
      {editing && <ParametersModal onClose={() => setEditing(false)} />}
    </div>
  );
}
