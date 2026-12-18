// Document registration: identity, checksum, metadata and source-hierarchy rank.

import type { Confidentiality, DocType, ParsedDocument, SourceDocument } from '../types';
import { sha256Hex } from '../util/hash';
import { DEFAULT_CONFIDENTIALITY, DOC_TYPE_LABELS, HIERARCHY, detectDocType } from '../catalog/sources';
import { nowIso } from '../util/dates';
import { LEVELS } from '../security/access';

export interface IngestInput {
  fileName: string;
  bytes: Uint8Array;
  mediaType?: string;
  docType?: DocType;
  title?: string;
  versionLabel?: string;
  versionDate?: string | null;
  sourceOwner?: string;
  confidentiality?: Confidentiality;
  retrievedAt?: string | null;
  dataAsOf?: string | null;
  sourceUrl?: string | null;
  ingestedBy: string;
  ingestedAt?: string;
  notes?: string[];
}

export function mediaTypeOf(fileName: string): string {
  const n = fileName.toLowerCase();
  if (n.endsWith('.pdf')) return 'application/pdf';
  if (n.endsWith('.json')) return 'application/json';
  if (n.endsWith('.xlsx')) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (n.endsWith('.pptx')) return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  if (n.endsWith('.csv')) return 'text/csv';
  if (n.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  return 'application/octet-stream';
}

const OWNER_HINTS: [RegExp, string][] = [
  [/nse|national stock exchange/i, 'National Stock Exchange of India'],
  [/bse/i, 'BSE Limited'],
  [/chittorgarh/i, 'Chittorgarh.com (investor information portal)'],
  [/investorgain/i, 'InvestorGain (investor information portal)'],
  [/policy/i, 'Bank - Treasury & Investment Policy Committee'],
  [/cme|exposure/i, 'Bank - Treasury Middle Office'],
  [/anchor/i, 'Issuer (filed with stock exchanges)'],
  [/price\s*band|_ad_/i, 'Issuer and BRLMs (statutory advertisement)'],
  [/rhp|prospectus/i, 'Issuer (filed with SEBI / RoC)'],
];

export async function registerDocument(input: IngestInput): Promise<SourceDocument> {
  const docType = input.docType ?? detectDocType(input.fileName);
  const checksum = await sha256Hex(input.bytes);
  const owner = input.sourceOwner ?? OWNER_HINTS.find(([re]) => re.test(input.fileName))?.[1] ?? 'Unspecified';
  return {
    docId: `${docType.toLowerCase().replace(/_/g, '-')}-${checksum.slice(0, 10)}`,
    fileName: input.fileName,
    docType,
    title: input.title ?? `${DOC_TYPE_LABELS[docType]} - ${input.fileName}`,
    versionLabel: input.versionLabel ?? 'v1',
    versionDate: input.versionDate ?? null,
    sourceOwner: owner,
    confidentiality: input.confidentiality ?? DEFAULT_CONFIDENTIALITY[docType],
    checksumSha256: checksum,
    sizeBytes: input.bytes.byteLength,
    mediaType: input.mediaType ?? mediaTypeOf(input.fileName),
    ingestedAt: input.ingestedAt ?? nowIso(),
    ingestedBy: input.ingestedBy,
    pageCount: 0,
    ocrPages: [],
    hierarchyRank: HIERARCHY[docType],
    retrievedAt: input.retrievedAt ?? null,
    dataAsOf: input.dataAsOf ?? null,
    sourceUrl: input.sourceUrl ?? null,
    approvalStatus: docType === 'PUBLIC_SNAPSHOT' ? 'pending' : undefined,
    notes: input.notes ?? [],
  };
}

/**
 * The type the first page of a read document gives, with its file name and number of pages (see
 * detectDocType). Used after a file is read, as a scanned first page has no text before OCR.
 */
export function typeFromFirstPage(doc: SourceDocument, parsed: ParsedDocument): DocType {
  return detectDocType(doc.fileName, parsed.pages[0]?.text ?? '', doc.pageCount || parsed.pages.length);
}

/**
 * The class a document keeps when its type changes after it was read: never more open than the
 * class it had. A type found only from the first page as read may close the class further (a
 * scanned policy extract becomes confidential), but a document shown as internal stays internal
 * until a person classes it public: only public pages go to a language model.
 */
export function classAfterRetype(was: Confidentiality, docType: DocType): Confidentiality {
  const next = DEFAULT_CONFIDENTIALITY[docType];
  return LEVELS.indexOf(next) > LEVELS.indexOf(was) ? next : was;
}

/**
 * The same document under another type: its id and rank follow the type, and so does its title
 * unless a person set it (`keep`). Its class follows classAfterRetype unless a person set it.
 */
export function retypeDocument(doc: SourceDocument, docType: DocType, keep: { confidentiality?: boolean; title?: boolean } = {}): SourceDocument {
  const defaultTitle = `${DOC_TYPE_LABELS[doc.docType]} - ${doc.fileName}`;
  return {
    ...doc,
    docId: `${docType.toLowerCase().replace(/_/g, '-')}-${doc.checksumSha256.slice(0, 10)}`,
    docType,
    hierarchyRank: HIERARCHY[docType],
    confidentiality: keep.confidentiality ? doc.confidentiality : classAfterRetype(doc.confidentiality, docType),
    title: keep.title || doc.title !== defaultTitle ? doc.title : `${DOC_TYPE_LABELS[docType]} - ${doc.fileName}`,
  };
}
