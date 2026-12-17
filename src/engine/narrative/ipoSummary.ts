// The IPO summary: the whole offer in a few plain sentences, for a reader who has a minute. Built only
// from resolved values, as the rest of the drafted narrative is; a clause whose value is not known is left
// out, and what the offer document leaves blank is said to be so. It gives no view on whether to invest.

import type { Citation, FieldRecord, MetricRecord, NoteItem } from '../types';
import type { CasePeriods } from '../resolve/reconcile';
import { periodName } from '../catalog/periods';
import { fmtCrore, fmtIndian, fmtPct, fmtRupees } from '../util/numbers';
import { fmtDate } from '../util/dates';
import { raised, type RedFlagCheck } from '../redflags/detect';

const OK = new Set(['validated', 'single-source', 'low-confidence', 'reviewer-corrected', 'reviewer-resolved', 'analyst-input']);

export interface SummaryInput {
  fields: Record<string, FieldRecord>;
  metrics: Record<string, MetricRecord>;
  periods: CasePeriods;
  redFlags: RedFlagCheck[];
}

/** the text, cut at a word where it is long */
function short(t: string, n: number): string {
  const s = t.replace(/\s+/g, ' ').trim().replace(/[.;,]+$/, '');
  return s.length <= n ? s : `${s.slice(0, n).replace(/\s\S*$/, '').replace(/[,;:(]+$/, '')} ...`;
}
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** a full stop, unless the text was cut */
const stop = (t: string) => (t.endsWith('...') ? t : `${t}.`);
const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);

/** "1. Repayment of loans; 2. General corporate purposes.": the objects, each without its number and its own sub-items */
export function objectsIn(text: string): string[] {
  const of = /^The net proceeds are to be used for:\s*(.+)$/i.exec(text)?.[1] ?? /\bfollowing\b[^:]{0,110}:\s*(.+)$/i.exec(text)?.[1];
  if (!of) return [];
  const marks = ['\\d{1,2}', '[a-h]', '[ivx]{1,4}'].map((m) => `\\(?${m}[.)]\\s+`);
  const own = marks.find((m) => new RegExp(`^${m}`).test(of));
  const subs = marks.filter((m) => m !== own).join('|');
  const parts = own ? of.split(new RegExp(`(?:^|[\\s;.])(?=${own}[A-Za-z])`)).map((x) => x.trim().replace(new RegExp(`^${own}`), '').replace(new RegExp(`\\s(?:${subs})[A-Za-z].*$`), '')) : of.split(/;\s*/);
  return parts.map((x) => x.replace(/^for\s+/i, '').replace(/\s*\(?collectively,? .*$/i, '').replace(/[.;:,\s]+(?:(?:and|for)\b[:;,\s]*)*$/i, '').trim()).filter((x) => x.length > 3);
}

export function ipoSummary({ fields, metrics, periods, redFlags }: SummaryInput): NoteItem[] {
  const items: NoteItem[] = [];
  const used = new Set<string>();
  const val = (id: string): unknown => {
    const r = fields[id];
    if (!r || !OK.has(r.status) || r.value === null) return null;
    used.add(id);
    return r.value;
  };
  const num = (id: string) => {
    const v = val(id);
    return typeof v === 'number' ? v : null;
  };
  const txt = (id: string) => {
    const v = val(id);
    return typeof v === 'string' && v.trim() ? v : null;
  };
  const met = (id: string) => {
    const m = metrics[id];
    if (!m || m.status !== 'ok' || m.value === null) return null;
    used.add(`metric:${id}`);
    return m.value;
  };
  /** a sentence, citing the pages of every value it asked for */
  const say = (text: string | null) => {
    const refs = [...used];
    used.clear();
    if (!text) return;
    const cites: Citation[] = refs.flatMap((r) => (r.startsWith('metric:') ? metrics[r.slice(7)].inputs.flatMap((i) => (i.citation ? [i.citation] : [])) : fields[r]?.primary ? [fields[r].primary!.citation] : []));
    items.push({ label: 'ai-narrative', text, refs, citations: cites.filter((c, i) => cites.findIndex((x) => x.docId === c.docId && x.page === c.page) === i).slice(0, 6), status: 'draft' });
  };
  const L = periods.latestAnnual;
  const prev = L && periods.annual.length >= 2 ? periods.annual[periods.annual.length - 2] : null;

  // who it is
  {
    const name = txt('issuer.name') ?? 'The issuer';
    const business = txt('issuer.business')?.replace(/\s+/g, ' ').trim() ?? null;
    const what = business ? /^(?:[Ww]e are|[Oo]ur Company is|[A-Z][^.]{1,60}? is)\s+((?:an?|the|one|engaged|primarily|principally)\b.+)$/.exec(business) : null;
    say(business ? (what ? `${name} is, in its own words, ${stop(short(what[1], 260))}` : `${name} describes its business as: “${short(business, 260)}”.`) : null);
  }

  // the offer
  const type = txt('issue.type');
  const saleOnly = !!type && /^offer for sale$/i.test(type);
  const freshOnly = !!type && /^fresh issue$/i.test(type);
  {
    const shares = num('issue.totalOfferShares') ?? (saleOnly ? num('issue.ofsShares') : freshOnly ? num('issue.freshIssueShares') : null);
    const lo = num('issue.priceBandLow');
    const hi = num('issue.priceBandHigh');
    const size = met('offerSizeAtCap');
    const board = val('issue.exchanges');
    const open = txt('issue.openDate');
    const close = txt('issue.closeDate');
    const count = shares ? `${fmtIndian(shares, 0)} ` : '';
    const lead = saleOnly ? `Existing shareholders are selling ${count}shares` : freshOnly ? `It is issuing ${count}new shares` : type ? `It is issuing new shares and existing shareholders are selling some of theirs${shares ? ` (${count}shares in all)` : ''}` : shares ? `It offers ${count}shares` : null;
    const parts = [
      lo !== null && hi !== null ? `at ${fmtRupees(lo)} to ${fmtRupees(hi)} a share` : null,
      size !== null ? `(${fmtCrore(size)} at the top of the band)` : null,
      open && close ? `from ${fmtDate(open)} to ${fmtDate(close)}` : null,
      Array.isArray(board) && board.length ? `for listing on ${list(board.map(String))}${val('issue.board') === 'SME' ? ' (SME platform)' : ''}` : null,
    ].filter(Boolean);
    say(lead ? `${[lead, ...parts].join(' ')}.${lo === null || hi === null ? ' The price band is not in the documents added so far.' : ''}` : null);
  }

  // what the money is for
  {
    if (type) used.add('issue.type');
    const objects = saleOnly ? null : txt('objects.summary');
    const parts = objects ? objectsIn(objects) : [];
    say(saleOnly ? 'The company receives none of the money: all of it goes to the shareholders who sell.' : parts.length ? `The money the company raises is for: ${parts.slice(0, 4).map((x) => lower(short(x, 110))).join('; ')}${parts.length > 4 ? `; and ${parts.length - 4} more.` : '.'}`.replace(/ \.\.\.\.$/, ' ...') : null);
  }

  // how it has done
  if (L) {
    const rev = num(`fin.revenue@${L}`);
    const was = prev ? num(`fin.revenue@${prev}`) : null;
    const pat = num(`fin.pat@${L}`);
    const patWas = prev ? num(`fin.pat@${prev}`) : null;
    const cfo = num(`fin.cfo@${L}`);
    const growth = rev !== null && was ? (rev / was - 1) * 100 : null;
    const s = [
      rev !== null ? `revenue of ${fmtCrore(rev)}${growth !== null ? ` (${growth >= 0 ? 'up' : 'down'} ${fmtPct(Math.abs(growth), 1)} on the year before)` : ''}` : null,
      pat !== null ? `${pat < 0 ? `a loss of ${fmtCrore(-pat)}` : `a profit after tax of ${fmtCrore(pat)}`}${patWas !== null ? `, against ${patWas < 0 ? `a loss of ${fmtCrore(-patWas)}` : fmtCrore(patWas)} the year before` : ''}` : null,
    ].filter((x): x is string => !!x);
    say(s.length ? `In ${periodName(L)} it had ${list(s)}.${cfo !== null ? ` Its operations ${cfo < 0 ? `used up ${fmtCrore(-cfo)} of cash` : `brought in ${fmtCrore(cfo)} of cash`}.` : ''}` : null);
  }

  // the price against its peers, and who owns it after
  {
    const pe = met('peAtCap');
    const peers = pe !== null ? num('val.peerPeAvg') : null;
    say(pe !== null ? `At the top of the band the shares cost ${pe.toFixed(1)} times the latest annual earnings${peers !== null ? `; its listed peers average ${peers.toFixed(1)} times` : ''}.` : null);
    const before = num('cap.promoterPrePct');
    const after = before ? met('promoterPostPct') ?? num('cap.promoterPostPct') : null;
    say(before ? `The promoters and their group hold ${fmtPct(before)} before the offer${after !== null ? ` and ${fmtPct(after)} after it` : ''}.` : null);
  }

  // what to look at
  {
    const up = raised(redFlags);
    const open = redFlags.filter((x) => x.status === 'open').length;
    const first = up.slice(0, 4);
    const refs = [...new Set(first.flatMap((x) => x.refs))].filter((r) => (r.startsWith('metric:') ? !!metrics[r.slice(7)] : !!fields[r]));
    const rest = open ? ` ${open} could not be made on the documents read.` : '';
    items.push({
      label: 'ai-narrative',
      text: up.length ? `The red flag checks raise ${up.length} of ${redFlags.length}${up.length > 4 ? ', the most serious being' : ':'} ${list(first.map((x) => lower(x.title)))}.${rest}` : `The red flag checks raise none of ${redFlags.length}.${rest}`,
      refs,
      citations: first.flatMap((x) => x.citations.slice(0, 1)),
      status: 'draft',
    });
  }
  return items;
}
