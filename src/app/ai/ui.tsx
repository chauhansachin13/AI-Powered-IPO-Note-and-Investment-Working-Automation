// Shared pieces of the language model features: the connection settings, the status line, the
// list of quoted passages with their page check, and the list of checks on a proposal.

import { useState } from 'react';
import { AI_DEFAULTS, AI_EFFORTS, AiError, CONNECTION_TEST_SYSTEM, CONNECTION_TEST_TOKENS, callClaude, effortFor, viaRelay, type AiEffort } from '../../engine/ai/claude';
import type { CheckedCitation, FindCheck } from '../../engine/ai/tasks';
import { Chip, Modal, Row, useKeys } from '../ui';
import { useWs } from '../workspace';
import { DEFAULT_EFFORT, aiReady, effortToSave, endpointName, forgetAiKey, modelName, saveAiPrefs, useAiPrefs } from './settings';

export function AiConnectionModal({ onClose }: { onClose: () => void }) {
  const prefs = useAiPrefs();
  const [apiKey, setApiKey] = useState(prefs.apiKey);
  const [model, setModel] = useState(prefs.model);
  const [baseUrl, setBaseUrl] = useState(prefs.baseUrl);
  const [remember, setRemember] = useState(prefs.remember);
  const [effort, setEffort] = useState<AiEffort>(prefs.effort ?? DEFAULT_EFFORT);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const draft = { apiKey, model: model.trim() || AI_DEFAULTS.model, baseUrl: baseUrl.trim() || AI_DEFAULTS.baseUrl, relay: prefs.relay, relayAllows: prefs.relayAllows };
  const siteConnection = !!viaRelay(draft);
  // efforts the site's connection does not run (its budget is shared): they need a key of one's own
  const needsKey = (x: AiEffort) => siteConnection && !!prefs.relayAllows && !prefs.relayAllows.efforts.includes(x);
  // what is shown is what is saved: through the site's connection, at most the effort it runs
  const shownEffort = effortToSave(draft, effort);
  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      // the test asks for a one-word answer with little thinking, whatever effort is chosen
      const r = await callClaude({ ...draft, effort: 'low' }, { system: CONNECTION_TEST_SYSTEM, content: [{ type: 'text', text: 'Connection test' }], maxTokens: CONNECTION_TEST_TOKENS, task: 'connection-test' });
      setTest({ ok: true, text: `Connected. ${modelName(r.model)} replied (${r.usage.inputTokens + r.usage.outputTokens} tokens).` });
    } catch (e) {
      setTest({ ok: false, text: e instanceof AiError ? e.message : String((e as Error).message ?? e) });
    } finally {
      setTesting(false);
    }
  };
  return (
    <Modal
      title="AI connection"
      onClose={onClose}
      footer={
        <>
          {prefs.apiKey && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                forgetAiKey();
                onClose();
              }}
            >
              Remove key
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              saveAiPrefs({ apiKey, model, baseUrl, effort: shownEffort, remember });
              onClose();
            }}
          >
            Save
          </button>
        </>
      }
    >
      <p>
        VeriIPO can use Claude, a language model from Anthropic, to answer questions about the offer documents, to look for a value the extractors did not find, and to draft a section's narrative from its facts. Each
        answer is checked against the page text before it can be used, and nothing changes in the case until a person records it.
      </p>
      <p className="hint">
        What is sent: the text of the public document pages that match the request (prospectus, exchange notices, anchor filing, advertisements), or the public facts of a note section. The Investment Policy, the exposure summary and
        the bank's proposed amount are never sent.
      </p>
      {prefs.relay && (
        <p className="hint">
          This site has its own connection to Claude: its API key is held on the site's server ({endpointName(prefs.relay)}), so you need none. Leave the key below empty to use it. The request passes through that server,
          which keeps nothing of it. A key typed below is used instead, and sent only to the API address.
        </p>
      )}
      <Row label="API key" hint={prefs.relay ? "Optional here. An Anthropic API key, or the token your bank's gateway expects." : "An Anthropic API key, or the token your bank's gateway expects."}>
        <input type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={prefs.relay ? "Not needed: the site's connection is used" : 'Paste the key'} />
      </Row>
      <label className="check-row">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember the key on this computer (otherwise it is kept only until this tab is closed)
      </label>
      <Row label="Model" hint={`Default ${AI_DEFAULTS.model}.`}>
        <input value={model} spellCheck={false} onChange={(e) => setModel(e.target.value)} />
      </Row>
      <Row
        label="Thinking effort"
        hint={
          siteConnection && prefs.relayAllows
            ? `How long the model thinks before it answers. This site's connection runs at most ${prefs.relayAllows.efforts[prefs.relayAllows.efforts.length - 1]} effort; xhigh and max, the most careful and the slowest and costliest, need your own API key.`
            : 'How long the model thinks before it answers. Max is the most careful, and the slowest and costliest.'
        }
      >
        <select value={shownEffort} onChange={(e) => setEffort(e.target.value as AiEffort)}>
          {AI_EFFORTS.map((x) => (
            <option key={x} value={x} disabled={needsKey(x)}>
              {x}
              {x === DEFAULT_EFFORT ? ' (default)' : ''}
              {needsKey(x) ? ' (needs your own key)' : ''}
            </option>
          ))}
        </select>
      </Row>
      <Row label="API address" hint="Anthropic's API, or a gateway inside the bank that forwards to it. The key is sent only to this address.">
        <input value={baseUrl} spellCheck={false} onChange={(e) => setBaseUrl(e.target.value)} />
      </Row>
      <div className="inline">
        <button type="button" className="btn-small" disabled={(!apiKey.trim() && !siteConnection) || testing} onClick={runTest}>
          {testing ? 'Testing...' : 'Test the connection'}
        </button>
        {test && <span className={test.ok ? 'ok-text small' : 'bad small'}>{test.text}</span>}
      </div>
    </Modal>
  );
}

/** One line saying which model is connected, with a button to change it. */
export function AiStatus() {
  const prefs = useAiPrefs();
  const [open, setOpen] = useState(false);
  return (
    <div className="ai-status small">
      {aiReady(prefs) ? (
        <span>
          Language model: <strong>{modelName(prefs.model)}</strong>, {effortFor({ ...prefs, effort: prefs.effort ?? DEFAULT_EFFORT })} effort, {viaRelay(prefs) ? "through this site's connection" : `via ${endpointName(prefs.baseUrl)}`}
        </span>
      ) : (
        <span className="muted">The AI connection is not set up. Add an API key to use these features.</span>
      )}
      <button type="button" className="btn-small" onClick={() => setOpen(true)}>
        {aiReady(prefs) ? 'Change' : 'Set up'}
      </button>
      {open && <AiConnectionModal onClose={() => setOpen(false)} />}
    </div>
  );
}

/** The passages the model quoted, each with the result of the page check and a link to the page. */
export function Quotes({ sources, idPrefix = 'q' }: { sources: CheckedCitation[]; idPrefix?: string }) {
  const { openSource, result } = useWs();
  const keys = useKeys();
  if (!sources.length) return null;
  return (
    <ol className="quotes">
      {sources.map((s) => (
        <li key={s.n} id={`${idPrefix}-${s.n}`}>
          <div className="quote-head">
            <span className="mono">[{s.n}]</span>
            <button type="button" className="cite" onClick={() => openSource(s.docId, s.page, { bbox: s.bbox, excerpt: s.quote })} title={result.docs.find((d) => d.docId === s.docId)?.title}>
              {keys.get(s.docId) ?? s.docId} p.{s.page}
            </button>
            {s.found ? <Chip tone="ok">on the page</Chip> : <Chip tone="bad">not on the page</Chip>}
          </div>
          <div className="excerpt small">{s.quote}</div>
        </li>
      ))}
    </ol>
  );
}

export function Checks({ checks }: { checks: FindCheck[] }) {
  return (
    <ul className="checks small">
      {checks.map((c, i) => (
        <li key={i}>
          <Chip tone={c.ok ? 'ok' : 'bad'}>{c.ok ? 'pass' : 'fail'}</Chip> {c.text}
        </li>
      ))}
    </ul>
  );
}

export function UsageLine({ model, fallback, usage }: { model: string; fallback: boolean; usage: { inputTokens: number; outputTokens: number } }) {
  return (
    <div className="muted small">
      Written by {modelName(model)}
      {fallback ? ' (the requested model declined, so the request was answered by its fallback model)' : ''}. {usage.inputTokens.toLocaleString('en-IN')} input and {usage.outputTokens.toLocaleString('en-IN')} output tokens.
    </div>
  );
}
