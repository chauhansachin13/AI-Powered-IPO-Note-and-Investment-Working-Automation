// Which requests of a live model check to send (eval:ai --item). A selector names a task and one
// item of it: "find:cap.preIssueShares", "draft:Valuation", or a question by words in it ("ask:price
// band"). An item is matched by its name first, then by the words given, letter case ignored. Each
// selector must name exactly one item, so a slip in typing never sends nothing, or more than was meant.

export type CheckTask = 'ask' | 'find' | 'draft';

export interface PlanItem {
  task: CheckTask;
  /** the question, the field id or the section title */
  item: string;
}

/** The task and item of each request to send, as `task\nitem`; null when no selector is given (send all). */
export function pickItems(selectors: string[], plan: PlanItem[]): Set<string> | null {
  if (!selectors.length) return null;
  const keys = new Set<string>();
  for (const sel of selectors) {
    const m = /^(ask|find|draft):\s*(\S[\s\S]*)$/.exec(sel.trim());
    if (!m) throw new Error(`--item takes task:item, such as find:cap.preIssueShares or "ask:price band", not "${sel}".`);
    const task = m[1] as CheckTask;
    const name = m[2].trim();
    const ofTask = plan.filter((p) => p.task === task);
    const exact = ofTask.filter((p) => p.item === name);
    const hits = exact.length ? exact : ofTask.filter((p) => p.item.toLowerCase().includes(name.toLowerCase()));
    if (hits.length !== 1) {
      const items = ofTask.length ? ofTask.map((p) => p.item).join('; ') : 'none';
      throw new Error(`--item "${sel}" names ${hits.length ? `${hits.length} requests` : 'no request'}. The ${task} requests of this run: ${items}.`);
    }
    keys.add(`${task}\n${hits[0].item}`);
  }
  return keys;
}
