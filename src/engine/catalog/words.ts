// Words for the short codes the engine stores, so every screen and every file says the same thing.

import type { ExtractionMethod, SetAsideCandidate } from '../types';

/** How a value was read from its source. */
export const METHOD_WORDS: Record<ExtractionMethod, string> = {
  table: 'table',
  pattern: 'text pattern',
  snapshot: 'snapshot',
  ocr: 'OCR',
  spreadsheet: 'spreadsheet cell',
  'derived-in-source': 'lookup in source',
  manual: 'manual',
};

/** Why a reading was set aside instead of used. */
export const SET_ASIDE_WORDS: Record<SetAsideCandidate['reason'], string> = {
  'post-dated': 'Published after the appraisal date',
  'not-approved': 'Snapshot not approved',
  excluded: 'Document excluded',
  'ocr-outlier': 'OCR reading outvoted by better sources',
  'chapter-not-found': 'Read without its chapter, against a reading made in its chapter',
  'other-board': 'Stated in the policy for issues on the other board',
};
