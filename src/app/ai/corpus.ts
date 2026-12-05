// Loads the public page text of the open case (a static file for the reference case, IndexedDB
// for cases made in this browser) and builds the page index once per case.

import { useCallback, useEffect, useState } from 'react';
import type { CaseData } from '../../engine/pipeline';
import type { SourceDocument } from '../../engine/types';
import { type PagesFile, buildCorpus } from '../../engine/ai/corpus';
import { CaseCorpus } from '../../engine/ai/tasks';
import { getPages } from '../store';
import { useWs } from '../workspace';

const cache = new Map<string, Promise<CaseCorpus>>();

export function loadCorpus(data: CaseData, docs: SourceDocument[], excluded: string[]): Promise<CaseCorpus> {
  const key = `${data.caseId}|${[...excluded].sort().join(',')}`;
  let p = cache.get(key);
  if (!p) {
    p = (async () => {
      let file: PagesFile | null;
      if (data.pagesUrl) {
        const res = await fetch(data.pagesUrl);
        if (!res.ok) throw new Error(`Could not load the page text of the documents (${res.status}).`);
        file = (await res.json()) as PagesFile;
      } else file = await getPages(data.caseId);
      const pages = buildCorpus(file, docs, excluded);
      if (!pages.length) throw new Error('No public page text is stored for this case. Cases created before page search was added need their files added again in a new case.');
      return new CaseCorpus(pages, docs);
    })();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
}

/** The case's searchable pages; `ensure` starts loading (and returns the corpus) when first needed. */
export function useCaseCorpus(autoload = false): { corpus: CaseCorpus | null; error: string | null; ensure: () => Promise<CaseCorpus> } {
  const { data, result } = useWs();
  const [corpus, setCorpus] = useState<CaseCorpus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const excluded = result.state.excludedDocIds;
  const ensure = useCallback(async () => {
    try {
      const c = await loadCorpus(data, result.docs, excluded);
      setCorpus(c);
      setError(null);
      return c;
    } catch (e) {
      setError(String((e as Error).message ?? e));
      throw e;
    }
  }, [data, result.docs, excluded]);
  useEffect(() => {
    if (autoload) ensure().catch(() => undefined);
  }, [autoload, ensure]);
  return { corpus, error, ensure };
}
