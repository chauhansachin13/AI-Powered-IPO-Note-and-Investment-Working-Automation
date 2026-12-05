// New case: upload the offer documents, filings, snapshots, policy and exposure files, then
// register, parse (with OCR for scanned pages) and extract them in the browser. Nothing leaves
// the browser: files and the case are kept in IndexedDB.

import { useState } from 'react';
import type { Candidate, Confidentiality, DocType, ReviewEvent, SourceDocument, User } from '../../engine/types';
import type { CaseData } from '../../engine/pipeline';
import { DEFAULT_CONFIDENTIALITY, DOC_TYPE_LABELS, HIERARCHY, detectDocType } from '../../engine/catalog/sources';
import { registerDocument } from '../../engine/ingest/registry';
import { parseDocument, dateFromFileName } from '../../engine/ingest/parse';
import { extractDocument } from '../../engine/extract';
import { DEFAULT_PARAMS } from '../../engine/params';
import { saveCase, saveFile, savePages } from '../store';
import { PAGES_FORMAT, type PagesFile, aiReadable, compactPages } from '../../engine/ai/corpus';
import { ensurePlatform } from '../platform';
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
let n = 0;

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
  const [board, setBoard] = useState<'MAINBOARD' | 'SME'>('MAINBOARD');
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const allowed = can(user.role, 'document-ingested');

  const upd = (key: string, patch: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  const addFiles = async (files: FileList | null) => {
    if (!files) return;
    const add: Item[] = [];
    for (const f of Array.from(files)) add.push(makeItem(f.name, new Uint8Array(await f.arrayBuffer())));
    setItems((xs) => [...xs, ...add]);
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
    ensurePlatform();
    try {
      const caseId = `local-${Date.now().toString(36)}`;
      const createdAt = new Date().toISOString();
      const docs: SourceDocument[] = [];
      const candidates: Candidate[] = [];
      const docNotes: Record<string, string[]> = {};
      const pageText: Record<string, Record<number, string>> = {};
      const pages: PagesFile = { format: PAGES_FORMAT, docs: {} };
      const events: ReviewEvent[] = [];
      const actor = { id: user.id, name: user.name, role: user.role };
      const ev = (e: Omit<ReviewEvent, 'id' | 'seq' | 'version'>) => {
        const seq = events.length + 1;
        events.push({ id: `${caseId}-seed-${seq}`, seq, version: seq, ...e });
      };
      const params = { ...DEFAULT_PARAMS, appraisalDate: date, proposedAmountInr: amount ? Math.round(Number(amount) * 1e7) : null, board };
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
            onProgress: (done, total, phase) => upd(it.key, { state: `${phase === 'ocr' ? 'OCR' : 'reading'} page ${done} of ${total}` }),
          });
          upd(it.key, { state: 'extracting' });
          const ctx = extractDocument(doc, parsed);
          docs.push(doc);
          candidates.push(...ctx.out);
          docNotes[doc.docId] = [...parsed.warnings, ...ctx.notes];
          const cited = new Set(ctx.out.map((c) => c.citation.page).filter((p): p is number => p !== null));
          if (cited.size) {
            pageText[doc.docId] = {};
            for (const p of parsed.pages) if (cited.has(p.pageNo)) pageText[doc.docId][p.pageNo] = p.text;
          }
          if (aiReadable(doc)) {
            const recs = compactPages(parsed);
            if (recs.length) pages.docs[doc.docId] = recs;
          }
          await saveFile(caseId, doc.docId, it.bytes);
          ev({ type: 'document-ingested', at: new Date().toISOString(), actor, target: { kind: 'document', id: doc.docId }, payload: { fileName: doc.fileName, docType: doc.docType, sha256: doc.checksumSha256, pages: doc.pageCount, ocrPages: doc.ocrPages.length, values: ctx.out.length } });
          const n = doc.pageCount || 1;
          const unit = doc.mediaType === 'application/pdf' ? 'page' : doc.mediaType.includes('sheet') ? 'sheet' : 'file';
          upd(it.key, { state: `done: ${ctx.out.length} ${ctx.out.length === 1 ? 'value' : 'values'} from ${n} ${unit}${n === 1 || unit === 'file' ? '' : 's'}${doc.ocrPages.length ? `, ${doc.ocrPages.length} by OCR` : ''}` });
        } catch (e) {
          upd(it.key, { state: 'failed', error: String((e as Error).message ?? e) });
        }
      }
      if (!docs.length) throw new Error('No document could be read.');
      docs.sort((a, b) => a.hierarchyRank - b.hierarchyRank);
      ev({ type: 'pipeline-run', at: new Date().toISOString(), actor: { id: 'system', name: 'VeriIPO engine', role: 'system' }, target: { kind: 'case', id: caseId }, payload: { candidates: candidates.length, documents: docs.length } });
      const data: CaseData = { caseId, title: title || 'New IPO case', createdAt, createdBy: user.id, docs, candidates, docNotes, baseParams: params, events: await sealEvents([], events), pageText };
      await savePages(caseId, pages);
      await saveCase(data);
      onCreated(caseId);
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

  return (
    <div className="page">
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
            <select value={board} onChange={(e) => setBoard(e.target.value as 'MAINBOARD' | 'SME')}>
              <option value="MAINBOARD">Mainboard</option>
              <option value="SME">SME</option>
            </select>
          </Row>
        </div>
      </section>
      <section className="panel">
        <div className="actions-row">
          <label className="btn">
            Add files
            <input type="file" multiple accept=".pdf,.json,.xlsx" hidden onChange={(e) => addFiles(e.target.files)} disabled={busy} />
          </label>
          <button type="button" className="btn" onClick={loadSample} disabled={busy || loadingSample}>
            {loadingSample ? 'Loading...' : 'Use the reference case files'}
          </button>
          <span className="muted small">PDF, JSON snapshot or XLSX. The type is guessed from the file name; check it before ingesting.</span>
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
                      <button type="button" className="btn-small" disabled={busy} onClick={() => setItems((xs) => xs.filter((x) => x.key !== it.key))}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="actions-row">
          <button type="button" className="btn btn-primary" disabled={busy || !items.length || !date} onClick={run}>
            {busy ? 'Ingesting...' : `Ingest ${items.length} file${items.length === 1 ? '' : 's'} and build the case`}
          </button>
          {busy && <span className="muted small">Large offer documents take a minute or two; scanned pages are read by OCR in the browser.</span>}
        </div>
        {err && <p className="error">{err}</p>}
      </section>
    </div>
  );
}
