// A local stand-in for the Anthropic Messages API. It speaks the same streaming protocol
// (server-sent events: message_start, content_block_start, text and citation deltas,
// message_delta, message_stop) and the same error bodies, so the real SDK runs unchanged against
// it: the base URL is pointed at this server and a dummy key is used. Whoever starts it scripts
// the replies: the tests (tests/helpers/mockMessagesApi.ts), and the runs of the command line
// tools that have no API key (holdoutAi.ts), which mark their numbers as not measured on a model.

import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockCitation {
  document_index: number;
  cited_text: string;
  start_char_index: number;
  end_char_index: number;
}

export interface MockBlock {
  text: string;
  citations?: MockCitation[];
}

export type MockReply =
  | {
      kind: 'reply';
      blocks: MockBlock[];
      /** a thinking block sent ahead of the text, as adaptive thinking does */
      thinking?: string;
      /** a server-side fallback: the reply is labelled as written by this model */
      fallbackTo?: string;
      stopReason?: 'end_turn' | 'max_tokens' | 'refusal';
      stopDetails?: { type: 'refusal'; category: string | null; explanation: string | null };
      inputTokens?: number;
    }
  | { kind: 'error'; status: number; type: string; message: string };

export interface MockRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
  /** the JSON request body, as sent by the SDK */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export type MockHandler = (req: MockRequest) => MockReply | Promise<MockReply>;

export interface MockApi {
  url: string;
  requests: MockRequest[];
  handle(h: MockHandler): void;
  close(): Promise<void>;
}

const sse = (res: http.ServerResponse, type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...(data as object) })}\n\n`);

function cors(req: http.IncomingMessage, res: http.ServerResponse) {
  res.setHeader('access-control-allow-origin', req.headers.origin ?? '*');
  res.setHeader('access-control-allow-methods', 'POST, OPTIONS');
  res.setHeader('access-control-allow-headers', req.headers['access-control-request-headers'] ?? '*');
  res.setHeader('access-control-expose-headers', 'request-id');
}

function chunks(text: string, size = 12): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out.length ? out : [''];
}

function writeReply(res: http.ServerResponse, model: string, r: Extract<MockReply, { kind: 'reply' }>) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': 'req_mock' });
  const usage = { input_tokens: r.inputTokens ?? 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  sse(res, 'message_start', { message: { id: 'msg_mock', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } });
  let index = 0;
  if (r.thinking !== undefined) {
    sse(res, 'content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } });
    sse(res, 'content_block_delta', { index, delta: { type: 'thinking_delta', thinking: r.thinking } });
    sse(res, 'content_block_delta', { index, delta: { type: 'signature_delta', signature: 'sig_mock' } });
    sse(res, 'content_block_stop', { index });
    index++;
  }
  if (r.fallbackTo) {
    sse(res, 'content_block_start', { index, content_block: { type: 'fallback', from: { model }, to: { model: r.fallbackTo }, trigger: { type: 'refusal', category: null } } });
    sse(res, 'content_block_stop', { index });
    index++;
  }
  let out = 0;
  for (const b of r.blocks) {
    sse(res, 'content_block_start', { index, content_block: { type: 'text', text: '' } });
    for (const c of b.citations ?? []) sse(res, 'content_block_delta', { index, delta: { type: 'citations_delta', citation: { type: 'char_location', document_title: null, ...c } } });
    for (const t of chunks(b.text)) sse(res, 'content_block_delta', { index, delta: { type: 'text_delta', text: t } });
    sse(res, 'content_block_stop', { index });
    out += Math.ceil(b.text.length / 4);
    index++;
  }
  sse(res, 'message_delta', { delta: { stop_reason: r.stopReason ?? 'end_turn', stop_sequence: null, stop_details: r.stopDetails ?? null }, usage: { output_tokens: Math.max(1, out) } });
  sse(res, 'message_stop', {});
  res.end();
}

export async function startMockApi(initial?: MockHandler, port = 0): Promise<MockApi> {
  let handler: MockHandler = initial ?? (() => ({ kind: 'error', status: 500, type: 'api_error', message: 'No reply scripted' }));
  const requests: MockRequest[] = [];
  const server = http.createServer((req, res) => {
    cors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (d) => (raw += d));
    req.on('end', async () => {
      try {
        if (req.method !== 'POST' || !/\/v1\/messages(\?|$)/.test(req.url ?? '')) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: `No route ${req.method} ${req.url}` } }));
          return;
        }
        const body = JSON.parse(raw || '{}');
        const r: MockRequest = { url: req.url ?? '', headers: req.headers, body };
        requests.push(r);
        const reply = await handler(r);
        if (reply.kind === 'error') {
          res.writeHead(reply.status, { 'content-type': 'application/json', 'request-id': 'req_mock', 'x-should-retry': 'false' });
          res.end(JSON.stringify({ type: 'error', error: { type: reply.type, message: reply.message } }));
          return;
        }
        writeReply(res, body.model, reply);
      } catch (e) {
        res.writeHead(500, { 'content-type': 'application/json', 'x-should-retry': 'false' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: String((e as Error).message ?? e) } }));
      }
    });
  });
  await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok));
  const bound = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${bound}`,
    requests,
    handle(h) {
      handler = h;
    },
    close: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
      }),
  };
}

/** The text documents of a request, in order (the pages the model was given). */
export function requestDocuments(r: MockRequest): { title: string; text: string }[] {
  const content = r.body.messages?.[0]?.content ?? [];
  return content.filter((c: { type: string }) => c.type === 'document').map((c: { title: string; source: { data: string } }) => ({ title: c.title, text: c.source.data }));
}

/** The final text instruction of a request: its last text block (a request with page images names each image in a text block before it). */
export function requestPrompt(r: MockRequest): string {
  const content = r.body.messages?.[0]?.content ?? [];
  const texts = content.filter((c: { type: string }) => c.type === 'text');
  return texts.length ? (texts[texts.length - 1] as { text: string }).text : '';
}

/** The images of a request, each with the text block that names it, and the options it was sent with. */
export function requestImages(r: MockRequest): { label: string | null; mediaType: string; data: string; transformations: Record<string, unknown> | null }[] {
  const content: { type: string; text?: string; source?: { media_type: string; data: string }; transformations?: Record<string, unknown> }[] = r.body.messages?.[0]?.content ?? [];
  return content.flatMap((c, i) => {
    if (c.type !== 'image') return [];
    const before = content[i - 1];
    return [{ label: before?.type === 'text' ? before.text ?? null : null, mediaType: c.source?.media_type ?? '', data: c.source?.data ?? '', transformations: c.transformations ?? null }];
  });
}

/**
 * A citation of the first match of `pattern` in the documents of a request, with correct
 * character offsets, as the model would return it. Null when no sent page contains it.
 */
export function cite(r: MockRequest, pattern: RegExp | string, titleIncludes?: string): MockCitation | null {
  const docs = requestDocuments(r);
  for (let i = 0; i < docs.length; i++) {
    if (titleIncludes && !docs[i].title.includes(titleIncludes)) continue;
    const t = docs[i].text;
    let at = -1;
    let len = 0;
    if (typeof pattern === 'string') {
      at = t.indexOf(pattern);
      len = pattern.length;
    } else {
      const m = pattern.exec(t);
      if (m) {
        at = m.index;
        len = m[0].length;
      }
    }
    if (at >= 0) return { document_index: i, cited_text: t.slice(at, at + len), start_char_index: at, end_char_index: at + len };
  }
  return null;
}
