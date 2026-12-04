import { Fragment, useMemo, useState } from 'react';
import { useWs } from '../workspace';
import { Cite, Empty, StatusChip, inputText, useAccess } from '../ui';
import { periodLabel } from '../../engine/catalog/periods';
import { formatExact, formatValue } from '../../engine/util/format';
import { maskText } from '../../engine/security/access';
import type { MetricRecord } from '../../engine/types';

const CATS: [string, string][] = [
  ['all', 'All categories'],
  ['profitability', 'Profitability'],
  ['growth', 'Growth'],
  ['returns', 'Returns'],
  ['leverage', 'Leverage'],
  ['liquidity', 'Liquidity'],
  ['efficiency', 'Efficiency'],
  ['valuation', 'Valuation'],
  ['issue', 'Issue'],
  ['anchor', 'Anchor'],
  ['exposure', 'Exposure and limits'],
  ['market', 'Market'],
];

export function Calculations({ initial }: { initial?: string }) {
  const { result } = useWs();
  const { idx, see } = useAccess();
  const [cat, setCat] = useState('all');
  const [status, setStatus] = useState('all');
  const [open, setOpen] = useState<string | null>(initial ?? null);
  const rows = useMemo(
    () =>
      Object.values(result.metrics).filter(
        (m) => (cat === 'all' || m.category === cat) && (status === 'all' || (status === 'ok' ? m.status === 'ok' : status === 'reported' ? !!m.reported : m.status !== 'ok')),
      ),
    [result, cat, status],
  );
  const val = (m: MetricRecord) => {
    const lvl = idx.metric(m.id);
    if (!see(lvl)) return <span className="masked">{maskText(lvl)}</span>;
    return m.status === 'ok' ? formatValue(m.value, m.unit, m.unit === 'INR' ? { decimals: 2 } : {}) : <span className="muted">{m.messages[0] ?? m.status}</span>;
  };
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Calculations</h2>
          <p className="muted">
            Fixed formulas over cited inputs, kept unrounded. A calculation is held when an input is missing or in conflict, the base is zero or negative where that makes the ratio meaningless, or the periods are not comparable. Where the issuer reports the same figure, the recalculation is compared within the rounding of the disclosed inputs.
          </p>
        </div>
      </div>
      <div className="filters">
        <select value={cat} onChange={(e) => setCat(e.target.value)}>
          {CATS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All statuses</option>
          <option value="ok">Computed</option>
          <option value="held">Not computed</option>
          <option value="reported">Compared with an issuer figure</option>
        </select>
        <span className="muted small">{rows.length} shown</span>
      </div>
      {rows.length === 0 ? (
        <Empty>No calculations match.</Empty>
      ) : (
        <div className="table-scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>Calculation</th>
                <th>Period</th>
                <th>Value</th>
                <th>Status</th>
                <th>Issuer figure</th>
                <th>Formula</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <Fragment key={m.id}>
                  <tr className={`clickable ${open === m.id ? 'selected' : ''}`} onClick={() => setOpen(open === m.id ? null : m.id)}>
                    <td>{m.label}</td>
                    <td>{m.period ? periodLabel(m.period) : ''}</td>
                    <td className="val">{val(m)}</td>
                    <td>
                      <StatusChip status={m.status} />
                    </td>
                    <td>
                      {m.reported && see(idx.metric(m.id)) ? (
                        <span>
                          {formatValue(m.reported.value, m.unit)}{' '}
                          {m.messages.some((x) => /for reference/.test(x)) ? (
                            <span className="muted small">definition differs</span>
                          ) : m.reported.withinTolerance ? (
                            <span className="ok small">matches</span>
                          ) : (
                            <span className="bad small">differs</span>
                          )}
                        </span>
                      ) : (
                        ''
                      )}
                    </td>
                    <td className="small">{m.formula}</td>
                  </tr>
                  {open === m.id && (
                    <tr className="detail-row">
                      <td colSpan={6}>
                        <div className="detail">
                          <div>
                            <h4>Inputs</h4>
                            <table className="grid small">
                              <tbody>
                                {m.inputs.map((i, k) => {
                                  const lvl = i.kind === 'field' ? idx.field(i.ref) : i.kind === 'metric' ? idx.metric(i.ref.replace(/^metric:/, '')) : 'INTERNAL';
                                  return (
                                    <tr key={k}>
                                      <td>{i.label}</td>
                                      <td className="val">{!see(lvl) ? maskText(lvl) : (() => {
                                        const t = inputText(i, result.fields);
                                        return t.muted ? <span className="muted">{t.text}</span> : t.text;
                                      })()}</td>
                                      <td>{i.kind === 'parameter' ? <span className="muted small">case parameter</span> : i.kind === 'metric' ? <span className="muted small">calculation</span> : i.citation ? <Cite c={i.citation} /> : null}</td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                          <div>
                            <h4>Result</h4>
                            <dl className="kv small">
                              <dt>Unrounded</dt>
                              <dd className="mono">{m.status === 'ok' && see(idx.metric(m.id)) ? formatExact(m.value, m.unit) : '-'}</dd>
                              <dt>Unit</dt>
                              <dd>{m.unit}</dd>
                              {m.xl && (
                                <>
                                  <dt>Spreadsheet formula</dt>
                                  <dd className="mono">{m.xl}</dd>
                                </>
                              )}
                              {m.reported && (
                                <>
                                  <dt>Issuer figure</dt>
                                  <dd>
                                    {formatExact(m.reported.value, m.unit)} <Cite c={m.reported.citation} />
                                  </dd>
                                  <dt>Difference</dt>
                                  <dd className="mono">{formatExact(m.reported.difference, m.unit)}</dd>
                                </>
                              )}
                            </dl>
                            {m.messages.length > 0 && (
                              <ul className="notes small">
                                {m.messages.map((x, k) => (
                                  <li key={k}>{x}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
