// Page search for the language model layer: BM25 over the parsed text of every public page.
// The model sees only the pages this search returns, so what it can cite is known in advance,
// and the same question always sends the same pages. Several searches for one thing are merged by
// reciprocal rank fusion (fuseRanks).

const STOP = new Set(
  'a an and are as at be been but by can could do does did for from had has have how if in into is it its of on or our shall should such than that the their them then there these this those to under upon was were what when where which while who whom why will with within would you your'.split(' '),
);

function stem(w: string): string {
  if (/\d/.test(w)) return w;
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) return w.slice(0, -1);
  return w;
}

/** Lower-case word and number tokens; digit grouping is removed so 41,52,307 and 4152307 match. */
export function tokenize(text: string): string[] {
  const t = text.normalize('NFKC').toLowerCase().replace(/(\d),(?=\d)/g, '$1');
  const out: string[] = [];
  const push = (w: string) => {
    if (!w || STOP.has(w)) return;
    if (w.length < 2 && !/\d/.test(w)) return;
    out.push(stem(w));
  };
  for (const word of t.split(/[^\p{L}\p{M}\p{N}.]+/u)) {
    const w = word.replace(/^\.+|\.+$/g, '');
    if (!w) continue;
    if (w.includes('.') && !/^\d+\.\d+$/.test(w)) for (const part of w.split('.')) push(part);
    else push(w);
  }
  return out;
}

/** Index terms: the words, and each pair of neighbouring words, so a phrase such as "price band" counts for more than its words apart. */
export function terms(text: string): string[] {
  const t = tokenize(text);
  const out = [...t];
  for (let i = 1; i < t.length; i++) out.push(`${t[i - 1]} ${t[i]}`);
  return out;
}

export interface Hit {
  i: number; // index of the page in the indexed list
  score: number;
}

/** BM25 index over a fixed list of texts (k1 = 1.2, b = 0.75), on words and word pairs. */
export class PageIndex {
  private postings = new Map<string, { doc: number; tf: number }[]>();
  private lens: number[] = [];
  private avg = 1;
  readonly size: number;

  constructor(texts: string[]) {
    this.size = texts.length;
    let total = 0;
    texts.forEach((text, doc) => {
      const toks = terms(text);
      this.lens.push(toks.length);
      total += toks.length;
      const tf = new Map<string, number>();
      for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const [t, n] of tf) {
        let list = this.postings.get(t);
        if (!list) this.postings.set(t, (list = []));
        list.push({ doc, tf: n });
      }
    });
    this.avg = Math.max(1, total / Math.max(1, texts.length));
  }

  search(query: string, k: number, keep?: (i: number) => boolean): Hit[] {
    const k1 = 1.2;
    const b = 0.75;
    const scores = new Map<number, number>();
    for (const t of new Set(terms(query))) {
      const list = this.postings.get(t);
      if (!list) continue;
      const idf = Math.log(1 + (this.size - list.length + 0.5) / (list.length + 0.5));
      for (const { doc, tf } of list) {
        if (keep && !keep(doc)) continue;
        const s = (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * this.lens[doc]) / this.avg));
        scores.set(doc, (scores.get(doc) ?? 0) + s);
      }
    }
    return [...scores.entries()]
      .map(([i, score]) => ({ i, score }))
      .sort((a, b2) => b2.score - a.score || a.i - b2.i)
      .slice(0, k);
  }
}

/**
 * Reciprocal rank fusion (Cormack, Clarke and Büttcher, SIGIR 2009): several rankings of the same
 * pages merged into one. A page scores weight / (k + rank) in each ranking that lists it, and the
 * scores are added, so a page placed well by more than one ranking comes first; only the places
 * count, never the raw scores, which rankings from different queries do not share. k = 60 as in
 * the paper.
 */
export function fuseRanks(rankings: Hit[][], weights: number[] = [], k = 60): Hit[] {
  const score = new Map<number, number>();
  rankings.forEach((list, li) => {
    const w = weights[li] ?? 1;
    list.forEach((h, rank) => score.set(h.i, (score.get(h.i) ?? 0) + w / (k + rank + 1)));
  });
  return [...score.entries()].map(([i, s]) => ({ i, score: s })).sort((a, b) => b.score - a.score || a.i - b.i);
}
