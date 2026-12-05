import { useMemo, useState } from 'react';
import { useWs } from '../workspace';
import { Cite, Empty, Modal, Row, StatusChip, useAccess } from '../ui';
import { EXCEPTION_TYPE_LABELS } from '../../engine/exceptions/build';
import { fmtDateTime } from '../../engine/util/dates';
import { maskText } from '../../engine/security/access';
import type { ExceptionRecord } from '../../engine/types';
import { FieldPanel } from './Fields';
import { canAccept } from '../../engine/review/events';
import { ExportPanel } from './Overview';

function ActModal({ e, mode, onClose }: { e: ExceptionRecord; mode: 'accept' | 'reopen'; onClose: () => void }) {
  const { record } = useWs();
  const [why, setWhy] = useState('');
  const accept = mode === 'accept';
  return (
    <Modal
      title={accept ? 'Accept exception with rationale' : 'Reopen exception'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={why.trim().length < 10}
            onClick={async () => {
              await record(accept ? 'exception-accepted' : 'exception-reopened', {
                target: { kind: 'exception', id: e.id },
                reason: why.trim(),
                payload: !accept && e.status === 'resolved' && e.fieldId ? { fieldId: e.fieldId } : { type: e.type, severity: e.severity },
              });
              onClose();
            }}
          >
            {accept ? 'Accept' : 'Reopen'}
          </button>
        </>
      }
    >
      <p>
        <strong>{e.title}</strong>
      </p>
      <p className="muted small">{e.detail}</p>
      {accept ? (
        <p className="hint">Accepting keeps the exception in the report with your rationale; the value or check itself does not change. Use it when the item is understood and does not block the note.</p>
      ) : (
        <p className="hint">
          {e.status === 'resolved' && e.fieldId ? 'Reopening removes the reviewer value for this field; the field goes back to the extracted readings.' : 'Reopening removes the acceptance; the exception is open again.'}
        </p>
      )}
      <Row label={accept ? 'Rationale' : 'Reason'} hint="At least 10 characters. Recorded in the audit trail.">
        <textarea rows={3} value={why} onChange={(x) => setWhy(x.target.value)} />
      </Row>
    </Modal>
  );
}

export function Exceptions({ initial, go }: { initial?: string; go: (tab: string, q?: string) => void }) {
  const { result, can, user } = useWs();
  const { idx, see } = useAccess();
  const [status, setStatus] = useState(initial && !result.exceptions.some((e) => e.id === initial) ? initial : 'open');
  const [sev, setSev] = useState('all');
  const [type, setType] = useState('all');
  const [field, setField] = useState<string | null>(null);
  const [act, setAct] = useState<{ e: ExceptionRecord; mode: 'accept' | 'reopen' } | null>(null);
  const [focus] = useState(initial && result.exceptions.some((e) => e.id === initial) ? initial : null);
  const rows = useMemo(
    () => result.exceptions.filter((e) => (status === 'all' || e.status === status || e.id === focus) && (sev === 'all' || e.severity === sev) && (type === 'all' || e.type === type)),
    [result, status, sev, type, focus],
  );
  const types = [...new Set(result.exceptions.map((e) => e.type))];
  const n = (s: string) => result.exceptions.filter((e) => e.status === s).length;

  return (
    <div className={`page ${field ? 'with-drawer' : ''}`}>
      <div className="page-head">
        <div>
          <h2>Exceptions</h2>
          <p className="muted">
            Missing fields, conflicts, stale or post-dated market data, unsupported calculations, low-confidence readings and policy breaches. Nothing is resolved silently: a value chosen or corrected by a reviewer, or an exception accepted, carries the person, time, rationale and source.
          </p>
        </div>
      </div>
      <div className="filters">
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="open">Open ({n('open')})</option>
          <option value="resolved">Resolved ({n('resolved')})</option>
          <option value="accepted">Accepted ({n('accepted')})</option>
          <option value="all">All ({result.exceptions.length})</option>
        </select>
        <select value={sev} onChange={(e) => setSev(e.target.value)}>
          <option value="all">All severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="all">All types</option>
          {types.map((t) => (
            <option key={t} value={t}>
              {EXCEPTION_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
        <span className="muted small">{rows.length} shown</span>
      </div>
      {rows.length === 0 ? (
        <Empty>No exceptions match.</Empty>
      ) : (
        <div className="table-scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>Severity</th>
                <th>Exception</th>
                <th>Sources</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => {
                const lvl = idx.exception(e);
                const vis = see(lvl);
                return (
                  <tr key={e.id} className={focus === e.id ? 'selected' : ''}>
                    <td>
                      <StatusChip status={e.severity} />
                    </td>
                    <td>
                      <div>{vis ? e.title : `${EXCEPTION_TYPE_LABELS[e.type]} ${maskText(lvl)}`}</div>
                      <div className="muted small">
                        {EXCEPTION_TYPE_LABELS[e.type]}
                        {vis ? ` · ${e.detail}` : ''}
                      </div>
                      {e.resolution && vis && (
                        <div className="small resolution">
                          {e.status === 'accepted' ? 'Accepted' : 'Resolved'} by {e.resolution.by}, {fmtDateTime(e.resolution.at)}: {e.resolution.rationale}
                          {e.resolution.source ? ` (source: ${e.resolution.source})` : ''}
                        </div>
                      )}
                    </td>
                    <td className="small">
                      {vis &&
                        e.citations.slice(0, 3).map((c, i) => (
                          <div key={i}>
                            <Cite c={c} />
                          </div>
                        ))}
                    </td>
                    <td>
                      <StatusChip status={e.status} />
                    </td>
                    <td className="actions">
                      {vis && e.fieldId && result.fields[e.fieldId] && (
                        <button type="button" className="btn-small" onClick={() => setField(e.fieldId!)}>
                          {e.status === 'open' && (can('conflict-resolved') || can('field-corrected') || can('analyst-input')) ? 'Resolve' : 'Field'}
                        </button>
                      )}
                      {vis && e.metricId && (
                        <button type="button" className="btn-small" onClick={() => go('calculations', e.metricId!)}>
                          Calculation
                        </button>
                      )}
                      {vis && e.ruleId && (
                        <button type="button" className="btn-small" onClick={() => go('policy', e.ruleId!)}>
                          Check
                        </button>
                      )}
                      {e.status === 'open' && can('exception-accepted') && vis &&
                        (canAccept(user.role, e.severity) ? (
                          <button type="button" className="btn-small" onClick={() => setAct({ e, mode: 'accept' })}>
                            Accept
                          </button>
                        ) : (
                          <span className="muted small" title="Maker-checker: a critical exception is accepted by a reviewer, not by the analyst who prepares the case">
                            A reviewer accepts
                          </span>
                        ))}
                      {e.status !== 'open' && can('exception-reopened') && vis && (
                        <button type="button" className="btn-small" onClick={() => setAct({ e, mode: 'reopen' })}>
                          Reopen
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <ExportPanel kinds={['exception-report']} title="Exception report" />
      {field && <FieldPanel id={field} onClose={() => setField(null)} />}
      {act && <ActModal e={act.e} mode={act.mode} onClose={() => setAct(null)} />}
    </div>
  );
}
