// Small shared UI pieces: status chips, citation links, modal, form rows, access helpers.

import { useEffect, useMemo, type ReactNode } from 'react';
import type { Citation, Confidentiality, FieldRecord, FieldValue, Unit } from '../engine/types';
import { AccessIndex, canSee, maskText } from '../engine/security/access';
import { citeLabel, sourceKeys } from '../engine/output/noteModel';
import { formatValue } from '../engine/util/format';
import { useWs } from './workspace';

export type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'violet' | 'muted';

export function Chip({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`chip chip-${tone}`} title={title}>
      {children}
    </span>
  );
}

const STATUS: Record<string, [Tone, string]> = {
  validated: ['ok', 'Validated'],
  'single-source': ['neutral', 'Single source'],
  'low-confidence': ['warn', 'Low confidence'],
  conflict: ['bad', 'Conflict'],
  missing: ['bad', 'Missing'],
  'not-applicable': ['muted', 'Not applicable'],
  'not-disclosed': ['muted', 'Not disclosed'],
  'reviewer-corrected': ['violet', 'Corrected'],
  'reviewer-resolved': ['violet', 'Value selected'],
  'analyst-input': ['violet', 'Analyst input'],
  ok: ['ok', 'Computed'],
  'missing-input': ['warn', 'Missing input'],
  'input-unresolved': ['bad', 'Input in conflict'],
  'div-by-zero': ['warn', 'Division by zero'],
  'negative-denominator': ['warn', 'Negative base'],
  'non-comparable-period': ['muted', 'Not comparable'],
  pass: ['ok', 'Pass'],
  fail: ['bad', 'Fail'],
  conditional: ['warn', 'Conditional'],
  'manual-review': ['warn', 'Manual review'],
  open: ['bad', 'Open'],
  resolved: ['ok', 'Resolved'],
  accepted: ['info', 'Accepted'],
  draft: ['neutral', 'Draft'],
  submitted: ['info', 'Submitted'],
  approved: ['ok', 'Approved'],
  returned: ['bad', 'Returned'],
  pending: ['warn', 'Pending approval'],
  rejected: ['bad', 'Rejected'],
  critical: ['bad', 'Critical'],
  high: ['bad', 'High'],
  medium: ['warn', 'Medium'],
  low: ['muted', 'Low'],
};

export function StatusChip({ status, title }: { status: string; title?: string }) {
  const [tone, label] = STATUS[status] ?? ['neutral', status.replace(/-/g, ' ')];
  return (
    <Chip tone={tone} title={title}>
      {label}
    </Chip>
  );
}

export function useKeys() {
  const { result } = useWs();
  return useMemo(() => sourceKeys(result.docs), [result.docs]);
}

export function useAccess() {
  const { result, user } = useWs();
  const idx = useMemo(() => new AccessIndex(result), [result]);
  return { idx, see: (lvl: Confidentiality) => canSee(user.role, lvl) };
}

/** A citation as a link that opens the source at the cited page. */
export function Cite({ c, rawText }: { c: Citation; rawText?: string }) {
  const { openSource, user, result } = useWs();
  const keys = useKeys();
  if (c.docId === 'review') return <span className="cite muted">Reviewer input</span>;
  const doc = result.docs.find((d) => d.docId === c.docId);
  const blocked = doc && !canSee(user.role, doc.confidentiality);
  if (blocked) return <span className="cite muted">{maskText(doc!.confidentiality)}</span>;
  return (
    <button
      type="button"
      className="cite"
      title={`${doc?.title ?? c.fileName}${c.page ? `, page ${c.page}` : ''}${c.locator ? `, ${c.locator}` : ''}\n${c.excerpt ?? ''}`}
      onClick={(e) => {
        e.stopPropagation();
        openSource(c.docId, c.page, { bbox: c.bbox ?? null, excerpt: c.excerpt, locator: c.locator, rawText });
      }}
    >
      {citeLabel(c, keys)}
    </button>
  );
}

export function FieldValueText({ f }: { f: FieldRecord }) {
  const { idx, see } = useAccess();
  const lvl = idx.field(f.id);
  if (!see(lvl)) return <span className="masked">{maskText(lvl)}</span>;
  return <>{showValue(f.value, f.unit)}</>;
}

/** Display of a calculation or policy input: numbers formatted, text inputs (rating, industry) taken from the field. */
export function inputText(i: { kind: string; ref: string; value: number | null; unit: Unit; status?: string }, fields: Record<string, FieldRecord>): { text: string; muted: boolean } {
  if (i.value !== null) return { text: i.unit === 'DATE' ? '' : formatValue(i.value, i.unit), muted: false };
  const f = i.kind === 'field' ? fields[i.ref] : undefined;
  if (f && f.value !== null && (typeof f.value === 'string' || Array.isArray(f.value)) && f.status !== 'conflict') return { text: showValue(f.value, f.unit), muted: false };
  return { text: (i.status ?? 'not available').replace(/-/g, ' '), muted: true };
}

export function showValue(v: FieldValue, unit: Unit): string {
  if (v === null || v === undefined) return '';
  if (unit === 'TABLE' && typeof v === 'object' && !Array.isArray(v)) return `Table, ${v.rows.length} rows`;
  return formatValue(v, unit);
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="btn-plain" onClick={onClose} aria-label="Close">
            Close
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Row({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="form-row">
      <span className="form-label">{label}</span>
      {children}
      {hint && <span className="form-hint">{hint}</span>}
    </label>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function download(bytes: Uint8Array, name: string, mime: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function ReadOnlyNote({ action }: { action: string }) {
  const { user, readOnly, logBroken, earlier } = useWs();
  if (logBroken) return <p className="hint">The review log of this case failed its integrity check, so nothing more can be recorded on it.</p>;
  if (readOnly) return <p className="hint">You are viewing an earlier version; return to the latest version to {action}.</p>;
  if (earlier.length && user.role !== 'viewer' && user.role !== 'auditor') return <p className="hint">Clear the actions recorded on the old copy of this case first (see the note at the top), then you can {action}.</p>;
  return <p className="hint">Your role ({user.role}) cannot {action}. Switch user at the top right.</p>;
}
