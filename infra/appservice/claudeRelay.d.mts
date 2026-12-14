// Types of claudeRelay.mjs, for the tests (the relay itself is plain JavaScript: no build step).

import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';

export interface RelayLimits {
  models: string[];
  maxOutputTokens: number;
  maxBodyBytes: number;
  bodyTimeoutMs: number;
  bodyBytesPerSecond: number;
  bodyIdleMs: number;
  perCallerPerHour: number;
  perCallerAtOnce: number;
  atOnce: number;
  perDay: number;
  usdPerDay: number;
  usdPerCallerPerHour: number;
  price: { input: number; output: number };
}

/** One entry of claude-prompts.json. */
export interface PromptEntry {
  task?: string;
  sha256: string;
  maxOutputTokens: number;
  maxInputChars: number;
  maxImages: number;
  efforts: string[];
}

export interface PromptRule {
  maxOutputTokens: number;
  maxInputChars: number;
  maxImages: number;
  efforts: string[];
}

export interface SpendStore {
  load?: () => { key: string; usd: number } | null;
  save?: (v: { key: string; usd: number }) => void | Promise<void>;
  flush?: () => Promise<void>;
}

type Refusal = { ok: false; reason: string; retryAfter: number; busy?: boolean };

export const RELAY_PATH: string;
export const RELAY_LIMITS: RelayLimits;
export const SITE_ORIGINS: string[];
export function promptHash(s: string): string;
export function promptRules(entries: PromptEntry[]): Map<string, PromptRule>;
export function inputSize(body: unknown): { chars: number; images: number; wide: number };
export function inputTokensAtMost(size: { chars: number; images: number; wide?: number }): number;
export function usd(limits: RelayLimits, inputTokens: number, outputTokens: number): number;
export function callerOf(headers: IncomingHttpHeaders | Record<string, string>, socketAddress?: string): string;
export function createRelayLimiter(limits?: RelayLimits, now?: () => number): { take(who: string): { ok: true; count(): { ok: true } | Refusal; release(): void } | Refusal };
export function createSpendLedger(limits?: RelayLimits, now?: () => number, store?: SpendStore): { spentToday(): number; hold(who: string, usd: number): { ok: true; raise(to: number): void; settle(used: number): void } | Refusal };
export function fileStore(file: string | undefined, log?: (message: string) => void): SpendStore;
export function usageReader(): { push(text: string): void; seen: { input: number; output: number; started: boolean; final: boolean } };
export function refuseBody(body: unknown, prompts: Map<string, PromptRule>, limits?: RelayLimits): string | null;
export function createRelay(opts: {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  prompts: PromptEntry[];
  limits?: RelayLimits;
  now?: () => number;
  keepAliveMs?: number;
  store?: SpendStore;
}): ((req: IncomingMessage, res: ServerResponse, urlPath: string) => Promise<void>) & { flush(): Promise<void> };
