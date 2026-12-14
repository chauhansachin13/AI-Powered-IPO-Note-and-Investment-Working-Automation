// Drafted narrative built only from resolved facts and calculations. Every sentence lists the
// field and metric ids it uses and carries their citations; a sentence is dropped when any
// value it needs is missing or unresolved, so the draft never fills a gap with invented text.
// The narrative never states an investment recommendation.

import type { Citation, ComplianceRecord, FieldRecord, MetricRecord, NoteItem, TableValue } from '../types';
import type { CasePeriods } from '../resolve/reconcile';
import { formatValue } from '../util/format';
import { fmtDate } from '../util/dates';
import { periodLabel } from '../catalog/periods';
import { lcFirst } from '../util/text';

export interface NarrativeContext {
  fields: Record<string, FieldRecord>;
  metrics: Record<string, MetricRecord>;
  periods: CasePeriods;
  policy: { records: ComplianceRecord[]; summary: { indicativeOutcome: string; conclusionBlocked: boolean } };
  proposedAmountInr: number | null;
}

const OK = new Set(['validated', 'single-source', 'low-confidence', 'reviewer-corrected', 'reviewer-resolved', 'analyst-input']);

class Draft {
  items: NoteItem[] = [];
  constructor(private ctx: NarrativeContext) {}
  f(id: string): string | null {
    const r = this.ctx.fields[id];
    if (!r || !OK.has(r.status) || r.value === null) return null;
    return formatValue(r.value, r.unit);
  }
  raw(id: string): any {
    const r = this.ctx.fields[id];
    return r && OK.has(r.status) ? r.value : null;
  }
  m(id: string, decimals?: number): string | null {
    const x = this.ctx.metrics[id];
    if (!x || x.status !== 'ok' || x.value === null) return null;
    return formatValue(x.value, x.unit, decimals !== undefined ? { decimals } : {});
  }
  mv(id: string): number | null {
    const x = this.ctx.metrics[id];
    return x && x.status === 'ok' ? x.value : null;
  }
  /** add a sentence when every value it needs is present */
  say(parts: (string | null | undefined)[], refs: string[]): void {
    if (parts.some((p) => p === null || p === undefined)) return;
    const text = parts.join('');
    const citations: Citation[] = [];
    for (const ref of refs) {
      const r = this.ctx.fields[ref];
      if (r?.primary) citations.push(r.primary.citation);
      const m = this.ctx.metrics[ref.replace(/^metric:/, '')];
      if (m) for (const i of m.inputs) if (i.citation) citations.push(i.citation);
    }
    const seen = new Set<string>();
    const uniq = citations.filter((c) => {
      const k = `${c.docId}:${c.page}:${c.locator ?? ''}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    this.items.push({ label: 'ai-narrative', text, refs, citations: uniq.slice(0, 6), status: 'draft' });
  }
}

/** lower-case the first letter unless the word is an acronym (IPO, NSE) */
/** first words of a quoted heading, cut at a clause boundary */
function opening(t: string, words = 10): string {
  const clean = t.replace(/\s+/g, ' ').trim();
  const cut = clean.split(/(?<=[a-z])[.;:](?:\s|$)/)[0];
  const w = cut.split(' ');
  return w.length > words ? `${w.slice(0, words).join(' ').replace(/[,;:]$/, '')}...` : cut;
}
/** an issuer's first-person self-description put in the third person, or quoted as is */
function thirdPerson(t: string): string {
  const x = t.replace(/[“”]/g, '"').replace(/\("([A-Z]{2,})"\)/g, '($1)').trim();
  if (/^We are /.test(x)) return `In the offer document's words, the company is ${x.slice(7)}`;
  return `The offer document describes the business as: "${x}"`;
}

export function draftNarrative(sectionId: string, ctx: NarrativeContext): NoteItem[] {
  const d = new Draft(ctx);
  const L = ctx.periods.latestAnnual;
  const P = ctx.periods.annual;
  const prev = P.length >= 2 ? P[P.length - 2] : null;
  const stub = ctx.periods.stub[ctx.periods.stub.length - 1] ?? null;
  const at = (k: string, p: string | null) => (p ? `${k}@${p}` : k);
  switch (sectionId) {
    case 'summary': {
      const type = d.raw('issue.type');
      const ofsOnly = /offer for sale/i.test(String(type ?? '')) && !/fresh/i.test(String(type ?? ''));
      d.say(['The initial public offer of ', d.f('issuer.name'), ` is ${ofsOnly ? 'an offer for sale' : type ? `a ${lcFirst(String(type))}` : 'an offer'} of `, d.f('issue.totalOfferShares'), ' equity shares at a price band of ', d.f('issue.priceBandLow'), ' to ', d.f('issue.priceBandHigh'), ' per share.'], ['issuer.name', 'issue.totalOfferShares', 'issue.type', 'issue.priceBandLow', 'issue.priceBandHigh']);
      d.say(['The bid period runs from ', d.f('issue.openDate'), ' to ', d.f('issue.closeDate'), '; the offer is worth ', d.m('offerSizeAtCap'), ' at the cap.'], ['issue.openDate', 'issue.closeDate', 'metric:offerSizeAtCap']);
      d.say(['The proposal is to bid for ', d.m('proposedShares'), ' shares at ', d.m('bidPrice'), ' (', d.m('proposedInvestment'), ') in the QIB category, equal to ', d.m('bankHoldingPct', 4), ' of post-issue capital.'], ['metric:proposedShares', 'metric:bidPrice', 'metric:proposedInvestment', 'metric:bankHoldingPct']);
      const fails = ctx.policy.records.filter((r) => r.status === 'fail');
      if (fails.length) d.say([`The policy checks find ${fails.length} breach${fails.length > 1 ? 'es' : ''}: ${fails.map((r) => `the ${lcFirst(r.rule)} (${lcFirst(r.clause)})`).join('; ')}.`], fails.map((r) => `rule:${r.ruleId}`));
      else if (ctx.policy.summary.conclusionBlocked) d.say(['The policy conclusion is withheld until the open items in the policy section are resolved.'], ctx.policy.records.map((r) => `rule:${r.ruleId}`));
      break;
    }
    case 'issuer':
      {
        const b = d.raw('issuer.business');
        if (typeof b === 'string' && b.trim()) d.say([thirdPerson(b).replace(/([^.])$/, '$1.')], ['issuer.business']);
      }
      if (d.raw('issuer.industryReport')) d.say(['The offer document takes its industry data from the report titled “', d.f('issuer.industryReport'), '”.'], ['issuer.industryReport']);
      d.say(['Promoters: ', d.f('issuer.promoters'), '; business group: ', d.f('issuer.group'), '.'], ['issuer.promoters', 'issuer.group']);
      break;
    case 'issue': {
      const fresh = d.raw('issue.freshIssueShares');
      const sellers = d.raw('issue.sellingShareholders') as TableValue | null;
      if (fresh === 0)
        d.say(['The offer is entirely an offer for sale of ', d.f('issue.ofsShares'), ' shares', sellers ? ` by ${sellers.rows.length} selling shareholders` : '', ', so the company receives none of the proceeds.'], ['issue.freshIssueShares', 'issue.ofsShares', 'issue.sellingShareholders']);
      d.say(['The net offer is split ', d.f('issue.qibPortionPct'), ' QIB, ', d.f('issue.niiPortionPct'), ' non-institutional and ', d.f('issue.retailPortionPct'), ' retail, with ', d.f('issue.employeeReservationShares'), ' shares reserved for employees at a discount of ', d.f('issue.employeeDiscount'), ' per share.'], ['issue.qibPortionPct', 'issue.niiPortionPct', 'issue.retailPortionPct', 'issue.employeeReservationShares', 'issue.employeeDiscount']);
      d.say(['The stated offer size at the cap (', d.f('issue.sizeAtCap'), ') equals offer shares at the cap less the employee discount (', d.m('offerSizeAtCap'), ').'], ['issue.sizeAtCap', 'metric:offerSizeAtCap']);
      break;
    }
    case 'capital':
      {
        const sold = d.raw('cap.promoterOfsShares');
        const fresh = d.raw('issue.freshIssueShares');
        const newShares = typeof fresh === 'number' && fresh > 0;
        // the calculation takes the whole offer for sale where every selling shareholder is a promoter
        const wholeOfs = ctx.metrics['promoterPostShares']?.inputs.some((i) => i.ref === 'issue.ofsShares') ?? false;
        const refs = ['cap.promoterPrePct', 'metric:promoterPostPct'];
        // a company with no identifiable promoter
        if (d.raw('cap.promoterPreShares') === 0 && d.raw('cap.promoterPrePct') === 0)
          d.say(['No promoter or promoter group holds shares before the offer (', d.f('cap.promoterPrePct'), ') or after it (', d.m('promoterPostPct'), ').'], [...refs, 'cap.promoterPreShares']);
        else if (wholeOfs)
          d.say(['Promoter group holding falls from ', d.f('cap.promoterPrePct'), ' before the offer to ', d.m('promoterPostPct'), ' after it, as the promoter group sells the whole offer for sale of ', d.f('issue.ofsShares'), ' shares.'], [...refs, 'issue.ofsShares']);
        else if (sold === 0 && newShares)
          d.say(['Promoter group holding falls from ', d.f('cap.promoterPrePct'), ' before the offer to ', d.m('promoterPostPct'), ' after it through the issue of new shares; the promoter group sells no shares.'], [...refs, 'cap.promoterOfsShares', 'issue.freshIssueShares']);
        else if (sold === 0) d.say(['Promoter group holding is ', d.m('promoterPostPct'), ' after the offer, as before it; the promoter group sells no shares.'], [...refs, 'cap.promoterOfsShares']);
        else
          d.say(
            ['Promoter group holding falls from ', d.f('cap.promoterPrePct'), ' before the offer to ', d.m('promoterPostPct'), ' after it, as the promoter group sells ', d.f('cap.promoterOfsShares'), newShares ? ' shares and new shares are issued.' : ' shares.'],
            newShares ? [...refs, 'cap.promoterOfsShares', 'issue.freshIssueShares'] : [...refs, 'cap.promoterOfsShares'],
          );
      }
      d.say(['Post-issue free float under the policy definition is ', d.m('publicFloatPost'), '; the shares offered are ', d.m('offerToPostIssue'), ' of post-issue capital.'], ['metric:publicFloatPost', 'metric:offerToPostIssue']);
      break;
    case 'financials':
      if (L) {
        d.say(['Revenue from operations was ', d.f(at('fin.revenue', L)), ` in ${periodLabel(L)}`, prev ? `, ${(d.mv(at('revenueGrowth', L)) ?? 0) < 0 ? 'down' : 'up'} ` : '', prev ? d.m(at('revenueGrowth', L))?.replace('-', '') ?? null : '', prev ? ` on ${periodLabel(prev)}` : '', '.'], [at('fin.revenue', L), `metric:${at('revenueGrowth', L)}`]);
        {
          const rc = d.mv('revenueCagr');
          const pc = d.mv('patCagr');
          const verb = (v: number | null) => (v === null ? null : v < 0 ? 'declined' : 'grew');
          const abs = (id: string) => d.m(id)?.replace(/^-/, '') ?? null;
          d.say(['From ', periodLabel(P[0]), ' to ', periodLabel(L), ' revenue ', verb(rc), ' at a compound ', abs('revenueCagr'), ' a year', rc !== null && pc !== null && Math.sign(rc) !== Math.sign(pc) ? ' while' : ' and', ' profit after tax ', verb(pc), ' at ', abs('patCagr'), ' a year.'], ['metric:revenueCagr', 'metric:patCagr']);
        }
        d.say(['EBITDA margin was ', d.m(at('ebitdaMargin', L)), ` in ${periodLabel(L)}`, prev ? ' against ' : '', prev ? d.m(at('ebitdaMargin', prev)) : '', prev ? ` in ${periodLabel(prev)}` : '', '; PAT margin was ', d.m(at('patMargin', L)), '.'], [`metric:${at('ebitdaMargin', L)}`, prev ? `metric:${at('ebitdaMargin', prev)}` : '', `metric:${at('patMargin', L)}`].filter(Boolean));
      }
      if (stub) {
        const pat = d.raw(at('fin.pat', stub));
        if (typeof pat === 'number' && pat < 0)
          d.say([`In the ${periodLabel(stub)} period the company reported a loss of `, formatValue(Math.abs(pat), 'INR'), ' on revenue of ', d.f(at('fin.revenue', stub)), ' (not annualised).'], [at('fin.pat', stub), at('fin.revenue', stub)]);
      }
      break;
    case 'balance':
      if (L) {
        d.say(['Total borrowings were ', d.m(at('totalDebt', L)), ` at the end of ${periodLabel(L)} (debt to equity `, d.m(at('debtEquity', L)), ').'], [`metric:${at('totalDebt', L)}`, `metric:${at('debtEquity', L)}`]);
        const cfo = d.raw(at('fin.cfo', L));
        const cfoPrev = prev ? d.raw(at('fin.cfo', prev)) : null;
        if (typeof cfo === 'number') {
          const bothOut = cfo < 0 && (cfoPrev === null || (typeof cfoPrev === 'number' && cfoPrev < 0));
          const amt = (v: unknown) => (typeof v === 'number' ? formatValue(bothOut ? Math.abs(v) : v, 'INR') : null);
          d.say([bothOut ? 'Operating activities used net cash of ' : 'Net cash from operating activities was ', amt(cfo), ` in ${periodLabel(L)}`, prev && cfoPrev !== null ? ' and ' : '', prev && cfoPrev !== null ? amt(cfoPrev) : '', prev && cfoPrev !== null ? ` in ${periodLabel(prev)}` : '', '.'], [at('fin.cfo', L), prev ? at('fin.cfo', prev) : ''].filter(Boolean));
        }
        d.say(['The issuer reports working capital of ', d.f(at('kpi.workingCapitalDays', L)), ` for ${periodLabel(L)}, measured on average balances.`], [at('kpi.workingCapitalDays', L)]);
      }
      break;
    case 'valuation':
      d.say(['At the cap price the issue is valued at ', d.m('peAtCap'), ` ${L ? periodLabel(L) : ''} diluted earnings per share.`], ['metric:peAtCap']);
      d.say(['The listed peer average P/E stated in the offer material is ', d.f('val.peerPeAvg'), ', so the issue is priced ', d.m('pePremiumToPeers'), ' relative to peers.'], ['val.peerPeAvg', 'metric:pePremiumToPeers']);
      {
        const pr = ctx.fields['val.peerPeAvg'];
        if (pr?.status === 'conflict') {
          const vals = [...new Set(pr.candidates.map((c) => (typeof c.value === 'number' ? formatValue(c.value, pr.unit) : null)).filter((v): v is string => !!v))];
          if (vals.length > 1) d.say([`Sources state different peer average P/E figures (${vals.join(' and ')}); the value is held for reviewer selection.`], ['val.peerPeAvg']);
        }
      }
      d.say(['Post-issue market capitalisation at the cap is ', d.m('mcapAtCap'), ', or ', d.m('pbAtCap'), ' book value and ', d.m('evEbitdaAtCap'), ` ${L ? periodLabel(L) : ''} EBITDA (enterprise value basis).`], ['metric:mcapAtCap', 'metric:pbAtCap', 'metric:evEbitdaAtCap']);
      d.say(['Recomputed from the peer table, the peer average P/E is ', d.m('peerPeAvgComputed', 3), '.'], ['metric:peerPeAvgComputed']);
      break;
    case 'anchor':
      d.say([d.f('anchor.investorCount'), ' anchor investors were allocated ', d.f('anchor.shares'), ' shares at ', d.f('anchor.price'), ' on ', d.f('anchor.date'), ', raising ', d.f('anchor.amount'), '.'], ['anchor.investorCount', 'anchor.shares', 'anchor.price', 'anchor.date', 'anchor.amount']);
      d.say(['Domestic mutual funds took ', d.f('anchor.mfPct'), ' of the anchor book through ', d.f('anchor.mfCount'), ' schemes; insurers and pension funds took ', d.f('anchor.insurancePct'), '.'], ['anchor.mfPct', 'anchor.mfCount', 'anchor.insurancePct']);
      d.say(['The lock-in on half of the anchor shares ends on ', d.f('anchor.lockIn50End'), ' and on the rest on ', d.f('anchor.lockInRestEnd'), '.'], ['anchor.lockIn50End', 'anchor.lockInRestEnd']);
      break;
    case 'market':
      d.say(['The issue was subscribed ', d.f('mkt.subscriptionOverall'), ' overall (QIB ', d.f('mkt.subscriptionQib'), ', NII ', d.f('mkt.subscriptionNii'), ', retail ', d.f('mkt.subscriptionRetail'), ').'], ['mkt.subscriptionOverall', 'mkt.subscriptionQib', 'mkt.subscriptionNii', 'mkt.subscriptionRetail']);
      d.say(['The shares listed on ', d.f('mkt.listingDate'), ' at ', d.f('mkt.listingPriceNse'), ' on NSE (', d.m('listingGainPct'), ' against the acquisition price).'], ['mkt.listingDate', 'mkt.listingPriceNse', 'metric:listingGainPct']);
      d.say(['The current market price is ', d.f('mkt.cmp'), ', ', d.m('returnToCmpPct'), ' against the acquisition price and ', d.m('cmpToStopLoss'), ' above the stop-loss trigger.'], ['mkt.cmp', 'metric:returnToCmpPct', 'metric:cmpToStopLoss']);
      d.say(['Grey market premium (unofficial, information only): ', d.f('mkt.gmp'), ' per share.'], ['mkt.gmp']);
      break;
    case 'risks': {
      const t = d.raw('risk.topRisks') as TableValue | null;
      if (t && t.rows.length) d.say([`The offer document's first ${Math.min(3, t.rows.length)} risk factors (table below) begin: ${t.rows.slice(0, 3).map((r) => `"${opening(String(r[1]))}"`).join('; ')}.`], ['risk.topRisks']);
      d.say(['Contingent liabilities not provided for were ', d.f('risk.contingentLiabilities'), '.'], ['risk.contingentLiabilities']);
      break;
    }
    case 'policy': {
      const recs = ctx.policy.records;
      const pass = recs.filter((r) => r.status === 'pass').length;
      d.say([`${pass} of ${recs.length} policy checks pass under Investment Policy `, d.f('pol.version'), ` (effective `, d.f('pol.effectiveDate'), ').'], ['pol.version', 'pol.effectiveDate']);
      // the bank's own classification of the issuer, which the concentration limits use
      d.say(['For the concentration limits the issuer is classified under the industry ', d.f('issuer.industry'), '; business group: ', d.f('issuer.group'), '.'], ['issuer.industry', 'issuer.group']);
      const end = (t: string) => t.replace(/[.;\s]+$/, '') + '.';
      for (const r of recs.filter((x) => x.status === 'fail')) d.say([`Breach of the ${lcFirst(r.rule)} (${r.clause}): ${end(lcFirst(r.finding ?? r.reasons[0] ?? r.actual))}`], [`rule:${r.ruleId}`]);
      for (const r of recs.filter((x) => x.status === 'conditional')) d.say([`${r.rule} (${r.clause}) is conditional: ${end(lcFirst(r.finding ?? r.reasons[r.reasons.length - 1] ?? r.actual))}`], [`rule:${r.ruleId}`]);
      for (const r of recs.filter((x) => x.status === 'manual-review')) d.say([`${r.rule} (${r.clause}) needs manual review: ${end(lcFirst(r.finding ?? r.reasons[0] ?? ''))}`], [`rule:${r.ruleId}`]);
      break;
    }
    default:
      break;
  }
  void fmtDate;
  return d.items;
}
