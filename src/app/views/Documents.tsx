import { useState } from 'react';
import { useWs } from '../workspace';
import { Chip, Modal, Row, StatusChip, useKeys } from '../ui';
import { DOC_TYPE_LABELS } from '../../engine/catalog/sources';
import { fmtDate, fmtDateTime } from '../../engine/util/dates';
import { canSee, maskText } from '../../engine/security/access';
import type { ReviewEventType, SourceDocument } from '../../engine/types';

/** A file name or title that may wrap after an underscore, dot or hyphen rather than inside a word. */
function Breakable({ text }: { text: string }) {
  const parts = text.split(/(?<=[_.\-/])/);
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {p}
          {i < parts.length - 1 ? <wbr /> : null}
        </span>
      ))}
    </>
  );
}

const SET_ASIDE_TEXT: Record<string, string> = {
  'post-dated': 'after the appraisal date',
  'not-approved': 'snapshot not approved',
  excluded: 'document excluded',
  'ocr-outlier': 'OCR outlier',
  'chapter-not-found': 'read without its chapter',
  'other-board': 'for the other board',
};

function ActionModal({ doc, type, onClose }: { doc: SourceDocument; type: ReviewEventType; onClose: () => void }) {
  const { record } = useWs();
  const [reason, setReason] = useState('');
  const title =
    type === 'snapshot-approved' ? 'Approve snapshot for use' : type === 'snapshot-rejected' ? 'Reject snapshot' : 'Exclude document from reconciliation';
  return (
    <Modal
      title={title}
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
              await record(type, { target: { kind: 'document', id: doc.docId }, reason, payload: { retrievedAt: doc.retrievedAt ?? null, dataAsOf: doc.dataAsOf ?? null, sha256: doc.checksumSha256 } });
              onClose();
            }}
          >
            Record
          </button>
        </>
      }
    >
      <p>
        <strong>{doc.title}</strong>
        <br />
        <span className="muted">
          {doc.fileName} · SHA-256 {doc.checksumSha256.slice(0, 16)}
        </span>
      </p>
      {type === 'document-removed' && <p className="hint">The document stays in the register and the audit trail; its values are set aside from reconciliation.</p>}
      <Row label={type === 'snapshot-approved' ? 'Approval note' : 'Reason'} hint="Recorded in the audit trail.">
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </Row>
    </Modal>
  );
}

export function Documents() {
  const { result, data, openSource, can, user } = useWs();
  const keys = useKeys();
  const [act, setAct] = useState<{ doc: SourceDocument; type: ReviewEventType } | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  const counts = new Map<string, number>();
  for (const c of data.candidates) counts.set(c.citation.docId, (counts.get(c.citation.docId) ?? 0) + 1);
  const excluded = new Set(result.state.excludedDocIds);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Documents</h2>
          <p className="muted">
            Source register in hierarchy order. Every extracted value cites one of these by key. Public-data snapshots are used only after a reviewer approves them, and only data available by the appraisal date is used.
          </p>
        </div>
      </div>
      <div className="table-scroll">
        <table className="grid fit">
          <colgroup>
            <col style={{ width: '6%' }} />
            <col style={{ width: '20%' }} />
            <col style={{ width: '13%' }} />
            <col style={{ width: '11%' }} />
            <col style={{ width: '12%' }} />
            <col style={{ width: '6%' }} />
            <col style={{ width: '6%' }} />
            <col style={{ width: '9%' }} />
            <col style={{ width: '9%' }} />
            <col style={{ width: '8%' }} />
          </colgroup>
          <thead>
            <tr>
              <th>Key</th>
              <th>Document</th>
              <th>Type and version or data as of</th>
              <th>Owner</th>
              <th>Class and rank</th>
              <th>Pages</th>
              <th>Values</th>
              <th>Used / set aside</th>
              <th>Status</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {result.data.docs.map((d0) => {
              const d = result.docs.find((x) => x.docId === d0.docId) ?? d0;
              const vis = canSee(user.role, d.confidentiality);
              const use = result.resolved.docUse[d.docId];
              const aside = use ? Object.entries(use.setAside).filter(([, n]) => n) : [];
              return (
                <tr key={d.docId}>
                  <td className="mono nowrap">{keys.get(d.docId)}</td>
                  <td>
                    <div className="break-words">{vis ? <Breakable text={d.title} /> : `Withheld ${maskText(d.confidentiality)}`}</div>
                    <div className="muted small mono break-words">{vis ? <Breakable text={d.fileName} /> : ''}</div>
                    <div className="muted small">Ingested {fmtDateTime(d.ingestedAt)}</div>
                    <div className="muted small">
                      SHA-256 <span className="mono">{d.checksumSha256.slice(0, 12)}</span>
                    </div>
                  </td>
                  <td>
                    <div>{DOC_TYPE_LABELS[d.docType]}</div>
                    {d.docType === 'PUBLIC_SNAPSHOT' ? (
                      <>
                        <div className="muted small">data as of {fmtDateTime(d.dataAsOf)}</div>
                        <div className="muted small">retrieved {fmtDateTime(d.retrievedAt)}</div>
                      </>
                    ) : (
                      <div className="muted small">
                        {d.versionLabel}
                        {d.versionDate ? `, ${fmtDate(d.versionDate)}` : ''}
                      </div>
                    )}
                  </td>
                  <td className="small">{vis ? d.sourceOwner : ''}</td>
                  <td>
                    <Chip tone={d.confidentiality === 'PUBLIC' ? 'neutral' : d.confidentiality === 'INTERNAL' ? 'info' : 'warn'}>{d.confidentiality}</Chip>
                    <div className="muted small">rank {d.hierarchyRank}</div>
                  </td>
                  <td>
                    {d.pageCount || '-'}
                    {d.ocrPages.length ? (
                      <div className="muted small">
                        OCR {d.ocrPages.length}
                        {d.cloudOcrPages?.length ? ` (cloud ${d.cloudOcrPages.length})` : ''}
                      </div>
                    ) : null}
                  </td>
                  <td>{counts.get(d.docId) ?? 0}</td>
                  <td className="small">
                    {use ? use.used : 0}
                    {aside.map(([k, n]) => (
                      <div key={k} className="muted">
                        {n} {SET_ASIDE_TEXT[k] ?? k}
                      </div>
                    ))}
                  </td>
                  <td>
                    {excluded.has(d.docId) ? (
                      <StatusChip status="rejected" title="Excluded by a reviewer" />
                    ) : d.docType === 'PUBLIC_SNAPSHOT' ? (
                      <StatusChip status={d.approvalStatus ?? 'pending'} title={d.approvedBy ? `by ${d.approvedBy}, ${fmtDateTime(d.approvedAt)}` : undefined} />
                    ) : (
                      <Chip tone="ok">In use</Chip>
                    )}
                  </td>
                  <td>
                    <div className="stack-actions">
                    {vis && (
                      <button type="button" className="btn-small" onClick={() => openSource(d.docId, d.pageCount ? 1 : null)}>
                        View
                      </button>
                    )}
                    {(data.docNotes[d.docId]?.length ?? 0) > 0 && (
                      <button type="button" className="btn-small" onClick={() => setNotes(d.docId)}>
                        Notes
                      </button>
                    )}
                    {d.docType === 'PUBLIC_SNAPSHOT' && can('snapshot-approved') && d.approvalStatus !== 'approved' && (
                      <button type="button" className="btn-small" onClick={() => setAct({ doc: d, type: 'snapshot-approved' })}>
                        Approve
                      </button>
                    )}
                    {d.docType === 'PUBLIC_SNAPSHOT' && can('snapshot-rejected') && d.approvalStatus !== 'rejected' && (
                      <button type="button" className="btn-small" onClick={() => setAct({ doc: d, type: 'snapshot-rejected' })}>
                        Reject
                      </button>
                    )}
                    {can('document-removed') && !excluded.has(d.docId) && (
                      <button type="button" className="btn-small" onClick={() => setAct({ doc: d, type: 'document-removed' })}>
                        Exclude
                      </button>
                    )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {act && <ActionModal doc={act.doc} type={act.type} onClose={() => setAct(null)} />}
      {notes && (
        <Modal title="Parsing and extraction notes" onClose={() => setNotes(null)}>
          <ul className="notes">
            {(data.docNotes[notes] ?? []).map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}
