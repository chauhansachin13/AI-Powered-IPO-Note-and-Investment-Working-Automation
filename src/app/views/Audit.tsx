import { useEffect, useMemo, useState } from 'react';
import { useWs } from '../workspace';
import { Chip, Empty, Modal, useAccess } from '../ui';
import { verifyStoredChain, type StoredChainCheck } from '../../engine/output/audit';
import { fmtDateTime } from '../../engine/util/dates';
import { ROLE_LABELS, maskEvent } from '../../engine/security/access';
import { describeParameters } from '../../engine/params';
import type { ReviewEvent } from '../../engine/types';
import { ExportPanel } from './Overview';
import { runCase } from '../../engine/pipeline';
import { compareVersions, maskComparison, type ComparedEvent, type VersionComparison } from '../../engine/review/compare';

const TYPE_LABEL: Record<ReviewEvent['type'], string> = {
  'case-created': 'Case created',
  'document-ingested': 'Document ingested',
  'document-removed': 'Document excluded',
  'snapshot-approved': 'Snapshot approved',
  'snapshot-rejected': 'Snapshot rejected',
  'pipeline-run': 'Pipeline run',
  'field-corrected': 'Value corrected',
  'conflict-resolved': 'Value selected',
  'exception-accepted': 'Exception accepted',
  'exception-reopened': 'Exception reopened',
  'analyst-input': 'Analyst input',
  'parameter-changed': 'Parameters changed',
  'comment-added': 'Comment',
  'section-approved': 'Section approved',
  'section-returned': 'Section returned',
  'note-submitted': 'Note submitted',
  'note-approved': 'Note approved',
  'note-returned': 'Note returned',
  'outputs-generated': 'Outputs generated',
  export: 'Export',
  'narrative-edited': 'Narrative edited',
  'ai-readings-recorded': 'AI readings recorded',
  'second-readings-recorded': 'Second AI readings recorded',
  'field-not-disclosed': 'Recorded as not disclosed',
  'exposure-confirmed': 'Exposure figures confirmed current',
  'ai-reading-rejected': 'AI suggestion rejected',
};

function short(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.length > 90 ? `${v.slice(0, 90)}...` : v;
  if (typeof v === 'number') return String(v);
  // a parameter change stores the parameters it touched; show them by name, not as stored
  const params = describeParameters(v);
  if (params) return params;
  const s = JSON.stringify(v);
  return s.length > 90 ? `${s.slice(0, 90)}...` : s;
}

export function Audit() {
  const { events, localEvents, earlier, latest, asOfVersion, setAsOfVersion, reset, user } = useWs();
  const [verified, setVerified] = useState<StoredChainCheck | null>(null);
  const [type, setType] = useState('all');
  const [confirmReset, setConfirmReset] = useState(false);
  const [show, setShow] = useState<ReviewEvent | null>(null);
  const sorted = useMemo(() => [...events].sort((a, b) => a.seq - b.seq), [events]);
  // events held in this browser for the case: applied ones, or ones set aside from an old copy
  const stored = localEvents.length + earlier.length;

  // Each event carries the link stored when it was recorded; the check works every hash out again
  // and compares it with the stored one, so an event changed or removed later shows here.
  useEffect(() => {
    let alive = true;
    setVerified(null);
    (async () => {
      const v = await verifyStoredChain(sorted);
      if (alive) setVerified(v);
    })();
    return () => {
      alive = false;
    };
  }, [sorted]);

  const head = sorted.length ? sorted[sorted.length - 1].seal?.hash : undefined;
  const chainStatus =
    verified === null ? (
      'checking...'
    ) : verified.ok ? (
      <Chip tone="ok">Verified</Chip>
    ) : verified.brokenAt !== null && verified.unsealed.includes(verified.brokenAt) ? (
      <Chip tone="warn">No stored hash from event {verified.brokenAt}</Chip>
    ) : (
      <Chip tone="bad">Broken at event {verified.brokenAt}</Chip>
    );
  // what each event records is shown at the level of the thing it acts on (masked above the role's clearance)
  const { idx } = useAccess();
  const rows = sorted.filter((e) => type === 'all' || e.type === type).map((e) => maskEvent(e, idx, user.role));
  const local = new Set(localEvents.map((e) => e.id));
  const types = [...new Set(sorted.map((e) => e.type))];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Audit trail</h2>
          <p className="muted">
            Every action is an append-only event; the case is rebuilt from the events, so any earlier version can be reopened read-only and outputs regenerated without touching the sources. Each event is chained to the previous one by SHA-256 so a changed or removed event breaks the chain.
          </p>
        </div>
      </div>
      <div className="cols">
        <section className="panel">
          <h3>Integrity</h3>
          <dl className="kv small">
            <dt>Events</dt>
            <dd>
              {sorted.length} ({sorted.length - localEvents.length} in the case file, {localEvents.length} recorded in this browser)
              {earlier.length > 0 && `; ${earlier.length} more recorded here on an old copy of the case, set aside and not applied`}
            </dd>
            <dt>Latest version</dt>
            <dd>{sorted.length ? Math.max(...sorted.map((e) => e.version)) : 0}</dd>
            <dt>Hash chain</dt>
            <dd>{chainStatus}</dd>
            <dt>Chain head</dt>
            <dd className="mono wrap">{head ?? '-'}</dd>
            <dt>Viewing</dt>
            <dd>{asOfVersion === null ? 'latest version' : `version ${asOfVersion} (read only)`}</dd>
          </dl>
          {asOfVersion !== null && (
            <button type="button" className="btn-small" onClick={() => setAsOfVersion(null)}>
              Back to the latest version
            </button>
          )}
        </section>
        <ExportPanel kinds={['audit-json', 'audit-events', 'ipo-working']} title="Audit exports" />
      </div>

      <CompareVersions />

      <div className="filters">
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="all">All events</option>
          {types.map((t) => (
            <option key={t} value={t}>
              {TYPE_LABEL[t]}
            </option>
          ))}
        </select>
        <span className="muted small">{rows.length} shown</span>
        <span className="spacer" />
        {stored > 0 && user.role !== 'viewer' && user.role !== 'auditor' && (
          <button type="button" className="btn-small" onClick={() => setConfirmReset(true)}>
            Reset demo
          </button>
        )}
      </div>
      {rows.length === 0 ? (
        <Empty>No events.</Empty>
      ) : (
        <div className="table-scroll">
          <table className="grid small">
            <thead>
              <tr>
                <th>#</th>
                <th>Ver.</th>
                <th>Time (IST)</th>
                <th>By</th>
                <th>Event</th>
                <th>Target</th>
                <th>Change</th>
                <th>Reason / source</th>
                <th>Hash</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className={asOfVersion !== null && e.version > asOfVersion ? 'after' : ''}>
                  <td>{e.seq}</td>
                  <td>{e.version}</td>
                  <td>{fmtDateTime(e.at)}</td>
                  <td>
                    {e.actor.name}
                    <div className="muted">{e.actor.role === 'system' ? 'system' : e.actor.role}</div>
                  </td>
                  <td>
                    {TYPE_LABEL[e.type]}
                    {local.has(e.id) && <div className="muted">this browser</div>}
                  </td>
                  <td className="mono">{e.target ? `${e.target.kind}: ${e.target.id}` : ''}</td>
                  <td>
                    {e.before !== undefined && e.before !== null && <div className="muted">from {short(e.before)}</div>}
                    {e.after !== undefined && e.after !== null && <div>to {short(e.after)}</div>}
                  </td>
                  <td>
                    {e.reason && <div>{short(e.reason)}</div>}
                    {e.source && <div className="muted">{short(e.source)}</div>}
                  </td>
                  <td className="mono">{e.seal?.hash.slice(0, 12) ?? 'not stored'}</td>
                  <td className="actions">
                    <button type="button" className="btn-small" onClick={() => setShow(e)}>
                      Details
                    </button>
                    <button type="button" className="btn-small" onClick={() => setAsOfVersion(e.version === latest.version ? null : e.version)} disabled={asOfVersion === e.version}>
                      View case
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {show && (
        <Modal title={`Event ${show.seq}: ${TYPE_LABEL[show.type]}`} wide onClose={() => setShow(null)}>
          <dl className="kv small">
            <dt>By</dt>
            <dd>
              {show.actor.name} ({show.actor.role === 'system' ? 'system' : ROLE_LABELS[show.actor.role]})
            </dd>
            <dt>Hash</dt>
            <dd className="mono wrap">{show.seal?.hash ?? 'not stored (recorded by an earlier version)'}</dd>
            <dt>Previous hash</dt>
            <dd className="mono wrap">{show.seal?.prevHash ?? '-'}</dd>
          </dl>
          <pre className="json">{JSON.stringify(show, null, 2)}</pre>
        </Modal>
      )}
      {confirmReset && (
        <Modal
          title="Reset the demo case"
          onClose={() => setConfirmReset(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setConfirmReset(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={async () => {
                  await reset();
                  setConfirmReset(false);
                }}
              >
                Clear {stored} {stored === 1 ? 'event' : 'events'}
              </button>
            </>
          }
        >
          <p>
            This clears the {stored === 1 ? 'one event' : `${stored} events`} recorded in this browser for this case{earlier.length ? ' (on an old copy of it, set aside)' : ''} and returns it to the published case file. It exists for demonstrations only; in a deployed system the event log is append-only and kept on the server.
          </p>
        </Modal>
      )}
    </div>
  );
}

const STATUS_TEXT: Record<string, string> = {
  'not-applicable': 'not applicable',
  'manual-review': 'manual review',
};
const statusText = (s: string) => STATUS_TEXT[s] ?? s.replace(/-/g, ' ');

/** Who did it and why, for one event the comparison names. */
function byLine(e: ComparedEvent): string {
  return `${e.by} (${e.role}), ${TYPE_LABEL[e.type].toLowerCase()} in version ${e.version}${e.reason ? `: ${e.reason}` : ''}`;
}

/**
 * Two versions of the case side by side (WP12): the values and calculations that differ, with who
 * changed them and why; the note sections whose approval differs; the policy outcome in each. Both
 * versions are rebuilt from the event log, as "View case" does.
 */
function CompareVersions() {
  const { result, events, user } = useWs();
  const versions = useMemo(() => [...new Set(events.map((e) => e.version))].sort((a, b) => a - b), [events]);
  const last = versions[versions.length - 1] ?? 0;
  const [from, setFrom] = useState<number>(versions.length > 1 ? versions[versions.length - 2] : last);
  const [to, setTo] = useState<number>(last);
  const [shown, setShown] = useState<VersionComparison | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = () => {
    setErr(null);
    try {
      const [a, b] = from <= to ? [from, to] : [to, from];
      const at = (v: number) => runCase(result.data, events.filter((e) => e.version <= v));
      setShown(compareVersions(at(a), at(b), events));
    } catch (e) {
      setShown(null);
      setErr(String((e as Error).message ?? e));
    }
  };
  // shown as the role may see it, with the masks of the audit export
  const c = shown ? maskComparison(shown, result, user.role) : null;
  const values = c?.values.filter((v) => v.kind === 'value') ?? [];
  const calcs = c?.values.filter((v) => v.kind === 'calculation') ?? [];
  const pick = (value: number, set: (v: number) => void, label: string) => (
    <label className="small">
      {label}{' '}
      <select value={value} onChange={(e) => set(Number(e.target.value))}>
        {versions.map((v) => (
          <option key={v} value={v}>
            version {v}
          </option>
        ))}
      </select>
    </label>
  );
  const valueTable = (rows: VersionComparison['values'], what: string) =>
    rows.length === 0 ? (
      <p className="muted small">No {what} changed.</p>
    ) : (
      <div className="table-scroll">
        <table className="grid small">
          <thead>
            <tr>
              <th>{what === 'values' ? 'Value' : 'Calculation'}</th>
              <th>Version {c!.from}</th>
              <th>Version {c!.to}</th>
              <th>Who and why</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.id}>
                <td>
                  {v.label}
                  <div className="muted mono">{v.id}</div>
                </td>
                <td>
                  {v.before}
                  <div className="muted">{statusText(v.statusBefore)}</div>
                </td>
                <td>
                  {v.after}
                  <div className="muted">{statusText(v.statusAfter)}</div>
                </td>
                <td>
                  {v.events.map((e) => (
                    <div key={e.eventId}>{byLine(e)}</div>
                  ))}
                  {v.byCaseEvents && <div className="muted">No action names this value: it changed through the case-wide actions listed below.</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  return (
    <section className="panel compare">
      <h3>Compare versions</h3>
      <div className="filters">
        {pick(from, setFrom, 'From')}
        {pick(to, setTo, 'to')}
        <button type="button" className="btn-small" onClick={run} disabled={!versions.length}>
          Compare
        </button>
        {c && (
          <span className="muted small">
            {values.length} {values.length === 1 ? 'value' : 'values'}, {calcs.length} {calcs.length === 1 ? 'calculation' : 'calculations'} and {c.sections.length} {c.sections.length === 1 ? 'section' : 'sections'} changed from version {c.from} to version {c.to}
          </span>
        )}
      </div>
      {err && <p className="error">{err}</p>}
      {c && (
        <>
          <h4>Values</h4>
          {valueTable(values, 'values')}
          <h4>Calculations</h4>
          {valueTable(calcs, 'calculations')}
          {c.caseEvents.length > 0 && (
            <>
              <h4>Case-wide actions between the two versions</h4>
              <ul className="small">
                {c.caseEvents.map((e) => (
                  <li key={e.eventId}>{byLine(e)}</li>
                ))}
              </ul>
            </>
          )}
          <h4>Note sections</h4>
          {c.sections.length === 0 ? (
            <p className="muted small">No section's approval changed.</p>
          ) : (
            <table className="grid small">
              <thead>
                <tr>
                  <th>Section</th>
                  <th>Version {c.from}</th>
                  <th>Version {c.to}</th>
                  <th>By and why</th>
                </tr>
              </thead>
              <tbody>
                {c.sections.map((s) => (
                  <tr key={s.id}>
                    <td>{s.title}</td>
                    <td>{statusText(s.before)}</td>
                    <td>{statusText(s.after)}</td>
                    <td>{s.by ? `${s.by}${s.reason ? `: ${s.reason}` : ''}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="small">
            The note: {statusText(c.note.before)} in version {c.from}, {statusText(c.note.after)} in version {c.to}.
          </p>
          <h4>Policy outcome</h4>
          <dl className="kv small">
            <dt>Version {c.from}</dt>
            <dd>{c.policy.before.outcome}</dd>
            <dt>Version {c.to}</dt>
            <dd>{c.policy.after.outcome}</dd>
          </dl>
          {c.policy.rules.length > 0 && (
            <table className="grid small">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Version {c.from}</th>
                  <th>Version {c.to}</th>
                </tr>
              </thead>
              <tbody>
                {c.policy.rules.map((r) => (
                  <tr key={r.ruleId}>
                    <td>{r.rule}</td>
                    <td>{statusText(r.before)}</td>
                    <td>{statusText(r.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <ExportPanel kinds={['audit-json']} title="Audit export with this comparison" comparison={shown!} />
        </>
      )}
    </section>
  );
}
