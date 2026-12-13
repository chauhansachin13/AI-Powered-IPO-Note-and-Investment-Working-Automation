// Cloud OCR for the web app: one page image in, the words Azure Document Intelligence (Read) read on
// it out. The web app cannot hold the service key, so it sends the page here and this function,
// which runs on the app's own site, adds the key and passes the page on.
//
// What it will and will not do:
//  - It takes one image (JPEG or PNG, at most 4 MB) and returns the first page of the Read result.
//  - It answers only requests made from its own site (the Origin header, when sent, must name it).
//  - It keeps nothing: the image and the result are not stored or logged here. Azure keeps the
//    result for up to 24 hours for collection and then deletes it.
//  - It limits use (per caller and per day), so the free monthly allowance cannot be used up by one
//    caller. When a limit is reached the web app reads the page with its own OCR instead.
//  - It never returns the key or the address of the Azure resource.
//
// Plain functions with everything passed in, so the tests can run them without Azure.

'use strict';

const MODEL = 'prebuilt-read';
const API_VERSION = '2024-11-30';
const MAX_BYTES = 4_000_000;
const PER_CALLER_PER_MINUTE = 20;
const PER_DAY = 300;
const RESULT_WAIT_MS = 38_000; // a managed function may run for 45 s

function analyzeUrl(endpoint) {
  return `${String(endpoint).replace(/\/+$/, '')}/documentintelligence/documentModels/${MODEL}:analyze?api-version=${API_VERSION}`;
}

function json(status, body, extra) {
  return { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(extra || {}) }, jsonBody: body };
}

/** JPEG or PNG, told from the first bytes: the declared type is not trusted. */
function imageType(bytes) {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  return null;
}

/**
 * The request comes from this site's own pages. A browser names the page's site in Origin on every
 * POST; the site the request was made to is in Host, or, behind the platform's front door, in
 * X-Forwarded-Host or X-MS-Original-URL (Azure Static Web Apps passes the address the browser
 * asked for in that header).
 */
function sameSite(headers) {
  const origin = headers.origin;
  if (!origin) return true; // not a cross-site browser request
  let from;
  try {
    from = new URL(origin).host;
  } catch {
    return false;
  }
  const asked = [headers['x-forwarded-host'], headers.host];
  try {
    if (headers['x-ms-original-url']) asked.push(new URL(headers['x-ms-original-url']).host);
  } catch {
    // not an address: ignored
  }
  return asked.some((h) => !!h && h === from);
}

function caller(headers) {
  const fwd = String(headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  // the last entry is the one the platform added; drop a port if it has one
  const last = fwd[fwd.length - 1] || 'unknown';
  return last.replace(/^\[?([^\]]+)\]?:\d+$/, '$1');
}

/** Counters kept in memory: they start again when the function host restarts. */
function createLimiter(now = () => Date.now()) {
  const minute = new Map();
  let day = { key: '', count: 0 };
  return {
    take(who) {
      const t = now();
      const dayKey = new Date(t).toISOString().slice(0, 10);
      if (day.key !== dayKey) day = { key: dayKey, count: 0 };
      if (day.count >= PER_DAY) return { ok: false, reason: 'the daily limit of this site for cloud OCR is reached', retryAfter: 3600 };
      const recent = (minute.get(who) || []).filter((x) => t - x < 60_000);
      if (recent.length >= PER_CALLER_PER_MINUTE) {
        minute.set(who, recent);
        return { ok: false, reason: 'too many pages in a minute', retryAfter: 60 };
      }
      recent.push(t);
      minute.set(who, recent);
      if (minute.size > 5000) for (const [k, v] of minute) if (!v.some((x) => t - x < 60_000)) minute.delete(k);
      day.count++;
      return { ok: true };
    },
  };
}

/** Only what the web app reads: the first page's size, words and lines. */
function trimResult(result) {
  const p = (result && result.pages && result.pages[0]) || null;
  if (!p) return null;
  return {
    apiVersion: result.apiVersion,
    modelId: result.modelId,
    pages: [{ width: p.width, height: p.height, unit: p.unit, angle: p.angle, words: p.words || [], lines: p.lines || [] }],
  };
}

/**
 * @param {{method: string, headers: Record<string, string>, body: Buffer | Uint8Array | null}} req headers in lower case
 * @param {{AZURE_DI_ENDPOINT?: string, AZURE_DI_KEY?: string}} env
 * @param {{fetch: Function, limiter: {take(who: string): {ok: boolean, reason?: string, retryAfter?: number}}, sleep?: (ms: number) => Promise<void>, now?: () => number}} deps
 */
async function handleOcr(req, env, deps) {
  const configured = !!(env.AZURE_DI_ENDPOINT && env.AZURE_DI_KEY);
  if (req.method === 'GET') return json(200, { available: configured, service: 'Azure Document Intelligence (Read)', model: MODEL, apiVersion: API_VERSION, maxBytes: MAX_BYTES });
  if (req.method !== 'POST') return json(405, { error: 'use POST with one page image' }, { Allow: 'GET, POST' });
  if (!sameSite(req.headers)) return json(403, { error: 'cloud OCR answers only this site' });
  if (!configured) return json(503, { error: 'cloud OCR is not set up on this site' });
  const body = req.body ? Buffer.from(req.body) : Buffer.alloc(0);
  if (!body.length) return json(400, { error: 'no image was sent' });
  if (body.length > MAX_BYTES) return json(413, { error: `the image is over ${MAX_BYTES / 1e6} MB` });
  const type = imageType(body);
  if (!type) return json(415, { error: 'send a JPEG or PNG image' });
  const slot = deps.limiter.take(caller(req.headers));
  if (!slot.ok) return json(429, { error: slot.reason }, { 'Retry-After': String(slot.retryAfter) });

  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = deps.now || (() => Date.now());
  const key = env.AZURE_DI_KEY;
  let started;
  try {
    started = await deps.fetch(analyzeUrl(env.AZURE_DI_ENDPOINT), { method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': type }, body });
  } catch {
    return json(502, { error: 'the OCR service could not be reached' });
  }
  if (started.status === 429) return json(429, { error: 'the OCR service is busy or its free allowance is used up' }, { 'Retry-After': '60' });
  if (started.status !== 202) return json(502, { error: `the OCR service refused the page (${started.status})` });
  const where = started.headers.get('operation-location');
  if (!where) return json(502, { error: 'the OCR service gave no address for the result' });
  const deadline = now() + RESULT_WAIT_MS;
  while (now() < deadline) {
    await sleep(1200);
    let r;
    try {
      r = await deps.fetch(where, { method: 'GET', headers: { 'Ocp-Apim-Subscription-Key': key } });
    } catch {
      continue;
    }
    if (r.status === 429) {
      await sleep(2000);
      continue;
    }
    if (r.status !== 200) return json(502, { error: `the OCR result was not available (${r.status})` });
    const j = await r.json();
    if (j && j.status === 'succeeded') {
      const result = trimResult(j.analyzeResult);
      return result ? json(200, { result }) : json(502, { error: 'the OCR result has no page' });
    }
    if (j && j.status === 'failed') return json(502, { error: 'the OCR service could not read the image' });
  }
  return json(504, { error: 'the OCR service did not answer in time' });
}

module.exports = { handleOcr, createLimiter, imageType, sameSite, caller, trimResult, analyzeUrl, MAX_BYTES, PER_CALLER_PER_MINUTE, PER_DAY };
