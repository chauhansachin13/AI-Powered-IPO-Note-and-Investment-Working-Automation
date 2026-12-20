// New case: upload the offer documents, filings, snapshots, policy and exposure files, then
// register, parse (with OCR for scanned pages) and extract them in the browser. Nothing leaves
// the browser: files and the case are kept in IndexedDB. The one exception is a choice the analyst
// makes here: with cloud OCR turned on, the scanned pages of documents classed Public are read by
// the OCR service of this site (see ../cloudOcr.ts); every other page is still read in the browser.

import { type DragEvent, useEffect, useRef, useState } from 'react';
import type { Candidate, Confidentiality, DocType, FieldNote, ReviewEvent, SourceDocument, User } from '../../engine/types';
import type { CaseData } from '../../engine/pipeline';
import { DEFAULT_CONFIDENTIALITY, DOC_TYPE_LABELS, HIERARCHY, boardFromCover, detectDocType } from '../../engine/catalog/sources';
import { registerDocument, retypeDocument, typeFromFirstPage } from '../../engine/ingest/registry';
import { firstPageOf } from '../../engine/pdf/load';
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
import { dropEntries, droppedFiles, expandArchives } from '../dropFiles';
import { afterFirstPage, asGiven, awaitingFirstPage, boardAfterRemoval, type IntakeRow, retypeAtIngest, retypeNote, withoutTwins } from '../intake';
import { sha256Hex } from '../../engine/util/hash';

/** A row of the file list: the file, and what is guessed or set about it (see ../intake.ts). */
interface Item extends IntakeRow {
  bytes: Uint8Array;
  title: string;
  versionLabel: string;
  versionDate: string;
  owner: string;
  state: string;
  error?: string;
  /** the board the first page names, for a prospectus (SME platform), else null */
  board?: 'SME' | null;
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
/** the bank's own documents, which no IPO's public files hold */
const BANK_TYPES: DocType[] = ['INVESTMENT_POLICY', 'EXPOSURE_SUMMARY'];
let n = 0;

/** A case that was built while some files could not be read: it opens only when the analyst says so. */
interface Pending {
  read: number;
  failed: string[];
  open: () => Promise<void>;
}

/**
 * A file added to the list. Its type is guessed from its name and, for a PDF, from the text layer
 * and number of pages of the file. A scanned first page has no text layer: it is marked, and read
 * by OCR right after (readScannedFirstPages), before the analyst can ingest.
 */
async function makeItem(name: string, bytes: Uint8Array): Promise<Item> {
  let first: Awaited<ReturnType<typeof firstPageOf>> | null = null;
  if (/\.pdf$/i.test(name)) {
    try {
      ensurePlatform();
      first = await firstPageOf(bytes);
    } catch {
      first = null; // read again, and any error shown, when the case is built
    }
  }
  const docType = detectDocType(name, first?.text ?? '', first?.pageCount);
  return {
    sha: await sha256Hex(bytes),
    board: first ? boardFromCover(first.text) : null,
    ...(first?.read === 'none' ? { firstPage: 'scanned' as const } : {}),
    // unique within the page, also when the module is reloaded while files are listed
    key: `f${++n}-${Math.random().toString(36).slice(2, 8)}`,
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
  // the board was chosen by a person / set from the cover of this file
  const [boardSet, setBoardSet] = useState(false);
  const [boardFrom, setBoardFrom] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  // the latest list and board choice, for the work that ends after the render that started it
  const itemsRef = useRef<Item[]>([]);
  itemsRef.current = items;
  const boardSetRef = useRef(false);
  boardSetRef.current = boardSet;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);
  const [notAdded, setNotAdded] = useState<string[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [over, setOver] = useState(false);
  const [adding, setAdding] = useState(false);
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
  const readingFirst = awaitingFirstPage(items);
  const problems = checkParameters({ appraisalDate: date, amountCrore: amount });

  const upd = (key: string, patch: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  // Files, a dropped folder (with its subfolders) or the exchange's zip archives: an archive is
  // unpacked into its readable files, and anything left out is listed with the reason.
  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    setAdding(true);
    try {
      const given = await expandArchives(files, READABLE);
      const made: Item[] = [];
      for (const g of given.files) made.push(await makeItem(g.name, g.bytes));
      // a file already listed (an archive and its unpacked folder, say) is listed once
      const { keep: add, twins } = withoutTwins(itemsRef.current, made.map((x) => ({ ...x, sha: x.sha! })));
      setItems((xs) => [...xs, ...add]);
      void readScannedFirstPages(add.filter((x) => x.firstPage === 'scanned'));
      // an SME prospectus says so on its cover: the board is set from it until a person chooses one
      const sme = add.find((x) => x.board === 'SME' && (x.docType === 'RHP' || x.docType === 'DRHP' || x.docType === 'ABRIDGED_PROSPECTUS'));
      if (sme && !boardSetRef.current) {
        setBoard('SME');
        setBoardFrom(sme.name);
      }
      setNotAdded([...given.notAdded, ...twins]);
      setPending(null);
    } catch (e) {
      setErr(String((e as Error).message ?? e));
    } finally {
      setAdding(false);
    }
  };

  // A scanned first page has no text layer to guess the type from. It is read by OCR now, one file
  // after another, so that the type and class it gives are in the table before the analyst ingests
  // (and can be corrected there); a type or class a person chose meanwhile is kept.
  const readScannedFirstPages = async (scanned: Item[]) => {
    for (const it of scanned) {
      upd(it.key, { firstPage: 'reading' });
      try {
        ensurePlatform();
        const first = await firstPageOf(it.bytes, { ocr: true });
        const t = detectDocType(it.name, first.text, first.pageCount);
        setItems((xs) => xs.map((x) => (x.key === it.key ? afterFirstPage(x, t) : x)));
      } catch {
        upd(it.key, { firstPage: 'failed' });
      }
    }
  };

  // The bank's own documents (the Investment Policy and the exposure summary) are not among an
  // IPO's public files. Where the bank's package is not at hand, the synthetic samples of the
  // reference case are added, labelled as they are there.
  const addBankSamples = async () => {
    setLoadingSample(true);
    setErr(null);
    try {
      const ref = (await (await fetch('/cases/tonbo/case.json')).json()) as CaseData;
      const add: Item[] = [];
      for (const d of ref.docs) {
        if (!BANK_TYPES.includes(d.docType) || items.some((x) => x.docType === d.docType)) continue;
        const url = ref.files?.[d.docId];
        const r = url ? await fetch(url) : null;
        if (!r?.ok) throw new Error(`The sample ${DOC_TYPE_LABELS[d.docType].toLowerCase()} could not be loaded.`);
        const it = await makeItem(d.fileName, new Uint8Array(await r.arrayBuffer()));
        add.push({ ...asGiven(it, d.docType, d.confidentiality), title: d.title, versionLabel: d.versionLabel, versionDate: d.versionDate ?? '', owner: d.sourceOwner });
      }
      setItems((xs) => [...xs, ...add]);
    } catch (e) {
      setErr(String((e as Error).message ?? e));
    } finally {
      setLoadingSample(false);
    }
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
        const it = await makeItem(d.fileName, new Uint8Array(await r.arrayBuffer()));
        add.push({ ...asGiven(it, d.docType, d.confidentiality), title: d.title, versionLabel: d.versionLabel, versionDate: d.versionDate ?? '', owner: d.sourceOwner });
      }
      setItems(add);
      setNotAdded([]);
      setPending(null);
      if (!title) setTitle(`${ref.title} (re-ingested in the browser)`);
      setDate(ref.baseParams.appraisalDate);
      // the reference case's own board, as for its other parameters
      setBoard(ref.baseParams.board === 'SME' ? 'SME' : 'MAINBOARD');
      setBoardSet(false);
      setBoardFrom(null);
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
        if (docs.some((d) => d.checksumSha256 === doc.checksumSha256)) {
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
          // The first page as read now may show another type than the guess (a scanned first page
          // that could not be read when the file was added). The type is replaced and the document
          // says so; its class never becomes more open than the one shown before the ingest.
          const typeNotes: string[] = it.typeNote && !it.typeSet ? [it.typeNote] : [];
          if (retypeAtIngest(it, parsed.pages[0]?.text ?? '')) {
            const t = typeFromFirstPage(doc, parsed);
            if (t !== doc.docType) {
              const was = doc.docType;
              const shown = doc.confidentiality;
              Object.assign(doc, retypeDocument(doc, t, { confidentiality: it.classSet, title: true }));
              parsed.docId = doc.docId;
              typeNotes.push(retypeNote(it, t, was, shown, doc.confidentiality));
              upd(it.key, { docType: t, confidentiality: doc.confidentiality });
            }
          }
          upd(it.key, { state: 'extracting' });
          const ctx = extractDocument(doc, parsed);
          docs.push(doc);
          candidates.push(...ctx.out);
          docNotes[doc.docId] = [...typeNotes, ...parsed.warnings, ...ctx.notes];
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
          ev({ type: 'document-ingested', at: new Date().toISOString(), actor, target: { kind: 'document', id: doc.docId }, payload: { fileName: doc.fileName, docType: doc.docType, ...(typeNotes.length ? { typeFrom: 'first page' } : {}), sha256: doc.checksumSha256, pages: doc.pageCount, ocrPages: doc.ocrPages.length, ...(doc.cloudOcrPages?.length ? { cloudOcrPages: doc.cloudOcrPages.length } : {}), values: ctx.out.length } });
          const n = doc.pageCount || 1;
          const unit = doc.mediaType === 'application/pdf' ? 'page' : doc.mediaType.includes('sheet') ? 'sheet' : 'file';
          upd(it.key, { state: `done: ${ctx.out.length} ${ctx.out.length === 1 ? 'value' : 'values'} from ${n} ${unit}${n === 1 || unit === 'file' ? '' : 's'}${doc.ocrPages.length ? `, ${doc.ocrPages.length} by OCR${doc.cloudOcrPages?.length ? ` (${doc.cloudOcrPages.length} in the cloud)` : ''}` : ''}` });
        } catch (e) {
          failed.push(it.name);
          upd(it.key, { state: 'failed', error: String((e as Error).message ?? e) });
        }
      }
      if (!docs.length) throw new Error('None of the files could be read. The reason is shown against each file.');
      if (!boardSet && candidates.find((c) => c.fieldKey === 'issue.board')?.value === 'SME') params.board = 'SME';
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
      e.dataTransfer.dropEffect = busy || adding ? 'none' : 'copy';
      setOver(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (!Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault();
      setOver(false);
      // the folders and files of the drop are taken now: the browser forgets them after the event
      const drop = dropEntries(e.dataTransfer);
      if (!busy && !adding) {
        // nothing else can be added, nor the case built, while a dropped folder is walked through
        setAdding(true);
        void droppedFiles(drop)
          .then(addFiles)
          .catch((x) => setErr(String((x as Error).message ?? x)))
          .finally(() => setAdding(false));
      }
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
            <select
              value={board}
              onChange={(e) => {
                setBoard(e.target.value as 'MAINBOARD' | 'SME');
                setBoardSet(true);
                setBoardFrom(null);
              }}
            >
              <option value="MAINBOARD">Mainboard</option>
              <option value="SME">SME</option>
            </select>
            {boardFrom && <div className="muted small">Set from the cover of {boardFrom}, which names an SME platform.</div>}
          </Row>
        </div>
      </section>
      <section className="panel">
        <div className="intake">
          <div className={`drop ${over ? 'drop-on' : ''}`}>
            <div className="drop-title">{adding ? 'Adding the files...' : over ? 'Drop the files to add them' : 'Drag the case files, their folder or the exchange\'s zip files here'}</div>
            <div className="actions-row">
              <label className={`btn ${busy || adding ? 'btn-off' : ''}`}>
                Choose files
                <input
                  type="file"
                  multiple
                  accept=".pdf,.json,.xlsx,.pptx,.zip"
                  hidden
                  disabled={busy || adding}
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    void addFiles(files);
                  }}
                />
              </label>
              <label className={`btn ${busy || adding ? 'btn-off' : ''}`}>
                Choose a folder
                <input
                  type="file"
                  hidden
                  disabled={busy || adding}
                  // every file in the folder and its subfolders (the attribute has no React name)
                  {...{ webkitdirectory: '' }}
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    void addFiles(files);
                  }}
                />
              </label>
              <button type="button" className="btn" onClick={loadSample} disabled={busy || adding || loadingSample}>
                {loadingSample ? 'Loading...' : 'Use the reference case files'}
              </button>
            </div>
            <div className="muted small">PDF, JSON snapshot, XLSX or PPTX, a folder of them, or the zip files as the exchange publishes them (they are unpacked here, in this browser). The type of each file is guessed from its name and first page; check it in the table before you ingest. A scanned first page is looked at again once it is read, where you left the guess.</div>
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
                  On: each page the browser reads by OCR is read a second time with thin table rules removed in sparse-text mode. This catches ruled anchor tables and ad figures the first pass missed, and shows both readings whenever they disagree on a figure. Where the two give different figures, that figure is cut out, enlarged and read a third time, and the figure two readings give is used, with the doubt shown. It about doubles the OCR time. Pages read
                  with cloud OCR are not affected.
                </span>
              </span>
            </label>
          </div>
          <div className="doc-check">
            <div className="doc-check-head">Documents for a full appraisal</div>
            {items.length > 0 && BANK_TYPES.some((t) => !items.some((x) => x.docType === t)) && (
              <button type="button" className="btn-small" onClick={addBankSamples} disabled={busy || adding || loadingSample} title="The synthetic Investment Policy and exposure summary of the reference case, labelled SYNTHETIC on every page">
                Add the sample policy and exposure files
              </button>
            )}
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
                      <select value={it.docType} disabled={busy} onChange={(e) => upd(it.key, { docType: e.target.value as DocType, typeSet: true, ...(it.classSet ? {} : { confidentiality: DEFAULT_CONFIDENTIALITY[e.target.value as DocType] }) })}>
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
                      <select value={it.confidentiality} disabled={busy} onChange={(e) => upd(it.key, { confidentiality: e.target.value as Confidentiality, classSet: true })}>
                        {LEVELS.map((l) => (
                          <option key={l} value={l}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {it.state === 'failed' ? <Chip tone="bad">failed</Chip> : it.state.startsWith('done') ? <Chip tone="ok">{it.state}</Chip> : <span className="small">{it.state}</span>}
                      {it.state === 'ready' && it.firstPage === 'reading' && <div className="muted small">reading the scanned first page by OCR</div>}
                      {it.state === 'ready' && it.firstPage === 'ocr' && it.typeNote && !it.typeSet && <div className="muted small">type from the first page, read by OCR</div>}
                      {it.state === 'ready' && it.firstPage === 'failed' && <div className="error small">the scanned first page could not be read: check the type</div>}
                      {it.error && <div className="error small">{it.error}</div>}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn-small"
                        disabled={busy}
                        onClick={() => {
                          const rest = items.filter((x) => x.key !== it.key);
                          setItems(rest);
                          if (it.state !== 'failed') setPending(null);
                          // a board set from this file's cover follows what is left
                          if (boardFrom === it.name) {
                            const b = boardAfterRemoval(rest, boardSet, board);
                            setBoard(b.board);
                            setBoardFrom(b.from);
                          }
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
              {notAdded.map((x, i) => (
                <li key={i}>{x}</li>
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
          <button type="button" className="btn btn-primary" disabled={busy || adding || readingFirst > 0 || !items.length || problems.length > 0} onClick={run}>
            {busy ? 'Ingesting...' : `Ingest ${items.length} file${items.length === 1 ? '' : 's'} and build the case`}
          </button>
          {busy && <span className="muted small">Large offer documents take a minute or two; scanned pages are read by OCR in the browser.</span>}
          {!busy && readingFirst > 0 && (
            <span className="muted small">
              Reading the scanned first page of {readingFirst} {readingFirst === 1 ? 'file' : 'files'} to set {readingFirst === 1 ? 'its type' : 'their types'}; check the table when it is done.
            </span>
          )}
        </div>
        {err && <p className="error">{err}</p>}
      </section>
    </div>
  );
}
