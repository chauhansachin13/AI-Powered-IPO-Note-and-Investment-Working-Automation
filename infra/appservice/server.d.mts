// Types of server.mjs, for the tests (the server itself is plain JavaScript: no build step).

import type { IncomingMessage, ServerResponse } from 'node:http';

export interface SiteConfig {
  globalHeaders?: Record<string, string>;
  routes?: { route: string; headers?: Record<string, string> }[];
  mimeTypes?: Record<string, string>;
}

export interface SiteOcr {
  handleOcr(req: { method: string; headers: Record<string, string>; body: Uint8Array | null }, env: Record<string, string | undefined>, deps: { fetch: unknown; limiter: unknown }): Promise<{ status: number; headers?: Record<string, string>; jsonBody?: unknown }>;
  createLimiter(): unknown;
}

export function fileFor(root: string, urlPath: string): string | null;
/** The relay of claudeRelay.mjs, served under /api/claude. */
export type SiteRelay = (req: IncomingMessage, res: ServerResponse, urlPath: string) => void | Promise<void>;

export function createHandler(opts: { root: string; config: SiteConfig; ocr: SiteOcr; relay?: SiteRelay | null; env?: Record<string, string | undefined>; fetch?: unknown }): (req: IncomingMessage, res: ServerResponse) => void;
