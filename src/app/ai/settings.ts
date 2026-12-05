// AI connection settings, kept in this browser only. The API key stays in this tab's session
// storage unless the analyst chooses to remember it on the computer; it is sent only to the
// configured endpoint (Anthropic's API, or a bank gateway).

import { useSyncExternalStore } from 'react';
import { AI_DEFAULTS, type AiCall, type AiSettings, callClaude, modelName } from '../../engine/ai/claude';

export { modelName };

const PREFS = 'veriipo.ai';
const KEY = 'veriipo.ai.key';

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
    remember: !!remembered,
  };
}

let current: AiPrefs = typeof window === 'undefined' ? { ...AI_DEFAULTS, apiKey: '', remember: false } : read();
const listeners = new Set<() => void>();
const changed = () => {
  current = read();
  for (const l of listeners) l();
};

export function saveAiPrefs(p: AiPrefs): void {
  localStorage.setItem(PREFS, JSON.stringify({ baseUrl: p.baseUrl.trim() || AI_DEFAULTS.baseUrl, model: p.model.trim() || AI_DEFAULTS.model }));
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
  return !!p.apiKey.trim();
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
