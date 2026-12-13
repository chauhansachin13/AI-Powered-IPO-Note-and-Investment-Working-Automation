// Cloud OCR from the web app. The app cannot hold the key of the OCR service, so a page image goes
// to this site's own address /api/ocr (a small function of the Azure deployment, api/ in this
// repository), which adds the key and passes the page to Azure Document Intelligence.
//
// It is off unless the analyst turns it on for a case, and the engine sends only pages of
// documents classed PUBLIC (parseDocument). On a deployment without the function (a plain static
// host) the switch is not offered.

import type { OcrPage } from '../engine/platform';
import { AZURE_JPEG_QUALITY, AZURE_MAX_IMAGE_BYTES, azureReadToOcrPage } from '../engine/ocr/azureRead';

export const CLOUD_OCR_PATH = '/api/ocr';

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown }) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<any> }>;

/** Whether this site has the cloud OCR function and it is set up. Any other answer means no. */
export async function cloudOcrAvailable(fetchFn: Fetch = fetch as unknown as Fetch): Promise<boolean> {
  try {
    const r = await fetchFn(CLOUD_OCR_PATH, { method: 'GET', headers: { Accept: 'application/json' } });
    // a static host answers any path with the application page: only JSON from the function counts
    if (!r.ok || !/json/i.test(r.headers.get('content-type') ?? '')) return false;
    const j = await r.json();
    return j?.available === true;
  } catch {
    return false;
  }
}

/** One page image (JPEG or PNG bytes) read by the function. Throws with the reason when it is not. */
export async function readPageInCloud(image: Blob | Uint8Array, mediaType: string, fetchFn: Fetch = fetch as unknown as Fetch): Promise<OcrPage> {
  let r;
  try {
    r = await fetchFn(CLOUD_OCR_PATH, { method: 'POST', headers: { 'Content-Type': mediaType, Accept: 'application/json' }, body: image });
  } catch {
    throw new Error('the cloud OCR of this site could not be reached');
  }
  let j: any = null;
  try {
    j = await r.json();
  } catch {
    // not JSON: reported by status below
  }
  if (!r.ok) throw new Error(typeof j?.error === 'string' ? j.error : `the cloud OCR of this site answered ${r.status}`);
  if (!j?.result) throw new Error('the cloud OCR of this site sent no result');
  return azureReadToOcrPage(j.result);
}

/** The rendered page as a JPEG small enough for the service: quality is lowered until it fits. */
export async function canvasToJpeg(canvas: { toBlob(cb: (b: Blob | null) => void, type: string, quality: number): void }): Promise<Blob> {
  let last: Blob | null = null;
  for (let q = AZURE_JPEG_QUALITY; q >= 0.6 - 1e-9; q -= 0.06) {
    last = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', q));
    if (!last) throw new Error('the page image could not be made');
    if (last.size <= AZURE_MAX_IMAGE_BYTES) return last;
  }
  throw new Error(`the page image is too large for cloud OCR (${last ? (last.size / 1e6).toFixed(1) : '?'} MB)`);
}
