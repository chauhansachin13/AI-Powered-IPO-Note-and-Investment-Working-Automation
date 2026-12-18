// Pure-React renderer for formatted language-model answers (no HTML injection).

import { Fragment, type ReactNode } from 'react';
import { type InlinePart, type MarkedBlock, parseMarkdown } from './markdown';

function renderWithMarkers(text: string, markers: InlinePart['markers'], renderRef?: (n: number) => ReactNode): ReactNode {
  if (!renderRef || !markers.length) return text;
  const out: ReactNode[] = [];
  let cursor = 0;
  markers.forEach((m, idx) => {
    const pos = Math.max(cursor, Math.min(text.length, m.pos));
    if (pos > cursor) out.push(<Fragment key={`t${idx}`}>{text.slice(cursor, pos)}</Fragment>);
    m.refs.forEach((n, rIdx) => out.push(<Fragment key={`r${idx}-${rIdx}`}>{renderRef(n)}</Fragment>));
    cursor = pos;
  });
  if (cursor < text.length) out.push(<Fragment key="end">{text.slice(cursor)}</Fragment>);
  return out;
}

function renderParts(parts: InlinePart[], renderRef?: (n: number) => ReactNode): ReactNode {
  return parts.map((p, i) => {
    const inner = renderWithMarkers(p.text, p.markers, renderRef);
    if (p.style === 'bold') return <strong key={i}>{inner}</strong>;
    if (p.style === 'italic') return <em key={i}>{inner}</em>;
    if (p.style === 'code') return <code key={i} className="mono">{inner}</code>;
    return <Fragment key={i}>{inner}</Fragment>;
  });
}

export function RichText({
  blocks,
  text,
  streaming = false,
  renderRef,
}: {
  blocks?: MarkedBlock[];
  text?: string;
  streaming?: boolean;
  renderRef?: (n: number) => ReactNode;
}) {
  const input: MarkedBlock[] = blocks ?? (text ? [{ text, refs: [] }] : []);
  const parsed = parseMarkdown(input, streaming);
  if (!parsed.length) return null;
  return (
    <div className="md">
      {parsed.map((b, i) => {
        if (b.kind === 'heading') {
          return (
            <div key={i} className="md-h">
              {renderParts(b.parts, renderRef)}
            </div>
          );
        }
        if (b.kind === 'ul') {
          return (
            <ul key={i} className="md-list">
              {b.items.map((item, j) => (
                <li key={j}>{renderParts(item, renderRef)}</li>
              ))}
            </ul>
          );
        }
        if (b.kind === 'ol') {
          return (
            <ol key={i} className="md-list">
              {b.items.map((item, j) => (
                <li key={j}>{renderParts(item, renderRef)}</li>
              ))}
            </ol>
          );
        }
        if (b.kind === 'table') {
          return (
            <table key={i} className="md-tbl">
              <thead>
                <tr>
                  {b.head.map((cell, c) => (
                    <th key={c}>{renderParts(cell, renderRef)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c}>{renderParts(cell, renderRef)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        }
        return (
          <p key={i} className="md-p">
            {b.lines.map((ln, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {renderParts(ln, renderRef)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
