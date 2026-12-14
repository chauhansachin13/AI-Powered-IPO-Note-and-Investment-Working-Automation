// AI connection settings, kept in this browser only. The API key stays in this tab's session
// storage unless the analyst chooses to remember it on the computer; it is sent only to the
// configured endpoint (Anthropic's API, or a bank gateway). With no key typed, the VeriIPO sites'
// own connection is used when it answers: it holds a key on the site's server.

import { useSyncExternalStore } from 'react';
import { AI_DEFAULTS, AI_EFFORTS, type AiCall, type AiEffort, type AiSettings, type SiteTask, callClaude, effortFor, maxTokensFor, modelName, viaRelay } from '../../engine/ai/claude';

export { modelName };

const PREFS = 'veriipo.ai';
const KEY = 'veriipo.ai.key';

/**
 * The VeriIPO sites' own connection to Claude (infra/appservice/claudeRelay.mjs), on an App Service
 * in India: Anthropic's API does not serve Azure's East Asia region, where the first App Service copy
 * of the site runs.
 */
export const SITE_RELAY = 'https://aureka-veriipo-ai.azurewebsites.net/api/claude';
/** How long the model thinks when a person has not chosen. */
export const DEFAULT_EFFORT: AiEffort = 'high';

/** The site's connection, once it has said it is set up and answers this site; null until then. */
let relay: string | null = null;
/** the models and efforts the site's connection said it allows */
let relayAllows: AiSettings['relayAllows'] = null;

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
    relayAllows,
    remember: !!remembered,
  };
}

let current: AiPrefs = typeof window === 'undefined' ? { ...AI_DEFAULTS, apiKey: '', effort: DEFAULT_EFFORT, relay: null, relayAllows: null, remember: false } : read();
const listeners = new Set<() => void>();
const changed = () => {
  current = read();
  for (const l of listeners) l();
};

/**
 * What the site's connection says it allows, from its /status answer; null when it is not set up.
 * A connection without a key, or one that does not answer this site (a copy of the app on another
 * address), is not used.
 */
export function relayStatus(j: unknown): { relay: string; allows: AiSettings['relayAllows'] } | null {
  const x = j as { ok?: boolean; models?: unknown; efforts?: unknown } | null;
  if (!x?.ok) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((e): e is string => typeof e === 'string') : null);
  const models = list(x.models);
  const efforts = list(x.efforts)?.filter((e): e is AiEffort => (AI_EFFORTS as string[]).includes(e));
  return { relay: SITE_RELAY, allows: models ? { models, efforts: efforts?.length ? efforts : [...AI_EFFORTS] } : null };
}

/**
 * Asks the site's connection whether it is set up, when the page loads. The app that holds it may
 * be asleep (a free App Service plan stops an idle app) and take a minute to start: a try that gets
 * no answer is made again a few times, later each time.
 */
export async function probeRelay(get: (url: string) => Promise<unknown>, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), delays = [5_000, 20_000, 60_000]): Promise<ReturnType<typeof relayStatus>> {
  for (let i = 0; ; i++) {
    try {
      return relayStatus(await get(`${SITE_RELAY}/status`));
    } catch {
      if (i >= delays.length) return null;
      await wait(delays[i]);
    }
  }
}

if (typeof window !== 'undefined' && typeof fetch === 'function') {
  void probeRelay(async (url) => {
    const r = await fetch(url, { cache: 'no-store', credentials: 'omit' });
    // a starting app may answer 502 or 503 for a while: that is no answer yet
    if (r.status >= 500) throw new Error(`status ${r.status}`);
    return r.ok ? r.json() : null;
  }).then((st) => {
    if (!st) return;
    relay = st.relay;
    relayAllows = st.allows;
    changed();
  });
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

/**
 * The effort the settings dialog shows and saves: the one chosen, or through the site's connection
 * at most the highest it runs (effortFor). It is saved as shown, so a higher effort chosen earlier
 * does not come back unseen once a key is typed.
 */
export function effortToSave(draft: AiSettings, effort: AiEffort): AiEffort {
  return effortFor({ ...draft, effort });
}

/** The output a run's request of each task is sent with (max_tokens), for what its cost limit counts it at. */
export function outputTokensFor(p: AiSettings): (task: SiteTask) => number {
  return (task) => maxTokensFor(p, { task });
}

/** Who read, for the audit trail: the model, at the effort its requests are sent at (effortFor), which through the site's connection may be lower than the one chosen. */
export function readerOf(p: AiSettings): { reader: 'model'; effort: AiEffort } {
  return { reader: 'model', effort: effortFor(p) };
}

export function endpointName(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}
