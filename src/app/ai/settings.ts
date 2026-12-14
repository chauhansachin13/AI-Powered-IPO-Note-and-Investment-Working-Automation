// AI connection settings, kept in this browser only. The API key stays in this tab's session
// storage unless the analyst chooses to remember it on the computer; it is sent only to the
// configured endpoint (Anthropic's API, or a bank gateway). With no key typed, the VeriIPO sites'
// own connection is used when it answers: it holds a key on the site's server.

import { useSyncExternalStore } from 'react';
import { AI_DEFAULTS, AI_EFFORTS, type AiCall, type AiEffort, type AiSettings, callClaude, modelName, viaRelay } from '../../engine/ai/claude';

export { modelName };

const PREFS = 'veriipo.ai';
const KEY = 'veriipo.ai.key';

/** The VeriIPO sites' own connection to Claude (infra/appservice/claudeRelay.mjs), on the App Service copy of the site. */
export const SITE_RELAY = 'https://aureka-veriipo.azurewebsites.net/api/claude';
/** How long the model thinks when a person has not chosen: the most careful setting. */
export const DEFAULT_EFFORT: AiEffort = 'max';

/** The site's connection, once it has said it is set up and answers this site; null until then. */
let relay: string | null = null;

export interface AiPrefs extends AiSettings {
  remember: boolean;
}

function read(): AiPrefs {
  let prefs: Partial<AiPrefs> = {};
  try {
    prefs = JSON.parse(localStorage.getItem(PREFS) ?? '{}') as Partial<AiPrefs>;
  } catch {
    prefs = {};
  }
  const remembered = localStorage.getItem(KEY);
  return {
    baseUrl: prefs.baseUrl || AI_DEFAULTS.baseUrl,
    model: prefs.model || AI_DEFAULTS.model,
    apiKey: sessionStorage.getItem(KEY) ?? remembered ?? '',
    effort: prefs.effort && AI_EFFORTS.includes(prefs.effort) ? prefs.effort : DEFAULT_EFFORT,
    relay,
    remember: !!remembered,
  };
}

let current: AiPrefs = typeof window === 'undefined' ? { ...AI_DEFAULTS, apiKey: '', effort: DEFAULT_EFFORT, relay: null, remember: false } : read();
const listeners = new Set<() => void>();
const changed = () => {
  current = read();
  for (const l of listeners) l();
};

// asked once when the page loads: a connection without a key, or one that does not answer this
// site (a copy of the app on another address), is not used
if (typeof window !== 'undefined' && typeof fetch === 'function') {
  fetch(`${SITE_RELAY}/status`, { cache: 'no-store', credentials: 'omit' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { ok?: boolean } | null) => {
      if (j?.ok) {
        relay = SITE_RELAY;
        changed();
      }
    })
    .catch(() => {});
}

export function saveAiPrefs(p: AiPrefs): void {
  localStorage.setItem(PREFS, JSON.stringify({ baseUrl: p.baseUrl.trim() || AI_DEFAULTS.baseUrl, model: p.model.trim() || AI_DEFAULTS.model, effort: p.effort ?? DEFAULT_EFFORT }));
  sessionStorage.removeItem(KEY);
  localStorage.removeItem(KEY);
  if (p.apiKey.trim()) (p.remember ? localStorage : sessionStorage).setItem(KEY, p.apiKey.trim());
  changed();
}

export function forgetAiKey(): void {
  sessionStorage.removeItem(KEY);
  localStorage.removeItem(KEY);
  changed();
}

export function useAiPrefs(): AiPrefs {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

export function aiReady(p: AiPrefs): boolean {
  return !!p.apiKey.trim() || !!viaRelay(p);
}

export function aiCall(p: AiSettings): AiCall {
  return (req) => callClaude(p, req);
}

export function endpointName(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}
