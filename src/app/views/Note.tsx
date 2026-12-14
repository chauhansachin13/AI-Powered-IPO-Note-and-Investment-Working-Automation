import { useMemo, useRef, useState } from 'react';
import { useWs } from '../workspace';
import { Chip, Cite, Modal, Row, StatusChip, useAccess, type Tone } from '../ui';
import { maskNote } from '../../engine/security/access';
import { type DraftInput, draftAllowed, draftInput, draftNarrative, draftSupport } from '../../engine/ai/tasks';
import { checkFigures } from '../../engine/ai/text';
import { AiError } from '../../engine/ai/claude';
import { aiCall, aiReady, modelName, useAiPrefs } from '../ai/settings';
import { AiConnectionModal, UsageLine } from '../ai/ui';
import { makerCheckerConflict } from '../../engine/review/events';
import { fmtDate, fmtDateTime } from '../../engine/util/dates';
import type { ContentLabel, NoteItem, NoteSection, NoteTable } from '../../engine/types';
import { ExportPanel } from './Overview';

const LABEL: Record<ContentLabel, [Tone, string]> = {
  'extracted-fact': ['info', 'Extracted fact'],
  'system-calculation': ['neutral', 'System calculation'],
  'ai-narrative': ['violet', 'Drafted narrative'],
  'analyst-input': ['ok', 'Analyst input'],
  'policy-check': ['warn', 'Policy check'],
};

function Label({ l }: { l: ContentLabel }) {
  const [tone, text] = LABEL[l];
  return <Chip tone={tone}>{text}</Chip>;
}

function Cites({ it }: { it: { citations?: NoteItem['citations'] } }) {
  if (!it.citations?.length) return null;
  return (
    <span className="cites">
      {it.citations.slice(0, 4).map((c, i) => (
        <Cite key={i} c={c} />
      ))}
    </span>
  );
}

function TableView({ t }: { t: NoteTable }) {
  const withSrc = t.rows.some((r) => r.citations?.length);
  return (
    <div className="note-table">
      <div className="note-table-title">{t.title}</div>
      <div className="table-scroll">
        <table className="grid small">
          <thead>
            <tr>
              {t.columns.map((c, i) => (
                <th key={i}>{c}</th>
              ))}
              {withSrc && <th>Source</th>}
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r, i) => (
              <tr key={i} className={r.emphasis ? 'emph' : ''}>
                {r.cells.map((c, k) => (
                  <td key={k} className={/^[-₹(]?[\d,.]+[%x)]?$/.test(c.trim()) ? 'num' : ''}>
                    {c}
                  </td>
                ))}
                {withSrc && (
                  <td>
                    <Cites it={r} />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {t.note && <div className="muted small">{t.note}</div>}
    </div>
  );
}

function EditModal({ s, onClose }: { s: NoteSection; onClose: () => void }) {
  const { record } = useWs();
  const { idx } = useAccess();
  const prefs = useAiPrefs();
  const isRec = s.id === 'recommendation';
  const current = s.narrative.filter((i) => i.label !== 'policy-check').map((i) => i.text).join('\n\n');
  const [text, setText] = useState(current);
  const [reason, setReason] = useState(isRec ? 'Analyst recommendation' : '');
  const [ai, setAi] = useState<{ model: string; input: DraftInput; fallback: boolean; usage: { inputTokens: number; outputTokens: number } } | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [draftErr, setDraftErr] = useState<string | null>(null);
  const [setup, setSetup] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const eligible = !isRec && draftAllowed(s, idx);
  const figures = ai ? checkFigures(text, draftSupport(ai.input)) : [];
  const loose = figures.filter((f) => !f.found).map((f) => f.figure);

  const draft = async () => {
    if (!aiReady(prefs)) {
      setSetup(true);
      return;
    }
    const before = text;
    const input = draftInput(s);
    setDrafting(true);
    setDraftErr(null);
    setText('');
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      const r = await draftNarrative(input, aiCall(prefs), { signal: ctl.signal, onText: (d) => setText((t) => t + d) });
      setText(r.text);
      setAi({ model: r.model, input, fallback: r.fallback, usage: r.usage });
      if (!reason.trim()) setReason(`Drafted with AI (${modelName(r.model)}) from the section's facts and calculations; figures checked; read by the analyst`);
    } catch (e) {
      setText(before);
      setDraftErr(e instanceof AiError || e instanceof Error ? e.message : String(e));
    } finally {
      setDrafting(false);
      abort.current = null;
    }
  };

  return (
    <Modal
      title={isRec ? 'Analyst recommendation' : `Edit narrative: ${s.title}`}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={drafting || text.trim().length < 20 || reason.trim().length < 5 || text.trim() === current.trim() || (!!ai && loose.length > 0)}
            onClick={async () => {
              await record('narrative-edited', {
                target: { kind: 'section', id: s.id },
                before: current || null,
                after: text.trim(),
                reason: reason.trim(),
                ...(ai ? { payload: { ai: { model: ai.model, task: 'draft-narrative', figures: figures.length } } } : {}),
              });
              onClose();
            }}
          >
            Save
          </button>
        </>
      }
    >
      {isRec ? (
        <p className="hint">
          The recommendation is the analyst's own view, written by a named person. The system shows the indicative policy outcome and the open exceptions next to it but never proposes an investment decision.
        </p>
      ) : (
        <p className="hint">
          The saved text replaces the drafted narrative for this section and carries your name: as analyst input, or as AI-drafted text when it was drafted with AI and passed the figure check. Keep figures as they appear in the facts and calculations above; the earlier version stays in the audit trail.
        </p>
      )}
      {!isRec &&
        (eligible ? (
          <div className="inline ai-draft">
            <button type="button" className="btn-small" disabled={drafting} onClick={draft}>
              {drafting ? 'Drafting...' : ai ? 'Draft again with AI' : 'Draft with AI'}
            </button>
            {drafting && (
              <button type="button" className="btn-small" onClick={() => abort.current?.abort()}>
                Stop
              </button>
            )}
            <span className="muted small">A language model writes the narrative from this section's facts and calculations only; every figure in the draft is checked against them.</span>
          </div>
        ) : (
          <p className="muted small">AI drafting is off for this section: it uses the bank's internal data or is the analyst's own judgement, which is never sent to a language model.</p>
        ))}
      {draftErr && <p className="error small">{draftErr}</p>}
      <Row label={isRec ? 'Recommendation' : 'Narrative'}>
        <textarea rows={12} value={text} readOnly={drafting} onChange={(e) => setText(e.target.value)} />
      </Row>
      {ai && !drafting && (
        <>
          {loose.length ? (
            <div className="box box-warn small">
              Figures not found in this section's facts or calculations: <strong>{loose.join(', ')}</strong>. Correct or remove them before saving.
            </div>
          ) : (
            <div className="box box-ok small">
              {figures.length ? `All ${figures.length} figures in the text match this section's facts and calculations.` : 'The text contains no figures.'} The check covers figures, not meaning: read the draft before saving.
            </div>
          )}
          <UsageLine model={ai.model} fallback={ai.fallback} usage={ai.usage} />
        </>
      )}
      <Row label="Reason for the change" hint="Recorded in the audit trail.">
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </Row>
      {setup && <AiConnectionModal onClose={() => setSetup(false)} />}
    </Modal>
  );
}

function SignModal({ s, mode, onClose }: { s: NoteSection | null; mode: 'section-approved' | 'section-returned' | 'note-submitted' | 'note-approved' | 'note-returned'; onClose: () => void }) {
  const { record, result } = useWs();
  const [text, setText] = useState('');
  const needs = mode === 'section-returned' || mode === 'note-returned';
  const title = {
    'section-approved': `Approve section: ${s?.title}`,
    'section-returned': `Return section: ${s?.title}`,
    'note-submitted': 'Submit the note for review',
    'note-approved': 'Approve the note',
    'note-returned': 'Return the note to the analyst',
  }[mode];
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={needs && text.trim().length < 10}
            onClick={async () => {
              await record(mode, { target: s ? { kind: 'section', id: s.id } : { kind: 'note', id: result.data.caseId }, reason: text.trim() || null, payload: { caseVersion: result.version } });
              onClose();
            }}
          >
            {mode.endsWith('approved') ? 'Approve' : mode === 'note-submitted' ? 'Submit' : 'Return'}
          </button>
        </>
      }
    >
      <p className="hint">
        {mode === 'note-approved'
          ? `Approval applies to case version ${result.version}. Any later change to values, parameters, documents or narrative returns the note to draft.`
          : mode === 'section-approved'
            ? `Approval applies to the section as it stands at case version ${result.version}. A later change to anything the section uses shows the approval as out of date.`
            : mode === 'note-submitted'
              ? 'The reviewer then checks and approves each section, and the approver signs off the note.'
              : 'Say what needs to change. The comment is shown with the section or note and kept in the audit trail.'}
      </p>
      <Row label={needs ? 'Comment' : 'Comment (optional)'}>
        <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
      </Row>
    </Modal>
  );
}

function Section({ s, onEdit, onSign }: { s: NoteSection; onEdit: () => void; onSign: (m: 'section-approved' | 'section-returned') => void }) {
  const { can, result, user } = useWs();
  const facts = s.verifiedFacts;
  const calcs = s.calculatedFacts.filter((i) => i.label !== 'policy-check');
  const checks = s.calculatedFacts.filter((i) => i.label === 'policy-check');
  const own = can('section-approved') ? makerCheckerConflict(result.events, user.id, s.fieldRefs ?? []) : [];
  const editable = can('narrative-edited') && s.applicable && (s.narrative.length > 0 || s.id === 'recommendation');
  return (
    <section className={`note-sec ${s.applicable ? '' : 'note-na'}`} id={`sec-${s.id}`}>
      <div className="note-sec-head">
        <h3>
          {s.order}. {s.title}
        </h3>
        <div className="chips">
          {!s.applicable ? <Chip tone="muted">Not applicable</Chip> : s.populated ? <Chip tone="ok">Populated</Chip> : <Chip tone="warn">Incomplete</Chip>}
          {s.applicable && <StatusChip status={s.reviewerStatus} />}
        </div>
      </div>
      {s.review && (
        <div className={`small ${s.review.stale ? 'box box-warn' : 'muted'}`}>
          {s.review.stale ?? `${s.review.status === 'approved' ? 'Approved' : 'Returned'} by ${s.review.by}, ${fmtDateTime(s.review.at)} (version ${s.review.version})${s.review.note ? `: ${s.review.note}` : ''}`}
        </div>
      )}
      {s.narrative.map((it, i) => (
        <p key={i} className={`narr narr-${it.label}`}>
          <Label l={it.label} /> {it.text} <Cites it={it} />
          {it.status && <span className="muted small"> ({it.status})</span>}
        </p>
      ))}
      {facts.length > 0 && (
        <div className="facts-scroll">
          <table className="grid small facts">
            <thead>
              <tr>
                <th>Extracted fact</th>
                <th>Value</th>
                <th>Source</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {facts.map((it, i) => (
                <tr key={i}>
                  <td>{it.parts?.name ?? it.text.split(': ')[0]}</td>
                  <td>{it.parts?.value ?? it.text.split(': ').slice(1).join(': ')}</td>
                  <td>
                    {it.label === 'analyst-input' ? (
                      <>
                        {/* a value accepted from a checked AI reading also cites the page it was read from */}
                        <span className="muted">reviewer value</span> <Cites it={{ citations: it.citations.filter((c) => c.docId !== 'review') }} />
                      </>
                    ) : (
                      <Cites it={it} />
                    )}
                  </td>
                  <td className="small">{it.status ? <StatusChip status={it.status} /> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {calcs.length > 0 && (
        <div className="facts-scroll">
          <table className="grid small facts">
            <thead>
              <tr>
                <th>System calculation</th>
                <th>Value</th>
                <th>Formula</th>
              </tr>
            </thead>
            <tbody>
              {calcs.map((it, i) => (
                <tr key={i}>
                  <td>{it.parts?.name ?? it.text.split(': ')[0]}</td>
                  <td>{it.parts?.value ?? it.text.split(': ').slice(1).join(': ')}</td>
                  <td className="small muted">{it.parts?.formula ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {checks.map((it, i) => (
        <p key={i} className="narr">
          <Label l="policy-check" /> {it.text}
        </p>
      ))}
      {s.tables.map((t, i) => (
        <TableView key={i} t={t} />
      ))}
      {s.missing.length > 0 && s.applicable && (
        <div className="box box-warn small">
          <strong>Not available or open</strong>
          <ul>
            {s.missing.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </div>
      )}
      {!s.applicable && <p className="muted small">{s.missing.join(' ')}</p>}
      {(editable || (can('section-approved') && s.applicable)) && (
        <div className="actions-row">
          {editable && (
            <button type="button" className="btn-small" onClick={onEdit}>
              {s.id === 'recommendation' ? (s.narrative.length ? 'Edit recommendation' : 'Write recommendation') : 'Edit narrative'}
            </button>
          )}
          {can('section-approved') && s.applicable && (
            <>
              <button
                type="button"
                className="btn-small"
                disabled={own.length > 0 || s.reviewerStatus === 'approved'}
                onClick={() => onSign('section-approved')}
                title={own.length ? 'You changed a value this section uses, so another reviewer must approve it' : s.reviewerStatus === 'approved' ? 'Already approved at this version' : undefined}
              >
                Approve section
              </button>
              <button type="button" className="btn-small" onClick={() => onSign('section-returned')}>
                Return section
              </button>
              {own.length > 0 && (
                <span className="small bad">
                  You changed {own.map((id) => result.fields[id]?.label ?? id).join(', ')}, which this section uses; another reviewer must approve it (maker-checker).
                </span>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

export function Note() {
  const { result, user, can } = useWs();
  const { idx } = useAccess();
  const note = useMemo(() => maskNote(result.note, idx, user.role), [result, idx, user.role]);
  const [edit, setEdit] = useState<NoteSection | null>(null);
  const [sign, setSign] = useState<{ s: NoteSection | null; mode: 'section-approved' | 'section-returned' | 'note-submitted' | 'note-approved' | 'note-returned' } | null>(null);
  const st = result.state.note;
  const applicable = note.sections.filter((s) => s.applicable);
  const approved = applicable.filter((s) => s.reviewerStatus === 'approved');
  const openCritical = result.exceptions.filter((e) => e.status === 'open' && e.severity === 'critical');
  const recWritten = !!result.state.narrative['recommendation'];
  const amountSet = result.params.proposedAmountInr !== null && result.params.proposedAmountInr > 0;
  const checklist: [boolean, string][] = [
    [amountSet, 'Proposed investment amount set'],
    [recWritten, 'Analyst recommendation written'],
    [st.status === 'submitted' || st.status === 'approved', 'Note submitted for review'],
    [approved.length === applicable.length, `Applicable sections approved by a reviewer (${approved.length} of ${applicable.length})`],
    [openCritical.length === 0, openCritical.length === 0 ? 'No critical exceptions open' : `Critical exceptions settled (${openCritical.length} still open: resolve ${openCritical.length === 1 ? 'it' : 'them'}, or a reviewer accepts ${openCritical.length === 1 ? 'it' : 'them'} with a rationale)`],
  ];
  const canApprove = checklist.every(([ok]) => ok) && st.status === 'submitted' && st.by !== user.name;

  return (
    <div className="page note-page">
      <div className="page-head">
        <div>
          <h2>{st.status === 'approved' ? 'IC note' : 'Draft IC note'}</h2>
          <p className="muted">
            {note.title} · {note.template.name} v{note.template.version} · appraisal as of {fmtDate(note.appraisalDate)} · case version {note.caseVersion}
          </p>
        </div>
      </div>

      <div className="cols">
        <section className="panel">
          <h3>
            Note status <StatusChip status={st.status} />
          </h3>
          {st.by && (
            <p className="small muted">
              {st.status} by {st.by}, {fmtDateTime(st.at)}
              {st.comment ? `: ${st.comment}` : ''}
            </p>
          )}
          <ul className="checklist">
            {checklist.map(([ok, t]) => (
              <li key={t} className={ok ? 'ok' : 'todo'}>
                {ok ? 'Done' : 'To do'}: {t}
              </li>
            ))}
          </ul>
          <div className="actions-row">
            {can('note-submitted') && (st.status === 'draft' || st.status === 'returned') && (
              <button type="button" className="btn btn-primary" disabled={!recWritten || !amountSet} onClick={() => setSign({ s: null, mode: 'note-submitted' })}>
                Submit for review
              </button>
            )}
            {can('note-approved') && st.status === 'submitted' && (
              <button type="button" className="btn btn-primary" disabled={!canApprove} onClick={() => setSign({ s: null, mode: 'note-approved' })}>
                Approve note
              </button>
            )}
            {can('note-returned') && st.status === 'submitted' && (
              <button type="button" className="btn" onClick={() => setSign({ s: null, mode: 'note-returned' })}>
                Return to analyst
              </button>
            )}
          </div>
          {can('note-submitted') && !recWritten && <p className="hint">Write the analyst recommendation (section {note.sections.find((s) => s.id === 'recommendation')?.order}) before submitting.</p>}
          {can('note-submitted') && !amountSet && <p className="hint">Set the proposed investment amount in the case parameters before submitting.</p>}
          {can('note-approved') && st.status === 'submitted' && !canApprove && <p className="hint">Approval needs every item above done.</p>}
        </section>
        <section className="panel">
          <h3>How to read this note</h3>
          <ul className="legend">
            {(Object.keys(LABEL) as ContentLabel[]).map((l) => (
              <li key={l}>
                <Label l={l} /> <span className="small">{note.legend[l].split(': ').slice(1).join(': ')}</span>
              </li>
            ))}
          </ul>
          {note.disclaimer.map((d, i) => (
            <p key={i} className="muted small">
              {d}
            </p>
          ))}
        </section>
      </div>

      <nav className="toc">
        {note.sections.map((s) => (
          <button key={s.id} type="button" className={`toc-item ${!s.applicable ? 'muted' : s.reviewerStatus === 'approved' ? 'ok' : !s.populated ? 'warn' : ''}`} onClick={() => document.getElementById(`sec-${s.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
            {s.order}. {s.title}
          </button>
        ))}
      </nav>

      <div className="note-body">
        {note.sections.map((s) => (
          <Section key={s.id} s={s} onEdit={() => setEdit(result.note.sections.find((x) => x.id === s.id) ?? s)} onSign={(mode) => setSign({ s, mode })} />
        ))}
      </div>

      <ExportPanel kinds={['ic-note-docx', 'ic-note-pdf', 'ipo-working']} title="Export the note" />
      {edit && <EditModal s={edit} onClose={() => setEdit(null)} />}
      {sign && <SignModal s={sign.s} mode={sign.mode} onClose={() => setSign(null)} />}
    </div>
  );
}
