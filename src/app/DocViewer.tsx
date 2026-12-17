// Source viewer: opens a cited document at the cited page and draws a box around the value
// (PDF), highlights the captured field (public-data snapshot) or the cell (spreadsheet).

import { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import { PDFJS_OPTIONS } from './platform';
import { useWs } from './workspace';
import { Modal, Chip, useKeys } from './ui';
import { DOC_TYPE_LABELS } from '../engine/catalog/sources';
import { fmtDate, fmtDateTime } from '../engine/util/dates';
import { canSee, maskText } from '../engine/security/access';
import { readWorkbook, type WorkbookData } from '../engine/ingest/workbook';
import { readSlides } from '../engine/ingest/slides';

const pdfCache = new Map<string, Promise<any>>();
function loadPdf(url: string) {
  let p = pdfCache.get(url);
  if (!p) {
    p = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`Could not load ${url} (${r.status})`);
        return r.arrayBuffer();
      })
      .then((buf) => pdfjs.getDocument({ data: new Uint8Array(buf), ...PDFJS_OPTIONS } as any).promise);
    pdfCache.set(url, p);
    p.catch(() => pdfCache.delete(url));
  }
  return p;
}

export function PdfPage({ url, page, bbox, onPages }: { url: string; page: number; bbox?: [number, number, number, number] | null; onPages: (n: number) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [zoom, setZoom] = useState(1);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    let task: any = null;
    setBusy(true);
    setErr(null);
    (async () => {
      try {
        const doc = await loadPdf(url);
        if (!alive) return;
        onPages(doc.numPages);
        const p = await doc.getPage(Math.min(Math.max(1, page), doc.numPages));
        const base = p.getViewport({ scale: 1 });
        // the page fits inside the frame's padding at zoom 1
        const wrap = wrapRef.current;
        const pad = wrap ? parseFloat(getComputedStyle(wrap).paddingLeft) + parseFloat(getComputedStyle(wrap).paddingRight) : 0;
        const width = Math.min(860, (wrap?.clientWidth ?? 820) - pad - 4);
        const scale = (width / base.width) * zoom;
        const vp = p.getViewport({ scale });
        const dpr = window.devicePixelRatio || 1;
        const canvas = canvasRef.current!;
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        canvas.style.width = `${Math.floor(vp.width)}px`;
        canvas.style.height = `${Math.floor(vp.height)}px`;
        const ctx = canvas.getContext('2d')!;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        task = p.render({ canvasContext: ctx, viewport: vp, canvas });
        await task.promise;
        if (!alive) return;
        if (bbox) {
          // PDF.js 6 has no rectangle helper: convert both corners
          const [x1, y1] = vp.convertToViewportPoint(bbox[0], bbox[1]);
          const [x2, y2] = vp.convertToViewportPoint(bbox[2], bbox[3]);
          const pad = 3;
          setBox({ left: Math.min(x1, x2) - pad, top: Math.min(y1, y2) - pad, width: Math.abs(x2 - x1) + 2 * pad, height: Math.abs(y2 - y1) + 2 * pad });
          setTimeout(() => wrapRef.current?.querySelector('.hl')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);
        } else setBox(null);
        setBusy(false);
      } catch (e) {
        if (alive) {
          setErr(String((e as Error).message ?? e));
          setBusy(false);
        }
      }
    })();
    return () => {
      alive = false;
      try {
        task?.cancel();
      } catch {
        /* render already finished */
      }
    };
  }, [url, page, bbox?.join(','), zoom]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="pdf-wrap" ref={wrapRef}>
      <div className="pdf-zoom">
        <button type="button" className="btn-small" onClick={() => setZoom((z) => Math.max(0.6, z - 0.2))}>
          Zoom out
        </button>
        <button type="button" className="btn-small" onClick={() => setZoom((z) => Math.min(2.6, z + 0.2))}>
          Zoom in
        </button>
        {busy && <span className="muted">Rendering...</span>}
      </div>
      {err ? (
        <p className="error">{err}</p>
      ) : (
        <div className="pdf-page">
          <canvas ref={canvasRef} />
          {box && <div className="hl" style={{ left: box.left, top: box.top, width: box.width, height: box.height }} />}
        </div>
      )}
    </div>
  );
}

function SnapshotView({ url, rawText }: { url: string; rawText?: string }) {
  const [snap, setSnap] = useState<any>(null);
  const key = rawText?.split(' = ')[0]?.trim();
  useEffect(() => {
    fetch(url)
      .then((r) => r.json())
      .then(setSnap)
      .catch(() => setSnap({ error: true }));
  }, [url]);
  useEffect(() => {
    setTimeout(() => document.querySelector('.snap-hit')?.scrollIntoView({ block: 'center' }), 50);
  }, [snap]);
  if (!snap) return <p className="muted">Loading...</p>;
  if (snap.error) return <p className="error">Could not load the snapshot.</p>;
  return (
    <div className="snap">
      <dl className="kv">
        <dt>Source</dt>
        <dd>{snap.source}</dd>
        <dt>Page</dt>
        <dd className="wrap">{snap.url}</dd>
        <dt>Retrieved</dt>
        <dd>{fmtDateTime(snap.retrievedAt)}</dd>
        <dt>Data as of</dt>
        <dd>{fmtDateTime(snap.dataAsOf)}</dd>
        <dt>Method</dt>
        <dd>{snap.retrievalMethod}</dd>
      </dl>
      <table className="grid small">
        <thead>
          <tr>
            <th>Captured field</th>
            <th>Value</th>
            <th>Unit</th>
            <th>Text on the page</th>
          </tr>
        </thead>
        <tbody>
          {(snap.fields ?? []).map((f: any) => (
            <tr key={f.key} className={f.key === key ? 'snap-hit' : ''}>
              <td className="mono">{f.key}</td>
              <td>{String(f.value)}</td>
              <td>{f.unit}</td>
              <td>{f.excerpt}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SheetView({ url, locator, slides }: { url: string; locator?: string; slides?: boolean }) {
  const [wb, setWb] = useState<WorkbookData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const m = /^'?([^'!]+)'?!\$?([A-Z]+)\$?(\d+)/.exec(locator ?? '');
  const [sheet, setSheet] = useState<string | null>(m ? m[1] : null);
  useEffect(() => {
    fetch(url)
      .then((r) => r.arrayBuffer())
      .then((b): Promise<WorkbookData> => (slides ? readSlides(new Uint8Array(b)) : readWorkbook(new Uint8Array(b))))
      .then((w) => {
        setWb(w);
        if (!sheet) setSheet(w.sheets[0]?.name ?? null);
      })
      .catch((e) => setErr(String(e)));
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setTimeout(() => document.querySelector('.cell-hit')?.scrollIntoView({ block: 'center' }), 50);
  }, [wb, sheet]);
  if (err) return <p className="error">{err}</p>;
  if (!wb) return <p className="muted">Loading...</p>;
  const ws = wb.sheets.find((s) => s.name === sheet) ?? wb.sheets[0];
  const maxC = Math.max(1, ...ws.rows.flatMap((r) => r.cells.map((c) => c.c)));
  const letters = (n: number): string => (n <= 0 ? '' : letters(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)));
  return (
    <div>
      <div className="tabs-inline">
        {wb.sheets.map((s) => (
          <button key={s.name} type="button" className={s.name === ws.name ? 'on' : ''} onClick={() => setSheet(s.name)}>
            {s.name}
          </button>
        ))}
      </div>
      <div className="sheet-scroll">
        <table className="sheet">
          <thead>
            <tr>
              <th />
              {Array.from({ length: maxC }, (_, i) => (
                <th key={i}>{letters(i + 1)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ws.rows.map((r) => (
              <tr key={r.r}>
                <th>{r.r}</th>
                {Array.from({ length: maxC }, (_, i) => {
                  const c = r.cells.find((x) => x.c === i + 1);
                  const hit = m && ws.name === m[1] && `${m[2]}${m[3]}` === `${letters(i + 1)}${r.r}`;
                  return (
                    <td key={i} className={hit ? 'cell-hit' : ''}>
                      {c?.text ?? ''}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function DocViewer() {
  const { viewer, closeViewer, data, result, fileUrl, user } = useWs();
  const keys = useKeys();
  const [url, setUrl] = useState<string | null>(null);
  const [page, setPage] = useState<number>(viewer?.page ?? 1);
  const [pages, setPages] = useState<number>(0);
  const doc = useMemo(() => data.docs.find((d) => d.docId === viewer?.docId) ?? null, [data, viewer]);

  useEffect(() => {
    if (!viewer) return;
    setPage(viewer.page ?? 1);
    setUrl(null);
    fileUrl(viewer.docId).then(setUrl);
  }, [viewer]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!viewer || !doc) return null;
  const visible = canSee(user.role, doc.confidentiality);
  const live = result.docs.find((d) => d.docId === doc.docId);
  const isPdf = doc.mediaType === 'application/pdf';
  const isJson = doc.mediaType === 'application/json';
  const isSheet = /spreadsheet|presentationml/.test(doc.mediaType);
  const showBox = viewer.page === page ? viewer.bbox : null;

  return (
    <Modal title={`${keys.get(doc.docId) ?? ''} ${doc.title}`} onClose={closeViewer} wide>
      <div className="viewer">
        <div className="viewer-main">
          {!visible ? (
            <p className="masked">This document is {doc.confidentiality.toLowerCase()} and is not shown to your role {maskText(doc.confidentiality)}.</p>
          ) : !url ? (
            <p className="muted">The source file is not available in this browser.</p>
          ) : isPdf ? (
            <>
              <div className="pager">
                <button type="button" className="btn-small" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  Previous page
                </button>
                <span>
                  Page{' '}
                  <input
                    className="page-input"
                    type="number"
                    min={1}
                    max={pages || undefined}
                    value={page}
                    onChange={(e) => setPage(Math.max(1, Math.min(pages || 9999, Number(e.target.value) || 1)))}
                  />{' '}
                  of {pages || '...'}
                </span>
                <button type="button" className="btn-small" disabled={pages > 0 && page >= pages} onClick={() => setPage((p) => p + 1)}>
                  Next page
                </button>
                {viewer.page && page !== viewer.page && (
                  <button type="button" className="btn-small" onClick={() => setPage(viewer.page!)}>
                    Back to cited page {viewer.page}
                  </button>
                )}
              </div>
              <PdfPage url={url} page={page} bbox={showBox} onPages={setPages} />
            </>
          ) : isJson ? (
            <SnapshotView url={url} rawText={viewer.rawText} />
          ) : isSheet ? (
            <SheetView url={url} locator={viewer.locator} slides={/presentationml/.test(doc.mediaType)} />
          ) : (
            <p>
              <a href={url} download={doc.fileName}>
                Download {doc.fileName}
              </a>
            </p>
          )}
        </div>
        <aside className="viewer-side">
          <h4>Cited text</h4>
          <p className="excerpt">{viewer.excerpt || 'No excerpt recorded'}</p>
          {viewer.locator && <p className="muted small wrap">{viewer.locator}</p>}
          <h4>Document</h4>
          <dl className="kv small">
            <dt>Type</dt>
            <dd>{DOC_TYPE_LABELS[doc.docType]}</dd>
            <dt>Version</dt>
            <dd>
              {doc.versionLabel}
              {doc.versionDate ? `, ${fmtDate(doc.versionDate)}` : ''}
            </dd>
            <dt>Owner</dt>
            <dd>{doc.sourceOwner}</dd>
            <dt>Class</dt>
            <dd>
              <Chip tone={doc.confidentiality === 'PUBLIC' ? 'neutral' : 'warn'}>{doc.confidentiality}</Chip>
            </dd>
            <dt>Rank</dt>
            <dd>{doc.hierarchyRank} in the source hierarchy</dd>
            {doc.pageCount > 0 && (
              <>
                <dt>Pages</dt>
                <dd>
                  {doc.pageCount}
                  {doc.ocrPages.length ? ` (OCR on ${doc.ocrPages.length}${doc.cloudOcrPages?.length ? `, ${doc.cloudOcrPages.length} by cloud OCR` : ''})` : ''}
                </dd>
              </>
            )}
            {doc.retrievedAt && (
              <>
                <dt>Retrieved</dt>
                <dd>{fmtDateTime(doc.retrievedAt)}</dd>
              </>
            )}
            {live?.approvalStatus && (
              <>
                <dt>Approval</dt>
                <dd>{live.approvalStatus}</dd>
              </>
            )}
            <dt>SHA-256</dt>
            <dd className="mono wrap">{doc.checksumSha256}</dd>
          </dl>
          {url && visible && (
            <p>
              <a href={url} target="_blank" rel="noreferrer">
                Open the file in a new tab
              </a>
            </p>
          )}
        </aside>
      </div>
    </Modal>
  );
}
