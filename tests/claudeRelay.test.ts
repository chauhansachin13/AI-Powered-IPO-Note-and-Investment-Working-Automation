// The sites' own connection to Claude (infra/appservice/claudeRelay.mjs): the key stays on the
// server, only the web app's own requests are passed on, use is limited, a long answer is kept
// alive, and a stopped request stops the model. Run against the stand-in API with a made-up key;
// nothing is sent to Anthropic.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RELAY_LIMITS, RELAY_PATH, callerOf, createRelay, createRelayLimiter, promptHash, refuseBody } from '../infra/appservice/claudeRelay.mjs';
import { createHandler } from '../infra/appservice/server.mjs';
import * as ocr from '../api/src/ocrHandler.js';
import { AI_DEFAULTS, RELAY_KEY_PLACEHOLDER, callClaude, viaRelay } from '../src/engine/ai/claude';
import { SITE_PROMPTS } from '../src/engine/ai/relayPrompts';
import { FIND_SYSTEM } from '../src/engine/ai/tasks';
import { relayPromptFile } from '../scripts/relay-prompts';
import { startMockApi, type MockApi } from '../src/cli/standInApi';

const KEY = 'sk-ant-made-up-relay-key';
const SITE = 'https://veriipo.netlify.app';
const PROMPTS = SITE_PROMPTS.map(promptHash);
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
async function serve(opts: { env?: Record<string, string>; fetch?: (u: string, i: RequestInit) => Promise<Response>; limits?: typeof RELAY_LIMITS; keepAliveMs?: number; asBrowser?: string | null } = {}) {
  const relay = createRelay({ env: opts.env ?? { ANTHROPIC_API_KEY: KEY }, fetch: (opts.fetch ?? upstream()) as typeof fetch, prompts: PROMPTS, limits: opts.limits, keepAliveMs: opts.keepAliveMs });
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
  max_tokens: 64000,
  thinking: { type: 'adaptive' },
  output_config: { effort: 'max' },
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
      expect(await (await fetch(`${off.url}/status`, { headers: { origin: SITE } })).json()).toEqual({ ok: false, models: ['claude-opus-5-5'] });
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
      const settings = { baseUrl: AI_DEFAULTS.baseUrl, model: 'claude-opus-5-5', apiKey: '', relay: s.url, effort: 'max' as const };
      expect(viaRelay(settings)).toBe(s.url);
      const n = api.requests.length;
      const reply = await callClaude(settings, { system: FIND_SYSTEM, content: [{ type: 'text', text: 'Made-up question about a made-up page' }] });
      expect(reply.text).toBe('Made-up answer from the stand-in.');
      const got = api.requests[n];
      expect(asked[0]).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages(\?beta=true)?$/);
      expect(got.headers['x-api-key']).toBe(KEY);
      expect(JSON.stringify(got.headers)).not.toContain(RELAY_KEY_PLACEHOLDER);
      expect(got.headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01');
      expect([got.body.model, got.body.output_config, got.body.system === FIND_SYSTEM]).toEqual(['claude-opus-5-5', { effort: 'max' }, true]);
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
        goodBody({ output_config: { effort: 'max', format: { type: 'json_schema' } } }),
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
    const a = lim.take('made-up-a');
    expect(a.ok).toBe(true);
    expect(lim.take('made-up-a').ok).toBe(false); // one at a time
    (a as { release: () => void }).release();
    (lim.take('made-up-a') as { release: () => void }).release();
    expect(lim.take('made-up-a').ok).toBe(false); // two an hour
    t += 3_600_011;
    (lim.take('made-up-a') as { release: () => void }).release();
    expect(lim.take('made-up-b').ok).toBe(false); // three a day, across computers
    t += 86_400_013;
    expect(lim.take('made-up-b').ok).toBe(true);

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
    const allowed = new Set(file.sha256 as string[]);
    for (const p of SITE_PROMPTS) expect(refuseBody(goodBody({ system: p }), allowed)).toBe(null);
    expect(refuseBody(goodBody({ system: `${FIND_SYSTEM} ` }), allowed)).toMatch(/system prompt/);
  });

  it('counts each computer once, as the platform names it', () => {
    expect(callerOf({ 'x-forwarded-for': '203.0.113.9:51234' })).toBe('203.0.113.9');
    expect(callerOf({ 'x-forwarded-for': '198.51.100.7, 203.0.113.9:51234' })).toBe('203.0.113.9');
    expect(callerOf({ 'x-forwarded-for': '[2001:db8::7]:443' })).toBe('2001:db8::7');
    expect(callerOf({ 'x-forwarded-for': '2001:db8::7' })).toBe('2001:db8::7');
    expect(callerOf({}, '127.0.0.1')).toBe('127.0.0.1');
  });
});
