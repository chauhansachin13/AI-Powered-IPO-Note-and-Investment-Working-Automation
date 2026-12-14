// The site's own connection to Claude, so a person can use the AI steps without an API key of their
// own. The key is an App Service setting (ANTHROPIC_API_KEY) and never leaves this server: the
// browser sends the request here, this relay checks it, adds the key and passes it to Anthropic, and
// streams the answer back as it comes.
//
// What it will and will not do:
//  - It passes on only what the web app itself sends: one streamed request to the Messages API, on
//    the allowed model, whose system prompt is one of the app's own, with one user message of text,
//    document and image blocks in the shapes the app writes. Each prompt has its own limits (output,
//    input size, images, effort), kept with its SHA-256 hash in claude-prompts.json, which
//    scripts/relay-prompts.ts makes from the code. Tools and any other parameter are refused. What
//    is passed on is the request as checked, written out again, never the bytes as they came.
//  - It answers only the VeriIPO sites (the Origin header must name one); a request with no Origin
//    is refused, as every browser names the page's site on a POST.
//  - It limits use per caller (requests an hour, requests at once, US$ an hour) and in all (requests
//    at once and a day, US$ a day). A request holds what it may cost while it runs: an estimate of
//    its input, raised to the real count when the answer starts, and all the output it asks for. It
//    is then counted at what the answer says it used; an answer that stops before it says so is
//    counted at the most it could have cost. A request that would pass a limit only with what the
//    requests in progress hold is told to try again when one of them has ended. The day's spend is
//    kept in a file (CLAUDE_RELAY_STATE) so a restart does not clear it, and written before the
//    server stops. The last limit is the spend limit of the Anthropic workspace the key is in.
//  - It keeps and logs nothing of a request or an answer, and never returns the key.
//  - A long answer is kept alive with SSE comment lines between events, which SSE readers skip.
//
// What goes to the model is decided by the web app (only pages of documents classed PUBLIC; see
// docs/AI.md); this relay does not change it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const RELAY_PATH = '/api/claude';
const UPSTREAM = 'https://api.anthropic.com';
const API_VERSION = '2023-06-01';

export const RELAY_LIMITS = {
  /** the model the sites use; another is refused */
  models: ['claude-opus-5-5'],
  /** the most output any prompt may ask for, its thinking included */
  maxOutputTokens: 64000,
  /** the largest request body, page images included (four page tiles take a few MB) */
  maxBodyBytes: 12_000_000,
  /**
   * how long a request body may take to arrive: bodyTimeoutMs, and one more second for each
   * bodyBytesPerSecond that has arrived (a slow line sending page images is not cut off, a body
   * sent a byte at a time is), with no pause longer than bodyIdleMs
   */
  bodyTimeoutMs: 30_000,
  bodyBytesPerSecond: 50_000,
  bodyIdleMs: 15_000,
  perCallerPerHour: 150,
  perCallerAtOnce: 8,
  /** requests in progress across all callers, bodies being read included */
  atOnce: 24,
  perDay: 1500,
  /** US$ a day across all callers (UTC days) and US$ an hour from one caller, at list prices */
  usdPerDay: 8,
  usdPerCallerPerHour: 5,
  /** list prices of the model, US$ per million tokens */
  price: { input: 4, output: 20 },
};

/**
 * The sites the relay answers: the two Azure copies of VeriIPO (App Service and Static Web App).
 * CLAUDE_RELAY_ORIGINS (comma-separated) replaces the list.
 */
export const SITE_ORIGINS = ['https://aureka-veriipo.azurewebsites.net', 'https://nice-flower-027e24600.3.azurestaticapps.net'];

const BETAS = new Set(['server-side-fallback-2026-07-01']);
const BODY_KEYS = new Set(['model', 'max_tokens', 'thinking', 'output_config', 'system', 'messages', 'stream', 'fallbacks']);
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png']);
/** image tokens counted for one image: the most the model reads whole (src/engine/ai/second.ts IMAGE_LIMIT) */
const IMAGE_TOKENS = 4784;

export const promptHash = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');

const only = (o, keys) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => keys.includes(k));
const str = (x) => typeof x === 'string';

/** Why a content block is not one the web app writes; null when it is. */
function refuseBlock(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return 'A content block is not an object.';
  if (b.type === 'text') return only(b, ['type', 'text']) && str(b.text) ? null : 'A text block has fields this site does not pass on.';
  if (b.type === 'document') {
    if (!only(b, ['type', 'source', 'title', 'context', 'citations'])) return 'A document block has fields this site does not pass on.';
    const s = b.source;
    if (!only(s, ['type', 'media_type', 'data']) || s.type !== 'text' || s.media_type !== 'text/plain' || !str(s.data)) return 'Only plain-text documents are passed on.';
    if ((b.title !== undefined && !str(b.title)) || (b.context !== undefined && !str(b.context))) return 'A document title or context is not text.';
    if (b.citations !== undefined && !(only(b.citations, ['enabled']) && typeof b.citations.enabled === 'boolean')) return 'Only citations on or off are passed on.';
    return null;
  }
  if (b.type === 'image') {
    if (!only(b, ['type', 'source', 'transformations'])) return 'An image block has fields this site does not pass on.';
    const s = b.source;
    if (!only(s, ['type', 'media_type', 'data']) || s.type !== 'base64' || !IMAGE_TYPES.has(s.media_type) || !str(s.data)) return 'Only JPEG or PNG images sent with the request are passed on.';
    if (b.transformations !== undefined && !(only(b.transformations, ['oversized_image']) && b.transformations.oversized_image === 'error')) return 'Only the image setting the app uses is passed on.';
    return null;
  }
  return 'Only text, document and image blocks are passed on.';
}

/** What a request sends to read: characters of text (the system prompt included) and images. */
export function inputSize(body) {
  let chars = 0;
  let wide = 0;
  const add = (t) => {
    chars += t.length;
    for (let i = 0; i < t.length; i++) if (t.charCodeAt(i) > 0x7e) wide++;
  };
  if (str(body?.system)) add(body.system);
  let images = 0;
  for (const b of body?.messages?.[0]?.content ?? []) {
    if (b?.type === 'text') add(b.text);
    else if (b?.type === 'document') {
      add(b.source.data);
      add(b.title ?? '');
      add(b.context ?? '');
    } else if (b?.type === 'image') images++;
  }
  return { chars, images, wide };
}

/**
 * The input tokens a request is held at until its answer gives the real count: three characters a
 * token for plain text, as a token is rarely shorter, and a token for each other character (rupee
 * signs, Devanagari), which may take one or more. An estimate, not a bound: the hold is raised to
 * the real count when the answer starts (message_start).
 */
export const inputTokensAtMost = ({ chars, images, wide = 0 }) => Math.ceil(Math.max(0, chars - wide) / 3) + wide + images * IMAGE_TOKENS;

/** US$ for a request's tokens at the relay's list prices. */
export const usd = (limits, inputTokens, outputTokens) => (inputTokens * limits.price.input + outputTokens * limits.price.output) / 1e6;

/**
 * Why a request body is not one the web app sends; null when it is. `prompts` maps each allowed
 * system prompt's hash to its limits: { maxOutputTokens, maxInputChars, maxImages, efforts }.
 */
export function refuseBody(body, prompts, limits = RELAY_LIMITS) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'The request is not a JSON object.';
  for (const k of Object.keys(body)) if (!BODY_KEYS.has(k)) return `The parameter "${k}" is not passed on by this site.`;
  if (!limits.models.includes(body.model)) return `This site's connection is for ${limits.models.join(', ')} only.`;
  if (body.stream !== true) return 'Only streamed requests are passed on.';
  const rule = str(body.system) ? prompts.get(promptHash(body.system)) : undefined;
  if (!rule) return "The system prompt is not one of this site's own.";
  const most = Math.min(limits.maxOutputTokens, rule.maxOutputTokens);
  if (!Number.isInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > most) return `max_tokens must be between 1 and ${most} for this task.`;
  if (body.thinking !== undefined && !(only(body.thinking, ['type']) && body.thinking.type === 'adaptive')) return 'Only adaptive thinking is passed on.';
  if (!(only(body.output_config, ['effort']) && rule.efforts.includes(body.output_config.effort))) return `This site's connection runs this task at effort ${rule.efforts.join(', ')}. For more, use your own API key in the AI connection settings.`;
  if (body.fallbacks !== undefined && body.fallbacks !== 'default') return 'Only the default fallback is passed on.';
  const m = body.messages;
  if (!Array.isArray(m) || m.length !== 1 || !only(m[0], ['role', 'content']) || m[0].role !== 'user' || !Array.isArray(m[0].content) || !m[0].content.length) return 'One user message is passed on.';
  for (const b of m[0].content) {
    const why = refuseBlock(b);
    if (why) return why;
  }
  const size = inputSize(body);
  if (size.images > rule.maxImages) return `At most ${rule.maxImages} images are passed on for this task.`;
  if (size.chars > rule.maxInputChars) return `The request sends more text than this site's connection passes on for this task (${size.chars} characters, at most ${rule.maxInputChars}). Ask about fewer pages, or use your own API key.`;
  return null;
}

/** The prompt rules as the relay keeps them, from the entries of claude-prompts.json. */
export function promptRules(entries) {
  const rules = new Map();
  for (const e of entries) {
    if (!e || !/^[0-9a-f]{64}$/.test(e.sha256) || !Number.isInteger(e.maxOutputTokens) || !Number.isInteger(e.maxInputChars) || !Number.isInteger(e.maxImages) || !Array.isArray(e.efforts) || !e.efforts.length) throw new Error('claude-prompts.json: an entry is incomplete');
    rules.set(e.sha256, { maxOutputTokens: e.maxOutputTokens, maxInputChars: e.maxInputChars, maxImages: e.maxImages, efforts: e.efforts });
  }
  return rules;
}

/** An IPv6 address written out in full (eight groups), or null. */
function ipv6Groups(a) {
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const g = [...head, ...Array(Math.max(0, fill)).fill('0'), ...tail];
  return g.length === 8 && g.every((x) => /^[0-9a-f]{1,4}$/i.test(x)) ? g.map((x) => x.toLowerCase().replace(/^0+(?=.)/, '')) : null;
}

/**
 * One address as a caller: the port dropped, an IPv4 address inside IPv6 unwrapped, IPv6 by its /64.
 * An IPv6 address written with a port and no brackets is read with the port only when it has nine
 * groups. Written with "::" and a last group that may be a port, it can be read two ways, and the
 * caller, who chooses the last 64 bits of its address, could make the second reading change from one
 * request to the next; then only the groups before "::" are used, which are the same either way.
 */
function callerKey(raw) {
  let a = raw.trim();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(a);
  if (bracketed) a = bracketed[1];
  else if (/^[\d.]+:\d+$/.test(a)) a = a.replace(/:\d+$/, '');
  a = a.replace(/%.*$/, '');
  const mapped = /^::ffff:([\d.]+)(?::\d+)?$/i.exec(a);
  if (mapped) return mapped[1];
  if (!a.includes(':')) return a;
  const whole = ipv6Groups(a);
  const ported = /:\d{1,5}$/.test(a) ? ipv6Groups(a.replace(/:\d{1,5}$/, '')) : null;
  const net = (g, n = 4) => `${g.slice(0, n).join(':')}::/${16 * n}`;
  if (whole && ported) {
    const head = a.split('::')[0];
    const n = Math.min(4, head ? head.split(':').length : 0);
    return n ? net(whole, n) : '::/0';
  }
  const g = whole ?? ported;
  return g ? net(g) : a;
}

/**
 * The caller as the platform saw it: the address App Service's front end gives in CLIENT-IP, or
 * without it, the last X-Forwarded-For entry (the one the front end added). Of a header that holds
 * more than one address, the last is taken, as a client can send its own before the front end's.
 * An IPv6 address counts by its /64 network, which one household or office is usually given whole.
 */
export function callerOf(headers, socketAddress = 'unknown') {
  const last = (h) => String(headers[h] || '').split(',').map((x) => x.trim()).filter(Boolean).pop();
  return callerKey(last('client-ip') || last('x-forwarded-for') || socketAddress || 'unknown');
}

/**
 * Request counters kept in memory (one App Service instance); they start again when the server
 * restarts. `take` gives a request its place among those in progress, before its body is read; the
 * place's `count` then counts it against the hour and the day, once its body has passed the checks,
 * so refused requests do not use up the day's.
 */
export function createRelayLimiter(limits = RELAY_LIMITS, now = () => Date.now()) {
  const hour = new Map();
  const open = new Map();
  let inProgress = 0;
  let day = { key: '', count: 0 };
  return {
    take(who) {
      if (inProgress >= limits.atOnce) return { ok: false, busy: true, reason: "This site's AI connection is busy. Try again in a minute.", retryAfter: 5 };
      if ((open.get(who) ?? 0) >= limits.perCallerAtOnce) return { ok: false, busy: true, reason: `At most ${limits.perCallerAtOnce} requests at a time from one computer.`, retryAfter: 5 };
      inProgress++;
      open.set(who, (open.get(who) ?? 0) + 1);
      let done = false;
      return {
        ok: true,
        /** count the request against the hour and the day; refused when either is used up */
        count() {
          const t = now();
          const dayKey = new Date(t).toISOString().slice(0, 10);
          if (day.key !== dayKey) day = { key: dayKey, count: 0 };
          if (day.count >= limits.perDay) return { ok: false, reason: "This site's AI connection has reached its limit for today. Try again tomorrow, or use your own API key in the AI connection settings.", retryAfter: 3600 };
          const recent = (hour.get(who) || []).filter((x) => t - x < 3_600_000);
          if (recent.length >= limits.perCallerPerHour) {
            hour.set(who, recent);
            return { ok: false, reason: `At most ${limits.perCallerPerHour} requests an hour from one computer. Try again later, or use your own API key in the AI connection settings.`, retryAfter: 600 };
          }
          recent.push(t);
          hour.set(who, recent);
          if (hour.size > 4096) for (const [k, v] of hour) if (!v.some((x) => t - x < 3_600_000)) hour.delete(k);
          day.count++;
          return { ok: true };
        },
        release() {
          if (done) return;
          done = true;
          inProgress--;
          const n = (open.get(who) ?? 1) - 1;
          if (n > 0) open.set(who, n);
          else open.delete(who);
        },
      };
    },
  };
}

/**
 * The spend at list prices: settled spend of the day (UTC) and of each caller's last hour, plus what
 * requests in progress hold. `store.load` and `store.save` keep the day's spend across restarts.
 */
export function createSpendLedger(limits = RELAY_LIMITS, now = () => Date.now(), store = {}) {
  const dayKey = () => new Date(now()).toISOString().slice(0, 10);
  let day = { key: dayKey(), usd: 0 };
  try {
    const saved = store.load?.();
    if (saved && saved.key === day.key && Number.isFinite(saved.usd) && saved.usd >= 0) day = { key: saved.key, usd: saved.usd };
  } catch {
    // an unreadable file starts the day at zero; the workspace's spend limit still applies
  }
  let held = 0;
  const callers = new Map();
  const roll = () => {
    const k = dayKey();
    if (day.key !== k) day = { key: k, usd: 0 };
  };
  const callerSpend = (who) => {
    const t = now();
    const c = callers.get(who) ?? { spent: [], held: 0 };
    c.spent = c.spent.filter((x) => t - x.at < 3_600_000);
    callers.set(who, c);
    return c;
  };
  return {
    spentToday() {
      roll();
      return day.usd;
    },
    /**
     * Hold `amount` for a request. Refused when the spend so far and the request pass a limit; when
     * only what requests in progress hold makes it pass, the refusal says so (busy), as those
     * usually end costing far less than they hold.
     */
    hold(who, amount) {
      roll();
      if (day.usd + amount > limits.usdPerDay) return { ok: false, reason: `This site's AI connection has used its budget for today (US$${limits.usdPerDay} a day). Try again tomorrow, or use your own API key in the AI connection settings.`, retryAfter: 3600 };
      const c = callerSpend(who);
      const lastHour = c.spent.reduce((s, x) => s + x.usd, 0);
      if (lastHour + amount > limits.usdPerCallerPerHour) return { ok: false, reason: `This computer has used this site's AI connection for US$${limits.usdPerCallerPerHour} in the last hour. Try again later, or use your own API key in the AI connection settings.`, retryAfter: 900 };
      if (lastHour + c.held + amount > limits.usdPerCallerPerHour) return { ok: false, busy: true, reason: "Requests from this computer still in progress hold the rest of this hour's budget on this site's AI connection. This one can be sent when one of them has ended.", retryAfter: 10 };
      if (day.usd + held + amount > limits.usdPerDay) return { ok: false, busy: true, reason: "Requests still in progress hold the rest of today's budget on this site's AI connection. This one can be sent when one of them has ended.", retryAfter: 10 };
      held += amount;
      c.held += amount;
      if (callers.size > 4096) for (const [k, v] of callers) if (!v.held && !v.spent.some((x) => now() - x.at < 3_600_000)) callers.delete(k);
      let done = false;
      return {
        ok: true,
        /** hold more, when the request turns out to need more (its real input count); never less */
        raise(to) {
          if (done || !(to > amount)) return;
          held += to - amount;
          c.held += to - amount;
          amount = to;
        },
        /** count the request at what it used (US$) and free what it held */
        settle(used) {
          if (done) return;
          done = true;
          held -= amount;
          c.held -= amount;
          roll();
          const u = Number.isFinite(used) && used > 0 ? used : 0;
          day.usd += u;
          if (u) c.spent.push({ at: now(), usd: u });
          try {
            store.save?.({ key: day.key, usd: day.usd });
          } catch {
            // the count in memory still applies until a restart
          }
        },
      };
    },
  };
}

/**
 * load/save for the day's spend in a JSON file. A save is written in the background, one at a time
 * and the latest last, so a slow disk (App Service's /home is a network share) never holds up a
 * request; a failed write is logged, and the count in memory still applies until a restart.
 */
export function fileStore(file, log = (m) => console.error(m)) {
  if (!file) return {};
  let next = null;
  let writing = null;
  const write = async () => {
    while (next) {
      const v = next;
      next = null;
      try {
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(`${file}.tmp`, JSON.stringify(v));
        await fs.promises.rename(`${file}.tmp`, file);
      } catch (e) {
        log(`claudeRelay: the day's spend could not be saved (${e?.code ?? e?.message ?? e})`);
      }
    }
    writing = null;
  };
  return {
    load: () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null),
    save: (v) => {
      next = v;
      writing ??= write();
      return writing;
    },
    /** resolves when the saves asked for so far are written (the server waits for it before it stops) */
    flush: () => writing ?? Promise.resolve(),
  };
}

/** Token use read from the answer's events as they pass (message_start, message_delta). */
export function usageReader() {
  let rest = '';
  /** started: message_start was read; final: message_delta, which gives the answer's whole output */
  const seen = { input: 0, output: 0, started: false, final: false };
  const take = (line) => {
    if (!line.startsWith('data:') || !line.includes('"usage"')) return;
    if (!line.includes('"type":"message_start"') && !line.includes('"type":"message_delta"')) return;
    try {
      const ev = JSON.parse(line.slice(5));
      const u = ev.type === 'message_start' ? ev.message?.usage : ev.usage;
      if (!u) return;
      if (ev.type === 'message_start') seen.started = true;
      else seen.final = true;
      const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      seen.input = Math.max(seen.input, input);
      seen.output = Math.max(seen.output, u.output_tokens ?? 0);
    } catch {
      // not an event this reader needs
    }
  };
  return {
    push(text) {
      const lines = (rest + text).split('\n');
      rest = lines.pop() ?? '';
      // a line far longer than any usage event is text being written: it is not kept
      if (rest.length > 1_000_000) rest = '';
      for (const l of lines) take(l.replace(/\r$/, ''));
    },
    seen,
  };
}

const error = (status, type, message, extra = {}) => ({ status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'x-should-retry': 'false', ...extra }, body: JSON.stringify({ type: 'error', error: { type, message } }) });

/**
 * The relay. `prompts` holds the entries of claude-prompts.json (each prompt's hash and limits).
 * Returns a handler for the requests under RELAY_PATH.
 */
export function createRelay({ env = process.env, fetch = globalThis.fetch, prompts, limits = RELAY_LIMITS, now = () => Date.now(), keepAliveMs = 15_000, store }) {
  const usdPerDay = Number(env.CLAUDE_RELAY_USD_PER_DAY);
  const usdPerHour = Number(env.CLAUDE_RELAY_USD_PER_CALLER_HOUR);
  limits = { ...limits, ...(usdPerDay > 0 ? { usdPerDay } : {}), ...(usdPerHour > 0 ? { usdPerCallerPerHour: usdPerHour } : {}) };
  const limiter = createRelayLimiter(limits, now);
  const spendStore = store ?? fileStore(env.CLAUDE_RELAY_STATE);
  const ledger = createSpendLedger(limits, now, spendStore);
  const origins = new Set(env.CLAUDE_RELAY_ORIGINS ? env.CLAUDE_RELAY_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) : SITE_ORIGINS);
  const rules = promptRules(prompts);
  const efforts = [...new Set([...rules.values()].flatMap((r) => r.efforts))];
  const key = () => String(env.ANTHROPIC_API_KEY ?? '').trim();

  const cors = (origin) => (origin && origins.has(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Expose-Headers': 'request-id, retry-after, x-should-retry' } : { Vary: 'Origin' });
  const reply = (res, out, origin) => {
    res.writeHead(out.status, { 'X-Content-Type-Options': 'nosniff', ...cors(origin), ...out.headers });
    res.end(out.body ?? '');
  };

  /**
   * The body, or why it was not read: 'large' past maxBodyBytes; 'slow' when it pauses longer than
   * bodyIdleMs, takes longer than what has arrived allows (bodyTimeoutMs, and a second for each
   * bodyBytesPerSecond received), or is cut off. The time grows with what arrives, not with what the
   * request says it will send, so a body sent a byte at a time keeps its place no longer than
   * bodyTimeoutMs.
   */
  function readBody(req) {
    return new Promise((resolve) => {
      const chunks = [];
      let size = 0;
      let settled = false;
      const started = Date.now();
      const allowed = () => limits.bodyTimeoutMs + Math.floor((size / limits.bodyBytesPerSecond) * 1000);
      let deadline = null;
      const waitDeadline = () => {
        clearTimeout(deadline);
        deadline = setTimeout(() => done('slow'), Math.max(0, started + allowed() - Date.now()));
      };
      let idle = null;
      const done = (v) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        clearTimeout(idle);
        req.removeListener('data', onData);
        if (typeof v === 'string') req.pause();
        resolve(v);
      };
      const waitIdle = () => {
        clearTimeout(idle);
        idle = setTimeout(() => done('slow'), limits.bodyIdleMs);
      };
      const onData = (c) => {
        size += c.length;
        if (size > limits.maxBodyBytes) {
          chunks.length = 0;
          return done('large');
        }
        chunks.push(c);
        waitIdle();
        waitDeadline();
      };
      waitDeadline();
      waitIdle();
      req.on('data', onData);
      req.on('end', () => done(Buffer.concat(chunks)));
      req.on('error', () => done('slow'));
      req.on('close', () => done('slow'));
    });
  }

  async function messages(req, res, origin, beta) {
    // the page reads a 503 with x-should-retry false as no connection, not as one that is busy
    if (!key()) return reply(res, error(503, 'api_error', 'This site has no AI connection set up. Add your own API key in the AI connection settings.'), origin);
    const betas = String(req.headers['anthropic-beta'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    for (const b of betas) if (!BETAS.has(b)) return reply(res, error(400, 'invalid_request_error', `The beta "${b}" is not passed on by this site.`), origin);
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limits.maxBodyBytes) return reply(res, error(413, 'request_too_large', 'The request is too large for this site.', { Connection: 'close' }), origin);
    const who = callerOf(req.headers, req.socket?.remoteAddress);
    // the request takes its place before its body is read, so no one can make the server hold many
    // bodies; a full house is worth another try in a few seconds
    const slot = limiter.take(who);
    if (!slot.ok) return reply(res, error(429, 'rate_limit_error', slot.reason, { 'retry-after': String(slot.retryAfter), 'x-should-retry': 'true', Connection: 'close' }), origin);
    // what Anthropic was asked and answered: 'checked' (not sent), 'sent' (no answer yet), 'failed'
    // (never reached), 'refused' (an error status), 'answering' (a 2xx stream)
    let phase = 'checked';
    let hold = null;
    let finished = false;
    const abort = new AbortController();
    const usage = usageReader();
    res.on('close', () => {
      // the page closed or stopped the request: stop the model too, so nothing more is billed
      if (!finished) abort.abort();
      slot.release();
      if (!hold) return;
      // a request Anthropic turned away or never got costs nothing; one it took is counted at what
      // its answer said it used, and an answer that stopped before it said so (the page stopped
      // reading, or the stream broke) at the most it could have cost
      const s = usage.seen;
      const input = s.started ? s.input : hold.inputTokens;
      const used = phase === 'sent' ? usd(limits, hold.inputTokens, 0) : phase !== 'answering' ? 0 : s.final ? usd(limits, input, s.output) : usd(limits, input, hold.maxTokens);
      hold.ticket.settle(used);
    });
    const raw = await readBody(req);
    if (raw === 'large') return reply(res, error(413, 'request_too_large', 'The request is too large for this site.', { Connection: 'close' }), origin);
    if (raw === 'slow') {
      // a body that did not arrive in time held a place: it counts against the caller's hour
      slot.count();
      return reply(res, error(408, 'invalid_request_error', 'The request took too long to arrive.', { Connection: 'close' }), origin);
    }
    let body;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      return reply(res, error(400, 'invalid_request_error', 'The request is not valid JSON.'), origin);
    }
    const why = refuseBody(body, rules, limits);
    if (why) return reply(res, error(400, 'invalid_request_error', why), origin);
    // what the request may cost: its input (estimated until the answer gives the count), and all
    // the output it asks for; held before the request is counted, so a request the budget turns
    // away does not use up the hour's or the day's requests
    const inputTokens = inputTokensAtMost(inputSize(body));
    const ticket = ledger.hold(who, usd(limits, inputTokens, body.max_tokens));
    if (!ticket.ok) return reply(res, error(429, 'rate_limit_error', ticket.reason, { 'retry-after': String(ticket.retryAfter), ...(ticket.busy ? { 'x-should-retry': 'true' } : {}) }), origin);
    const counted = slot.count();
    if (!counted.ok) {
      ticket.settle(0);
      return reply(res, error(429, 'rate_limit_error', counted.reason, { 'retry-after': String(counted.retryAfter) }), origin);
    }
    hold = { ticket, inputTokens, maxTokens: body.max_tokens };

    let up;
    try {
      phase = 'sent';
      up = await fetch(`${UPSTREAM}/v1/messages${beta ? '?beta=true' : ''}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key(), 'anthropic-version': API_VERSION, ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {}) },
        // the request as checked, written out again: a body that names a field twice is passed on
        // with the value that was checked
        body: JSON.stringify(body),
        // the key goes to Anthropic only, never on to where a redirect points
        redirect: 'error',
        signal: abort.signal,
      });
    } catch {
      if (abort.signal.aborted) return;
      phase = 'failed';
      return reply(res, error(502, 'api_error', 'The site could not reach Anthropic just now.', { 'x-should-retry': 'true' }), origin);
    }
    const upstreamOk = up.status >= 200 && up.status < 300;
    phase = upstreamOk ? 'answering' : 'refused';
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
    const decoder = new TextDecoder();
    try {
      for await (const chunk of up.body) {
        const b = Buffer.from(chunk);
        if (sse && upstreamOk) {
          usage.push(decoder.decode(b, { stream: true }));
          // the answer has given the real input count: the hold is raised to it where the estimate was short
          if (usage.seen.started && usage.seen.input > hold.inputTokens) {
            hold.inputTokens = usage.seen.input;
            hold.ticket.raise(usd(limits, hold.inputTokens, hold.maxTokens));
          }
        }
        res.write(b);
        last = now();
        const tail = b.subarray(Math.max(0, b.length - 4)).toString('latin1');
        boundary = tail.endsWith('\n\n') || tail.endsWith('\r\n\r\n');
      }
      finished = true;
      res.end();
    } catch {
      if (abort.signal.aborted || res.writableEnded) return;
      // the answer broke off: between two events the page is told so in an error event, which it
      // reads as one; inside an event nothing more can be written, so the connection is cut
      finished = true;
      if (sse && boundary) res.end(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'The answer from Anthropic broke off before it ended. Try again.' } })}\n\n`);
      else res.destroy();
    } finally {
      if (timer) clearInterval(timer);
    }
  }

  async function handle(req, res, urlPath) {
    const origin = req.headers.origin;
    const sub = urlPath.slice(RELAY_PATH.length);
    try {
      if (sub === '/status' && (req.method === 'GET' || req.method === 'HEAD')) {
        return reply(res, { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ ok: !!key(), models: limits.models, efforts }) }, origin);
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
  }
  /** resolves when the day's spend is written (the server waits for it before it stops) */
  handle.flush = () => spendStore.flush?.() ?? Promise.resolve();
  return handle;
}
