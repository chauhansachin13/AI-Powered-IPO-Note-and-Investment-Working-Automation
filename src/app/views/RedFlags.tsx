import { useWs } from '../workspace';
import { Chip, Cite, useAccess } from '../ui';
import { maskText } from '../../engine/security/access';
import { raised, type RedFlagCheck } from '../../engine/redflags/detect';
import type { NoteItem } from '../../engine/types';

const LEVEL_TONE = { high: 'bad', medium: 'warn', low: 'info' } as const;
const LEVEL_WORD = { high: 'High', medium: 'Medium', low: 'Low' } as const;

/** A check's state: its level where it is raised, else that it is clear or could not be made. */
export function FlagChip({ c }: { c: RedFlagCheck }) {
  if (c.status === 'flag') return <Chip tone={LEVEL_TONE[c.level ?? 'low']}>{LEVEL_WORD[c.level ?? 'low']}</Chip>;
  return c.status === 'clear' ? <Chip tone="ok">Clear</Chip> : <Chip tone="muted">Not checked</Chip>;
}

function Sources({ citations }: { citations: NoteItem['citations'] }) {
  if (!citations.length) return null;
  return (
    <span className="cites">
      {citations.slice(0, 4).map((x, i) => (
        <Cite key={i} c={x} />
      ))}
    </span>
  );
}

/** The whole IPO in a few sentences, each with the pages it comes from. */
export function IpoSummary() {
  const { result } = useWs();
  const { see, idx } = useAccess();
  return (
    <section className="panel ipo-summary">
      <h3>The IPO in brief</h3>
      {result.summary.map((it, i) => {
        const lvl = idx.refs(it.refs, it.citations);
        return (
          <p key={i}>
            {see(lvl) ? it.text : maskText(lvl)} {see(lvl) && <Sources citations={it.citations} />}
          </p>
        );
      })}
      <p className="hint">Put together by fixed rules from the values read, with no view on whether to invest. What is not known yet is left out.</p>
    </section>
  );
}

/** The flags raised, for the overview. */
export function RedFlagPanel({ go }: { go: (tab: string, q?: string) => void }) {
  const { result } = useWs();
  const { see, idx } = useAccess();
  const up = raised(result.redFlags);
  const open = result.redFlags.filter((c) => c.status === 'open').length;
  return (
    <section className="panel">
      <h3>Red flags</h3>
      {up.length === 0 ? (
        <p className="muted">No check raised a flag.</p>
      ) : (
        <table className="grid">
          <tbody>
            {up.map((c) => (
              <tr key={c.id} className="clickable" onClick={() => go('redflags')}>
                <td style={{ width: 90 }}>
                  <FlagChip c={c} />
                </td>
                <td>{see(idx.refs(c.refs, c.citations)) ? c.title : maskText(idx.refs(c.refs, c.citations))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button type="button" className="btn-plain" onClick={() => go('redflags')}>
        {up.length} of {result.redFlags.length} checks raised{open ? `, ${open} could not be made` : ''}
      </button>
    </section>
  );
}

export function RedFlags() {
  const { result } = useWs();
  const { see, idx } = useAccess();
  const up = raised(result.redFlags);
  const open = result.redFlags.filter((c) => c.status === 'open');
  const clear = result.redFlags.filter((c) => c.status === 'clear');
  const table = (title: string, hint: string, list: RedFlagCheck[]) =>
    list.length > 0 && (
      <section className="panel">
        <h3>
          {title} ({list.length})
        </h3>
        <p className="hint">{hint}</p>
        <div className="table-scroll">
          <table className="grid">
            <thead>
              <tr>
                <th style={{ width: 100 }}>Level</th>
                <th style={{ width: 220 }}>Check</th>
                <th>What was found</th>
                <th style={{ width: 170 }}>Source</th>
              </tr>
            </thead>
            <tbody>
              {list.map((c) => {
                const lvl = idx.refs(c.refs, c.citations);
                return (
                  <tr key={c.id} id={c.id}>
                    <td>
                      <FlagChip c={c} />
                    </td>
                    <td>
                      {c.title}
                      <div className="muted small">{c.group}</div>
                    </td>
                    <td>
                      <div>{see(lvl) ? c.finding : maskText(lvl)}</div>
                      <div className="muted small">Rule: {c.rule}.</div>
                    </td>
                    <td>{see(lvl) && <Sources citations={c.citations} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    );
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h2>Red flags</h2>
          <p className="muted">
            {up.length} raised, {clear.length} clear, {open.length} not checked. {result.redFlags.length} fixed rules run on the values and sentences read from the documents; no model is asked. The levels are VeriIPO's own
            screening levels, not limits of the Investment Policy. A flag is a prompt to look at the page, not a decision.
          </p>
        </div>
      </div>
      {table('Raised', 'The most serious first. Open the source to read it in the document.', up)}
      {table('Not checked', 'The documents did not give what the check needs, or say nothing on it. This is not a clean result.', open)}
      {table('Clear', 'The figures do not meet the rule, or the document itself says there is nothing.', clear)}
    </div>
  );
}
