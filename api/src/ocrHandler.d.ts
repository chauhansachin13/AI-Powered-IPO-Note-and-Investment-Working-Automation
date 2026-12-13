// Types of ocrHandler.js, for the tests (the function itself is plain JavaScript: no build step).

export interface OcrApiRequest {
  method: string;
  /** names in lower case */
  headers: Record<string, string>;
  body: Uint8Array | null;
}

export interface OcrApiResponse {
  status: number;
  headers: Record<string, string>;
  jsonBody: any;
}

export interface OcrLimiter {
  take(who: string): { ok: boolean; reason?: string; retryAfter?: number };
}

export interface OcrApiDeps {
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body?: unknown }) => Promise<{ status: number; headers: { get(name: string): string | null }; json(): Promise<any> }>;
  limiter: OcrLimiter;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export const MAX_BYTES: number;
export const PER_CALLER_PER_MINUTE: number;
export const PER_DAY: number;
export function analyzeUrl(endpoint: string): string;
export function imageType(bytes: Uint8Array): 'image/jpeg' | 'image/png' | null;
export function sameSite(headers: Record<string, string>): boolean;
export function caller(headers: Record<string, string>): string;
export function createLimiter(now?: () => number): OcrLimiter;
export function trimResult(result: any): any;
export function handleOcr(req: OcrApiRequest, env: { AZURE_DI_ENDPOINT?: string; AZURE_DI_KEY?: string }, deps: OcrApiDeps): Promise<OcrApiResponse>;
