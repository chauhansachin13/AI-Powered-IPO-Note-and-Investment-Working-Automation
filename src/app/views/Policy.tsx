import { Fragment, useState } from 'react';
import { useWs } from '../workspace';
import { Chip, Cite, Modal, ReadOnlyNote, Row, StatusChip, inputText, showValue, useAccess } from '../ui';
import { formatValue } from '../../engine/util/format';
import { daysBetween, fmtDate } from '../../engine/util/dates';
import { maskText } from '../../engine/security/access';
import { RULES, type RuleConfig } from '../../engine/policy/engine';
import { normRating } from '../../engine/extract/policy';
import type { Candidate, ComplianceRecord, FieldRecord, FieldValue } from '../../engine/types';

/** A threshold as typed: a rating or an outlook as words, an amount in crore, a percentage, a count of years or days. */
function parseThreshold(raw: string, f: FieldRecord): FieldValue | undefined {
  const t = raw.trim();
  if (!t) return undefined;
  if (f.id === 'pol.minRating') return /^(?:AAA|AA|A|BBB|BB|B|C|D)\s?[+-]?$/i.test(t) ? normRating(t) : undefined;
  if (f.id === 'pol.minOutlook') return /^(positive|stable)$/i.test(t) ? t[0].toUpperCase() + t.slice(1).toLowerCase() : undefined;
  if (f.unit === 'TEXT' || f.unit === 'DATE') return t;
  const n = Number(t.replace(/,/g, ''));
  if (!Number.isFinite(n) || n <= 0) return undefined;
  if (f.unit === 'INR') return Math.round(n * 1e7 * 100) / 100;
  if (f.unit === 'COUNT') return Number.isInteger(n) ? n : undefined;
  return n;
}

const THRESHOLD_UNIT: Record<string, string> = { INR: '₹ crore', PCT: '%', COUNT: 'number', TEXT: 'as printed' };

/**
 * Confirm a threshold read from the policy against its page, or enter one (or correct it) with the
 * clause and page it is in. Either is recorded with the person's name and reason, and the checks
 * run again on it.
 */
function ThresholdModal({ f, mode, reading, onClose }: { f: FieldRecord; mode: 'confirm' | 'enter'; reading?: Candidate | null; onClose: () => void }) {
  const { record, result, can } = useWs();
  const policyDoc = result.docs.find((d) => d.docType === 'INVESTMENT_POLICY');
  const read = reading ?? f.primary;
  const [raw, setRaw] = useState(f.value !== null && typeof f.value !== 'object' ? (f.unit === 'INR' && typeof f.value === 'number' ? String(f.value / 1e7) : String(f.value)) : '');
  const [clause, setClause] = useState(read?.citation.locator?.replace(/^Clause\s+/, '') ?? '');
  const [page, setPage] = useState(read?.citation.page ? String(read.citation.page) : '');
  const [reason, setReason] = useState('');
  // the bank-holding limit: "less than 1%" fails a holding of exactly 1%, "not more than 1%" passes it
  const holding = f.id === 'pol.maxBankHolding';
  const [wording, setWording] = useState<'' | 'less than' | 'not above'>('');
  const value = parseThreshold(raw, f);
  const pageNo = page.trim() ? Number(page) : null;
  const pageOk = pageNo === null || (Number.isInteger(pageNo) && pageNo > 0 && (!policyDoc || pageNo <= policyDoc.pageCount));
  const ok = reason.trim().length >= 5 && (mode === 'confirm' || (value !== undefined && clause.trim().length > 0 && clause.trim().length <= 40 && pageNo !== null && pageOk && (!holding || !!wording)));
  const missing = f.status === 'missing' || f.status === 'not-applicable';
  const type = mode === 'confirm' ? 'conflict-resolved' : missing && can('analyst-input') ? 'analyst-input' : 'field-corrected';
  return (
    <Modal
      title={`${mode === 'confirm' ? 'Confirm' : missing ? 'Enter' : 'Correct'} threshold: ${f.label}`}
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
              if (mode === 'confirm' && read) {
                await record('conflict-resolved', { target: { kind: 'field', id: f.id }, before: (typeof f.value === 'object' ? null : f.value) as FieldValue, after: (typeof read.value === 'object' ? null : read.value) as FieldValue, reason: reason.trim(), source: `${read.citation.fileName}, page ${read.citation.page}${read.citation.locator ? `, ${read.citation.locator}` : ''}`, payload: { candidateId: read.id, unit: f.unit, confirm: true } });
              } else {
                const c = clause.trim();
                await record(type, {
                  target: { kind: 'field', id: f.id },
                  before: (typeof f.value === 'object' ? null : f.value) as FieldValue,
                  after: value!,
                  reason: reason.trim(),
                  source: `Investment Policy, ${/^[A-Za-z]/.test(c) ? c : `clause ${c}`}, page ${pageNo}`,
                  payload: { unit: f.unit, clauseRef: { clause: c, page: pageNo, docId: policyDoc?.docId ?? null, ...(holding && wording ? { wording } : {}) } },
                });
              }
              onClose();
            }}
          >
            {mode === 'confirm' ? 'Confirm threshold' : 'Record threshold'}
          </button>
        </>
      }
    >
      {mode === 'confirm' && read ? (
        <>
          <p>
            <strong>{showValue(read.value, f.unit)}</strong> read from {read.citation.locator ?? 'the policy'}, page {read.citation.page}
            {f.status === 'low-confidence' ? ' with low confidence' : ''}.
          </p>
          <p className="excerpt">{read.citation.excerpt}</p>
        </>
      ) : (
        <>
          <p className="hint">The threshold as the policy states it, with the clause it is in and the page. It is used from now on and labelled as entered by you; the reading of the policy stays on record.</p>
          <Row label={`Threshold (${f.id === 'pol.minRating' ? 'rating, e.g. BBB-' : f.id === 'pol.minOutlook' ? 'Stable or Positive' : THRESHOLD_UNIT[f.unit] ?? f.unit})`}>
            <input value={raw} onChange={(e) => setRaw(e.target.value)} />
          </Row>
          {value !== undefined && <p className="muted small">Will be recorded as {showValue(value, f.unit)}</p>}
          <Row label="Clause" hint='As printed: "4.1", "4(a)", "Para 5", "Clause 7".'>
            <input value={clause} onChange={(e) => setClause(e.target.value)} />
          </Row>
          <Row label="Page of the policy">
            <input value={page} onChange={(e) => setPage(e.target.value)} inputMode="numeric" />
          </Row>
          {!pageOk && <p className="small bad">The policy has {policyDoc?.pageCount ?? 'no'} pages.</p>}
          {holding && (
            <Row label="The clause says" hint="Required: it decides whether a holding of exactly the limit passes.">
              <select value={wording} onChange={(e) => setWording(e.target.value as typeof wording)}>
                <option value="">Choose</option>
                <option value="less than">less than, below (a holding at the limit fails)</option>
                <option value="not above">not more than, shall not exceed (a holding at the limit passes)</option>
              </select>
            </Row>
          )}
        </>
      )}
      <Row label="Reason" hint="Required. Recorded with your name and the time.">
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={mode === 'confirm' ? 'e.g. Checked against the clause on the policy page' : 'e.g. The scan is faint; read from the clause on the page given'} />
      </Row>
    </Modal>
  );
}

/** Record that the figures of the exposure summary are current on a date, or withdraw that record. */
function ExposureModal({ asOf, onClose }: { asOf: string; onClose: () => void }) {
  const { record, result } = useWs();
  const current = result.state.exposureConfirmation;
  const [date, setDate] = useState(result.params.appraisalDate);
  const [reason, setReason] = useState('');
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= asOf && date <= result.params.appraisalDate && reason.trim().length >= 5;
  return (
    <Modal
      title="Exposure figures current on a date"
      onClose={onClose}
      footer={
        <>
          {current && (
            <button
              type="button"
              className="btn"
              disabled={reason.trim().length < 5}
              onClick={async () => {
                await record('exposure-confirmed', { target: { kind: 'case', id: result.data.caseId }, reason: reason.trim(), payload: { withdraw: true } });
                onClose();
              }}
            >
              Withdraw the record
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!ok}
            onClick={async () => {
              await record('exposure-confirmed', { target: { kind: 'case', id: result.data.caseId }, reason: reason.trim(), payload: { asOf, currentOn: date } });
              onClose();
            }}
          >
            Record
          </button>
        </>
      }
    >
      <p className="hint">
        The exposure summary is as on {fmtDate(asOf)}. Record here, with the reason, that its figures are still current on a later date (for example, the team that keeps the exposure book confirmed no change since). The age of the exposure data is then counted from that date, and the checks run again.
      </p>
      {current && (
        <p className="small">
          Recorded now: current on {fmtDate(current.currentOn)}, by {current.by} ("{current.reason}").
        </p>
      )}
      <Row label="Figures current on">
        <input type="date" value={date} min={asOf} max={result.params.appraisalDate} onChange={(e) => setDate(e.target.value)} />
      </Row>
      <Row label="Reason" hint="Required. Recorded with your name and the time.">
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Treasury confirmed by email that no IPO investment was made since the summary date" />
      </Row>
    </Modal>
  );
}

/** Record that the policy has no clause on one of VeriIPO's own checks, with the pages checked; or withdraw that record. */
function NotInPolicyModal({ f, onClose }: { f: FieldRecord; onClose: () => void }) {
  const { record, result } = useWs();
  const policyDoc = result.docs.find((d) => d.docType === 'INVESTMENT_POLICY');
  const [pages, setPages] = useState('');
  const [reason, setReason] = useState('');
  const withdraw = !!f.notDisclosed;
  const ok = reason.trim().length >= 5 && (withdraw || pages.trim().length > 0);
  return (
    <Modal
      title={withdraw ? `Withdraw "not in this policy": ${f.label}` : `Not in this policy: ${f.label}`}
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
              await record('field-not-disclosed', { target: { kind: 'field', id: f.id }, reason: reason.trim(), payload: withdraw ? { withdraw: true } : { pages: pages.trim() } });
              onClose();
            }}
          >
            {withdraw ? 'Withdraw the record' : 'Record'}
          </button>
        </>
      }
    >
      <p className="hint">
        {withdraw
          ? 'The check then waits for the threshold again.'
          : "This check is VeriIPO's own, not one of the problem statement's. Record that the policy has no clause on it, with the pages you checked: the check is then shown as not in this policy and does not block the conclusion."}
      </p>
      {!withdraw && (
        <Row label="Pages of the policy checked" hint={`Required. The policy has ${policyDoc?.pageCount ?? '?'} pages.`}>
          <input value={pages} onChange={(e) => setPages(e.target.value)} placeholder="e.g. 3 to 5" />
        </Row>
      )}
      <Row label="Reason" hint="Required. Recorded with your name and the time.">
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Read every clause on limits; none sets an age for the exposure data" />
      </Row>
    </Modal>
  );
}

/** Record what a person found on a condition VeriIPO cannot check itself (legal cases, defaults, conflicts of interest). */
function ResultModal({ f, rule, onClose }: { f: FieldRecord; rule: RuleConfig; onClose: () => void }) {
  const { record, can } = useWs();
  const list = f.id === 'chk.defaulter';
  const options = list ? ['Not listed', 'Listed'] : ['Met', 'Not met'];
  const [value, setValue] = useState('');
  const [source, setSource] = useState('');
  const [reason, setReason] = useState('');
  const type = f.status === 'missing' && can('analyst-input') ? 'analyst-input' : 'field-corrected';
  const ok = !!value && source.trim().length >= 3 && reason.trim().length >= 5;
  return (
    <Modal
      title={`Record the result: ${rule.title}`}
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
              await record(type, { target: { kind: 'field', id: f.id }, before: (typeof f.value === 'object' ? null : f.value) as FieldValue, after: value, reason: reason.trim(), source: source.trim(), payload: { unit: f.unit } });
              onClose();
            }}
          >
            Record result
          </button>
        </>
      }
    >
      <p className="hint">VeriIPO does not decide this check. It uses the result you record, with your name, the source and the time.</p>
      <Row label="Result">
        <select value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">Choose</option>
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      </Row>
      <Row label="Source" hint={list ? 'Required. The list checked and its date.' : 'Required. The document and page, or the team that confirmed it.'}>
        <input value={source} onChange={(e) => setSource(e.target.value)} />
      </Row>
      <Row label="Reason" hint="Required. Recorded with your name and the time.">
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </Row>
    </Modal>
  );
}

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

/** every threshold field a check can use: its parameters, the same limit as a share of funds, a relaxed rule */
const thresholdsOf = (r?: RuleConfig) => (r ? [...r.params, ...(r.share ? [r.share] : []), ...(r.relaxed ? [r.relaxed] : [])] : []);

export function Policy({ initial }: { initial?: string }) {
  const { result, openSource, can } = useWs();
  const { idx, see } = useAccess();
  const [open, setOpen] = useState<string | null>(initial ?? null);
  const [note, setNote] = useState<ComplianceRecord | null>(null);
  const [showConfig, setShowConfig] = useState(false);
  const [threshold, setThreshold] = useState<{ f: FieldRecord; mode: 'confirm' | 'enter'; reading?: Candidate | null } | null>(null);
  const [absentFor, setAbsentFor] = useState<FieldRecord | null>(null);
  const [exposure, setExposure] = useState(false);
  const [recording, setRecording] = useState<{ f: FieldRecord; rule: RuleConfig } | null>(null);
  const rules = result.data.rules ?? RULES;
  const asOfRec = result.fields['exp.asOf'];
  const asOf = asOfRec && typeof asOfRec.value === 'string' ? asOfRec.value : null;
  const xc = result.state.exposureConfirmation;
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

      {asOf && (
        <div className="panel small">
          <strong>Exposure summary as on {fmtDate(asOf)}</strong>: {daysBetween(`${asOf}T00:00:00+05:30`, `${result.params.appraisalDate}T00:00:00+05:30`)} days old at the appraisal date.{' '}
          {xc ? (
            <>
              {xc.by} recorded that its figures are current on {fmtDate(xc.currentOn)} ("{xc.reason}").{xc.asOf !== asOf ? ' That record was made for another summary and does not apply.' : ''}{' '}
            </>
          ) : null}
          {can('exposure-confirmed') && (
            <button type="button" className="btn-small" onClick={() => setExposure(true)}>
              {xc ? 'Change the record' : 'Record figures current on a date'}
            </button>
          )}
        </div>
      )}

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
                        {rules.find((x) => x.id === r.ruleId)?.own ? ", VeriIPO's own check" : rules.find((x) => x.id === r.ruleId)?.whenStated ? ', where the policy states it' : r.mandatory ? ', mandatory' : ', additional'}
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
                            {r.clauseText ? (
                              <blockquote className="excerpt">{r.clauseText}</blockquote>
                            ) : r.status === 'not-applicable' ? (
                              <p className="muted">{r.finding ?? 'Not in this policy.'} If the policy does have a clause on it, enter its threshold below with the clause and page.</p>
                            ) : (
                              <p className="muted">The clause text was not read from the policy; the threshold needs manual confirmation.</p>
                            )}
                            <h4>Thresholds</h4>
                            <table className="grid small">
                              <tbody>
                                {thresholdsOf(rules.find((x) => x.id === r.ruleId)).map((pid) => {
                                  const f = result.fields[pid];
                                  if (!f || (!rules.some((x) => x.params.includes(pid)) && f.status === 'missing')) return null;
                                  const mine = f.status === 'reviewer-resolved' || f.status === 'reviewer-corrected' || f.status === 'analyst-input';
                                  const own = rules.some((x) => x.id === r.ruleId && (x.own || x.whenStated));
                                  // two values stated in the policy: each with its clause, for a person to pick
                                  const readings = f.status === 'conflict' && f.conflict ? f.conflict.values.map((v) => f.candidates.find((c) => v.candidateIds.includes(c.id))).filter((c): c is Candidate => !!c) : [];
                                  return (
                                    <Fragment key={pid}>
                                    <tr>
                                      <td>{f.label}</td>
                                      <td className="val">{f.value !== null && typeof f.value !== 'object' ? showValue(f.value, f.unit) : <span className="muted">not read</span>}</td>
                                      <td>
                                        <StatusChip status={f.status} />
                                        {f.override && <div className="muted small">{f.override.by}{f.override.clauseRef ? `, ${/^[A-Za-z]/.test(f.override.clauseRef.clause) ? f.override.clauseRef.clause : `clause ${f.override.clauseRef.clause}`}${f.override.clauseRef.page ? `, page ${f.override.clauseRef.page}` : ''}` : ''}</div>}
                                      </td>
                                      <td>
                                        {f.primary && !mine && !readings.length && can('conflict-resolved') && (
                                          <button type="button" className="btn-small" onClick={() => setThreshold({ f, mode: 'confirm' })}>
                                            Confirm
                                          </button>
                                        )}{' '}
                                        {(can('field-corrected') || can('analyst-input')) && (
                                          <button type="button" className="btn-small" onClick={() => setThreshold({ f, mode: 'enter' })}>
                                            {f.value === null || f.status === 'not-applicable' ? 'Enter with its clause' : 'Correct'}
                                          </button>
                                        )}{' '}
                                        {own && can('field-not-disclosed') && (f.notDisclosed || (f.status === 'missing' && !f.value)) && (
                                          <button type="button" className="btn-small" onClick={() => setAbsentFor(f)}>
                                            {f.notDisclosed ? 'Withdraw "not in this policy"' : 'Not in this policy'}
                                          </button>
                                        )}
                                      </td>
                                    </tr>
                                    {readings.map((c) => (
                                      <tr key={c.id} className="small">
                                        <td className="muted">stated in {c.citation.locator ?? 'the policy'}, page {c.citation.page}</td>
                                        <td className="val">{showValue(c.value, f.unit)}</td>
                                        <td />
                                        <td>
                                          {can('conflict-resolved') && (
                                            <button type="button" className="btn-small" onClick={() => setThreshold({ f, mode: 'confirm', reading: c })}>
                                              Use this one
                                            </button>
                                          )}
                                        </td>
                                      </tr>
                                    ))}
                                    </Fragment>
                                  );
                                })}
                              </tbody>
                            </table>
                            {policyDoc && r.clausePage && (
                              <button type="button" className="btn-small" onClick={() => openSource(policyDoc.docId, r.clausePage, { excerpt: r.clauseText ?? undefined })}>
                                Open policy page {r.clausePage}
                              </button>
                            )}
                            {(() => {
                              const rule = rules.find((x) => x.id === r.ruleId);
                              const f = rule?.record ? result.fields[rule.record] : null;
                              return rule && f && r.status !== 'not-applicable' && (can('analyst-input') || can('field-corrected')) ? (
                                <p>
                                  <button type="button" className="btn-small" onClick={() => setRecording({ f, rule })}>
                                    {f.value ? 'Change the result' : 'Record the result'}
                                  </button>
                                </p>
                              ) : null;
                            })()}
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
      {threshold && <ThresholdModal key={`${threshold.f.id}-${threshold.reading?.id ?? ''}`} f={threshold.f} mode={threshold.mode} reading={threshold.reading} onClose={() => setThreshold(null)} />}
      {recording && <ResultModal f={recording.f} rule={recording.rule} onClose={() => setRecording(null)} />}
      {absentFor && <NotInPolicyModal f={absentFor} onClose={() => setAbsentFor(null)} />}
      {exposure && asOf && <ExposureModal asOf={asOf} onClose={() => setExposure(false)} />}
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
                <th>Origin</th>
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
                  <td>{r.own ? "VeriIPO's own: not in force where the policy has no clause on it" : r.whenStated ? 'Made only where the policy states it' : 'Problem statement'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      )}
    </div>
  );
}
