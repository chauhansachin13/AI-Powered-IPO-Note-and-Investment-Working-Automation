// Cloud OCR: Azure AI Document Intelligence, "Read" model. A scanned page is sent as one image and
// the words come back with their boxes, which this file turns into the platform's OcrPage shape so
// the rest of the engine reads the page exactly as it reads one from the OCR in the application.
//
// Why a second OCR: on 16 scanned pages from seven IPOs (1,003 figures checked by hand against the
// page images) the OCR in the application read 74.0% of the figures exactly and this service 97.3%
// (docs/EVALUATION.md, section 11). Server OCR beating Tesseract, most of all on poor scans, is also
// what Hegghammer (2022), "OCR with Tesseract, Amazon Textract, and Google Document AI: a
// benchmarking experiment", Journal of Computational Social Science 5, measured.
//
// Only a page of a PUBLIC document is ever sent (see parseDocument), and only when the user has
// turned cloud OCR on.

import type { OcrLine, OcrPage, OcrWord } from '../platform';

export const AZURE_READ_MODEL = 'prebuilt-read';
export const AZURE_DI_API_VERSION = '2024-11-30';
export const AZURE_READ_NAME = 'Azure Document Intelligence (Read)';
/** The free tier refuses a file over 4 MB, so a page image is sent as a JPEG kept under this size. */
export const AZURE_MAX_IMAGE_BYTES = 3_900_000;
/** JPEG quality tried first; lowered in steps until the image fits. */
export const AZURE_JPEG_QUALITY = 0.92;

/** The address that starts an analysis on a Document Intelligence resource. */
export function azureAnalyzeUrl(endpoint: string): string {
  return `${endpoint.replace(/\/+$/, '')}/documentintelligence/documentModels/${AZURE_READ_MODEL}:analyze?api-version=${AZURE_DI_API_VERSION}`;
}

interface AzSpan {
  offset: number;
  length: number;
}
interface AzWord {
  content: string;
  polygon?: number[];
  confidence?: number;
  span?: AzSpan;
}
interface AzLine {
  content: string;
  polygon?: number[];
  spans?: AzSpan[];
}
export interface AzurePage {
  width?: number;
  height?: number;
  unit?: string;
  angle?: number;
  words?: AzWord[];
  lines?: AzLine[];
}
export interface AzureAnalyzeResult {
  apiVersion?: string;
  modelId?: string;
  pages?: AzurePage[];
}

function box(polygon: number[] | undefined): { x0: number; y0: number; x1: number; y1: number } | null {
  if (!polygon || polygon.length < 8 || polygon.some((v) => typeof v !== 'number' || !Number.isFinite(v))) return null;
  const xs = [polygon[0], polygon[2], polygon[4], polygon[6]];
  const ys = [polygon[1], polygon[3], polygon[5], polygon[7]];
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/**
 * The first page of a Read result as an OcrPage: lines as the service grouped them, each with its
 * words, boxes in image pixels and confidence on the 0 to 100 scale the engine uses. A word the
 * service put in no line becomes a line of its own, so nothing it read is dropped. Throws when the
 * result has no page or is not measured in pixels (only images are sent, never a PDF).
 */
export function azureReadToOcrPage(result: AzureAnalyzeResult | null | undefined): OcrPage {
  const page = result?.pages?.[0];
  if (!page) throw new Error('the cloud OCR result has no page');
  if (page.unit && page.unit !== 'pixel') throw new Error(`the cloud OCR result is measured in ${page.unit}, not pixels`);
  const words: (OcrWord & { offset: number; used: boolean })[] = [];
  for (const w of page.words ?? []) {
    const b = box(w.polygon);
    const text = (w.content ?? '').trim();
    if (!b || !text) continue;
    words.push({ text, conf: Math.round(Math.max(0, Math.min(1, w.confidence ?? 0)) * 100), ...b, offset: w.span?.offset ?? -1, used: false });
  }
  words.sort((a, b) => a.offset - b.offset);
  const strip = ({ offset: _o, used: _u, ...w }: OcrWord & { offset: number; used: boolean }): OcrWord => w;
  const lines: OcrLine[] = [];
  for (const l of page.lines ?? []) {
    const spans = l.spans ?? [];
    const mine = words.filter((w) => !w.used && w.offset >= 0 && spans.some((s) => w.offset >= s.offset && w.offset < s.offset + s.length));
    if (!mine.length) continue;
    for (const w of mine) w.used = true;
    const b = box(l.polygon) ?? { x0: Math.min(...mine.map((w) => w.x0)), y0: Math.min(...mine.map((w) => w.y0)), x1: Math.max(...mine.map((w) => w.x1)), y1: Math.max(...mine.map((w) => w.y1)) };
    lines.push({ text: mine.map((w) => w.text).join(' '), conf: Math.round(mean(mine.map((w) => w.conf))), ...b, words: mine.map(strip) });
  }
  for (const w of words) if (!w.used) lines.push({ text: w.text, conf: w.conf, x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1, words: [strip(w)] });
  const all = lines.flatMap((l) => l.words);
  return {
    width: Math.round(page.width ?? 0),
    height: Math.round(page.height ?? 0),
    confidence: Math.round(mean(all.map((w) => w.conf))),
    text: lines.map((l) => l.text).join('\n'),
    lines,
    engine: 'cloud',
  };
}

export type AzureFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: Uint8Array }) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<any>; text(): Promise<string> }>;

export interface AzureReadOptions {
  /** Longest wait for the result, in milliseconds. */
  timeoutMs?: number;
  /** Wait between two looks at the result, in milliseconds. */
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Send one page image (JPEG or PNG bytes) to a Document Intelligence resource and wait for the Read
 * result. The service answers 202 with the address of the result, which is asked for until it has
 * succeeded or failed. A refusal for rate (429) is waited out once on each request.
 */
export async function azureRead(fetchFn: AzureFetch, endpoint: string, key: string, image: Uint8Array, mediaType: 'image/jpeg' | 'image/png', opts: AzureReadOptions = {}): Promise<AzureAnalyzeResult> {
  if (!endpoint || !key) throw new Error('cloud OCR is not set up (no endpoint or key)');
  if (image.byteLength > 4_000_000) throw new Error(`the page image is ${(image.byteLength / 1e6).toFixed(1)} MB, over the 4 MB the service takes`);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = opts.pollMs ?? 1500;
  const deadline = Date.now() + (opts.timeoutMs ?? 90_000);
  const start = () => fetchFn(azureAnalyzeUrl(endpoint), { method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': mediaType }, body: image });
  let r = await start();
  if (r.status === 429) {
    await sleep(Math.min(20_000, (Number(r.headers.get('retry-after')) || 10) * 1000));
    r = await start();
  }
  if (r.status !== 202) throw new Error(`cloud OCR refused the page (HTTP ${r.status})`);
  const where = r.headers.get('operation-location');
  if (!where) throw new Error('cloud OCR gave no address for the result');
  while (Date.now() < deadline) {
    await sleep(pollMs);
    const g = await fetchFn(where, { method: 'GET', headers: { 'Ocp-Apim-Subscription-Key': key } });
    if (g.status === 429) {
      await sleep(Math.min(10_000, (Number(g.headers.get('retry-after')) || 3) * 1000));
      continue;
    }
    if (g.status !== 200) throw new Error(`cloud OCR result not available (HTTP ${g.status})`);
    const j = await g.json();
    if (j?.status === 'succeeded') return j.analyzeResult as AzureAnalyzeResult;
    if (j?.status === 'failed') throw new Error(`cloud OCR failed: ${String(j?.error?.message ?? 'no reason given').slice(0, 200)}`);
  }
  throw new Error('cloud OCR did not answer in time');
}
