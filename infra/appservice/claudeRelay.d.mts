// Types of claudeRelay.mjs, for the tests (the relay itself is plain JavaScript: no build step).

import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';

export interface RelayLimits {
  models: string[];
  maxOutputTokens: number;
  maxBodyBytes: number;
  perCallerPerHour: number;
  perCallerAtOnce: number;
  perDay: number;
}

export const RELAY_PATH: string;
export const RELAY_LIMITS: RelayLimits;
export const SITE_ORIGINS: string[];
export function promptHash(s: string): string;
export function callerOf(headers: IncomingHttpHeaders | Record<string, string>, socketAddress?: string): string;
export function createRelayLimiter(limits?: RelayLimits, now?: () => number): { take(who: string): { ok: true; release(): void } | { ok: false; reason: string; retryAfter: number } };
export function refuseBody(body: unknown, prompts: Set<string>, limits?: RelayLimits): string | null;
export function createRelay(opts: {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  prompts: Iterable<string>;
  limits?: RelayLimits;
  now?: () => number;
  keepAliveMs?: number;
}): (req: IncomingMessage, res: ServerResponse, urlPath: string) => Promise<void>;
