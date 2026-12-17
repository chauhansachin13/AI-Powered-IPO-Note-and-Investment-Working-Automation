// New case: upload the offer documents, filings, snapshots, policy and exposure files, then
// register, parse (with OCR for scanned pages) and extract them in the browser. Nothing leaves
// the browser: files and the case are kept in IndexedDB. The one exception is a choice the analyst
// makes here: with cloud OCR turned on, the scanned pages of documents classed Public are read by
// the OCR service of this site (see ../cloudOcr.ts); every other page is still read in the browser.

import { type DragEvent, useEffect, useState } from 'react';
import type { Candidate, Confidentiality, DocType, FieldNote, ReviewEvent, SourceDocument, User } from '../../engine/types';
import type { CaseData } from '../../engine/pipeline';
import { DEFAULT_CONFIDENTIALITY, DOC_TYPE_LABELS, HIERARCHY, detectDocType } from '../../engine/catalog/sources';
import { registerDocument } from '../../engine/ingest/registry';
import { parseDocument, dateFromFileName } from '../../engine/ingest/parse';
import { extractDocument } from '../../engine/extract';
import { DEFAULT_PARAMS, checkParameters } from '../../engine/params';
import { saveCase, saveFile, savePages } from '../store';
import { PAGES_FORMAT, type PagesFile, aiReadable, compactPages } from '../../engine/ai/corpus';
import { ensurePlatform } from '../platform';
import { cloudOcrAvailable } from '../cloudOcr';
import { AZURE_READ_NAME } from '../../engine/ocr/azureRead';
import { Chip, Row } from '../ui';
import { can } from '../../engine/review/events';
import { LEVELS } from '../../engine/security/access';
import { sealEvents } from '../../engine/output/audit';

interface Item {
  key: string;
  name: string;
  bytes: Uint8Array;
  docType: DocType;
  confidentiality: Confidentiality;
  title: string;
  versionLabel: string;
  versionDate: string;
  owner: string;
  state: string;
  error?: string;
}

const TYPES = Object.keys(DOC_TYPE_LABELS) as DocType[];

/** The documents a full appraisal uses, shown beside the drop area with whether each has been added. */
const CHECKLIST: { type: DocType; use: string; required?: boolean }[] = [
  { type: 'RHP', use: 'Most values come from it', required: true },
  { type: 'PRICE_BAND_AD', use: 'Price band, lot size, P/E and market value' },
  { type: 'EXCHANGE_ISSUE_INFO', use: 'Dates and issue size from NSE or BSE' },
  { type: 'ANCHOR_ALLOCATION', use: 'Anchor investors, shares and amount' },
  { type: 'ABRIDGED_PROSPECTUS', use: 'A second source for the key figures' },
  { type: 'INVESTMENT_POLICY', use: 'Needed for the policy checks' },
  { type: 'EXPOSURE_SUMMARY', use: 'Needed for the exposure limits' },
];
const READABLE = /\.(pdf|json|xlsx|pptx)$/i;
let n = 0;

/** A case that was built while some files could not be read: it opens only when the analyst says so. */
interface Pending {
  read: number;
  failed: string[];
  open: () => Promise<void>;
}

function makeItem(name: string, bytes: Uint8Array): Item {
  const docType = detectDocType(name);
  return {
    key: `f${++n}`,
    name,
    bytes,
    docType,
    confidentiality: DEFAULT_CONFIDENTIALITY[docType],
    title: name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' '),
    versionLabel: docType === 'PUBLIC_SNAPSHOT' ? '' : 'v1',
    versionDate: dateFromFileName(name) ?? '',
    owner: '',
    state: 'ready',
  };
}

export function NewCase({ user, onCreated, onCancel }: { user: User; onCreated: (caseId: string) => void; onCancel: () => void }) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }));
  const [amount, setAmount] = useState('20');
  // until the analyst picks one, the board is the one the prospectus states
  const [board, setBoard] = useState<'AUTO' | 'MAINBOARD' | 'SME'>('AUTO');
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const [notAdded, setNotAdded] = useState<string[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [over, setOver] = useState(false);
  // cloud OCR: offered only where this site has it; off for every new case until turned on
  const [cloudSite, setCloudSite] = useState(false);
  const [cloudOcr, setCloudOcr] = useState(false);
  // a second OCR reading of each scanned page, to flag figures the two readings give differently:
  // off by default here, as it about doubles the OCR time in the browser
  const [ocrTwice, setOcrTwice] = useState(false);
  useEffect(() => {
    let live = true;
    void cloudOcrAvailable().then((ok) => {
      if (live) setCloudSite(ok);
    });
    return () => {
      live = false;
    };
  }, []);
  const allowed = can(user.role, 'document-ingested');
  const problems = checkParameters({ appraisalDate: date, amountCrore: amount });

  const upd = (key: string, patch: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  const addFiles = async (files: ArrayLike<File> | null) => {
    if (!files || !files.length) return;
    const add: Item[] = [];
    const no: string[] = [];
    for (const f of Array.from(files)) {
      if (!READABLE.test(f.name)) no.push(`${f.name}: only PDF, JSON, XLSX and PPTX files can be read`);
      else if (f.size === 0) no.push(`${f.name}: the file is empty`);
      else add.push(makeItem(f.name, new Uint8Array(await f.arrayBuffer())));
    }
    setItems((xs) => [...xs, ...add]);
    setNotAdded(no);
    setPending(null);
  };

  const loadSample = async () => {
    setLoadingSample(true);
    setErr(null);
    try {
      const res = await fetch('/cases/tonbo/case.json');
      const ref = (await res.json()) as CaseData;
      const add: Item[] = [];
      for (const d of ref.docs) {
        const url = ref.files?.[d.docId];
        if (!url) continue;
        const r = await fetch(url);
        if (!r.ok) continue;
        const it = makeItem(d.fileName, new Uint8Array(await r.arrayBuffer()));
        add.push({ ...it, docType: d.docType, confidentiality: d.confidentiality, title: d.title, versionLabel: d.versionLabel, versionDate: d.versionDate ?? '', owner: d.sourceOwner });
      }
      setItems(add);
      setNotAdded([]);
      setPending(null);
      if (!title) setTitle(`${ref.title} (re-ingested in the browser)`);
      setDate(ref.baseParams.appraisalDate);
    } catch (e) {
      setErr(String((e as Error).message ?? e));
    } finally {
      setLoadingSample(false);
    }
  };

  const run = async () => {
    setBusy(true);
    setErr(null);
    setPending(null);
    ensurePlatform();
    try {
      const failed: string[] = [];
      const toStore: [string, Uint8Array][] = [];
      const caseId = `local-${Date.now().toString(36)}`;
      const createdAt = new Date().toISOString();
      const docs: SourceDocument[] = [];
      const candidates: Candidate[] = [];
      const docNotes: Record<string, string[]> = {};
      const fieldNotes: Record<string, FieldNote[]> = {};
      const pageText: Record<string, Record<number, string>> = {};
      const pages: PagesFile = { format: PAGES_FORMAT, docs: {} };
      const events: ReviewEvent[] = [];
      const actor = { id: user.id, name: user.name, role: user.role };
      const ev = (e: Omit<ReviewEvent, 'id' | 'seq' | 'version'>) => {
        const seq = events.length + 1;
        events.push({ id: `${caseId}-seed-${seq}`, seq, version: seq, ...e });
      };
      const params = { ...DEFAULT_PARAMS, appraisalDate: date, proposedAmountInr: amount ? Math.round(Number(amount) * 1e7) : null, board: board === 'SME' ? ('SME' as const) : ('MAINBOARD' as const) };
      ev({ type: 'case-created', at: createdAt, actor, target: { kind: 'case', id: caseId }, reason: title || 'New IPO case', payload: { parameters: params } });
      for (const it of items) {
        upd(it.key, { state: 'registering', error: undefined });
        const doc = await registerDocument({
          fileName: it.name,
          bytes: it.bytes,
          docType: it.docType,
          title: it.title || undefined,
          versionLabel: it.versionLabel || undefined,
          versionDate: it.versionDate || null,
          sourceOwner: it.owner || undefined,
          confidentiality: it.confidentiality,
          ingestedBy: user.id,
        });
        if (docs.some((d) => d.docId === doc.docId)) {
          upd(it.key, { state: 'skipped: same file already added' });
          continue;
        }
        upd(it.key, { state: 'reading' });
        try {
          const parsed = await parseDocument(doc, it.bytes, {
            cloudOcr: cloudSite && cloudOcr,
            ocrTwice,
            onProgress: (done, total, phase) => upd(it.key, { state: `${phase === 'ocr' ? 'OCR' : 'reading'} page ${done} of ${total}` }),
          });
          upd(it.key, { state: 'extracting' });
          const ctx = extractDocument(doc, parsed);
          docs.push(doc);
          candidates.push(...ctx.out);
          docNotes[doc.docId] = [...parsed.warnings, ...ctx.notes];
          if (ctx.fieldNotes?.length) fieldNotes[doc.docId] = ctx.fieldNotes;
          const cited = new Set(ctx.out.map((c) => c.citation.page).filter((p): p is number => p !== null));
          if (cited.size) {
            pageText[doc.docId] = {};
            for (const p of parsed.pages) if (cited.has(p.pageNo)) pageText[doc.docId][p.pageNo] = p.text;
          }
          if (aiReadable(doc)) {
            const recs = compactPages(parsed);
            if (recs.length) pages.docs[doc.docId] = recs;
          }
          toStore.push([doc.docId, it.bytes]);
          ev({ type: 'document-ingested', at: new Date().toISOString(), actor, target: { kind: 'document', id: doc.docId }, payload: { fileName: doc.fileName, docType: doc.docType, sha256: doc.checksumSha256, pages: doc.pageCount, ocrPages: doc.ocrPages.length, ...(doc.cloudOcrPages?.length ? { cloudOcrPages: doc.cloudOcrPages.length } : {}), values: ctx.out.length } });
          const n = doc.pageCount || 1;
          const unit = doc.mediaType === 'application/pdf' ? 'page' : doc.mediaType.includes('sheet') ? 'sheet' : 'file';
          upd(it.key, { state: `done: ${ctx.out.length} ${ctx.out.length === 1 ? 'value' : 'values'} from ${n} ${unit}${n === 1 || unit === 'file' ? '' : 's'}${doc.ocrPages.length ? `, ${doc.ocrPages.length} by OCR${doc.cloudOcrPages?.length ? ` (${doc.cloudOcrPages.length} in the cloud)` : ''}` : ''}` });
        } catch (e) {
          failed.push(it.name);
          upd(it.key, { state: 'failed', error: String((e as Error).message ?? e) });
        }
      }
      if (!docs.length) throw new Error('None of the files could be read. The reason is shown against each file.');
      if (board === 'AUTO' && candidates.find((c) => c.fieldKey === 'issue.board')?.value === 'SME') params.board = 'SME';
      docs.sort((a, b) => a.hierarchyRank - b.hierarchyRank);
      ev({ type: 'pipeline-run', at: new Date().toISOString(), actor: { id: 'system', name: 'VeriIPO engine', role: 'system' }, target: { kind: 'case', id: caseId }, payload: { candidates: candidates.length, documents: docs.length } });
      const data: CaseData = { caseId, title: title || 'New IPO case', createdAt, createdBy: user.id, docs, candidates, docNotes, fieldNotes, baseParams: params, events: await sealEvents([], events), pageText };
      const open = async () => {
        for (const [docId, bytes] of toStore) await saveFile(caseId, docId, bytes);
        await savePages(caseId, pages);
        await saveCase(data);
        onCreated(caseId);
      };
      // A file that could not be read is never dropped silently: the analyst sees which ones and
      // decides whether a case without them is worth opening.
      if (failed.length) setPending({ read: docs.length, failed, open });
      else await open();
    } catch (e) {
      setErr(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };

  if (!allowed)
    return (
      <div className="page">
        <h2>New case</h2>
        <p className="hint">Cases are created by the DCM analyst. Switch user at the top right.</p>
      </div>
    );

  const dropProps = {
    onDragOver: (e: DragEvent) => {
      if (!Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = busy ? 'none' : 'copy';
      setOver(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (!Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault();
      setOver(false);
      if (!busy) void addFiles(Array.from(e.dataTransfer.files));
    },
  };

  return (
    <div className="page" {...dropProps}>
      <div className="page-head">
        <div>
          <h2>New case</h2>
          <p className="muted">
            Add the RHP, anchor allocation, exchange filings and advertisements, public-data snapshots (JSON with retrieval time), the Investment Policy (scanned pages are read by OCR) and the exposure summary. Files are read, checksummed and stored only in this browser.
          </p>
        </div>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          Back
        </button>
      </div>
      <section className="panel">
        <div className="form-grid">
          <Row label="Case title">
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Issuer name and IPO" />
          </Row>
          <Row label="Appraisal date" hint="Data after 23:59 IST on this date is set aside.">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Row>
          <Row label="Proposed investment (₹ crore)">
            <input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Row>
          <Row label="Board and note template">
            <select value={board} onChange={(e) => setBoard(e.target.value as 'AUTO' | 'MAINBOARD' | 'SME')}>
              <option value="AUTO">As the prospectus says</option>
              <option value="MAINBOARD">Mainboard</option>
              <option value="SME">SME</option>
            </select>
          </Row>
        </div>
      </section>
      <section className="panel">
        <div className="intake">
          <div className={`drop ${over ? 'drop-on' : ''}`}>
            <div className="drop-title">{over ? 'Drop the files to add them' : 'Drag the case files here'}</div>
            <div className="actions-row">
              <label className={`btn ${busy ? 'btn-off' : ''}`}>
                Choose files
                <input
                  type="file"
                  multiple
                  accept=".pdf,.json,.xlsx,.pptx"
                  hidden
                  disabled={busy}
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    void addFiles(files);
                  }}
                />
              </label>
              <button type="button" className="btn" onClick={loadSample} disabled={busy || loadingSample}>
                {loadingSample ? 'Loading...' : 'Use the reference case files'}
              </button>
            </div>
            <div className="muted small">PDF, JSON snapshot or XLSX. The type of each file is guessed from its name; check it in the table before you ingest.</div>
            {cloudSite && (
              <label className="cloud-ocr">
                <input type="checkbox" checked={cloudOcr} disabled={busy} onChange={(e) => setCloudOcr(e.target.checked)} />
                <span>
                  <span className="cloud-ocr-title">Read scanned pages of public documents with cloud OCR</span>
                  <span className="muted small">
                    Off: every page is read in this browser. On: an image of each scanned page of a document classed Public is sent to {AZURE_READ_NAME}, which reads newspaper scans and the rupee sign more accurately; the service deletes its result within 24 hours. Pages of
                    internal and confidential documents are never sent. Each document's record shows which pages were read this way.
                  </span>
                </span>
              </label>
            )}
            <label className="cloud-ocr">
              <input type="checkbox" checked={ocrTwice} disabled={busy} onChange={(e) => setOcrTwice(e.target.checked)} />
              <span>
                <span className="cloud-ocr-title">Read scanned pages twice in this browser</span>
                <span className="muted small">
                  On: each page the browser reads by OCR is read a second time in another layout mode, and a figure the two readings give differently is shown with both, for a person to check on the page image. It about doubles the OCR time. Pages read
                  with cloud OCR are not affected.
                </span>
              </span>
            </label>
          </div>
          <div className="doc-check">
            <div className="doc-check-head">Documents for a full appraisal</div>
            {CHECKLIST.map((c) => {
              const have = items.some((it) => it.docType === c.type);
              return (
                <div key={c.type} className="doc-check-row">
                  <Chip tone={have ? 'ok' : c.required ? 'bad' : 'muted'}>{have ? 'Added' : c.required ? 'Needed' : 'Not added'}</Chip>
                  <span className="doc-check-name">{DOC_TYPE_LABELS[c.type]}</span>
                  <span className="muted small">{c.use}</span>
                </div>
              );
            })}
          </div>
        </div>
        {items.length > 0 && (
          <div className="table-scroll">
            <table className="grid small">
              <thead>
                <tr>
                  <th>File</th>
                  <th>Type (rank)</th>
                  <th>Title</th>
                  <th>Version</th>
                  <th>Version date</th>
                  <th>Owner</th>
                  <th>Class</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.key}>
                    <td className="mono">
                      {it.name}
                      <div className="muted">{(it.bytes.length / 1024).toFixed(0)} KB</div>
                    </td>
                    <td>
                      <select value={it.docType} disabled={busy} onChange={(e) => upd(it.key, { docType: e.target.value as DocType, confidentiality: DEFAULT_CONFIDENTIALITY[e.target.value as DocType] })}>
                        {TYPES.map((t) => (
                          <option key={t} value={t}>
                            {DOC_TYPE_LABELS[t]} ({HIERARCHY[t]})
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input value={it.title} disabled={busy} onChange={(e) => upd(it.key, { title: e.target.value })} />
                    </td>
                    <td>
                      <input className="narrow" value={it.versionLabel} disabled={busy} onChange={(e) => upd(it.key, { versionLabel: e.target.value })} />
                    </td>
                    <td>
                      <input type="date" value={it.versionDate} disabled={busy} onChange={(e) => upd(it.key, { versionDate: e.target.value })} />
                    </td>
                    <td>
                      <input value={it.owner} disabled={busy} placeholder="from file name" onChange={(e) => upd(it.key, { owner: e.target.value })} />
                    </td>
                    <td>
                      <select value={it.confidentiality} disabled={busy} onChange={(e) => upd(it.key, { confidentiality: e.target.value as Confidentiality })}>
                        {LEVELS.map((l) => (
                          <option key={l} value={l}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {it.state === 'failed' ? <Chip tone="bad">failed</Chip> : it.state.startsWith('done') ? <Chip tone="ok">{it.state}</Chip> : <span className="small">{it.state}</span>}
                      {it.error && <div className="error small">{it.error}</div>}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn-small"
                        disabled={busy}
                        onClick={() => {
                          setItems((xs) => xs.filter((x) => x.key !== it.key));
                          if (it.state !== 'failed') setPending(null);
                        }}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {notAdded.length > 0 && (
          <div className="banner banner-warn" role="alert">
            Not added:
            <ul>
              {notAdded.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
        )}
        {problems.map((x) => (
          <p key={x} className="error small">
            {x}
          </p>
        ))}
        {pending && (
          <div className="banner banner-warn" role="alert">
            <p>
              {pending.read} of {pending.read + pending.failed.length} files were read. Not read: {pending.failed.join(', ')}. The reason is shown against each file. You can replace them and ingest again, or open the case without them.
            </p>
            <button type="button" className="btn" disabled={busy} onClick={() => pending.open().catch((e) => setErr(String((e as Error).message ?? e)))}>
              Open the case without {pending.failed.length === 1 ? 'this file' : `these ${pending.failed.length} files`}
            </button>
          </div>
        )}
        <div className="actions-row">
          <button type="button" className="btn btn-primary" disabled={busy || !items.length || problems.length > 0} onClick={run}>
            {busy ? 'Ingesting...' : `Ingest ${items.length} file${items.length === 1 ? '' : 's'} and build the case`}
          </button>
          {busy && <span className="muted small">Large offer documents take a minute or two; scanned pages are read by OCR in the browser.</span>}
        </div>
        {err && <p className="error">{err}</p>}
      </section>
    </div>
  );
}
