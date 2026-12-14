// The site's own connection to Claude, so a person can use the AI steps without an API key of their
// own. The key is an App Service setting (ANTHROPIC_API_KEY) and never leaves this server: the
// browser sends the request here, this relay checks it, adds the key and passes it to Anthropic, and
// streams the answer back as it comes.
//
// What it will and will not do:
//  - It passes on only what the web app itself sends: one streamed request to the Messages API, on
//    the allowed model, whose system prompt is one of the app's own (their SHA-256 hashes are in
//    claude-prompts.json, made from the code by scripts/relay-prompts.ts), with one user message of
//    text, document and image blocks. Tools and any other parameter are refused.
//  - It answers only the VeriIPO sites (the Origin header must name one); a request with no Origin
//    is refused, as every browser names the page's site on a POST.
//  - It limits use per caller (requests an hour, requests at once) and per day. The hard limit is
//    the spend limit of the Anthropic workspace the key belongs to.
//  - It keeps and logs nothing of a request or an answer, and never returns the key.
//  - A long answer is kept alive with SSE comment lines between events, which SSE readers skip.
//
// What goes to the model is decided by the web app (only pages of documents classed PUBLIC; see
// docs/AI.md); this relay does not change it.

import crypto from 'node:crypto';

export const RELAY_PATH = '/api/claude';
const UPSTREAM = 'https://api.anthropic.com';
const API_VERSION = '2023-06-01';

export const RELAY_LIMITS = {
  /** the model the sites use; another is refused */
  models: ['claude-opus-5-5'],
  /** the output a request may ask for, its thinking included */
  maxOutputTokens: 64000,
  /** the largest request body, page images included */
  maxBodyBytes: 24_000_000,
  perCallerPerHour: 150,
  perCallerAtOnce: 8,
  perDay: 1500,
};

/** The sites the relay answers. CLAUDE_RELAY_ORIGINS (comma-separated) replaces the list. */
export const SITE_ORIGINS = ['https://veriipo.netlify.app', 'https://nice-flower-027e24600.3.azurestaticapps.net', 'https://aureka-veriipo.azurewebsites.net'];

const BETAS = new Set(['server-side-fallback-2026-07-01']);
const BODY_KEYS = new Set(['model', 'max_tokens', 'thinking', 'output_config', 'system', 'messages', 'stream', 'fallbacks']);
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const BLOCKS = new Set(['text', 'document', 'image']);

export const promptHash = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');

/** The caller as the platform saw it: the last X-Forwarded-For entry, without a port. */
export function callerOf(headers, socketAddress = 'unknown') {
  const fwd = String(headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  const last = fwd[fwd.length - 1] || socketAddress || 'unknown';
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(last);
  if (bracketed) return bracketed[1];
  return /^[\d.]+:\d+$/.test(last) ? last.replace(/:\d+$/, '') : last;
}

/** Use counters kept in memory (one App Service instance); they start again when the server restarts. */
export function createRelayLimiter(limits = RELAY_LIMITS, now = () => Date.now()) {
  const hour = new Map();
  const open = new Map();
  let day = { key: '', count: 0 };
  return {
    take(who) {
      const t = now();
      const dayKey = new Date(t).toISOString().slice(0, 10);
      if (day.key !== dayKey) day = { key: dayKey, count: 0 };
      if (day.count >= limits.perDay) return { ok: false, reason: "This site's AI connection has reached its limit for today. Try again tomorrow, or use your own API key in the AI connection settings.", retryAfter: 3600 };
      if ((open.get(who) ?? 0) >= limits.perCallerAtOnce) return { ok: false, reason: `At most ${limits.perCallerAtOnce} requests at a time from one computer.`, retryAfter: 10 };
      const recent = (hour.get(who) || []).filter((x) => t - x < 3_600_000);
      if (recent.length >= limits.perCallerPerHour) {
        hour.set(who, recent);
        return { ok: false, reason: `At most ${limits.perCallerPerHour} requests an hour from one computer. Try again later, or use your own API key in the AI connection settings.`, retryAfter: 600 };
      }
      recent.push(t);
      hour.set(who, recent);
      if (hour.size > 4096) for (const [k, v] of hour) if (!v.some((x) => t - x < 3_600_000)) hour.delete(k);
      day.count++;
      open.set(who, (open.get(who) ?? 0) + 1);
      let done = false;
      return {
        ok: true,
        release() {
          if (done) return;
          done = true;
          const n = (open.get(who) ?? 1) - 1;
          if (n > 0) open.set(who, n);
          else open.delete(who);
        },
      };
    },
  };
}

/** Why a request body is not one the web app sends; null when it is. */
export function refuseBody(body, prompts, limits = RELAY_LIMITS) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'The request is not a JSON object.';
  for (const k of Object.keys(body)) if (!BODY_KEYS.has(k)) return `The parameter "${k}" is not passed on by this site.`;
  if (!limits.models.includes(body.model)) return `This site's connection is for ${limits.models.join(', ')} only.`;
  if (body.stream !== true) return 'Only streamed requests are passed on.';
  if (!Number.isInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > limits.maxOutputTokens) return `max_tokens must be between 1 and ${limits.maxOutputTokens}.`;
  if (body.thinking !== undefined && !(body.thinking && Object.keys(body.thinking).length === 1 && body.thinking.type === 'adaptive')) return 'Only adaptive thinking is passed on.';
  if (body.output_config !== undefined && !(body.output_config && Object.keys(body.output_config).length === 1 && EFFORTS.has(body.output_config.effort))) return 'Only an effort level is passed on in output_config.';
  if (body.fallbacks !== undefined && body.fallbacks !== 'default') return 'Only the default fallback is passed on.';
  if (typeof body.system !== 'string' || !prompts.has(promptHash(body.system))) return "The system prompt is not one of this site's own.";
  const m = body.messages;
  if (!Array.isArray(m) || m.length !== 1 || !m[0] || m[0].role !== 'user' || !Array.isArray(m[0].content) || !m[0].content.length) return 'One user message is passed on.';
  for (const b of m[0].content) if (!b || typeof b !== 'object' || !BLOCKS.has(b.type)) return 'Only text, document and image blocks are passed on.';
  return null;
}

const error = (status, type, message, extra = {}) => ({ status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'x-should-retry': 'false', ...extra }, body: JSON.stringify({ type: 'error', error: { type, message } }) });

/**
 * The relay. `prompts` holds the SHA-256 hashes of the allowed system prompts. Returns a handler for
 * the requests under RELAY_PATH.
 */
export function createRelay({ env = process.env, fetch = globalThis.fetch, prompts, limits = RELAY_LIMITS, now = () => Date.now(), keepAliveMs = 15_000 }) {
  const limiter = createRelayLimiter(limits, now);
  const origins = new Set(env.CLAUDE_RELAY_ORIGINS ? env.CLAUDE_RELAY_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) : SITE_ORIGINS);
  const allowed = new Set(prompts);
  const key = () => String(env.ANTHROPIC_API_KEY ?? '').trim();

  const cors = (origin) => (origin && origins.has(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Expose-Headers': 'request-id, retry-after, x-should-retry' } : { Vary: 'Origin' });
  const reply = (res, out, origin) => {
    res.writeHead(out.status, { 'X-Content-Type-Options': 'nosniff', ...cors(origin), ...out.headers });
    res.end(out.body ?? '');
  };

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > limits.maxBodyBytes) return null;
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }

  async function messages(req, res, origin, beta) {
    if (!key()) return reply(res, error(503, 'api_error', 'This site has no AI connection set up. Add your own API key in the AI connection settings.'), origin);
    const betas = String(req.headers['anthropic-beta'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    for (const b of betas) if (!BETAS.has(b)) return reply(res, error(400, 'invalid_request_error', `The beta "${b}" is not passed on by this site.`), origin);
    const raw = await readBody(req);
    if (!raw) return reply(res, error(413, 'request_too_large', 'The request is too large for this site.'), origin);
    let body;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return reply(res, error(400, 'invalid_request_error', 'The request is not valid JSON.'), origin);
    }
    const why = refuseBody(body, allowed, limits);
    if (why) return reply(res, error(400, 'invalid_request_error', why), origin);
    const slot = limiter.take(callerOf(req.headers, req.socket?.remoteAddress));
    if (!slot.ok) return reply(res, error(429, 'rate_limit_error', slot.reason, { 'retry-after': String(slot.retryAfter) }), origin);

    const abort = new AbortController();
    let finished = false;
    res.on('close', () => {
      // the page closed or stopped the request: stop the model too, so nothing more is billed
      if (!finished) abort.abort();
      slot.release();
    });
    let up;
    try {
      up = await fetch(`${UPSTREAM}/v1/messages${beta ? '?beta=true' : ''}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key(), 'anthropic-version': API_VERSION, ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {}) },
        body: raw,
        signal: abort.signal,
      });
    } catch {
      slot.release();
      if (abort.signal.aborted) return;
      return reply(res, error(502, 'api_error', 'The site could not reach Anthropic just now.', { 'x-should-retry': 'true' }), origin);
    }
    const headers = { 'Content-Type': up.headers.get('content-type') ?? 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...cors(origin) };
    for (const h of ['request-id', 'retry-after', 'x-should-retry']) {
      const v = up.headers.get(h);
      if (v) headers[h] = v;
    }
    res.writeHead(up.status, headers);
    if (!up.body) {
      finished = true;
      return res.end();
    }
    const sse = /text\/event-stream/i.test(headers['Content-Type']);
    // a comment line is written only between two events, never inside one
    let boundary = true;
    let last = now();
    const timer = sse
      ? setInterval(() => {
          if (boundary && now() - last >= keepAliveMs && !res.writableEnded) {
            res.write(': keep-alive\n\n');
            last = now();
          }
        }, Math.max(50, Math.floor(keepAliveMs / 3)))
      : null;
    try {
      for await (const chunk of up.body) {
        const b = Buffer.from(chunk);
        res.write(b);
        last = now();
        const tail = b.subarray(Math.max(0, b.length - 4)).toString('latin1');
        boundary = tail.endsWith('\n\n') || tail.endsWith('\r\n\r\n');
      }
      finished = true;
    } catch {
      // the stream broke off: the page sees the answer end early and says so
    } finally {
      if (timer) clearInterval(timer);
      res.end();
    }
  }

  return async function handle(req, res, urlPath) {
    const origin = req.headers.origin;
    const sub = urlPath.slice(RELAY_PATH.length);
    try {
      if (sub === '/status' && (req.method === 'GET' || req.method === 'HEAD')) {
        return reply(res, { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ ok: !!key(), models: limits.models }) }, origin);
      }
      if (sub === '/v1/messages') {
        if (req.method === 'OPTIONS') {
          if (!origin || !origins.has(origin)) return reply(res, { status: 403, headers: { 'Content-Type': 'text/plain' }, body: 'Not allowed' }, origin);
          const asked = String(req.headers['access-control-request-headers'] ?? '');
          return reply(res, { status: 204, headers: { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': /^[\w\s,-]*$/.test(asked) ? asked : 'content-type', 'Access-Control-Max-Age': '600' } }, origin);
        }
        if (req.method !== 'POST') return reply(res, error(405, 'invalid_request_error', 'Method not allowed', { Allow: 'POST, OPTIONS' }), origin);
        if (!origin || !origins.has(origin)) return reply(res, error(403, 'permission_error', "This connection answers the VeriIPO sites only."), origin);
        const q = new URL(req.url ?? '/', 'http://site').searchParams;
        return await messages(req, res, origin, q.get('beta') === 'true');
      }
      return reply(res, { status: 404, headers: { 'Content-Type': 'text/plain' }, body: 'Not found' }, origin);
    } catch {
      if (!res.headersSent) reply(res, error(500, 'api_error', 'Server error'), origin);
      else res.destroy();
    }
  };
}
