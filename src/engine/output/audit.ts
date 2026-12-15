// Audit export (JSON with a hash chain over the event log) and CSV registers (exceptions,
// events). The hash chain lets an auditor confirm the log was not edited: each event's hash
// covers the previous hash and the event itself.

import type { CaseResult } from '../pipeline';
import type { ReviewEvent } from '../types';
import { AccessIndex, canSee, maskEvent, maskText, ROLE_LABELS } from '../security/access';
import { citeLabel, sourceKeys, type ExportUser } from './noteModel';
import { EXCEPTION_TYPE_LABELS } from '../exceptions/build';
import { sha256Hex } from '../util/hash';
import { maskComparison, type VersionComparison } from '../review/compare';

/** JSON with object keys sorted, so the same content always hashes the same. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}

const enc = new TextEncoder();
const GENESIS = '0'.repeat(64);

export interface ChainEntry {
  event: ReviewEvent;
  prevHash: string;
  hash: string;
}

/** The event as it is hashed: every field except the stored link itself. */
export function eventBody(e: ReviewEvent): ReviewEvent {
  if (!('seal' in e)) return e;
  const { seal: _seal, ...body } = e;
  return body;
}

function linkHash(prev: string, e: ReviewEvent): Promise<string> {
  return sha256Hex(enc.encode(prev + canonicalJson(eventBody(e))));
}

/** Work the chain out from the events as they are now (for a log that has no stored links). */
export async function hashChain(events: ReviewEvent[]): Promise<ChainEntry[]> {
  let prev = GENESIS;
  const out: ChainEntry[] = [];
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    const hash = await linkHash(prev, e);
    out.push({ event: eventBody(e), prevHash: prev, hash });
    prev = hash;
  }
  return out;
}

/** Recompute the chain and report the first event whose hash does not match. `start` is the link the first event must carry. */
export async function verifyChain(entries: ChainEntry[], start = GENESIS): Promise<{ ok: boolean; brokenAt: number | null }> {
  let prev = start;
  for (let i = 0; i < entries.length; i++) {
    const h = await linkHash(prev, entries[i].event);
    if (entries[i].prevHash !== prev || entries[i].hash !== h) return { ok: false, brokenAt: entries[i].event.seq };
    prev = h;
  }
  return { ok: true, brokenAt: null };
}

/**
 * Write the chain link onto events as they are recorded: each new event stores the hash of the
 * event before it and its own hash. Checking the log later against these stored links shows an
 * event edited in storage (it no longer matches its own hash) or removed (the next event's link no
 * longer matches).
 */
export async function sealEvents(log: ReviewEvent[], fresh: ReviewEvent[]): Promise<ReviewEvent[]> {
  const ordered = [...log].sort((a, b) => a.seq - b.seq);
  const last = ordered[ordered.length - 1];
  // a log recorded before links were stored is linked to from its worked-out head
  let prev = !last ? GENESIS : (last.seal?.hash ?? (await hashChain(ordered))[ordered.length - 1].hash);
  const out: ReviewEvent[] = [];
  for (const e of [...fresh].sort((a, b) => a.seq - b.seq)) {
    const body = eventBody(e);
    const hash = await linkHash(prev, body);
    out.push({ ...body, seal: { prevHash: prev, hash } });
    prev = hash;
  }
  return out;
}

export interface StoredChainCheck {
  ok: boolean;
  /** sequence number of the first event that does not match its stored link */
  brokenAt: number | null;
  /** events that have no stored link (recorded by a version that did not store them) */
  unsealed: number[];
}

/** Check a log against the links stored when each event was recorded. */
export async function verifyStoredChain(events: ReviewEvent[]): Promise<StoredChainCheck> {
  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  const v = await verifyChain(ordered.map((e) => ({ event: eventBody(e), prevHash: e.seal?.prevHash ?? '', hash: e.seal?.hash ?? '' })));
  return { ...v, unsealed: ordered.filter((e) => !e.seal).map((e) => e.seq) };
}

/**
 * Whether events recorded in a browser were recorded on an earlier copy of a published case. When
 * the published case is built again from its documents, its own events (case created, documents
 * read) get new hashes, and the first event recorded on the earlier copy links to a head the case
 * no longer has. That is told apart from an edit or a removal in storage: each event must still
 * match its own stored link, they must link to one another, and the first must be numbered right
 * after the case's own events (removing the first leaves a gap). A rebuild that changes how many
 * events the case starts with cannot be told apart from a removal, and is reported as a break.
 */
export async function recordedOnEarlierCopy(caseEvents: ReviewEvent[], local: ReviewEvent[]): Promise<boolean> {
  if (!caseEvents.length || !local.length || local.some((e) => !e.seal)) return false;
  const base = [...caseEvents].sort((a, b) => a.seq - b.seq);
  const ordered = [...local].sort((a, b) => a.seq - b.seq);
  const last = base[base.length - 1];
  const head = last.seal?.hash ?? (await hashChain(base))[base.length - 1].hash;
  const first = ordered[0];
  if (first.seal!.prevHash === head || first.seq !== last.seq + 1) return false;
  const v = await verifyChain(
    ordered.map((e) => ({ event: eventBody(e), prevHash: e.seal!.prevHash, hash: e.seal!.hash })),
    first.seal!.prevHash,
  );
  return v.ok;
}

/**
 * The audit export. With `comparison`, it also holds the comparison of two versions the person
 * chose on the Audit screen (WP12), masked for their role as the rest of the file is.
 */
export async function buildAuditExport(result: CaseResult, user: ExportUser, generatedAt: string, comparison?: VersionComparison): Promise<Record<string, unknown>> {
  const idx = new AccessIndex(result);
  const keys = sourceKeys(result.docs);
  // the links stored when each event was recorded, so an edit made in storage shows in the export
  const ordered = [...result.events].sort((a, b) => a.seq - b.seq);
  const check = await verifyStoredChain(ordered);
  const fieldValues = Object.values(result.fields).map((f) => {
    const lvl = idx.field(f.id);
    const visible = canSee(user.role, lvl);
    return {
      id: f.id,
      label: f.label,
      status: f.status,
      unit: f.unit,
      value: visible ? (f.unit === 'TABLE' ? '(table)' : f.value) : maskText(lvl),
      confidence: f.confidence,
      confidentiality: lvl,
      source: f.primary && visible ? { key: keys.get(f.primary.citation.docId), docId: f.primary.citation.docId, page: f.primary.citation.page, locator: f.primary.citation.locator ?? null, method: f.primary.method } : null,
      override: f.override
        ? {
            kind: f.override.kind,
            by: f.override.by,
            at: f.override.at,
            reason: f.override.reason,
            source: f.override.source ?? null,
            eventId: f.override.eventId,
            // a value accepted from a checked AI reading: the model, the reading's event, and the page and passage it was read from
            ...(f.override.ai ? { ai: f.override.ai } : {}),
            ...(f.override.citation && visible ? { citation: { key: keys.get(f.override.citation.docId), docId: f.override.citation.docId, page: f.override.citation.page, excerpt: f.override.citation.excerpt } } : {}),
          }
        : null,
    };
  });
  return {
    format: 'veriipo-audit/1',
    generatedAt,
    generatedBy: { id: user.id, name: user.name, role: user.role, roleLabel: ROLE_LABELS[user.role] },
    engineVersion: result.engineVersion,
    case: { caseId: result.data.caseId, title: result.data.title, createdAt: result.data.createdAt, createdBy: result.data.createdBy, version: result.version },
    parameters: result.params,
    documents: result.docs.map((d) => ({
      key: keys.get(d.docId),
      docId: d.docId,
      title: canSee(user.role, d.confidentiality) ? d.title : maskText(d.confidentiality),
      fileName: canSee(user.role, d.confidentiality) ? d.fileName : null,
      docType: d.docType,
      versionLabel: d.versionLabel,
      versionDate: d.versionDate,
      owner: d.sourceOwner,
      confidentiality: d.confidentiality,
      hierarchyRank: d.hierarchyRank,
      sha256: d.checksumSha256,
      sizeBytes: d.sizeBytes,
      pages: d.pageCount,
      ocrPages: d.ocrPages,
      // pages whose image was sent to the cloud OCR service; absent when none was
      ...(d.cloudOcrPages?.length ? { cloudOcrPages: d.cloudOcrPages } : {}),
      ingestedAt: d.ingestedAt,
      ingestedBy: d.ingestedBy,
      retrievedAt: d.retrievedAt ?? null,
      dataAsOf: d.dataAsOf ?? null,
      sourceUrl: d.sourceUrl ?? null,
      approval: d.approvalStatus ? { status: d.approvalStatus, by: d.approvedBy ?? null, at: d.approvedAt ?? null } : null,
    })),
    // an event recorded above the role's clearance keeps its links but not its content, so it cannot be re-hashed from this file
    events: ordered.map((e) => {
      const m = maskEvent(eventBody(e), idx, user.role);
      return { ...m, prevHash: e.seal?.prevHash ?? null, hash: e.seal?.hash ?? null, ...(m.masked ? { contentMasked: true } : {}) };
    }),
    chainHead: ordered.length ? (ordered[ordered.length - 1].seal?.hash ?? null) : null,
    chainCheck: { verified: check.ok, brokenAt: check.brokenAt, eventsWithoutStoredHash: check.unsealed },
    outcome: { policy: canSee(user.role, 'CONFIDENTIAL') ? result.policy.summary : maskText('CONFIDENTIAL'), stats: result.stats },
    exceptions: result.exceptions.map((e) => {
      const visible = canSee(user.role, idx.exception(e));
      return { id: e.id, type: e.type, severity: e.severity, status: e.status, title: visible ? e.title : maskText(idx.exception(e)), detail: visible ? e.detail : null, resolution: e.resolution ?? null, citations: visible ? e.citations.map((c) => citeLabel(c, keys)) : [] };
    }),
    fields: fieldValues,
    ...(comparison ? { versionComparison: maskComparison(comparison, result, user.role) } : {}),
  };
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

export function exceptionsCsv(result: CaseResult, user: ExportUser): string {
  const idx = new AccessIndex(result);
  const keys = sourceKeys(result.docs);
  return toCsv([
    ['ID', 'Severity', 'Type', 'Item', 'Detail', 'Status', 'By', 'At', 'Rationale', 'Selected value', 'Source', 'Citations'],
    ...result.exceptions.map((e) => {
      const lvl = idx.exception(e);
      const v = canSee(user.role, lvl);
      return [e.id, e.severity, EXCEPTION_TYPE_LABELS[e.type], v ? e.title : maskText(lvl), v ? e.detail : '', e.status, e.resolution?.by, e.resolution?.at, e.resolution?.rationale, v && e.resolution?.selectedValue != null ? String(e.resolution.selectedValue) : '', e.resolution?.source, v ? e.citations.map((c) => citeLabel(c, keys)).join('; ') : ''];
    }),
  ]);
}

export function eventsCsv(result: CaseResult, user: ExportUser): string {
  const idx = new AccessIndex(result);
  const show = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return toCsv([
    ['Seq', 'Event ID', 'At', 'Type', 'Actor', 'Role', 'Target', 'Before', 'After', 'Reason', 'Source', 'Version'],
    ...[...result.events]
      .sort((a, b) => a.seq - b.seq)
      .map((x) => maskEvent(x, idx, user.role))
      .map((e) => [e.seq, e.id, e.at, e.type, e.actor.name, e.actor.role, e.target ? `${e.target.kind}:${e.target.id}` : '', show(e.before), show(e.after), e.reason ?? '', e.source ?? '', e.version]),
  ]);
}
