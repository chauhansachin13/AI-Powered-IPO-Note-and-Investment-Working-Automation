import { Fragment, useState } from 'react';
import { useWs } from '../workspace';
import { Chip, Cite, Modal, ReadOnlyNote, Row, StatusChip, inputText, useAccess } from '../ui';
import { formatValue } from '../../engine/util/format';
import { fmtDate } from '../../engine/util/dates';
import { maskText } from '../../engine/security/access';
import { RULES } from '../../engine/policy/engine';
import type { ComplianceRecord } from '../../engine/types';

const CATEGORY: Record<ComplianceRecord['category'], string> = {
  eligibility: 'Eligibility',
  concentration: 'Concentration',
  limit: 'Limits',
  'risk-control': 'Risk control',
};

function NoteModal({ r, onClose }: { r: ComplianceRecord; onClose: () => void }) {
  const { record } = useWs();
  const [text, setText] = useState(r.reviewerNote ?? '');
  return (
    <Modal
      title={`Reviewer note on ${r.ruleId}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={text.trim().length < 5}
            onClick={async () => {
              await record('comment-added', { target: { kind: 'rule', id: r.ruleId }, reason: text.trim() });
              onClose();
            }}
          >
            Record note
          </button>
        </>
      }
    >
      <p>
        <strong>{r.rule}</strong> ({r.clause})
      </p>
      <p className="hint">The note is shown with the check in the IC note and the IPO Working. It does not change the status: statuses come from the rule and its inputs.</p>
      <Row label="Note">
        <textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} />
      </Row>
    </Modal>
  );
}

function UtilBar({ u }: { u: NonNullable<ComplianceRecord['utilisation']> }) {
  const scale = Math.max(u.limit, u.total, 1e-9);
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / scale) * 100))}%`;
  const over = u.total > u.limit;
  return (
    <div className="util">
      <div className="util-bar" title={`Limit ${formatValue(u.limit, u.unit)}`}>
        <span className="util-used" style={{ width: pct(Math.min(u.used, scale)) }} />
        <span className={`util-prop ${over ? 'util-over' : ''}`} style={{ width: pct(Math.max(0, Math.min(u.proposed, scale - u.used))) }} />
        <span className="util-limit" style={{ left: pct(u.limit) }} />
      </div>
      <div className="util-legend small">
        <span>
          Existing {formatValue(u.used, u.unit)} + proposed {formatValue(u.proposed, u.unit)} = {formatValue(u.total, u.unit)}
        </span>
        <span className={over ? 'bad' : 'muted'}>
          {over ? `over the limit by ${formatValue(u.total - u.limit, u.unit)}` : `headroom ${formatValue(u.headroom, u.unit)}`} · limit {formatValue(u.limit, u.unit)} · {u.utilisationPct.toFixed(1)}% used
        </span>
      </div>
    </div>
  );
}

export function Policy({ initial }: { initial?: string }) {
  const { result, openSource, can } = useWs();
  const { idx, see } = useAccess();
  const [open, setOpen] = useState<string | null>(initial ?? null);
  const [note, setNote] = useState<ComplianceRecord | null>(null);
  const [showConfig, setShowConfig] = useState(false);
  const s = result.policy.summary;
  const policyDoc = result.docs.find((d) => d.docType === 'INVESTMENT_POLICY');
  const records = result.policy.records;
  const confidential = !see('CONFIDENTIAL');
  const withUtil = records.filter((r) => r.utilisation);

  if (confidential)
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <h2>Investment Policy compliance</h2>
          </div>
        </div>
        <div className="banner banner-warn">Policy checks use the bank's confidential policy and exposure data and are {maskText('CONFIDENTIAL')} for your role.</div>
      </div>
    );

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Investment Policy compliance</h2>
          <p className="muted">
            Each threshold is read from the ingested policy with its clause. A check with an uncertain threshold or input goes to manual review, and a mandatory check in manual review withholds the automated conclusion. The result is indicative for the Investment Committee, never a decision.
          </p>
        </div>
        <button type="button" className="btn" onClick={() => setShowConfig(true)}>
          Rule set
        </button>
      </div>

      <div className={`banner ${s.conclusionBlocked ? 'banner-warn' : records.some((r) => r.mandatory && r.status === 'fail') ? 'banner-bad' : 'banner-ok'}`}>
        <div>
          <strong>{s.indicativeOutcome}</strong>
        </div>
        {s.conclusionBlocked && (
          <ul className="small">
            {s.blockReasons.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
        )}
        <div className="small muted">
          Policy {s.policyVersion ?? 'version not confirmed'}
          {s.policyEffectiveDate ? `, effective ${fmtDate(s.policyEffectiveDate)}` : ''} · {s.policyVerified ? 'thresholds read from the policy text' : 'some thresholds not verified'} · {s.counts.pass} pass, {s.counts.fail} fail, {s.counts.conditional} conditional,{' '}
          {s.counts['manual-review']} manual review
        </div>
      </div>

      <div className="table-scroll">
        <table className="grid">
          <thead>
            <tr>
              <th>Check</th>
              <th>Clause</th>
              <th>Policy requires</th>
              <th>Case</th>
              <th>Status</th>
              <th>Finding</th>
            </tr>
          </thead>
          <tbody>
            {records.map((r) => {
              const lvl = idx.rule(r.ruleId);
              const vis = see(lvl);
              return (
                <Fragment key={r.ruleId}>
                  <tr className={`clickable ${open === r.ruleId ? 'selected' : ''}`} onClick={() => setOpen(open === r.ruleId ? null : r.ruleId)}>
                    <td>
                      <div>
                        <span className="mono muted">{r.ruleId}</span> {r.rule}
                      </div>
                      <div className="muted small">
                        {CATEGORY[r.category]}
                        {r.mandatory ? ', mandatory' : ', additional'}
                      </div>
                    </td>
                    <td>
                      {policyDoc && r.clausePage ? (
                        <button
                          type="button"
                          className="cite"
                          onClick={(e) => {
                            e.stopPropagation();
                            openSource(policyDoc.docId, r.clausePage, { excerpt: r.clauseText ?? undefined });
                          }}
                        >
                          {r.clause}
                        </button>
                      ) : (
                        r.clause
                      )}
                      {!r.policyTextVerified && <div className="small bad">not verified</div>}
                    </td>
                    <td className="small">{r.threshold}</td>
                    <td className="small">{vis ? r.actual : maskText(lvl)}</td>
                    <td>
                      <StatusChip status={r.status} />
                    </td>
                    <td className="small">{vis ? r.finding ?? r.reasons[0] ?? '' : ''}</td>
                  </tr>
                  {open === r.ruleId && (
                    <tr className="detail-row">
                      <td colSpan={6}>
                        <div className="detail">
                          <div>
                            <h4>Clause</h4>
                            {r.clauseText ? <blockquote className="excerpt">{r.clauseText}</blockquote> : <p className="muted">The clause text was not read from the policy; the threshold needs manual confirmation.</p>}
                            {policyDoc && r.clausePage && (
                              <button type="button" className="btn-small" onClick={() => openSource(policyDoc.docId, r.clausePage, { excerpt: r.clauseText ?? undefined })}>
                                Open policy page {r.clausePage}
                              </button>
                            )}
                            <h4>Reasons</h4>
                            <ul className="notes small">
                              {(vis ? r.reasons : [maskText(lvl)]).map((x, i) => (
                                <li key={i}>{x}</li>
                              ))}
                            </ul>
                            {r.reviewerNote && (
                              <div className="box box-violet small">
                                <strong>Reviewer note:</strong> {r.reviewerNote}
                              </div>
                            )}
                            {can('comment-added') ? (
                              <button type="button" className="btn-small" onClick={() => setNote(r)}>
                                {r.reviewerNote ? 'Change note' : 'Add reviewer note'}
                              </button>
                            ) : null}
                          </div>
                          <div>
                            <h4>Inputs</h4>
                            {vis ? (
                              <table className="grid small">
                                <tbody>
                                  {r.inputs.map((i, k) => (
                                    <tr key={k}>
                                      <td>{i.label}</td>
                                      <td className="val">{(() => {
                                        const t = inputText(i, result.fields);
                                        return t.muted ? <span className="muted">{t.text}</span> : t.text;
                                      })()}</td>
                                      <td>{i.kind === 'parameter' ? <span className="muted small">case parameter</span> : i.kind === 'metric' ? <span className="muted small">calculation</span> : i.citation ? <Cite c={i.citation} /> : null}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            ) : (
                              <p className="masked">{maskText(lvl)}</p>
                            )}
                            {r.utilisation && vis && <UtilBar u={r.utilisation} />}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {withUtil.length > 0 && (
        <div className="panel">
          <h3>Limit utilisation</h3>
          <p className="muted small">Existing exposure from the exposure summary plus the proposed application, against each limit. Dark: existing. Light: proposed. Red: beyond the limit.</p>
          {withUtil.map((r) => {
            const lvl = idx.rule(r.ruleId);
            return (
              <div key={r.ruleId} className="util-row">
                <div className="util-title">
                  <span className="mono muted">{r.ruleId}</span> {r.rule} <StatusChip status={r.status} />
                </div>
                {see(lvl) ? <UtilBar u={r.utilisation!} /> : <span className="masked">{maskText(lvl)}</span>}
              </div>
            );
          })}
        </div>
      )}
      {!can('comment-added') && <ReadOnlyNote action="add reviewer notes to policy checks" />}

      {note && <NoteModal r={note} onClose={() => setNote(null)} />}
      {showConfig && (
        <Modal title="Rule set" wide onClose={() => setShowConfig(false)}>
          <p className="hint">
            The rules are configuration, not code: each names the policy parameters it needs. Thresholds and clause numbers are not stored here; they are read from the ingested policy so a new policy version changes the checks without a release.
          </p>
          <table className="grid small">
            <thead>
              <tr>
                <th>ID</th>
                <th>Rule</th>
                <th>Type</th>
                <th>Policy parameters</th>
                <th>Uses</th>
                <th>Default clause</th>
              </tr>
            </thead>
            <tbody>
              {(result.data.rules ?? RULES).map((r) => (
                <tr key={r.id}>
                  <td className="mono">{r.id}</td>
                  <td>
                    {r.title}
                    {!r.enabled && <Chip tone="muted">disabled</Chip>}
                  </td>
                  <td>
                    {CATEGORY[r.category]}
                    {r.mandatory ? ', mandatory' : ''}
                  </td>
                  <td className="mono">{r.params.join(', ')}</td>
                  <td className="mono">{r.uses.join(', ')}</td>
                  <td>{r.defaultClause}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      )}
    </div>
  );
}
