// The language model connection: Claude through the Anthropic TypeScript SDK. The browser calls
// the API directly with the analyst's own key, or a bank gateway set as the base URL. Each call
// is a single message (the retrieved public pages as cited documents, then the instruction) and
// is streamed so long answers do not time out. The model writes words; figures come from the
// documents and the calculation engine, and every reply is checked before anyone can use it.

import type Anthropic from '@anthropic-ai/sdk';

export type AiEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const AI_EFFORTS: AiEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export interface AiSettings {
  baseUrl: string;
  model: string;
  apiKey: string;
  /** how much the model thinks before it answers (models that take it); medium when not set */
  effort?: AiEffort;
  /**
   * The address of a relay that holds an API key on a server (the VeriIPO sites' own connection,
   * infra/appservice/claudeRelay.mjs). Used when no key is set and the API address is Anthropic's:
   * the browser then sends the request there, with no key of its own.
   */
  relay?: string | null;
  /** what the relay said it allows (its /status answer); a model or effort outside it is not sent there */
  relayAllows?: { models: string[]; efforts: AiEffort[] } | null;
}

/** The system prompt of the connection test in the AI settings (the relay passes it on too). */
export const CONNECTION_TEST_SYSTEM = 'This is a connection test. Reply with the single word OK.';
/** The output the connection test may use, its thinking included: a one-word answer at effort low needs little. */
export const CONNECTION_TEST_TOKENS = 4096;

/** What the browser sends as its key to a relay, which replaces it with its own. */
export const RELAY_KEY_PLACEHOLDER = 'held-by-the-site';

/**
 * The relay a request goes through: when no key is set, the address is Anthropic's, a relay is known
 * and it takes the model.
 */
export function viaRelay(s: AiSettings): string | null {
  if (s.apiKey.trim() || !s.relay || !isAnthropicEndpoint(s.baseUrl || AI_DEFAULTS.baseUrl)) return null;
  return !s.relayAllows || s.relayAllows.models.includes(s.model || AI_DEFAULTS.model) ? s.relay : null;
}

/**
 * The effort a request is sent at: the one chosen (medium when none), or through the site's relay,
 * at most the highest the relay allows, since its budget is shared by every visitor.
 */
export function effortFor(s: AiSettings): AiEffort {
  const chosen = s.effort ?? 'medium';
  const allowed = viaRelay(s) ? s.relayAllows?.efforts : undefined;
  if (!allowed?.length || allowed.includes(chosen)) return chosen;
  const below = AI_EFFORTS.slice(0, AI_EFFORTS.indexOf(chosen)).filter((e) => allowed.includes(e));
  return below[below.length - 1] ?? allowed[0];
}

export const AI_DEFAULTS = { baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5' } as const;

/** The output a request may use, its thinking included (max_tokens): the cost limit counts a request in flight at this. */
export const MAX_OUTPUT_TOKENS = 64000;

/**
 * What one request of each task may use through the VeriIPO sites' own connection (effort at most
 * high), where every visitor shares one budget and a request holds the most it can cost while it
 * runs: output (max_tokens, thinking included) and characters of text sent, the system prompt
 * included. The output limits are one and a half to two and a half times the most a task used in
 * the live runs at effort max (ask about 19,600 tokens, find about 10,400, draft about 20,300). The
 * input limits are about one and a half times the largest request the app made for the task on the
 * reference case (gap filling's widest retry, 48 pages, about 432,000 characters); a request with
 * more pages than fit sends its best-ranked pages up to the limit (CaseCorpus.fit in tasks.ts, fitRequest in fill.ts), whatever
 * connection it goes through.
 */
export const SITE_TASKS = {
  ask: { outputTokens: 32_000, inputChars: 320_000 },
  find: { outputTokens: 24_000, inputChars: 650_000 },
  'find-many': { outputTokens: 32_000, inputChars: 650_000 },
  draft: { outputTokens: 32_000, inputChars: 200_000 },
  image: { outputTokens: 16_000, inputChars: 30_000 },
  // the anchor allocation table of one scanned page, copied row by row (anchorTable.ts)
  table: { outputTokens: 16_000, inputChars: 30_000 },
  'connection-test': { outputTokens: CONNECTION_TEST_TOKENS, inputChars: 200 },
} as const;
export type SiteTask = keyof typeof SITE_TASKS;

export type AiContent = Anthropic.Beta.Messages.BetaContentBlockParam;

export interface AiCitation {
  documentIndex: number;
  citedText: string;
  start: number;
  end: number;
}

export interface AiBlock {
  text: string;
  citations: AiCitation[];
}

export interface AiReply {
  blocks: AiBlock[];
  text: string;
  /** model that wrote the reply (differs from the requested one after a server-side fallback) */
  model: string;
  requestedModel: string;
  fallback: boolean;
  stopReason: string | null;
  usage: { inputTokens: number; outputTokens: number };
}

/**
 * Why a request failed. 'busy' is the sites' own connection turning a request away for now: other
 * requests in progress hold its places or its budget, and it may be sent again when one has ended.
 */
export type AiErrorKind = 'no-key' | 'auth' | 'permission' | 'not-found' | 'rate-limit' | 'busy' | 'bad-request' | 'server' | 'connection' | 'timeout' | 'aborted' | 'refused' | 'truncated' | 'other';

export class AiError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    readonly status?: number,
    /** the tokens the request used before it failed, when the service said (a reply cut off or refused is billed) */
    public usage?: AiReply['usage'],
  ) {
    super(message);
    this.name = 'AiError';
  }
}

export interface AiRequest {
  system: string;
  content: AiContent[];
  /** streamed text, for showing the answer while it is written */
  onText?: (delta: string) => void;
  signal?: AbortSignal;
  /** the output the request may use, its thinking included; MAX_OUTPUT_TOKENS when not set */
  maxTokens?: number;
  /** the task, for its limits through the sites' own connection (SITE_TASKS) */
  task?: SiteTask;
}

/** max_tokens of a request: through the sites' own connection, at most what its task may use there. */
export function maxTokensFor(s: AiSettings, req: Pick<AiRequest, 'maxTokens' | 'task'>): number {
  const asked = req.maxTokens ?? MAX_OUTPUT_TOKENS;
  return viaRelay(s) && req.task ? Math.min(asked, SITE_TASKS[req.task].outputTokens) : asked;
}

/** A function that sends one request; tests and the browser pass their own. */
export type AiCall = (req: AiRequest) => Promise<AiReply>;

let sdkModule: Promise<typeof import('@anthropic-ai/sdk')> | null = null;
/** The SDK is loaded on first use, so the main bundle does not carry it. */
const loadSdk = () => (sdkModule ??= import('@anthropic-ai/sdk'));

/** claude-opus-5-5 -> Claude Opus 5.5 (other model names are shown as given). */
export function modelName(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id);
  if (!m) return id;
  return `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

export function isAnthropicEndpoint(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === 'api.anthropic.com';
  } catch {
    return false;
  }
}

/** Models that take adaptive thinking (Claude Opus 4.6 and later, Sonnet 4.6 and later, Haiku 5.5, Fable, Mythos). */
export function supportsAdaptiveThinking(model: string): boolean {
  return /^claude-(opus-(4-[6-9]|[5-9])|sonnet-(4-[6-9]|[5-9])|haiku-[5-9]|fable|mythos)/.test(model);
}

/** Models that take output_config.effort. */
export function supportsEffort(model: string): boolean {
  return /^claude-(opus-(4-[5-9]|[5-9])|sonnet-(4-[6-9]|[5-9])|haiku-[5-9]|fable|mythos)/.test(model);
}

function toReply(msg: Anthropic.Beta.Messages.BetaMessage, requestedModel: string): AiReply {
  const blocks: AiBlock[] = [];
  for (const b of msg.content) {
    if (b.type !== 'text') continue;
    const citations: AiCitation[] = [];
    for (const c of b.citations ?? []) {
      if (c.type === 'char_location') citations.push({ documentIndex: c.document_index, citedText: c.cited_text, start: c.start_char_index, end: c.end_char_index });
    }
    blocks.push({ text: b.text, citations });
  }
  const fallback = msg.content.some((b) => b.type === 'fallback') || (msg.usage.iterations ?? []).some((it) => it.type === 'fallback_message');
  return {
    blocks,
    text: blocks.map((b) => b.text).join(''),
    model: msg.model,
    requestedModel,
    fallback,
    stopReason: msg.stop_reason,
    usage: { inputTokens: msg.usage.input_tokens ?? 0, outputTokens: msg.usage.output_tokens ?? 0 },
  };
}

/** A header of the answer an SDK error came from (the SDK keeps them as Headers, or a plain record in tests). */
function headerOf(e: unknown, name: string): string | null {
  const h = (e as { headers?: Headers | Record<string, string> | null }).headers;
  if (!h) return null;
  if (typeof (h as Headers).get === 'function') return (h as Headers).get(name);
  return (h as Record<string, string>)[name] ?? null;
}

function describe(e: unknown, A: typeof Anthropic, s: AiSettings): AiError {
  if (e instanceof AiError) return e;
  const relay = viaRelay(s);
  const host = (() => {
    try {
      return new URL(relay ?? s.baseUrl).host;
    } catch {
      return relay ?? s.baseUrl;
    }
  })();
  const apiMessage = (x: unknown) => {
    const body = (x as { error?: { error?: { message?: string } } }).error;
    return body?.error?.message ?? (x as Error).message;
  };
  if (e instanceof A.APIUserAbortError) return new AiError('aborted', 'Stopped.');
  if (e instanceof A.APIConnectionTimeoutError) return new AiError('timeout', `The request to ${host} timed out. Try again, or ask about fewer pages.`);
  if (e instanceof A.APIConnectionError) return new AiError('connection', `Could not reach ${host}. Check the base URL and the network. A bank gateway must allow requests from this site.`);
  if (e instanceof A.AuthenticationError) return new AiError('auth', relay ? "The site's own key was not accepted by Anthropic. Add your own API key in the AI connection settings." : 'The API key was not accepted. Check it in the AI connection settings.', 401);
  if (relay && e instanceof A.APIError) {
    // the sites' connection's own answers: its limits (429; with x-should-retry true, a request
    // turned away while others are in progress), a request it does not pass on (403, 413), a body
    // that took too long to arrive (408), no connection set up on the site (503 with x-should-retry
    // false), and Anthropic or the site busy (503, 529)
    const status = (e as { status?: number }).status ?? 0;
    const retry = headerOf(e, 'x-should-retry');
    if (status === 429) return new AiError(retry === 'true' ? 'busy' : 'rate-limit', apiMessage(e), status);
    if (status === 403 || status === 413) return new AiError('permission', apiMessage(e), status);
    if (status === 408) return new AiError('timeout', apiMessage(e), status);
    if (status === 503 && retry === 'false') return new AiError('no-key', apiMessage(e), status);
    if (status === 503 || status === 529) return new AiError('server', apiMessage(e), status);
  }
  if (e instanceof A.PermissionDeniedError) return new AiError('permission', `This key may not use ${s.model} at ${host}: ${apiMessage(e)}`, 403);
  if (e instanceof A.NotFoundError) return new AiError('not-found', `${host} did not recognise the model "${s.model}" or the address. Check both in the settings.`, 404);
  if (e instanceof A.RateLimitError) return new AiError('rate-limit', 'The rate limit for this key was reached. Wait a minute and try again.', 429);
  if (e instanceof A.BadRequestError) return new AiError('bad-request', `The request was refused: ${apiMessage(e)}`, 400);
  if (e instanceof A.InternalServerError) return new AiError('server', `The model service returned an error (${(e as { status?: number }).status ?? 'server error'}). Try again shortly.`, (e as { status?: number }).status);
  if (e instanceof A.APIError) return new AiError('other', `The request failed: ${apiMessage(e)}`, (e as { status?: number }).status);
  if (e instanceof A.AnthropicError) return new AiError('other', (e as Error).message);
  return new AiError('other', String((e as Error)?.message ?? e));
}

/** Send one request to Claude. Throws AiError with a message an analyst can act on. */
export async function callClaude(s: AiSettings, req: AiRequest): Promise<AiReply> {
  const relay = viaRelay(s);
  if (!s.apiKey.trim() && !relay) throw new AiError('no-key', 'No API key is set. Add one in the AI connection settings.');
  const { default: A } = await loadSdk();
  const client = relay
    ? new A({ apiKey: RELAY_KEY_PLACEHOLDER, baseURL: relay.replace(/\/+$/, ''), dangerouslyAllowBrowser: true, maxRetries: 2 })
    : new A({ apiKey: s.apiKey.trim(), baseURL: s.baseUrl.trim().replace(/\/+$/, '') || AI_DEFAULTS.baseUrl, dangerouslyAllowBrowser: true, maxRetries: 2 });
  // Server-side fallback: on Anthropic's own API, a request the requested model declines for policy
  // reasons is retried on the model's default fallback; a bank gateway may not offer this.
  const fallback = relay || isAnthropicEndpoint(s.baseUrl) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {};
  // the reply as far as it came, for a stream that breaks off
  let sofar: () => Anthropic.Beta.Messages.BetaMessage | undefined = () => undefined;
  try {
    const stream = client.beta.messages.stream(
      {
        model: s.model,
        max_tokens: maxTokensFor(s, req),
        ...(supportsAdaptiveThinking(s.model) ? { thinking: { type: 'adaptive' as const } } : {}),
        ...(supportsEffort(s.model) ? { output_config: { effort: effortFor(s) } } : {}),
        system: req.system,
        messages: [{ role: 'user', content: req.content }],
        ...fallback,
      },
      { signal: req.signal },
    );
    sofar = () => stream.currentMessage;
    if (req.onText) stream.on('text', (delta) => req.onText!(delta));
    const msg = await stream.finalMessage();
    // a reply refused or cut off was still billed: its token counts go with the error
    const usage = { inputTokens: msg.usage.input_tokens ?? 0, outputTokens: msg.usage.output_tokens ?? 0 };
    if (msg.stop_reason === 'refusal') {
      const d = msg.stop_details;
      throw new AiError('refused', `The model declined this request${d?.category ? ` (${d.category.replace(/_/g, ' ')})` : ''}.${d?.explanation ? ` ${d.explanation}` : ''}`, undefined, usage);
    }
    if (msg.stop_reason === 'max_tokens') throw new AiError('truncated', 'The answer was cut off at the output limit. Ask a narrower question.', undefined, usage);
    return toReply(msg, s.model);
  } catch (e) {
    const err = describe(e, A, s);
    // a reply that broke off after it began: the tokens counted so far were billed
    const begun = sofar()?.usage;
    if (!err.usage && begun) err.usage = { inputTokens: begun.input_tokens ?? 0, outputTokens: begun.output_tokens ?? 0 };
    throw err;
  }
}
