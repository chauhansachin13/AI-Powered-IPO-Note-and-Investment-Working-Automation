import { useEffect, useState } from 'react';
import type { User } from '../../engine/types';
import { deleteCase, listCases } from '../store';
import { fmtDateTime } from '../../engine/util/dates';
import { can } from '../../engine/review/events';
import { Chip, Empty, Modal } from '../ui';

interface RefCase {
  id: string;
  slug: string;
  title: string;
  url: string;
  reference?: boolean;
  appraisalDate?: string;
  documents?: number;
}

export function Home({ user, open, create }: { user: User; open: (hash: string) => void; create: () => void }) {
  const [refs, setRefs] = useState<RefCase[] | null>(null);
  const [locals, setLocals] = useState<Awaited<ReturnType<typeof listCases>> | null>(null);
  const [del, setDel] = useState<{ caseId: string; title: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const refresh = async () => {
    try {
      const r = await fetch('/cases/index.json');
      setRefs(r.ok ? ((await r.json()).cases as RefCase[]) : []);
    } catch {
      setRefs([]);
    }
    try {
      setLocals(await listCases());
    } catch (e) {
      setErr(`Browser storage is not available: ${String((e as Error).message ?? e)}`);
      setLocals([]);
    }
  };
  useEffect(() => {
    refresh();
  }, []);

  return (
    <div className="page home">
      <div className="page-head">
        <div>
          <h2>Cases</h2>
          <p className="muted">
            Each case holds the source documents of one IPO, the values read from them with page references, the reconciliation, calculations and policy checks, and the review trail. Open the reference case to see a complete appraisal.
          </p>
        </div>
        {can(user.role, 'document-ingested') && (
          <button type="button" className="btn btn-primary" onClick={create}>
            New case
          </button>
        )}
      </div>
      {err && <p className="error">{err}</p>}
      <section className="panel">
        <h3>Reference cases</h3>
        {refs === null ? (
          <p className="muted">Loading...</p>
        ) : refs.length === 0 ? (
          <Empty>No reference case is published with this build.</Empty>
        ) : (
          <table className="grid">
            <tbody>
              {refs.map((c) => (
                <tr key={c.id} className="clickable" onClick={() => open(`#/case/${c.slug}/overview`)}>
                  <td>
                    <div>
                      <strong>{c.title}</strong>
                    </div>
                    <div className="muted small mono">{c.id}</div>
                  </td>
                  <td>
                    <Chip tone="info">Reference</Chip>
                  </td>
                  <td className="actions">
                    <button type="button" className="btn-small">
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="panel">
        <h3>Cases created in this browser</h3>
        {locals === null ? (
          <p className="muted">Loading...</p>
        ) : locals.length === 0 ? (
          <Empty>None yet. A new case keeps its files and review events in this browser only.</Empty>
        ) : (
          <table className="grid">
            <tbody>
              {locals.map((c) => (
                <tr key={c.caseId} className="clickable" onClick={() => open(`#/local/${c.caseId}/overview`)}>
                  <td>
                    <div>
                      <strong>{c.title}</strong>
                    </div>
                    <div className="muted small">
                      {c.docCount} documents · created {fmtDateTime(c.createdAt)}
                    </div>
                  </td>
                  <td className="actions">
                    <button type="button" className="btn-small">
                      Open
                    </button>
                    {can(user.role, 'document-ingested') && (
                      <button
                        type="button"
                        className="btn-small"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDel({ caseId: c.caseId, title: c.title });
                        }}
                      >
                        Delete
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="panel">
        <h3>About this build</h3>
        <ul className="small notes">
          <li>Decision support for the DCM desk: it reads the sources, reconciles values, recalculates, checks the Investment Policy and drafts the IC note and IPO Working. It never makes or executes an investment decision.</li>
          <li>Users and roles are demonstration accounts; switch user at the top right to see the analyst, reviewer, approver, audit and business-viewer views, including masking.</li>
          <li>The Investment Policy and exposure summary in the reference case are synthetic samples. Offer documents, filings and advertisements are public documents of the reference issuer.</li>
          <li>Everything runs in the browser. Review events and new cases are stored in this browser's IndexedDB.</li>
          <li>The language model features (Ask the documents, Find with AI, Draft with AI) are optional and need your own API key. They send only public page text or a section's public facts, to the address you set, and every answer is checked against the pages before it can be used.</li>
        </ul>
      </section>
      {del && (
        <Modal
          title="Delete case from this browser"
          onClose={() => setDel(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setDel(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={async () => {
                  await deleteCase(del.caseId);
                  setDel(null);
                  refresh();
                }}
              >
                Delete
              </button>
            </>
          }
        >
          <p>
            <strong>{del.title}</strong>
          </p>
          <p>This removes the case, its uploaded files and its review events from this browser. It cannot be undone; export the audit file first if you need the trail.</p>
        </Modal>
      )}
    </div>
  );
}
