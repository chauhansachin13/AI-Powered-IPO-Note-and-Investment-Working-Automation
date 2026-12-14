// The sites' own connection to Claude (infra/appservice/claudeRelay.mjs): the key stays on the
// server, only the web app's own requests are passed on, use is limited, a long answer is kept
// alive, and a stopped request stops the model. Run against the stand-in API with a made-up key;
// nothing is sent to Anthropic.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RELAY_LIMITS, RELAY_PATH, callerOf, createRelay, createRelayLimiter, createSpendLedger, fileStore, promptRules, refuseBody, usageReader, usd, type SpendStore } from '../infra/appservice/claudeRelay.mjs';
import { createHandler } from '../infra/appservice/server.mjs';
import * as ocr from '../api/src/ocrHandler.js';
import { AI_DEFAULTS, AiError, CONNECTION_TEST_SYSTEM, CONNECTION_TEST_TOKENS, RELAY_KEY_PLACEHOLDER, SITE_TASKS, type AiReply, type AiRequest, callClaude, effortFor, maxTokensFor, viaRelay } from '../src/engine/ai/claude';
import { SITE_PROMPTS } from '../src/engine/ai/relayPrompts';
import { ASK_SYSTEM, CaseCorpus, FIND_SYSTEM, askDocuments, findValues } from '../src/engine/ai/tasks';
import type { CorpusPage } from '../src/engine/ai/corpus';
import type { SourceDocument } from '../src/engine/types';
import { SITE_RELAY, probeRelay, readerOf, relayStatus } from '../src/app/ai/settings';
import { IMAGE_SYSTEM } from '../src/engine/ai/second';
import { relayPromptFile } from '../scripts/relay-prompts';
import { startMockApi, type MockApi } from '../src/cli/standInApi';

const KEY = 'sk-ant-made-up-relay-key';
const SITE = 'https://aureka-veriipo.azurewebsites.net';
const PROMPTS = relayPromptFile(SITE_PROMPTS).prompts;
const RULES = promptRules(PROMPTS);
const CONFIG = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../infra/azure/staticwebapp.config.json'), 'utf8'));

let api: MockApi;
beforeAll(async () => {
  api = await startMockApi(() => ({ kind: 'reply', blocks: [{ text: 'Made-up answer from the stand-in.' }] }));
});
afterAll(async () => {
  await api.close();
});

/** fetch as the relay calls it, sent to the stand-in instead of Anthropic; the addresses asked for are kept */
function upstream(asked: string[] = []) {
  return (url: string, init: RequestInit) => {
    asked.push(url);
    return fetch(url.replace('https://api.anthropic.com', api.url), init);
  };
}

/** The App Service server with the relay; `asBrowser` names the site in Origin as a browser on it would. */
async function serve(opts: { env?: Record<string, string>; fetch?: (u: string, i: RequestInit) => Promise<Response>; limits?: typeof RELAY_LIMITS; keepAliveMs?: number; asBrowser?: string | null; store?: SpendStore } = {}) {
  const relay = createRelay({ env: opts.env ?? { ANTHROPIC_API_KEY: KEY }, fetch: (opts.fetch ?? upstream()) as typeof fetch, prompts: PROMPTS, limits: opts.limits, keepAliveMs: opts.keepAliveMs, store: opts.store ?? {} });
  const handler = createHandler({ root: __dirname, config: CONFIG, ocr, relay });
  const server = http.createServer((req, res) => {
    if (opts.asBrowser && !req.headers.origin) req.headers.origin = opts.asBrowser;
    handler(req, res);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${RELAY_PATH}`;
  return {
    url,
    close: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
      }),
  };
}

const goodBody = (extra: Record<string, unknown> = {}) => ({
  model: 'claude-opus-5-5',
  max_tokens: SITE_TASKS.find.outputTokens,
  thinking: { type: 'adaptive' },
  output_config: { effort: 'high' },
  system: FIND_SYSTEM,
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Made-up question about a made-up page' }] }],
  stream: true,
  ...extra,
});

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${url}/v1/messages?beta=true`, { method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'x-api-key': 'typed-in-the-page', ...headers }, body: JSON.stringify(body) });

describe('the sites’ connection to Claude', () => {
  it('says whether it is set up, and never shows the key', async () => {
    const off = await serve({ env: {} });
    const on = await serve();
    try {
      expect(await (await fetch(`${off.url}/status`, { headers: { origin: SITE } })).json()).toEqual({ ok: false, models: ['claude-opus-5-5'], efforts: ['low', 'medium', 'high'] });
      const r = await fetch(`${on.url}/status`, { headers: { origin: SITE } });
      const text = await r.text();
      expect(JSON.parse(text).ok).toBe(true);
      expect(text).not.toContain(KEY);
      expect(r.headers.get('access-control-allow-origin')).toBe(SITE);
      // a request on a site that is not set up is refused before anything is sent
      const n = api.requests.length;
      expect((await post(off.url, goodBody())).status).toBe(503);
      expect(api.requests.length).toBe(n);
    } finally {
      await off.close();
      await on.close();
    }
  });

  it("passes the web app's request on with the site's key, and streams the answer back; the page needs no key", async () => {
    const asked: string[] = [];
    const s = await serve({ fetch: upstream(asked), asBrowser: SITE });
    try {
      const settings = { baseUrl: AI_DEFAULTS.baseUrl, model: 'claude-opus-5-5', apiKey: '', relay: s.url, effort: 'high' as const };
      expect(viaRelay(settings)).toBe(s.url);
      const n = api.requests.length;
      const reply = await callClaude(settings, { task: 'find', system: FIND_SYSTEM, content: [{ type: 'text', text: 'Made-up question about a made-up page' }] });
      expect(reply.text).toBe('Made-up answer from the stand-in.');
      const got = api.requests[n];
      expect(asked[0]).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages(\?beta=true)?$/);
      expect(got.headers['x-api-key']).toBe(KEY);
      expect(JSON.stringify(got.headers)).not.toContain(RELAY_KEY_PLACEHOLDER);
      expect(got.headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
      expect([got.body.model, got.body.output_config, got.body.system === FIND_SYSTEM]).toEqual(['claude-opus-5-5', { effort: 'high' }, true]);
    } finally {
      await s.close();
    }
  });

  it('uses the site connection only with no key typed and on Anthropic’s address; with neither a key nor a connection nothing is sent', async () => {
    expect(viaRelay({ baseUrl: AI_DEFAULTS.baseUrl, model: 'm', apiKey: 'sk-typed', relay: 'https://relay.example' })).toBe(null);
    expect(viaRelay({ baseUrl: 'https://gateway.bank.example', model: 'm', apiKey: '', relay: 'https://relay.example' })).toBe(null);
    expect(viaRelay({ baseUrl: AI_DEFAULTS.baseUrl, model: 'm', apiKey: ' ', relay: null })).toBe(null);
    await expect(callClaude({ baseUrl: AI_DEFAULTS.baseUrl, model: 'claude-opus-5-5', apiKey: '', relay: null }, { system: FIND_SYSTEM, content: [] })).rejects.toMatchObject({ kind: 'no-key' });
  });

  it('refuses what the web app never sends, and requests from other sites', async () => {
    const s = await serve();
    try {
      const n = api.requests.length;
      const refused = [
        goodBody({ tools: [{ name: 'made_up', input_schema: { type: 'object' } }] }),
        goodBody({ model: 'claude-made-up-model' }),
        goodBody({ stream: false }),
        goodBody({ system: 'You are a general assistant.' }),
        goodBody({ max_tokens: 64001 }),
        goodBody({ thinking: { type: 'enabled', budget_tokens: 1000 } }),
        goodBody({ output_config: { effort: 'high', format: { type: 'json_schema' } } }),
        goodBody({ messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }] }, { role: 'assistant', content: [{ type: 'text', text: 'b' }] }] }),
        goodBody({ messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'y' }] }] }),
      ];
      for (const b of refused) {
        const r = await post(s.url, b);
        expect(r.status).toBe(400);
        expect((await r.json()).error.type).toBe('invalid_request_error');
      }
      expect((await post(s.url, goodBody(), { 'anthropic-beta': 'made-up-beta-2026-01-01' })).status).toBe(400);
      expect((await post(s.url, goodBody(), { origin: 'https://made-up.example' })).status).toBe(403);
      const noOrigin = await fetch(`${s.url}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(goodBody()) });
      expect(noOrigin.status).toBe(403);
      expect((await fetch(`${s.url}/v1/messages`, { method: 'OPTIONS', headers: { origin: 'https://made-up.example', 'access-control-request-method': 'POST' } })).status).toBe(403);
      const pre = await fetch(`${s.url}/v1/messages`, { method: 'OPTIONS', headers: { origin: SITE, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-api-key,anthropic-version' } });
      expect([pre.status, pre.headers.get('access-control-allow-origin'), pre.headers.get('access-control-allow-headers')]).toEqual([204, SITE, 'content-type,x-api-key,anthropic-version']);
      expect(api.requests.length).toBe(n);
      // and one the web app does send goes through
      const ok = await post(s.url, goodBody());
      expect(ok.status).toBe(200);
      await ok.text();
      expect(api.requests.length).toBe(n + 1);
    } finally {
      await s.close();
    }
  });

  it('limits use per computer and per day, and tells the page not to retry', async () => {
    let t = Date.UTC(2026, 0, 5, 10, 0, 7);
    const lim = createRelayLimiter({ ...RELAY_LIMITS, perCallerPerHour: 2, perCallerAtOnce: 1, perDay: 3 }, () => t);
    type Place = { ok: true; count: () => { ok: boolean }; release: () => void };
    const use = (who: string) => {
      const p = lim.take(who) as Place;
      const counted = p.count().ok;
      p.release();
      return counted;
    };
    const a = lim.take('made-up-a') as Place;
    expect(a.ok).toBe(true);
    expect(lim.take('made-up-a').ok).toBe(false); // one at a time
    expect(a.count().ok).toBe(true);
    a.release();
    expect(use('made-up-a')).toBe(true);
    expect(use('made-up-a')).toBe(false); // two an hour
    t += 3_600_011;
    expect(use('made-up-a')).toBe(true);
    expect(use('made-up-b')).toBe(false); // three a day, across computers
    t += 86_400_013;
    expect(use('made-up-b')).toBe(true);

    const s = await serve({ limits: { ...RELAY_LIMITS, perCallerPerHour: 1 } });
    try {
      const first = await post(s.url, goodBody());
      await first.text();
      const second = await post(s.url, goodBody());
      expect([second.status, second.headers.get('x-should-retry')]).toEqual([429, 'false']);
    } finally {
      await s.close();
    }
  });

  it('keeps a long answer alive with comment lines, only between two events', async () => {
    const enc = new TextEncoder();
    const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
    const slow = async () =>
      new Response(
        new ReadableStream({
          async start(c) {
            c.enqueue(enc.encode('event: ping\ndata: {"type":"ping"}\n\n'));
            await wait(160);
            c.enqueue(enc.encode('event: ping\ndata:'));
            await wait(160);
            c.enqueue(enc.encode(' {"type":"ping"}\n\n'));
            c.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    const s = await serve({ fetch: slow, keepAliveMs: 40 });
    try {
      const text = await (await post(s.url, goodBody())).text();
      expect(text.startsWith('event: ping\ndata: {"type":"ping"}\n\n: keep-alive\n\n')).toBe(true);
      expect(text.split('event: ping\ndata:')[2]).toBe(' {"type":"ping"}\n\n');
    } finally {
      await s.close();
    }
  });

  it('stops the model when the page stops the request', async () => {
    let signal: AbortSignal | undefined;
    const never = async (_u: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('event: message_start\ndata: {}\n\n'));
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    };
    const s = await serve({ fetch: never });
    try {
      const stop = new AbortController();
      const r = await fetch(`${s.url}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', origin: SITE }, body: JSON.stringify(goodBody()), signal: stop.signal });
      const reader = r.body!.getReader();
      await reader.read();
      stop.abort();
      for (let i = 0; i < 50 && !signal?.aborted; i++) await new Promise((ok) => setTimeout(ok, 10));
      expect(signal?.aborted).toBe(true);
    } finally {
      await s.close();
    }
  });

  it("passes on only the web app's own system prompts, and the hash file on the server matches the code", () => {
    const file = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../infra/appservice/claude-prompts.json'), 'utf8'));
    expect(file).toEqual(relayPromptFile(SITE_PROMPTS));
    const allowed = promptRules(file.prompts);
    for (const p of SITE_PROMPTS) expect(refuseBody(goodBody({ system: p.system, max_tokens: p.maxOutputTokens, output_config: { effort: p.efforts[0] } }), allowed)).toBe(null);
    expect(refuseBody(goodBody({ system: `${FIND_SYSTEM} ` }), allowed)).toMatch(/system prompt/);
  });

  it('counts each computer once, as the platform names it', () => {
    expect(callerOf({ 'x-forwarded-for': '203.0.113.9:51234' })).toBe('203.0.113.9');
    expect(callerOf({ 'x-forwarded-for': '198.51.100.7, 203.0.113.9:51234' })).toBe('203.0.113.9');
    expect(callerOf({ 'x-forwarded-for': '[2001:db8::7]:443' })).toBe('2001:db8:0:0::/64');
    expect(callerOf({ 'x-forwarded-for': '2001:db8::7' })).toBe('2001:db8:0:0::/64');
    expect(callerOf({}, '127.0.0.1')).toBe('127.0.0.1');
  });
});

// What the security review of the relay found (15 Dec 2026): each test fails on the relay before it.
describe('the sites’ connection to Claude: spend, shapes and load', () => {
  const allows = { models: ['claude-opus-5-5'], efforts: ['low', 'medium', 'high'] as ('low' | 'medium' | 'high')[] };

  it("holds each request's likely cost, counts what the answer used, and stops at the day's and the caller's budget; a restart keeps the day", () => {
    let t = Date.UTC(2026, 0, 5, 10, 0, 7);
    let saved: { key: string; usd: number } | null = null;
    const store: SpendStore = { load: () => saved, save: (v) => void (saved = v) };
    const limits = { ...RELAY_LIMITS, usdPerDay: 1.07, usdPerCallerPerHour: 0.83 };
    const ledger = createSpendLedger(limits, () => t, store);
    const a = ledger.hold('made-up-a', 0.36);
    expect(a.ok).toBe(true);
    expect(ledger.hold('made-up-a', 0.51).ok).toBe(false); // the caller's hour (the day has room)
    const b = ledger.hold('made-up-b', 0.41);
    expect(b.ok).toBe(true);
    expect(ledger.hold('made-up-c', 0.33).ok).toBe(false); // the day, across callers
    (a as { settle: (u: number) => void }).settle(0.13);
    (b as { settle: (u: number) => void }).settle(0.28);
    expect(ledger.spentToday()).toBeCloseTo(0.41, 9);
    expect(saved).toEqual({ key: '2026-01-05', usd: expect.closeTo(0.41, 9) });
    // a restart on the same day starts from what was saved; the next day starts at zero
    expect(createSpendLedger(limits, () => t, store).spentToday()).toBeCloseTo(0.41, 9);
    expect(createSpendLedger(limits, () => t, store).hold('made-up-d', 0.7).ok).toBe(false);
    t += 86_400_013;
    expect(createSpendLedger(limits, () => t, store).hold('made-up-d', 0.7).ok).toBe(true);
  });

  it('reads the tokens the answer used from its events, wherever the chunks break', () => {
    const r = usageReader();
    const text = 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1234,"output_tokens":1}}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"\\"type\\":\\"message_delta\\",\\"usage\\":{\\"output_tokens\\":999999}"}}\n\nevent: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":56}}\n\n';
    for (let i = 0; i < text.length; i += 7) r.push(text.slice(i, i + 7));
    expect(r.seen).toEqual({ input: 1234, output: 56, started: true, final: true });
  });

  it("refuses a request once the day's budget is used, counting what the answers said", async () => {
    api.handle(() => ({ kind: 'reply', blocks: [{ text: 'Made-up answer from the stand-in.' }], inputTokens: 260_000 }));
    let saved: { key: string; usd: number } | null = null;
    const s = await serve({ limits: { ...RELAY_LIMITS, usdPerDay: 1.2 }, store: { load: () => saved, save: (v) => void (saved = v) } });
    try {
      const first = await post(s.url, goodBody());
      expect(first.status).toBe(200);
      await first.text();
      for (let i = 0; i < 50 && !saved; i++) await new Promise((ok) => setTimeout(ok, 10));
      expect(saved!.usd).toBeGreaterThan(0.99); // 260,000 input tokens at US$4 a million
      const second = await post(s.url, goodBody());
      expect([second.status, second.headers.get('x-should-retry')]).toEqual([429, 'false']);
      expect((await second.json()).error.message).toMatch(/budget for today/);
    } finally {
      api.handle(() => ({ kind: 'reply', blocks: [{ text: 'Made-up answer from the stand-in.' }] }));
      await s.close();
    }
  });

  it('passes on only the block shapes the app writes, within each task’s limits', () => {
    const doc = (source: unknown) => ({ type: 'document', source, title: 'S1 Prospectus, page 3', citations: { enabled: true } });
    const img = (source: unknown, extra = {}) => ({ type: 'image', source, ...extra });
    const png = { type: 'base64', media_type: 'image/png', data: 'bWFkZS11cA==' };
    const msg = (content: unknown[], extra = {}) => goodBody({ messages: [{ role: 'user', content }], ...extra });
    const refused = [
      msg([doc({ type: 'url', url: 'https://made-up.example/a.pdf' })]),
      msg([doc({ type: 'file', file_id: 'file_made_up' })]),
      msg([img({ type: 'url', url: 'https://made-up.example/a.png' })], { system: IMAGE_SYSTEM, max_tokens: SITE_TASKS.image.outputTokens }),
      msg([{ type: 'text', text: 'a', cache_control: { type: 'ephemeral', ttl: '1h' } }]),
      msg([doc({ type: 'text', media_type: 'text/plain', data: 'a' }), img(png)]), // no images on a text task
      msg(Array.from({ length: 5 }, () => img(png)), { system: IMAGE_SYSTEM, max_tokens: SITE_TASKS.image.outputTokens }),
      msg([{ type: 'text', text: 'x'.repeat(650_001) }]),
      goodBody({ output_config: { effort: 'max' } }),
      goodBody({ system: CONNECTION_TEST_SYSTEM }), // the connection test may not ask for the find task's output
      msg([{ type: 'text', text: 'part 1' }, img(png)], { system: IMAGE_SYSTEM, max_tokens: SITE_TASKS.image.outputTokens + 1 }),
      goodBody({ system: CONNECTION_TEST_SYSTEM, max_tokens: CONNECTION_TEST_TOKENS, output_config: { effort: 'high' } }),
      goodBody({ messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }], name: 'made-up' }] }),
    ];
    for (const b of refused) expect(refuseBody(b, RULES)).not.toBe(null);
    const passed = [
      msg([doc({ type: 'text', media_type: 'text/plain', data: 'Made-up page text' }), { type: 'text', text: 'Made-up question' }]),
      msg([{ type: 'text', text: 'part 1' }, img(png, { transformations: { oversized_image: 'error' } }), { type: 'text', text: 'Made-up fields' }], { system: IMAGE_SYSTEM, max_tokens: SITE_TASKS.image.outputTokens }),
      goodBody({ system: CONNECTION_TEST_SYSTEM, max_tokens: CONNECTION_TEST_TOKENS, output_config: { effort: 'low' }, messages: [{ role: 'user', content: [{ type: 'text', text: 'Connection test' }] }] }),
    ];
    for (const b of passed) expect(refuseBody(b, RULES)).toBe(null);
  });

  it('passes on the request as it checked it, never the bytes as they came, and never follows a redirect', async () => {
    let sent = '';
    const capture = (url: string, init: RequestInit) => {
      sent = String(init.body);
      return fetch(url.replace('https://api.anthropic.com', api.url), init);
    };
    const s = await serve({ fetch: capture });
    // a body that names its fields twice: JSON.parse keeps the second, an API might keep the first
    const twice = `{"system":"You are a made-up general assistant.","model":"claude-made-up-model","max_tokens":128000,${JSON.stringify(goodBody()).slice(1)}`;
    try {
      const r = await fetch(`${s.url}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', origin: SITE }, body: twice });
      expect(r.status).toBe(200);
      await r.text();
      expect(sent).not.toContain('made-up general assistant');
      expect(sent).not.toContain('claude-made-up-model');
      expect(JSON.parse(sent)).toEqual(goodBody());
    } finally {
      await s.close();
    }

    // Anthropic's address answering with a redirect: the key is not carried on to it
    const trapped: string[] = [];
    const trap = http.createServer((req, res) => {
      trapped.push(String(req.headers['x-api-key'] ?? ''));
      res.end('{}');
    });
    await new Promise<void>((ok) => trap.listen(0, '127.0.0.1', ok));
    const bounce = http.createServer((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${(trap.address() as AddressInfo).port}/v1/messages` });
      res.end();
    });
    await new Promise<void>((ok) => bounce.listen(0, '127.0.0.1', ok));
    const r2 = await serve({ fetch: (url, init) => fetch(url.replace('https://api.anthropic.com', `http://127.0.0.1:${(bounce.address() as AddressInfo).port}`), init) });
    try {
      const r = await post(r2.url, goodBody());
      expect(r.status).toBe(502);
      expect(trapped).toEqual([]);
    } finally {
      await r2.close();
      await new Promise<void>((ok) => trap.close(() => ok()));
      await new Promise<void>((ok) => bounce.close(() => ok()));
    }
  });

  it('refuses a body larger than it takes before reading it, counts a request before its body arrives, and gives up on a slow one', async () => {
    const s = await serve({ limits: { ...RELAY_LIMITS, perCallerAtOnce: 1, bodyTimeoutMs: 300 } });
    const { hostname, port, pathname } = new URL(`${s.url}/v1/messages`);
    const open = (length: number, body = '') =>
      new Promise<{ status: number; ms: number }>((ok, fail) => {
        const t0 = Date.now();
        const req = http.request({ hostname, port, path: pathname, method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'content-length': String(length) } }, (res) => {
          res.resume();
          ok({ status: res.statusCode ?? 0, ms: Date.now() - t0 });
        });
        req.on('error', fail);
        req.flushHeaders();
        if (body) req.write(body);
      });
    try {
      // declared larger than the limit: refused at once, nothing read
      const large = await open(RELAY_LIMITS.maxBodyBytes + 1);
      expect(large.status).toBe(413);
      expect(large.ms).toBeLessThan(250);
      // a body that never finishes holds the caller's one place; the next request is refused, and
      // the slow one is given up after the body timeout
      const slow = open(1000, '{"model":');
      await new Promise((ok) => setTimeout(ok, 50));
      const next = await post(s.url, goodBody());
      // a full house is worth another try in a few seconds
      expect([next.status, next.headers.get('x-should-retry'), next.headers.get('retry-after')]).toEqual([429, 'true', '5']);
      expect((await slow).status).toBe(408);
    } finally {
      await s.close();
    }
  });

  it('tells the page when the answer breaks off between two events', async () => {
    const enc = new TextEncoder();
    const breaks = async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(enc.encode('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":1}}}\n\n'));
            setTimeout(() => c.error(new Error('made-up network failure')), 20);
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    const s = await serve({ fetch: breaks });
    try {
      const text = await (await post(s.url, goodBody())).text();
      expect(text).toMatch(/event: error\ndata: \{"type":"error","error":\{"type":"api_error","message":"The answer from Anthropic broke off[^"]*"\}\}\n\n$/);
    } finally {
      await s.close();
    }
  });

  it('counts a caller by the address the platform names, and an IPv6 caller by its network', () => {
    expect(callerOf({ 'client-ip': '203.0.113.5:4711', 'x-forwarded-for': '198.51.100.1, 198.51.100.2' })).toBe('203.0.113.5');
    expect(callerOf({ 'client-ip': '[2001:db8:1:2:aaaa::1]:443' })).toBe('2001:db8:1:2::/64');
    expect(callerOf({ 'client-ip': '2001:db8:1:2:bbbb::9' })).toBe(callerOf({ 'client-ip': '2001:db8:1:2:aaaa::1' }));
    expect(callerOf({ 'client-ip': '::ffff:203.0.113.5' })).toBe('203.0.113.5');
  });

  it('sends a request through the site’s connection only on a model it takes, and at most at the effort it runs', async () => {
    const s = { baseUrl: AI_DEFAULTS.baseUrl, model: 'claude-opus-5-5', apiKey: '', relay: 'https://relay.example', relayAllows: allows };
    expect(viaRelay(s)).toBe('https://relay.example');
    expect(viaRelay({ ...s, model: 'claude-made-up-model' })).toBe(null);
    expect(effortFor({ ...s, effort: 'max' })).toBe('high');
    expect(effortFor({ ...s, effort: 'medium' })).toBe('medium');
    expect(effortFor({ ...s, apiKey: 'sk-typed', effort: 'max' })).toBe('max');
    // the connection test goes through with the small output the relay allows it
    const r = await serve({ asBrowser: SITE });
    try {
      const n = api.requests.length;
      await callClaude({ ...s, relay: r.url, effort: 'low' }, { system: CONNECTION_TEST_SYSTEM, content: [{ type: 'text', text: 'Connection test' }], maxTokens: CONNECTION_TEST_TOKENS });
      expect([api.requests[n].body.max_tokens, api.requests[n].body.output_config]).toEqual([CONNECTION_TEST_TOKENS, { effort: 'low' }]);
      // a request at effort max is sent at high, which the relay takes, with the output its task may use there
      await callClaude({ ...s, relay: r.url, effort: 'max' }, { task: 'find', system: FIND_SYSTEM, content: [{ type: 'text', text: 'Made-up question about a made-up page' }] });
      expect([api.requests[n + 1].body.output_config, api.requests[n + 1].body.max_tokens]).toEqual([{ effort: 'high' }, SITE_TASKS.find.outputTokens]);
    } finally {
      await r.close();
    }
  });
});

describe('the sites’ connection to Claude: what an independent review found', () => {
  const allows = { models: ['claude-opus-5-5'], efforts: ['low', 'medium', 'high'] as ('low' | 'medium' | 'high')[] };
  const site = { baseUrl: AI_DEFAULTS.baseUrl, model: 'claude-opus-5-5', apiKey: '', relay: 'https://relay.example', relayAllows: allows };

  it('counts an answer the page stopped reading before it said what it used at the most it could have cost', async () => {
    const enc = new TextEncoder();
    const events = [
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1000,"output_tokens":1}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Made-up answer."}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    ];
    // the answer stops before its message_delta, the event that says how much output it used
    const stopsShort = async (_u: string, init: RequestInit) =>
      new Response(
        new ReadableStream({
          start(c) {
            for (const e of events) c.enqueue(enc.encode(e));
            init.signal?.addEventListener('abort', () => c.error(new Error('stopped')));
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    let saved: { key: string; usd: number } | null = null;
    const s = await serve({ fetch: stopsShort, store: { load: () => saved, save: (v) => void (saved = v) } });
    try {
      const { hostname, port, pathname } = new URL(`${s.url}/v1/messages`);
      const body = JSON.stringify(goodBody());
      await new Promise<void>((ok) => {
        const req = http.request({ hostname, port, path: pathname, method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'content-length': String(Buffer.byteLength(body)) } }, (res) => {
          let text = '';
          res.on('data', (c) => {
            text += c;
            if (text.includes('content_block_stop')) {
              req.destroy();
              ok();
            }
          });
        });
        req.on('error', () => {});
        req.end(body);
      });
      for (let i = 0; i < 100 && !saved; i++) await new Promise((ok) => setTimeout(ok, 10));
      expect(saved!.usd).toBeCloseTo(usd(RELAY_LIMITS, 1000, SITE_TASKS.find.outputTokens), 9);
    } finally {
      await s.close();
    }
  });

  it('holds all the output a request asks for while it runs', async () => {
    // the find task's 24,000 output tokens can cost US$0.48 at list prices: more than a caller's US$0.42
    const s = await serve({ limits: { ...RELAY_LIMITS, usdPerCallerPerHour: 0.42 } });
    try {
      const big = await post(s.url, goodBody());
      expect(big.status).toBe(429);
      expect((await big.json()).error.message).toMatch(/last hour/);
      const small = await post(s.url, goodBody({ max_tokens: 4000 }));
      expect(small.status).toBe(200);
      await small.text();
    } finally {
      await s.close();
    }
  });

  it('counts only the requests it passes on against the day', async () => {
    const s = await serve({ limits: { ...RELAY_LIMITS, perDay: 2 } });
    try {
      for (let i = 0; i < 3; i++) expect((await post(s.url, goodBody({ model: 'claude-made-up-model' }))).status).toBe(400);
      const ok = await post(s.url, goodBody());
      expect(ok.status).toBe(200);
      await ok.text();
    } finally {
      await s.close();
    }
  });

  it('reads a body that keeps arriving on a slow line, and gives up on one that stops', async () => {
    const s = await serve({ limits: { ...RELAY_LIMITS, bodyTimeoutMs: 300, bodyBytesPerSecond: 500, bodyIdleMs: 200 } });
    const { hostname, port, pathname } = new URL(`${s.url}/v1/messages`);
    const send = (parts: string[], gapMs: number, length?: number) =>
      new Promise<number>((ok, fail) => {
        const req = http.request({ hostname, port, path: pathname, method: 'POST', headers: { 'content-type': 'application/json', origin: SITE, 'content-length': String(length ?? Buffer.byteLength(parts.join(''))) } }, (res) => {
          res.resume();
          ok(res.statusCode ?? 0);
        });
        req.on('error', fail);
        req.flushHeaders();
        parts.forEach((p, i) => setTimeout(() => req.write(p), i * gapMs));
      });
    try {
      const body = JSON.stringify(goodBody());
      const parts = Array.from({ length: 6 }, (_, i) => body.slice(Math.floor((i * body.length) / 6), Math.floor(((i + 1) * body.length) / 6)));
      // six parts 100 ms apart: longer than the 300 ms base, within what its size allows, no pause over 200 ms
      expect(await send(parts, 100)).toBe(200);
      // a body that stops: given up after the pause, long before what its size would allow
      const t0 = Date.now();
      expect(await send([body.slice(0, 20)], 0, body.length)).toBe(408);
      expect(Date.now() - t0).toBeLessThan(1000);
    } finally {
      await s.close();
    }
  });

  it('lets the page try again when the connection is busy, and reads its answers as the kinds they are', async () => {
    for (const [status, type, kind] of [
      [503, 'overloaded_error', 'server'],
      [408, 'invalid_request_error', 'timeout'],
      [413, 'request_too_large', 'permission'],
      [429, 'rate_limit_error', 'rate-limit'],
    ] as const) {
      const srv = http.createServer((_q, res) => {
        res.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false' });
        res.end(JSON.stringify({ type: 'error', error: { type, message: 'Made-up refusal.' } }));
      });
      await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
      try {
        const e = await callClaude({ ...site, relay: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, effort: 'low' }, { task: 'connection-test', system: CONNECTION_TEST_SYSTEM, content: [{ type: 'text', text: 'Connection test' }], maxTokens: CONNECTION_TEST_TOKENS }).catch((x: unknown) => x);
        expect([e instanceof AiError, (e as AiError).kind], String(status)).toEqual([true, kind]);
      } finally {
        srv.closeAllConnections();
        await new Promise<void>((ok) => srv.close(() => ok()));
      }
    }
  });

  it('takes the last address a header gives, and an IPv6 address written with its port', () => {
    expect(callerOf({ 'client-ip': '198.51.100.7, 203.0.113.5:4711' })).toBe('203.0.113.5');
    expect(callerOf({ 'x-forwarded-for': '198.51.100.7, 203.0.113.5:4711' })).toBe('203.0.113.5');
    expect(callerOf({ 'client-ip': '2001:db8:1:2::9:51234' })).toBe('2001:db8:1:2::/64');
    expect(callerOf({ 'client-ip': '2001:db8:1:2:3:4:5:6:4711' })).toBe('2001:db8:1:2::/64');
  });

  it('saves the day’s spend in the background, the latest last, and logs a save that fails', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veriipo-relay-'));
    try {
      const logs: string[] = [];
      const store = fileStore(path.join(dir, 'a', 'spend.json'), (m) => void logs.push(m));
      void store.save!({ key: '2026-01-05', usd: 0.27 });
      await store.save!({ key: '2026-01-05', usd: 0.53 });
      expect(store.load!()).toEqual({ key: '2026-01-05', usd: 0.53 });
      // a file where its folder should be: the save does not throw, and says why it failed
      const blocked = fileStore(path.join(dir, 'a', 'spend.json', 'under-a-file.json'), (m) => void logs.push(m));
      let saving: unknown;
      expect(() => (saving = blocked.save!({ key: '2026-01-05', usd: 1 }))).not.toThrow();
      await saving;
      expect(logs).toEqual([expect.stringMatching(/could not be saved/)]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps each request within its task’s limits on text and output, by its best-ranked pages', async () => {
    const docs = [{ docId: 'made-up-rhp', confidentiality: 'PUBLIC', title: 'made-up', docType: 'RHP', versionLabel: 'v1', hierarchyRank: 1 } as SourceDocument];
    const long = (n: number) => `Made-up offer page ${n} about the made-up price band. ${'Filler words of a made-up long page. '.repeat(3150)}`;
    const pages: CorpusPage[] = Array.from({ length: 6 }, (_, i) => ({ docId: 'made-up-rhp', page: i + 1, text: long(i + 1), boxes: null }));
    const corpus = new CaseCorpus(pages, docs);
    const seen: AiRequest[] = [];
    const stub = async (req: AiRequest): Promise<AiReply> => {
      seen.push(req);
      return { blocks: [{ text: 'Made-up answer.', citations: [] }], text: 'Made-up answer.', model: 'stub', requestedModel: 'stub', fallback: false, stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } };
    };
    const sent = (req: AiRequest) =>
      req.system.length +
      req.content.reduce((n, b) => {
        if (b.type === 'document') return n + (b.source as { data: string }).data.length + String(b.title ?? '').length + String(b.context ?? '').length;
        return n + (b.type === 'text' ? b.text.length : 0);
      }, 0);
    const docsIn = (req: AiRequest) => req.content.filter((b) => b.type === 'document').length;

    const asked = await askDocuments(corpus, 'What is the made-up price band?', stub);
    expect(seen[0].task).toBe('ask');
    expect(sent(seen[0])).toBeLessThanOrEqual(SITE_TASKS.ask.inputChars);
    expect([docsIn(seen[0]), asked.pages.length]).toEqual([2, 2]);
    expect(asked.pages.map((p) => p.page)).toEqual(seen[0].content.flatMap((b) => (b.type === 'document' ? [Number(/page (\d+)/.exec(String(b.title))![1])] : [])));

    const field = { id: 'made-up-field', fieldKey: 'cap.preIssueShares', label: 'Made-up field', period: null, unit: 'shares' } as never;
    const hits = pages.map((p, i) => ({ docId: p.docId, page: p.page, score: 6 - i }));
    const [found] = await findValues(corpus, pages, hits, [field], stub);
    expect(seen[1].task).toBe('find');
    expect(sent(seen[1])).toBeLessThanOrEqual(SITE_TASKS.find.inputChars);
    expect([docsIn(seen[1]), found.pages.length]).toEqual([5, 5]);
    await findValues(corpus, pages, hits, [field, { ...(field as object), id: 'made-up-other' } as never], stub);
    expect(seen[2].task).toBe('find-many');

    // through the site's connection the output asked for is the task's; with a key of one's own, all of it
    expect(maxTokensFor(site, { task: 'ask' })).toBe(SITE_TASKS.ask.outputTokens);
    expect(maxTokensFor({ ...site, apiKey: 'sk-typed' }, { task: 'ask' })).toBe(64000);
  });

  it('answers only the two Azure sites: the Netlify copy is no longer one of them', async () => {
    const s = await serve();
    try {
      const netlify = await post(s.url, goodBody(), { origin: 'https://veriipo.netlify.app' });
      expect([netlify.status, netlify.headers.get('access-control-allow-origin')]).toEqual([403, null]);
      for (const origin of ['https://aureka-veriipo.azurewebsites.net', 'https://nice-flower-027e24600.3.azurestaticapps.net']) {
        const r = await post(s.url, goodBody(), { origin });
        expect([r.status, r.headers.get('access-control-allow-origin')], origin).toEqual([200, origin]);
        await r.text();
      }
    } finally {
      await s.close();
    }
  });

  it('records the effort the requests were sent at, and asks a sleeping connection again', async () => {
    expect(readerOf({ ...site, effort: 'max' })).toEqual({ reader: 'model', effort: 'high' });
    expect(readerOf({ ...site, apiKey: 'sk-typed', effort: 'max' })).toEqual({ reader: 'model', effort: 'max' });
    const waits: number[] = [];
    let tries = 0;
    const st = await probeRelay(
      async () => {
        if (tries++ < 2) throw new Error('asleep');
        return { ok: true, models: ['claude-opus-5-5'], efforts: ['low', 'high', 'made-up'] };
      },
      async (ms) => void waits.push(ms),
      [5, 20, 60],
    );
    expect(st).toEqual({ relay: SITE_RELAY, allows: { models: ['claude-opus-5-5'], efforts: ['low', 'high'] } });
    expect(waits).toEqual([5, 20]);
    expect(await probeRelay(async () => Promise.reject(new Error('down')), async () => {}, [1, 1])).toBe(null);
    expect(relayStatus({ ok: false })).toBe(null);
  });
});
