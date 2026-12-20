// Core domain types for VeriIPO.
// Everything the engine produces is plain JSON-serialisable data so a case can be
// saved, exported, diffed between versions and replayed.

export type DocType =
  | 'RHP'
  | 'DRHP'
  | 'ABRIDGED_PROSPECTUS'
  | 'ANCHOR_ALLOCATION'
  | 'EXCHANGE_ISSUE_INFO'
  | 'PRICE_BAND_AD'
  | 'RATING_RATIONALE'
  | 'INVESTMENT_POLICY'
  | 'EXPOSURE_SUMMARY'
  | 'PUBLIC_SNAPSHOT'
  | 'PREVIOUS_NOTE'
  | 'OUTPUT_TEMPLATE'
  | 'OTHER';

export type Confidentiality = 'PUBLIC' | 'INTERNAL' | 'CONFIDENTIAL' | 'RESTRICTED';

export type Board = 'MAINBOARD' | 'SME';

/** Units used across fields and metrics. Money is always stored in rupees (INR). */
export type Unit =
  | 'INR' // absolute rupees (money)
  | 'INR_PER_SHARE'
  | 'SHARES'
  | 'PCT' // percent number, 12.5 means 12.5 %
  | 'TIMES' // multiple, x
  | 'DAYS'
  | 'COUNT'
  | 'DATE' // ISO yyyy-mm-dd
  | 'TEXT'
  | 'LIST' // string[]
  | 'TABLE'; // TableValue

export interface TableValue {
  columns: string[];
  rows: (string | number | null)[][];
  /** the page each row is printed on, where a table runs over pages */
  rowPages?: number[];
}

export type FieldValue = number | string | string[] | TableValue | null;

export interface SourceDocument {
  docId: string;
  fileName: string;
  docType: DocType;
  title: string;
  versionLabel: string;
  versionDate: string | null; // ISO date of the document version (e.g. RHP date)
  sourceOwner: string;
  confidentiality: Confidentiality;
  checksumSha256: string;
  sizeBytes: number;
  mediaType: string;
  ingestedAt: string; // ISO timestamp
  ingestedBy: string;
  pageCount: number;
  ocrPages: number[];
  /** Of ocrPages, those read by the cloud OCR service; absent when none was. */
  cloudOcrPages?: number[];
  /** Mean OCR confidence over ocrPages (0..100), when any page was read by OCR. */
  ocrMeanConfidence?: number | null;
  /** For an offer document: how its chapters were found, and the chapters a reader asked for and did not get. */
  sectionMap?: SectionMapSummary;
  hierarchyRank: number; // 1 = highest authority
  retrievedAt?: string | null; // snapshots: when the data was captured
  dataAsOf?: string | null; // snapshots: the time the data refers to
  sourceUrl?: string | null;
  approvalStatus?: 'approved' | 'pending' | 'rejected';
  approvedBy?: string | null;
  approvedAt?: string | null;
  notes?: string[];
}

// ---------------------------------------------------------------------------
// Parsed document model
// ---------------------------------------------------------------------------

/** How the start of a chapter was found: the contents list with the printed page numbers, the PDF's bookmarks, or the headings on the pages. */
export type SectionMethod = 'contents' | 'bookmarks' | 'headings';

/**
 * A chapter a reader asked for that is not in the chapter map of its document, and what was read
 * in its place: the pages under a heading of that name found somewhere on a page, or the whole
 * document. Values read that way carry a lower confidence.
 */
export interface ChapterNotFound {
  name: string;
  searched: 'heading' | 'document';
  /** the page the heading was found on, when one was */
  page?: number;
}

export interface SectionMapSummary {
  /** chapters in the map */
  found: number;
  /** of those, how many start on a page that carries their title as a heading */
  confirmed: number;
  byMethod: Partial<Record<SectionMethod, number>>;
  notFound: ChapterNotFound[];
}

/** One PDF bookmark: its title and the page it points to. */
export interface OutlineEntry {
  title: string;
  page: number; // 1-based physical page
  level: number; // 1 = top of the bookmark tree
}

export interface Cell {
  text: string;
  x0: number;
  x1: number;
  y: number; // baseline, PDF user space (origin bottom-left)
  h: number; // text height
  conf?: number; // OCR confidence 0..100
}

export interface Line {
  y: number;
  x0: number;
  x1: number;
  h: number;
  text: string;
  cells: Cell[];
}

export interface ParsedPage {
  pageNo: number; // 1-based physical page
  printedPage: string | null; // page number printed on the page, if any
  width: number;
  height: number;
  lines: Line[];
  text: string;
  source: 'text' | 'ocr';
  ocrConfidence?: number;
  /** Which OCR read the page: the one in the application ('local') or the cloud service. */
  ocrEngine?: 'local' | 'cloud';
  /**
   * A page read by the OCR in the application is read twice (ocr/agree.ts): the figures the two
   * readings disagree on, each with both readings ('' where the second read nothing there), and the
   * figures they agree on. null when the second reading was not made or failed.
   */
  ocrReadings?: {
    differ: { first: string; second: string; box?: [number, number, number, number] }[];
    agreed: string[];
    /**
     * Figures the rules of ocr/figureForm.ts changed in the reading the readers see: what was read, what
     * is used, its place, and the doubt a value read from it carries (kind 'repaired': its form put
     * right, a third reading giving the same figure; 'chosen': one of two readings with other digits,
     * chosen by its form or by a third reading) or, for 'confirmed' (a change of form the second and
     * the third readings both give), the note it carries.
     */
    changed?: { read: string; as: string; box?: [number, number, number, number]; kind: 'repaired' | 'confirmed' | 'chosen'; text: string }[];
    /** the version of those rules the page was read with (FIGURE_RULES_VERSION); a cached page read with another is read again */
    settled?: number;
  } | null;
  /**
   * Companion OCR view from the thin-rule-cleaned sparse-text second pass (kept on anchor letters
   * and price-band ads only). Lets arithmetic-verified table readers and missing-field fallbacks
   * use the second pass directly without breaking running prose lines.
   */
  ocrAlt?: { lines: Line[]; text: string };
  /**
   * Conditional third OCR view from thin-rule-cleaned uniform-block mode (PSM 6), run ONLY on
   * anchor letters whose allocation table fails to add up after Pass 1, Pass 2, and ROVER fusion.
   * null means rescue was attempted and failed (prevents re-OCRing on cached loads).
   */
  ocrBlock?: { lines: Line[]; text: string } | null;
  section?: string | null;
  /**
   * Set on the copy of a page handed to a reader that asked for a chapter the document's chapter
   * map does not have (extract/common.ts): a value read from it is marked as such.
   */
  chapterNotFound?: ChapterNotFound;
}

export interface ParsedDocument {
  docId: string;
  pages: ParsedPage[];
  /** Map from printed page label to physical page number (when detectable). */
  printedPageIndex: Record<string, number>;
  /** Detected sections (from the contents list, the bookmarks or the headings on the pages). */
  sections: SectionRange[];
  /** The PDF's bookmarks, when it has any. */
  outline?: OutlineEntry[];
  /** Chapters the readers asked for and did not find in `sections` (filled in during extraction). */
  chaptersNotFound?: ChapterNotFound[];
  /** Structured payload for non-PDF inputs (JSON snapshots, spreadsheets). */
  structured?: unknown;
  warnings: string[];
}

export interface SectionRange {
  title: string;
  startPage: number; // physical
  endPage: number; // physical, inclusive
  level: number;
  /** which route placed the start of the chapter */
  method?: SectionMethod;
  /** the start page carries the title as a heading at its top */
  confirmed?: boolean;
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

export type FieldGroup =
  | 'issuer'
  | 'rating'
  | 'issue'
  | 'capital'
  | 'objects'
  | 'financial'
  | 'kpi'
  | 'valuation'
  | 'anchor'
  | 'market'
  | 'risk'
  | 'policy'
  | 'exposure'
  | 'deal';

export type Mandatory = 'critical' | 'non-critical' | 'optional';

export interface FieldDef {
  key: string;
  label: string;
  group: FieldGroup;
  unit: Unit;
  periodic?: boolean; // value per financial period
  periods?: 'annual' | 'annual+stub';
  mandatory: Mandatory;
  applicableTo: Board[];
  changeable?: boolean; // market information that goes stale
  freshnessHours?: number; // for changeable data
  confidentiality?: Confidentiality;
  description?: string;
  /** Relative tolerance used when comparing values from different sources. */
  tolerance?: number;
  /** Absolute tolerance (in field units) used when comparing values. */
  absTolerance?: number;
  /** Only applicable for an issue with a fresh issue / with anchor etc. */
  condition?: 'freshIssue' | 'ofs' | 'anchor' | 'postListing' | 'employeeReservation' | 'afterOpen';
  /**
   * 'none' for descriptive text that sources word differently (never a conflict). 'symbol' for a
   * code whose signs carry meaning ("A-" is a notch below "A"): compared as printed, every letter
   * and sign, with only case and spaces ignored.
   */
  compare?: 'value' | 'none' | 'symbol';
  /**
   * The value is a class assigned to what a source prints (an issue type, a listing board, an
   * industry bucket), not the words printed: a second reading of the page cannot confirm or
   * contradict it.
   */
  classified?: boolean;
  /** For changeable data: the value becomes final after the date held in this field (e.g. subscription after issue close). */
  finalAfter?: string;
}

export interface Citation {
  docId: string;
  fileName: string;
  docType: DocType;
  page: number | null; // physical page (null for structured sources)
  printedPage?: string | null;
  section?: string | null;
  excerpt: string;
  bbox?: [number, number, number, number] | null; // x0, y0, x1, y1 in PDF points
  locator?: string; // e.g. "Table: Summary of restated consolidated statement of profit and loss"
}

export type ExtractionMethod = 'table' | 'pattern' | 'snapshot' | 'ocr' | 'spreadsheet' | 'derived-in-source' | 'manual';

/**
 * A document note that explains why fields were left unfilled although the document was read (a
 * table that did not add up, a reading that was not a legal value). The exception for each of those
 * fields, when it stays missing, quotes the note.
 */
export interface FieldNote {
  keys: string[];
  text: string;
  /**
   * The source states that the item does not exist ("there are no listed companies in a similar
   * business", "the Company does not have an identifiable promoter"). A field no source gives a
   * value for is then not applicable, with this text as the reason, and not a gap.
   */
  absent?: boolean;
  /** the note holds for issues on this board only */
  board?: Board;
}

export interface Candidate {
  id: string;
  fieldKey: string;
  period?: string | null;
  value: FieldValue;
  unit: Unit;
  rawText: string;
  citation: Citation;
  confidence: number; // 0..1
  method: ExtractionMethod;
  hierarchyRank: number;
  observedAt?: string | null; // when the source says the value is as of
  notes?: string[];
  /** Unit of the last disclosed digit in field units (e.g. 10,000 INR for a figure given to 0.01 million). */
  precision?: number | null;
  /**
   * Field keys this reading was worked out from, where the source does not print the figure itself
   * (an anchor amount taken as allocated shares x allocation price). A cross-check between the
   * same figures would only repeat that arithmetic, so it is not run on such a reading.
   */
  derivedFrom?: string[];
  /**
   * The same quantity at the floor price, where it depends on the offer price (a fresh issue sized
   * as an amount gives more shares at the floor than at the cap). The value is the figure at the cap
   * price; checks made at the floor price use this one.
   */
  atFloor?: number;
  /**
   * The chapter the reader asked for was not in the document's chapter map, and the value was read
   * from the pages under a heading of that name or from a search of the whole document: its name.
   */
  chapterNotFound?: string;
  /** The Investment Policy states this value for issues on one board only. */
  board?: Board;
  /**
   * The reader that made the reading, where a second reading by the same reader says nothing more.
   * The summary-table reader knows a row by its label alone, so the same table printed again (in
   * the abridged prospectus, or in another chapter) is misread the same way: two of its readings
   * are one reading made twice, and do not confirm each other.
   */
  reader?: 'summary-table';
  /**
   * What the page itself gives to doubt this reading, found by the reader that made it (a part of
   * the offer read as its whole while a total row is printed, an amount converted at another scale
   * than its table heading names, a column whose heading is not the period it is filed under). A
   * value that rests only on doubted readings is kept but marked low-confidence, with an exception
   * that says what to check. A reading worked out from doubted readings carries their doubts.
   */
  doubts?: Doubt[];
}

/** The plausibility rules a reading or a value can fail. */
export type PlausibilityRule = 'zero-or-placeholder' | 'part-as-total' | 'scale-vs-heading' | 'column-vs-period' | 'ocr-readings-differ' | 'ocr-figure-repaired';

export interface Doubt {
  rule: PlausibilityRule;
  /** what to check, in words for the reviewer */
  text: string;
}

/** A doubt on a value in use: every reading behind the value carries it, or a rule on the value itself raised it. */
export interface FieldFlag {
  rule: PlausibilityRule | 'zero-without-print' | 'anchor-price-outside-band';
  text: string;
  /** the readings behind the value that the doubt is about */
  candidateIds: string[];
}

export type FieldStatus =
  | 'validated' // two or more independent sources agree, or a source passed all validations
  | 'single-source'
  | 'low-confidence'
  | 'conflict'
  | 'missing'
  | 'not-applicable'
  | 'reviewer-corrected'
  | 'reviewer-resolved'
  | 'analyst-input';

/**
 * A person's record that the documents do not disclose a value: who, when, the pages they checked
 * and why. The field keeps no value (calculations and policy checks treat it as missing); the note
 * shows the record in the section, and the missing-value exception closes only when the person may
 * accept an exception of its severity (a critical one: a reviewer).
 */
export interface NotDisclosed {
  by: string;
  role: Role | 'system';
  at: string;
  reason: string;
  pages: string;
  eventId: string;
}

export interface ValidationResult {
  status: 'pass' | 'warn' | 'fail';
  messages: string[];
}

export interface FieldRecord {
  id: string; // fieldKey or fieldKey@period
  fieldKey: string;
  label: string;
  group: FieldGroup;
  period: string | null;
  value: FieldValue;
  unit: Unit;
  status: FieldStatus;
  validation: ValidationResult;
  confidence: number;
  mandatory: Mandatory;
  primary: Candidate | null;
  candidates: Candidate[];
  conflict?: ConflictInfo | null;
  override?: Override | null;
  stale?: StalenessInfo | null;
  changeable?: boolean;
  confidentiality: Confidentiality;
  /** Candidates not used, with the reason (post-dated, snapshot not approved, OCR outlier...). */
  setAside?: SetAsideCandidate[];
  /** Agreement, tolerance and cross-check notes shown to the reviewer. */
  notes?: string[];
  /**
   * How the readings of a validated value agree: 'independent' when sources that do not depend on
   * each other state it, 'internal' when it is the same figure in more than one place of one
   * party's own documents (consistent, but said by one party), 'second-reading' when a single
   * reading was confirmed by a blind second reading of the same page (FieldRecord.secondReading).
   * Not set when the value was confirmed another way, such as a cross-check that adds up.
   */
  agreement?: 'independent' | 'internal' | 'second-reading';
  applicability?: string | null;
  /** The reason in `applicability` is a source's own statement that the item does not exist. */
  statedAbsent?: boolean;
  /**
   * Fields this value was worked out from, such as the industry exposure looked up by the issuer's
   * industry. A section using this value also depends on them (maker-checker, stale approvals).
   */
  dependsOn?: string[];
  /**
   * What the language model read for this field when the gaps of the case were searched ("Fill
   * gaps with AI"). A suggestion for a person, never the value in use.
   */
  aiReading?: AiReading | null;
  /**
   * The blind second reading of the value's page recorded for this field, compared with the value
   * in use on this run (WP4). Never a value in use: an agreement may confirm a single-source value,
   * a disagreement makes the field a conflict with the engine's value proposed.
   */
  secondReading?: SecondReadingResult | null;
  /** a person's record that the documents do not disclose this value (the field stays missing) */
  notDisclosed?: NotDisclosed | null;
  /**
   * Plausibility flags on the value in use (see Candidate.doubts). A flagged value is kept, marked
   * low-confidence, never confirmed by a cross-check, and raised as an "implausible value"
   * exception until a person confirms or corrects it.
   */
  flags?: FieldFlag[];
}

/**
 * A value the language model read from the public pages for a field the readers left empty. It is
 * never a value in use. A reading that passed every check is offered to a person, who accepts it
 * (the value is then an analyst input that keeps the reading's page and quote) or leaves it; one
 * that failed a check stays with the field's exception, with the model's answer shown.
 */
export interface AiReading {
  fieldId: string;
  /** the event that recorded the reading, and when */
  eventId: string;
  at: string;
  model: string | null;
  outcome: 'checked' | 'failed-check' | 'not-found';
  /** the value read, in the field's unit (an amount in rupees); null when none could be read */
  value: FieldValue;
  unit: Unit;
  /** the model's answer as it wrote it */
  answer: { value: string | null; unit: string | null; where: string | null };
  /** for a figure: as printed, and for an amount the scale stated on the page */
  printed?: string | null;
  scale?: number | null;
  checks: { ok: boolean; text: string }[];
  /** the passage the value was traced to: document, page, the quoted words and their place on the page */
  citation: Citation | null;
  /** the pages sent to the model for this field (public pages only) */
  pages: { docId: string; page: number }[];
  /** requests the field was part of: 2 when it was asked again with the pages of its whole chapter */
  attempts: number;
}

/**
 * A second, blind reading of a single-source critical value by the language model, from the page
 * the engine cited (WP4). It is never a value in use: the pipeline compares it with the value in
 * use on every run; an agreement adds a second reading to the value, a disagreement is a conflict
 * for a person to resolve.
 */
export interface SecondReading {
  fieldId: string;
  /** the event that recorded the reading, and when */
  eventId: string;
  at: string;
  model: string | null;
  /** read from the page's text, or from the page image (a page the engine read by OCR) */
  mode: 'text' | 'image';
  /** the page the engine's value was cited on, which the reading was made from */
  page: { docId: string; page: number };
  outcome: 'read' | 'failed-check' | 'not-found';
  /** the value read, in the field's unit (an amount in rupees); null when none could be read */
  value: FieldValue;
  unit: Unit;
  answer: { value: string | null; unit: string | null; where: string | null };
  printed?: string | null;
  scale?: number | null;
  checks: { ok: boolean; text: string }[];
  /** the passage the value was traced to (a text reading) */
  citation: Citation | null;
  /** the words printed next to the figure, as the model gave them (an image reading) */
  quote?: string | null;
  /** requests the value was part of: 2 when it was asked again with the neighbouring pages */
  attempts: number;
  /** the engine's value and reading when the second reading was made: for the audit, never sent to the model */
  engineAtReading: { value: FieldValue; candidateId: string | null };
}

/** A second reading compared with the value in use, and what the comparison did to the field. */
export interface SecondReadingResult {
  reading: SecondReading;
  /** null when the reading gave no value to compare (not found, or a failed check) */
  result: 'agrees' | 'fewer-digits' | 'disagrees' | null;
  oneDigitApart: boolean;
  /**
   * What it did: confirmed the value, added a note, made a conflict, or nothing. A disagreeing
   * reading of a page image is weighed by the checks first: 'backed' when they agree with the
   * engine's value (a note only), 'unconfirmed' when none tells the two apart (an exception, and no
   * check may confirm the value).
   */
  effect: 'confirmed' | 'noted' | 'conflict' | 'backed' | 'unconfirmed' | 'none';
  /** one sentence for the field panel and the audit */
  text: string;
}

export interface SetAsideCandidate {
  candidateId: string;
  reason: 'post-dated' | 'not-approved' | 'excluded' | 'ocr-outlier' | 'chapter-not-found' | 'other-board';
  detail: string;
}

export interface ConflictInfo {
  values: { value: FieldValue; candidateIds: string[]; sources: string[] }[];
  proposedCandidateId: string | null; // by source hierarchy; never applied silently
  material: boolean;
  explanation?: string | null;
}

export interface StalenessInfo {
  dataAsOf: string | null;
  retrievedAt: string | null;
  ageHours: number | null;
  status: 'fresh' | 'stale' | 'post-dated' | 'unknown';
  message: string;
}

export interface Override {
  eventId: string;
  kind: 'correction' | 'selection' | 'analyst-input';
  value: FieldValue;
  unit: Unit;
  reason: string;
  source?: string | null;
  candidateId?: string | null;
  /** for a selection of a table, the fingerprint of the table selected (util/hash valueKey) */
  valueKey?: string | null;
  by: string;
  at: string;
  /**
   * Where the value stands in a document of the case. Set when the value was accepted from a
   * checked AI reading as it was read: the note then cites the page and the quoted passage.
   */
  citation?: Citation | null;
  /**
   * For a policy threshold a person entered or corrected: the clause it is in, as printed ("4.1",
   * "Para 5(a)"), and the page of the policy, as they gave them.
   */
  clauseRef?: { clause: string; page: number | null; docId: string | null; wording?: 'less than' | 'not above' | null } | null;
  /** Set when the value came from an AI reading: the model, the event that recorded the reading, and the batch it was accepted in. */
  /** the AI reading the value was accepted from: gap filling ('fill-gaps', the default) or a second reading */
  ai?: { model: string | null; readingEventId: string | null; batch: string | null; task?: 'fill-gaps' | 'second-reading' } | null;
}

// ---------------------------------------------------------------------------
// Calculations
// ---------------------------------------------------------------------------

export type MetricStatus =
  | 'ok'
  | 'missing-input'
  | 'div-by-zero'
  | 'negative-denominator'
  | 'non-comparable-period'
  | 'input-unresolved'
  | 'not-applicable';

export interface MetricInput {
  ref: string; // field id or metric id
  label: string;
  value: number | null;
  unit: Unit;
  period: string | null;
  kind: 'field' | 'metric' | 'parameter';
  status?: string;
  citation?: Citation | null;
}

export interface MetricRecord {
  id: string; // metricKey@period
  key: string;
  label: string;
  category: 'growth' | 'profitability' | 'leverage' | 'returns' | 'liquidity' | 'efficiency' | 'valuation' | 'issue' | 'anchor' | 'exposure' | 'market';
  period: string | null;
  value: number | null;
  unit: Unit;
  formula: string;
  /** spreadsheet formula template: {i} = input i, {*} = all inputs, {p:name} = case parameter */
  xl?: string | null;
  inputs: MetricInput[];
  status: MetricStatus;
  messages: string[];
  /** Value reported by the issuer for the same metric (e.g. KPI table), for reconciliation. */
  reported?: { value: number; citation: Citation; difference: number; withinTolerance: boolean } | null;
}

// ---------------------------------------------------------------------------
// Policy compliance
// ---------------------------------------------------------------------------

export type ComplianceStatus = 'pass' | 'fail' | 'conditional' | 'manual-review' | 'not-applicable';

export interface ComplianceRecord {
  ruleId: string;
  rule: string;
  category: 'eligibility' | 'concentration' | 'limit' | 'risk-control';
  mandatory: boolean;
  clause: string; // e.g. "Clause 4.1"
  clauseText: string | null; // as read from the policy document
  clausePage: number | null;
  threshold: string;
  thresholdValue: number | string | null;
  actual: string;
  actualValue: number | string | null;
  status: ComplianceStatus;
  reasons: string[];
  /** the main finding in one sentence (the deciding reason) */
  finding?: string | null;
  inputs: MetricInput[];
  utilisation?: { limit: number; used: number; proposed: number; total: number; headroom: number; utilisationPct: number; unit: Unit } | null;
  reviewerNote?: string | null;
  policyTextVerified: boolean;
  /** how the case value is compared with the threshold, for the working's live re-test */
  comparison?: '<' | '<=' | '>=' | null;
}

/** A person's record that the figures of the exposure summary as on a date are current on a later one. */
export interface ExposureConfirmation {
  /** the as-on date of the summary confirmed */
  asOf: string;
  /** the date on which its figures are confirmed current */
  currentOn: string;
  by: string;
  at: string;
  reason: string;
  eventId: string;
}

export interface ComplianceSummary {
  policyVersion: string | null;
  policyEffectiveDate: string | null;
  policyVerified: boolean;
  conclusionBlocked: boolean;
  blockReasons: string[];
  counts: Record<ComplianceStatus, number>;
  indicativeOutcome: string; // never a decision; e.g. "All mandatory checks pass" / "Breach - IC exception approval required"
}

// ---------------------------------------------------------------------------
// Exceptions
// ---------------------------------------------------------------------------

export type ExceptionType =
  | 'missing-field'
  | 'conflict'
  | 'stale-market-data'
  | 'unsupported-calculation'
  | 'low-confidence'
  | 'policy-breach'
  | 'policy-uncertain'
  | 'validation-failure'
  | 'post-dated-data'
  | 'source-not-approved'
  | 'ocr-set-aside'
  | 'section-not-found'
  | 'implausible-value'
  | 'second-reading-unconfirmed';

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface ExceptionRecord {
  id: string;
  type: ExceptionType;
  severity: Severity;
  title: string;
  detail: string;
  fieldId?: string | null;
  metricId?: string | null;
  ruleId?: string | null;
  citations: Citation[];
  status: 'open' | 'resolved' | 'accepted';
  resolution?: { by: string; at: string; rationale: string; selectedValue?: FieldValue; source?: string | null; eventId: string } | null;
}

// ---------------------------------------------------------------------------
// Review workflow, audit and versions
// ---------------------------------------------------------------------------

export type Role = 'analyst' | 'reviewer' | 'approver' | 'auditor' | 'viewer';

export interface User {
  id: string;
  name: string;
  role: Role;
}

export type ReviewEventType =
  | 'case-created'
  | 'document-ingested'
  | 'document-removed'
  | 'snapshot-approved'
  | 'snapshot-rejected'
  | 'pipeline-run'
  | 'field-corrected'
  | 'conflict-resolved'
  | 'exception-accepted'
  | 'exception-reopened'
  | 'analyst-input'
  | 'parameter-changed'
  | 'comment-added'
  | 'section-approved'
  | 'section-returned'
  | 'note-submitted'
  | 'note-approved'
  | 'note-returned'
  | 'outputs-generated'
  | 'export'
  | 'narrative-edited'
  | 'ai-readings-recorded'
  | 'second-readings-recorded'
  /** a person records that the documents do not disclose a value, with the pages checked (or withdraws that record) */
  | 'field-not-disclosed'
  /** a person records, with a reason, that the figures of the exposure summary are current on a date */
  | 'exposure-confirmed'
  /** a person turns down a checked AI reading before it is accepted, with a reason: it is never offered again */
  | 'ai-reading-rejected';

export interface ReviewEvent {
  id: string;
  seq: number;
  type: ReviewEventType;
  at: string;
  actor: { id: string; name: string; role: Role | 'system' };
  target?: { kind: 'field' | 'exception' | 'section' | 'document' | 'case' | 'parameter' | 'note' | 'metric' | 'rule'; id: string } | null;
  before?: FieldValue | Record<string, unknown> | null;
  after?: FieldValue | Record<string, unknown> | null;
  reason?: string | null;
  source?: string | null;
  payload?: Record<string, unknown> | null;
  version: number; // case version after this event
  /**
   * Hash chain link written when the event is recorded: the hash of the event before it and this
   * event's own hash (over every other field). Checking these stored links, not hashes worked out
   * again, is what shows an event was changed or removed after it was recorded.
   */
  seal?: { prevHash: string; hash: string } | null;
}

// ---------------------------------------------------------------------------
// IC note
// ---------------------------------------------------------------------------

export type ContentLabel = 'extracted-fact' | 'system-calculation' | 'ai-narrative' | 'analyst-input' | 'policy-check';

export interface NoteItem {
  label: ContentLabel;
  text: string;
  refs: string[]; // field / metric / rule ids
  citations: Citation[];
  status?: string;
  /** structured form of a fact or calculation, for tables in the exports */
  parts?: { name: string; value: string; formula?: string };
  /** text a person wrote or a model drafted for the section: it cites nothing itself, so it takes the section's confidentiality */
  freeText?: boolean;
  /** shows, or is worked out from, a value a person entered or corrected: never sent to a model */
  fromPerson?: boolean;
}

export interface NoteTable {
  /** table builder id (policy-checks, utilisation, ...) */
  id?: string;
  title: string;
  columns: string[];
  /** refs: field / metric: / rule: / doc: ids behind the row, used for access masking */
  rows: { cells: string[]; label?: ContentLabel; citations?: Citation[]; emphasis?: boolean; refs?: string[]; fromPerson?: boolean }[];
  note?: string;
}

export interface NoteSection {
  id: string;
  title: string;
  order: number;
  applicable: boolean;
  verifiedFacts: NoteItem[];
  calculatedFacts: NoteItem[];
  narrative: NoteItem[];
  tables: NoteTable[];
  sources: Citation[];
  reviewerStatus: 'draft' | 'approved' | 'returned';
  /** last sign-off on the section; stale says why an earlier approval no longer stands */
  review?: { status: 'approved' | 'returned'; by: string; at: string; version: number; note: string | null; stale: string | null } | null;
  /** field ids the section depends on (directly or through calculations and checks), for maker-checker */
  fieldRefs?: string[];
  populated: boolean;
  missing: string[];
}

export interface CaseParameters {
  appraisalDate: string; // ISO date the note is prepared as of
  proposedAmountInr: number | null;
  bidCategory: 'QIB' | 'ANCHOR' | 'NII';
  bidPrice: number | null; // INR per share; default = cap price
  board: Board;
  freshnessHoursDefault: number;
  exposureStaleDays: number;
  conflictTolerancePct: number;
  lowConfidenceThreshold: number;
  narrativeProvider: 'extractive' | 'claude';
  /** Post-listing reviews: price paid per share (defaults to the final issue price, then the bid price). */
  acquisitionPrice?: number | null;
  /** Shares actually allotted to the bank (post-allotment reviews); defaults to the proposed shares. */
  allottedShares?: number | null;
}
