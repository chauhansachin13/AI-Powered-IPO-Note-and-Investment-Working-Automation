// Ask the documents: questions answered by the language model from the public pages of the case.
// Every quoted passage is checked against the page it cites, and every figure in the answer must
// appear in a quoted passage. Answers are for reading only; nothing in the case changes.

import { useRef, useState } from 'react';
import { useWs } from '../workspace';
import { useKeys, Chip } from '../ui';
import { AiStatus, Quotes, UsageLine } from '../ai/ui';
import { RichText } from '../ai/RichText';
import { aiCall, aiReady, useAiPrefs } from '../ai/settings';
import { useCaseCorpus } from '../ai/corpus';
import { type AskResult, askDocuments } from '../../engine/ai/tasks';
import { AiError } from '../../engine/ai/claude';
import { fmtDateTime } from '../../engine/util/dates';

/** Answers of this browser session, per case (kept while the tab is open). */
const history = new Map<string, AskResult[]>();

const EXAMPLES = [
  'What are the price band, the lot size and the employee discount?',
  'What are the objects of the fresh issue, and how much goes to each?',
  'Who are the selling shareholders, and how many shares does each offer?',
  'What does the prospectus say about outstanding litigation involving the company?',
];

function Verdict({ r }: { r: AskResult }) {
  const notOnPage = r.sources.filter((s) => !s.found).length;
  const loose = r.figures.filter((f) => !f.found).map((f) => f.figure);
  if (r.verified)
    return (
      <div className="box box-ok small">
        <Chip tone="ok">checked</Chip> All {r.sources.length} quoted passages are on the pages they cite{r.figures.length ? `, and all ${r.figures.length} figures in the answer appear in them` : ''}.
      </div>
    );
  return (
    <div className="box box-warn small">
      <Chip tone="warn">not verified</Chip>{' '}
      {r.sources.length === 0
        ? 'The answer cites no passage, so it cannot be traced to a page.'
        : [notOnPage ? `${notOnPage} quoted passage${notOnPage > 1 ? 's are' : ' is'} not on the cited page.` : null, loose.length ? `Figures not found in the quoted passages: ${loose.join(', ')}.` : null].filter(Boolean).join(' ')}{' '}
      Treat this answer as unverified and read the pages.
    </div>
  );
}

function Answer({ r, i }: { r: AskResult; i: number }) {
  const { openSource } = useWs();
  const keys = useKeys();
  return (
    <article className="ask-item">
      <div className="ask-q">
        <strong>{r.question}</strong>
        <span className="muted small"> · {fmtDateTime(r.at)}</span>
      </div>
      <div className="ask-a">
        <RichText
          blocks={r.blocks}
          renderRef={(n) => (
            <a
              className="ref"
              href={`#q-${i}-${n}`}
              onClick={(e) => {
                e.preventDefault();
                document.getElementById(`q-${i}-${n}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
              }}
            >
              [{n}]
            </a>
          )}
        />
      </div>
      <Verdict r={r} />
      <div className="ask-sources">
        <Quotes sources={r.sources} idPrefix={`q-${i}`} />
      </div>
      <details className="small">
        <summary>Pages sent to the model ({r.pages.length})</summary>
        <div className="page-list">
          {r.pages.map((p) => (
            <button key={`${p.docId}-${p.page}`} type="button" className="cite" onClick={() => openSource(p.docId, p.page)}>
              {keys.get(p.docId) ?? p.docId} p.{p.page}
            </button>
          ))}
        </div>
      </details>
      <UsageLine model={r.model} fallback={r.fallback} usage={r.usage} />
    </article>
  );
}

export function Ask() {
  const { data, result } = useWs();
  const prefs = useAiPrefs();
  const { corpus, error: corpusError, ensure } = useCaseCorpus(true);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState('');
  const [live, setLive] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [items, setItems] = useState<AskResult[]>(() => history.get(data.caseId) ?? []);
  const abort = useRef<AbortController | null>(null);
  const ready = aiReady(prefs);
  const publicDocs = new Set(corpus?.pages.map((p) => p.docId) ?? []).size;

  const run = async (question: string) => {
    if (!question.trim() || busy) return;
    setBusy(true);
    setAsking(question.trim());
    setErr(null);
    setLive('');
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      const c = await ensure();
      const r = await askDocuments(c, question, aiCall(prefs), { signal: ctl.signal, onText: (d) => setLive((t) => t + d) });
      const next = [r, ...items];
      history.set(data.caseId, next);
      setItems(next);
      setQ('');
    } catch (e) {
      setErr(e instanceof AiError || e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setLive('');
      abort.current = null;
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Ask the documents</h2>
          <p className="muted">
            Questions are answered by a language model from the public documents of this case. VeriIPO sends the pages that best match the question, checks that every quoted passage is on the page it cites, and checks that
            every figure in the answer appears in a quoted passage. Answers are for reading: nothing in the case changes.
          </p>
        </div>
      </div>
      <AiStatus />
      {corpusError && <p className="error">{corpusError}</p>}
      {corpus && (
        <p className="muted small">
          Searching {corpus.pages.length} pages of {publicDocs} public documents. Internal documents ({result.docs.filter((d) => d.confidentiality !== 'PUBLIC').map((d) => d.title).join(', ') || 'none'}) are never sent.
        </p>
      )}
      <form
        className="ask-form"
        onSubmit={(e) => {
          e.preventDefault();
          run(q);
        }}
      >
        <textarea rows={2} value={q} placeholder={ready ? 'Ask about the issue, the company, its financials or the anchor book' : 'Set up the AI connection to ask questions'} disabled={!ready || busy} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            run(q);
          }
        }} />
        <div className="inline">
          <button type="submit" className="btn btn-primary" disabled={!ready || busy || !q.trim()}>
            {busy ? 'Answering...' : 'Ask'}
          </button>
          {busy && (
            <button type="button" className="btn" onClick={() => abort.current?.abort()}>
              Stop
            </button>
          )}
        </div>
      </form>
      {ready && !busy && items.length === 0 && (
        <div className="examples small">
          <span className="muted">For example: </span>
          {EXAMPLES.map((x) => (
            <button key={x} type="button" className="btn-link" onClick={() => run(x)}>
              {x}
            </button>
          ))}
        </div>
      )}
      {err && <p className="error">{err}</p>}
      {busy && (
        <article className="ask-item">
          <div className="ask-q">
            <strong>{asking}</strong>
          </div>
          <div className="ask-a">{live ? <RichText text={live} streaming /> : <span className="muted">Searching the pages and waiting for the model...</span>}</div>
        </article>
      )}
      {items.map((r, i) => (
        <Answer key={`${r.at}-${i}`} r={r} i={items.length - i} />
      ))}
    </div>
  );
}
