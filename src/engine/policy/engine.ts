// Policy checks. Each rule names the policy parameter it needs; the threshold is read from the
// ingested Investment Policy (OCR) together with the clause number and clause text, so every
// check shows where its threshold comes from. A rule whose threshold or inputs are uncertain
// goes to manual review, and any mandatory rule in manual review blocks the automated
// conclusion. The engine never decides: its outcome is an indicative summary for the IC.

import type { CaseParameters, ComplianceRecord, ComplianceStatus, ComplianceSummary, ExposureConfirmation, FieldRecord, MetricInput, MetricRecord } from '../types';
import type { CasePeriods } from '../resolve/reconcile';
import { fmtCrore, fmtIndian, fmtPct, fmtRupees } from '../util/numbers';
import { daysBetween, fmtDate, toTime } from '../util/dates';
import { periodName } from '../catalog/periods';
import { clauseLocator } from '../extract/policy';

/** a threshold as the reasons show it */
function showThreshold(v: unknown, unit: string): string {
  if (typeof v !== 'number') return String(v);
  if (unit === 'INR') return fmtCrore(v);
  if (unit === 'PCT') return fmtPct(v);
  return String(v);
}

export interface RuleConfig {
  id: string;
  title: string;
  category: ComplianceRecord['category'];
  mandatory: boolean;
  enabled: boolean;
  /** policy parameters (pol.* fields) the rule needs */
  params: string[];
  /** what the rule needs from the case: field ids / metric ids, for documentation */
  uses: string[];
  /**
   * A check of VeriIPO's own, not one of the problem statement's. When the policy has no clause on
   * it, it is not in this policy: shown as such, and it does not block the conclusion.
   */
  own?: boolean;
}

/** The rule set. Thresholds are not here: they come from the policy document. */
export const RULES: RuleConfig[] = [
  { id: 'R1', title: 'Issuer credit rating and outlook', category: 'eligibility', mandatory: true, enabled: true, params: ['pol.minRating', 'pol.minOutlook'], uses: ['rating.longTerm', 'rating.outlook', 'rating.agency'] },
  { id: 'R2', title: 'Post-issue market capitalisation at the cap price', category: 'eligibility', mandatory: true, enabled: true, params: ['pol.minMcap'], uses: ['metric:mcapAtCap', 'val.mcapAtCap'] },
  { id: 'R3', title: 'Profit after tax in each of the preceding years', category: 'eligibility', mandatory: true, enabled: true, params: ['pol.profitYears'], uses: ['fin.pat'] },
  { id: 'R4', title: 'Post-issue free float', category: 'eligibility', mandatory: true, enabled: true, params: ['pol.minFreeFloat'], uses: ['metric:publicFloatPost'] },
  { id: 'R5', title: 'Bank holding in the issuer after allotment', category: 'concentration', mandatory: true, enabled: true, params: ['pol.maxBankHolding'], uses: ['metric:bankHoldingPct'] },
  { id: 'R6', title: 'Industry and business group IPO limit', category: 'concentration', mandatory: true, enabled: true, params: ['pol.maxIndustryGroup'], uses: ['metric:industryAfter', 'metric:groupAfter'] },
  { id: 'R7', title: 'Stop-loss from the acquisition price', category: 'risk-control', mandatory: true, enabled: true, params: ['pol.stopLossPct'], uses: ['metric:stopLossPrice', 'mkt.cmp'] },
  { id: 'R8', title: 'Single issuer IPO limit', category: 'limit', mandatory: true, enabled: true, params: ['pol.maxIssuer'], uses: ['metric:issuerAfter'] },
  { id: 'R9', title: 'Annual IPO investment limit', category: 'limit', mandatory: true, enabled: true, params: ['pol.annualLimit'], uses: ['metric:annualAfter'] },
  { id: 'R10', title: 'Direct capital market exposure limit', category: 'limit', mandatory: true, enabled: true, params: ['pol.cmeDirectPct'], uses: ['metric:directCmeAfterPct', 'exp.netWorth'] },
  { id: 'R11', title: 'Aggregate capital market exposure limit', category: 'limit', mandatory: true, enabled: true, params: ['pol.cmeAggregatePct'], uses: ['metric:aggregateCmeAfterPct', 'exp.netWorth'] },
  { id: 'R12', title: 'IPO book limit', category: 'limit', mandatory: false, enabled: true, params: ['pol.ipoSubLimit'], uses: ['metric:ipoBookAfter'] },
  { id: 'R13', title: 'Exposure data not older than the policy allows', category: 'limit', mandatory: true, enabled: true, params: ['pol.exposureMaxAgeDays'], own: true, uses: ['metric:exposureAgeDays', 'exp.asOf'] },
];

const RATING_SCALE = ['AAA', 'AA+', 'AA', 'AA-', 'A+', 'A', 'A-', 'BBB+', 'BBB', 'BBB-', 'BB+', 'BB', 'BB-', 'B+', 'B', 'B-', 'C', 'D'];

export function ratingRank(s: string | null | undefined): number | null {
  if (!s) return null;
  const t = s.toUpperCase().replace(/\b(CRISIL|ICRA|CARE|IND|INDIA RATINGS|BWR|ACUITE|INFOMERICS)\b/g, ' ').replace(/[[\]()]/g, ' ').replace(/[–—−]/g, '-');
  const m = /(?:^|[^A-Z])(AAA|AA|A|BBB|BB|B|C|D)\s*([+-])?(?![A-Z0-9])/.exec(t);
  if (!m) return null;
  const idx = RATING_SCALE.indexOf(m[1] + (m[2] ?? ''));
  return idx >= 0 ? idx : null;
}

function outlookClass(s: string | null | undefined): 'ok' | 'review' | 'fail' | null {
  if (!s) return null;
  if (/negative/i.test(s)) return 'fail';
  if (/developing|watch/i.test(s)) return 'review';
  if (/stable|positive/i.test(s)) return 'ok';
  return null;
}

const OK_FIELD = new Set(['validated', 'single-source', 'low-confidence', 'reviewer-corrected', 'reviewer-resolved', 'analyst-input']);

export interface PolicyInput {
  fields: Record<string, FieldRecord>;
  metrics: Record<string, MetricRecord>;
  periods: CasePeriods;
  params: CaseParameters;
  rules?: RuleConfig[];
  reviewerNotes?: Record<string, string>;
  /** a person's record that the exposure figures are current on a date */
  exposureConfirmation?: ExposureConfirmation | null;
}

export interface PolicyOutput {
  records: ComplianceRecord[];
  summary: ComplianceSummary;
}

export function evaluatePolicy(input: PolicyInput): PolicyOutput {
  const { fields, metrics, periods, params } = input;
  const rules = (input.rules ?? RULES).filter((r) => r.enabled);
  const records: ComplianceRecord[] = [];

  const fin = (id: string): MetricInput => {
    const r = fields[id];
    return {
      ref: id,
      label: r ? `${r.label}${r.period ? ` (${periodName(r.period)})` : ''}` : id,
      value: r && OK_FIELD.has(r.status) && typeof r.value === 'number' ? r.value : null,
      unit: r?.unit ?? 'TEXT',
      period: r?.period ?? null,
      kind: 'field',
      status: r?.status ?? 'missing',
      citation: r?.primary?.citation ?? null,
    };
  };
  const met = (id: string): MetricInput => {
    const m = metrics[id];
    return { ref: `metric:${id}`, label: m?.label ?? id, value: m && m.status === 'ok' ? m.value : null, unit: m?.unit ?? 'TEXT', period: m?.period ?? null, kind: 'metric', status: m?.status ?? 'missing', citation: null };
  };
  const txt = (id: string) => {
    const r = fields[id];
    return r && OK_FIELD.has(r.status) && typeof r.value === 'string' ? r.value : null;
  };
  /**
   * "Free float not computed (missing input: ...)": why a calculation a check needs has no value.
   * Anything else the calculation says about itself follows as its own sentence.
   */
  const notComputed = (what: string, metricId: string): string => {
    const messages = metrics[metricId]?.messages ?? [];
    const gaps = messages.filter((m) => m.startsWith('Missing input: ')).map((m) => m.replace(/^Missing input: /, 'missing input: '));
    const notes = messages.filter((m) => !m.startsWith('Missing input: ')).map((m) => m.replace(/[.\s]+$/, ''));
    return [gaps.length ? `${what} not computed (${gaps.join('; ')})` : `${what} not computed`, ...notes].join('. ');
  };
  const statusWords = (r: FieldRecord | undefined) => (r?.status ?? 'missing').replace(/-/g, ' ');
  /** a calculation that rests, at any depth, on a value read with low confidence */
  const metricLow = (id: string, seen = new Set<string>()): boolean => {
    const m = metrics[id];
    if (!m || seen.has(id)) return false;
    seen.add(id);
    return m.inputs.some((i) => (i.kind === 'field' ? fields[i.ref]?.status === 'low-confidence' : i.kind === 'metric' ? metricLow(i.ref.replace(/^metric:/, ''), seen) : false));
  };

  const exposureAge = metrics['exposureAgeDays'];
  const maxAge = fields['pol.exposureMaxAgeDays'];
  const asOfRec = fields['exp.asOf'];
  const asOfValue = asOfRec && OK_FIELD.has(asOfRec.status) && typeof asOfRec.value === 'string' ? asOfRec.value : null;
  // A person's record that the figures of the summary are current on a later date: the age is then
  // counted from that date. It holds only for the summary it was made for, and for a date between
  // the summary's and the appraisal's.
  const xc = input.exposureConfirmation ?? null;
  let confirmed: (ExposureConfirmation & { age: number }) | null = null;
  let confirmationNote: string | null = null;
  if (xc) {
    const said = `${xc.by} recorded on ${fmtDate(xc.at.slice(0, 10))} that the figures of the exposure summary as on ${fmtDate(xc.asOf)} are current on ${fmtDate(xc.currentOn)} ("${xc.reason}")`;
    if (!asOfValue) confirmationNote = `${said}; the as-on date of the summary in use is not read, so the record does not apply`;
    else if (xc.asOf !== asOfValue) confirmationNote = `${said}; the summary in use is as on ${fmtDate(asOfValue)}, so the record does not apply`;
    else if (xc.currentOn > params.appraisalDate) confirmationNote = `${said}; that date is after the appraisal date, so the record does not apply`;
    else {
      confirmed = { ...xc, age: daysBetween(`${xc.currentOn}T00:00:00+05:30`, `${params.appraisalDate}T00:00:00+05:30`) };
      confirmationNote = `${said}: the age is counted from ${fmtDate(xc.currentOn)}`;
    }
  }
  const effectiveAge = confirmed ? confirmed.age : exposureAge?.status === 'ok' ? (exposureAge.value as number) : null;
  const maxAgeSet = !!maxAge && typeof maxAge.value === 'number' && OK_FIELD.has(maxAge.status);
  const exposureStale = effectiveAge !== null && maxAgeSet ? effectiveAge > (maxAge.value as number) : false;
  // A threshold the policy has no clause on: VeriIPO read the whole policy and found none (stated
  // absent), or a person recorded it as not in this policy, with the pages checked and a reason.
  const notInPolicy = (p: FieldRecord | undefined) => !!p && ((p.status === 'not-applicable' && !!p.statedAbsent) || (p.status === 'missing' && !!p.notDisclosed));
  const notInPolicyText = (p: FieldRecord) =>
    p.notDisclosed
      ? `recorded by ${p.notDisclosed.by} on ${fmtDate(p.notDisclosed.at.slice(0, 10))} (pages checked: ${p.notDisclosed.pages || 'not given'}; "${p.notDisclosed.reason}")`
      : (p.applicability?.replace(/^Not in this policy:\s*/i, '') ?? 'the policy has no clause on it');
  // the policy has no rule on the age of the exposure data (VeriIPO's own check, not in this policy)
  const ageRuleAbsent = notInPolicy(maxAge);
  /** a threshold a person typed in without the clause it comes from: it does not settle a check */
  const unsourced = (p: FieldRecord | undefined) => !!p?.override && p.override.kind !== 'selection' && !p.override.clauseRef;
  const clauseOf = (p: FieldRecord | undefined): { locator: string; page: number | null; text: string | null } | null => {
    if (!p) return null;
    const ref = p.override?.clauseRef;
    if (ref) {
      const locator = clauseLocator(ref.clause);
      const read = p.primary?.citation.locator === locator ? p.primary : null;
      return { locator, page: ref.page, text: read?.citation.excerpt ?? null };
    }
    if (p.primary?.citation.locator) return { locator: p.primary.citation.locator, page: p.primary.citation.page, text: p.primary.citation.excerpt ?? null };
    return null;
  };
  const proposedSet = params.proposedAmountInr !== null && params.proposedAmountInr !== undefined && params.proposedAmountInr > 0;

  for (const rule of rules) {
    const reasons: string[] = [];
    const inputs: MetricInput[] = [];
    // policy threshold(s) and clause
    const pol = rule.params.map((k) => fields[k]);
    const polMissing = pol.filter((p) => !p || !OK_FIELD.has(p.status) || p.value === null || unsourced(p));
    const polLow = pol.filter((p) => p && p.status === 'low-confidence');
    // the clause the threshold was read from, or that the person who entered it gave; never a default
    const found = pol.map((p) => clauseOf(p)).find((c) => !!c) ?? null;
    const clause = found ? found.locator.replace(/^Clause\b/, 'clause') : 'the policy';
    const verified = polMissing.length === 0 && polLow.length === 0 && pol.every((p) => (p.primary?.citation.docType === 'INVESTMENT_POLICY' && (!p.override || p.override.kind === 'selection')) || !!p.override?.clauseRef);
    for (const p of pol) if (p) inputs.push({ ref: p.id, label: p.label, value: typeof p.value === 'number' ? p.value : null, unit: p.unit, period: null, kind: 'field', status: p.status, citation: p.primary?.citation ?? null });

    const rec: ComplianceRecord = {
      ruleId: rule.id,
      rule: rule.title,
      category: rule.category,
      mandatory: rule.mandatory,
      clause: found?.locator ?? 'Clause not found',
      clauseText: found?.text ?? null,
      clausePage: found?.page ?? null,
      threshold: '',
      thresholdValue: null,
      actual: '',
      actualValue: null,
      status: 'manual-review',
      reasons,
      inputs,
      utilisation: null,
      reviewerNote: input.reviewerNotes?.[rule.id] ?? null,
      policyTextVerified: verified,
    };
    records.push(rec);
    // A check of VeriIPO's own that the policy has no clause on: not in this policy, and it does not
    // block the conclusion. The checks of the problem statement are never set aside this way.
    if (rule.own && pol.length && pol.every((p) => notInPolicy(p))) {
      rec.status = 'not-applicable';
      rec.clause = 'Not in this policy';
      rec.threshold = 'None in this policy';
      rec.policyTextVerified = true;
      rec.finding = `Not in this policy: ${notInPolicyText(pol[0]!).replace(/\.$/, '')}. This check is VeriIPO's own, not one of the problem statement's, so it does not block the conclusion`;
      reasons.push(rec.finding);
      if (rule.id === 'R13' && effectiveAge !== null) {
        rec.actual = `${exposureAge?.value ?? effectiveAge} days${asOfValue ? ` (as on ${fmtDate(asOfValue)})` : ''}`;
        rec.actualValue = exposureAge?.value ?? effectiveAge;
        reasons.push(`For reference: the exposure summary${asOfValue ? ` as on ${fmtDate(asOfValue)}` : ''} is ${exposureAge?.value ?? effectiveAge} days old at the appraisal date`);
      }
      continue;
    }
    if (polMissing.length) {
      for (const p of polMissing) {
        if (p && unsourced(p)) reasons.push(`${p.label} was entered by ${p.override!.by} without the clause it comes from: enter it on the Policy screen with its clause and page`);
        else if (p?.status === 'conflict' && p.conflict) {
          const said = p.conflict.values.map((v) => {
            const c = p.candidates.find((x) => v.candidateIds.includes(x.id));
            return `${showThreshold(v.value, p.unit)} in ${c?.citation.locator ?? 'the policy'}`;
          });
          reasons.push(`The policy states more than one value for ${p.label}: ${said.join('; ')}. Pick the one that applies on the Policy screen`);
        } else reasons.push(`Threshold not available from the Investment Policy: ${p?.label ?? '?'}`);
      }
      rec.threshold = polMissing.some((p) => p?.status === 'conflict') ? 'More than one value in the policy' : 'Not read from the policy';
      continue;
    }
    if (polLow.length) reasons.push(`Threshold read with low confidence: ${polLow.map((p) => p.label).join(', ')}; confirm against the policy`);

    const decide = (ok: boolean, inputsLow: boolean, failText: string, passText: string) => {
      if (!ok) {
        rec.status = 'fail';
        // a breach on values not confirmed stays a breach, and says what it rests on
        rec.finding = inputsLow || polLow.length ? `${failText}; this rests on values not yet confirmed: confirm them` : failText;
      } else if (inputsLow || polLow.length) {
        rec.status = 'conditional';
        rec.finding = `${passText}, subject to confirming the low-confidence values`;
      } else {
        rec.status = 'pass';
        rec.finding = passText;
      }
      reasons.push(rec.finding);
    };
    const unresolved = (ins: MetricInput[]) => ins.filter((i) => i.value === null);
    const lowConf = (ins: MetricInput[]) => ins.some((i) => i.status === 'low-confidence');
    // Limit checks still compute on the old exposure data (so the reviewer sees the figures), but
    // the status is held at manual review until the data is refreshed.
    const holdIfStale = () => {
      if (rule.id === 'R13') return;
      if (ageRuleAbsent && effectiveAge !== null) {
        reasons.push(`For reference: the exposure summary${asOfValue ? ` as on ${fmtDate(asOfValue)}` : ''} is ${exposureAge?.value ?? effectiveAge} days old at the appraisal date; the policy sets no limit on the age of exposure data`);
        return;
      }
      if (!exposureStale) return;
      const was = rec.status;
      const ageClause = clauseOf(maxAge)?.locator.replace(/^Clause\b/, 'clause') ?? 'clause not found';
      const age = confirmed ? `${effectiveAge} days past the date its figures were confirmed current` : `${effectiveAge} days old`;
      reasons.push(`Exposure summary is ${age}, beyond the ${maxAge!.value} days the policy allows (${ageClause}); refresh it, or record that its figures are current, before relying on utilisation`);
      if (was === 'pass' || was === 'fail' || was === 'conditional') reasons.push(`On the old exposure data this check would be: ${was}`);
      rec.finding = `the exposure summary is ${age}, beyond the ${maxAge!.value} days the policy allows; on that data the check would be ${was === 'manual-review' ? 'undecided' : `a ${was}`}`;
      rec.status = 'manual-review';
    };

    switch (rule.id) {
      case 'R1': {
        const minR = String(fields['pol.minRating'].value);
        const minO = String(fields['pol.minOutlook'].value);
        rec.threshold = `${minR} or above, outlook ${minO} or better`;
        rec.thresholdValue = minR;
        const r = fields['rating.longTerm'];
        const o = fields['rating.outlook'];
        inputs.push(fin('rating.longTerm'), fin('rating.outlook'), fin('rating.agency'));
        const rv = txt('rating.longTerm');
        const ov = txt('rating.outlook');
        rec.actual = rv ? `${rv}${ov ? ` / ${ov}` : ''}${txt('rating.agency') ? ` (${txt('rating.agency')})` : ''}` : 'Not available';
        rec.actualValue = rv;
        if (!rv || !ov) {
          reasons.push(`Rating or outlook not resolved (rating: ${rv ? 'read' : statusWords(r)}; outlook: ${ov ? 'read' : statusWords(o)})`);
          break;
        }
        const have = ratingRank(rv);
        const need = ratingRank(minR);
        const oc = outlookClass(ov);
        if (have === null || need === null || oc === null) {
          reasons.push(`Rating "${rv}" or outlook "${ov}" not recognised on the rating scale`);
          break;
        }
        const low = r.status === 'low-confidence' || o.status === 'low-confidence';
        // a rating that rests on another entity's support or on the instrument's structure (CE, SO)
        const support = /\((CE|SO)\)/i.exec(rv)?.[1].toUpperCase() ?? null;
        // a policy that asks for a Positive outlook is not met by a Stable one
        const rank = (x: string) => (/positive/i.test(x) ? 0 : /stable/i.test(x) ? 1 : null);
        const below = oc === 'ok' && rank(minO) !== null && rank(ov) !== null && rank(ov)! > rank(minO)!;
        if (have > need) decide(false, low, `${rv} is below the minimum ${minR}`, '');
        else if (oc === 'fail') decide(false, low, `Outlook ${ov} does not meet ${clause}`, '');
        else if (below) decide(false, low, `Outlook ${ov} is below the ${minO} outlook ${clause} asks for`, '');
        else if (support) {
          rec.status = 'manual-review';
          reasons.push(`${rv} is a ${support === 'CE' ? 'credit enhancement' : 'structured obligation'} rating: it rests on ${support === 'CE' ? "another entity's support" : "the instrument's structure"}, not on the issuer alone. The minimum is read against the issuer's own rating: a person checks it`);
        } else if (oc === 'review') {
          rec.status = 'manual-review';
          reasons.push(`Outlook ${ov} requires IC review under the policy rating annex`);
        } else decide(true, low, '', `${rv} is ${have === need ? 'at' : `${need - have} notch${need - have > 1 ? 'es' : ''} above`} the minimum ${minR}; outlook ${ov}`);
        break;
      }
      case 'R2': {
        const min = fields['pol.minMcap'].value as number;
        rec.threshold = `At least ${fmtCrore(min)}`;
        rec.thresholdValue = min;
        const m = met('mcapAtCap');
        inputs.push(m);
        rec.actualValue = m.value;
        rec.actual = m.value === null ? 'Not computed' : fmtCrore(m.value);
        if (m.value === null) {
          reasons.push(notComputed('Market capitalisation at cap', 'mcapAtCap'));
          break;
        }
        const rep = metrics['mcapAtCap'].reported;
        if (rep) reasons.push(`Matches the ${fmtCrore(rep.value)} stated in ${rep.citation.fileName}${rep.withinTolerance ? '' : ' (outside tolerance, see calculations)'}`);
        rec.comparison = '>=';
        decide(m.value >= min, metricLow('mcapAtCap'), `${fmtCrore(m.value)} is below the minimum ${fmtCrore(min)}`, `${fmtCrore(m.value)} is ${fmtIndian(m.value / min, 2)} times the minimum`);
        break;
      }
      case 'R3': {
        const n = fields['pol.profitYears'].value as number;
        rec.threshold = `Profit after tax in each of the ${n} preceding financial years`;
        rec.thresholdValue = n;
        const years = periods.annual.slice(-n);
        if (years.length < n) {
          reasons.push(`Only ${years.length} financial ${years.length === 1 ? 'year' : 'years'} of restated results available; ${n} required`);
          break;
        }
        const ins = years.map((y) => fin(`fin.pat@${y}`));
        inputs.push(...ins);
        rec.actual = ins.map((i) => `${i.period}: ${i.value === null ? 'n/a' : fmtCrore(i.value)}`).join('; ');
        rec.actualValue = ins.every((i) => i.value !== null) ? Math.min(...ins.map((i) => i.value as number)) : null;
        if (unresolved(ins).length) {
          reasons.push(`PAT not resolved for ${unresolved(ins).map((i) => i.period).join(', ')}`);
          break;
        }
        const losses = ins.filter((i) => (i.value as number) <= 0);
        decide(losses.length === 0, lowConf(ins), `Loss or nil profit in ${losses.map((i) => i.period).join(', ')}`, `Profitable in ${years.join(', ')}`);
        for (const s of periods.stub) {
          const sp = fin(`fin.pat@${s}`);
          if (sp.value !== null && sp.value < 0) reasons.push(`Observation: loss of ${fmtCrore(Math.abs(sp.value))} in the ${periodName(s)} (not within the clause, highlighted for the IC)`);
        }
        break;
      }
      case 'R4': {
        const min = fields['pol.minFreeFloat'].value as number;
        rec.threshold = `At least ${fmtPct(min)} of post-issue capital`;
        rec.thresholdValue = min;
        const m = met('publicFloatPost');
        inputs.push(m);
        rec.actualValue = m.value;
        rec.actual = m.value === null ? 'Not computed' : fmtPct(m.value);
        if (m.value === null) {
          reasons.push(notComputed('Free float', 'publicFloatPost'));
          break;
        }
        const offer = metrics['offerToPostIssue'];
        if (offer?.status === 'ok') reasons.push(`For reference: shares offered are ${fmtPct(offer.value)} of post-issue capital`);
        rec.comparison = '>=';
        decide(m.value >= min, metricLow('publicFloatPost'), `Free float ${fmtPct(m.value)} is below ${fmtPct(min)}`, `Free float ${fmtPct(m.value)} under the policy definition`);
        break;
      }
      case 'R5': {
        const hp = fields['pol.maxBankHolding'];
        const max = hp.value as number;
        // "less than 1%" excludes 1%; "shall not exceed 1%" allows it. The words are the reader's (it
        // keeps which of the two the clause says) or those the person who entered the threshold
        // chose. Without either, the problem statement's "below 1%" applies.
        const typed = hp.override && hp.override.kind !== 'selection';
        const wording = typed ? hp.override!.clauseRef?.wording ?? null : hp.primary?.notes?.find((n) => n === 'less than' || n === 'not above') ?? null;
        const strict = wording !== 'not above';
        if (!wording) reasons.push(`The clause's wording (less than, or not above) is not known; the problem statement's "below 1%" applies, so a holding at the limit fails`);
        rec.threshold = `${strict ? 'Less than' : 'Not above'} ${fmtPct(max)} of post-issue capital`;
        rec.comparison = strict ? '<' : '<=';
        rec.thresholdValue = max;
        const m = met('bankHoldingPct');
        inputs.push(m, met('proposedShares'));
        rec.actualValue = m.value;
        rec.actual = m.value === null ? 'Not computed' : `${fmtPct(m.value, 4)} (${fmtIndian(metrics['bankSharesAfter']?.value ?? null, 0)} shares)`;
        if (!proposedSet) {
          reasons.push('Proposed investment amount not set');
          break;
        }
        if (m.value === null) {
          reasons.push(notComputed('Holding', 'bankHoldingPct'));
          break;
        }
        decide(strict ? m.value < max : m.value <= max + 1e-12, lowConf([fin('exp.issuerShares')]) || metricLow('bankHoldingPct'), `Holding ${fmtPct(m.value, 4)} is ${strict ? 'not below' : 'above'} ${fmtPct(max)}`, `Holding ${fmtPct(m.value, 4)} after allotment`);
        break;
      }
      case 'R6': {
        const limit = fields['pol.maxIndustryGroup'].value as number;
        rec.threshold = `Industry and group IPO book each not above ${fmtCrore(limit)}`;
        rec.thresholdValue = limit;
        if (!proposedSet) {
          reasons.push('Proposed investment amount not set');
          break;
        }
        const ind = met('industryAfter');
        const used = fin('exp.industry');
        const prop = met('proposedInvestment');
        inputs.push(used, prop, ind, fin('issuer.industry'));
        const groupRec = fields['exp.group'];
        const grp = met('groupAfter');
        // The group limit rests on the business group mapping: when it does not apply, the mapping
        // decided that; when it applies, the group exposure was looked up by it.
        const groupBasis = !groupRec || groupRec.status === 'not-applicable' ? fin('issuer.group') : fin('exp.group');
        inputs.push(groupBasis);
        if (ind.value === null || used.value === null || prop.value === null) {
          reasons.push(notComputed('Industry exposure', 'industryAfter'));
          break;
        }
        rec.actualValue = ind.value;
        rec.actual = `${txt('issuer.industry') ?? 'Industry'}: ${fmtCrore(ind.value)}`;
        rec.utilisation = { limit, used: used.value, proposed: prop.value, total: ind.value, headroom: limit - ind.value, utilisationPct: (ind.value / limit) * 100, unit: 'INR' };
        const groupApplicable = groupRec && groupRec.status !== 'not-applicable';
        if (!groupApplicable && groupRec?.applicability) reasons.push(`Group limit not applicable: ${groupRec.applicability}`);
        const indOk = ind.value <= limit + 1e-6;
        const grpOk = !groupApplicable || (grp.value !== null && grp.value <= limit + 1e-6);
        if (groupApplicable && grp.value === null) {
          reasons.push('Group exposure not computed');
          break;
        }
        const indLow = lowConf([used, fin('issuer.industry'), groupBasis]) || metricLow('industryAfter') || (!!groupApplicable && metricLow('groupAfter'));
        rec.comparison = '<=';
        const over: string[] = [];
        if (!indOk) over.push(`the industry IPO book would be ${fmtCrore(ind.value)} (existing ${fmtCrore(used.value)} + proposed ${fmtCrore(prop.value)}), ${fmtCrore(ind.value - limit)} above the ${fmtCrore(limit)} limit; the largest amount within the limit is ${fmtCrore(Math.max(0, limit - used.value))}`);
        if (groupApplicable && grp.value !== null && grp.value > limit + 1e-6) over.push(`the group IPO book would be ${fmtCrore(grp.value)}, above the ${fmtCrore(limit)} limit`);
        const failText = over.length ? over.join('; ').replace(/^t/, 'T') : `Limit of ${fmtCrore(limit)} under ${clause} would be exceeded`;
        decide(indOk && grpOk, indLow, failText, `Industry book ${fmtCrore(ind.value)} of ${fmtCrore(limit)} (${fmtPct((ind.value / limit) * 100, 1)} used)${groupApplicable && grp.value !== null ? `; group book ${fmtCrore(grp.value)}` : ''}`);
        break;
      }
      case 'R7': {
        const pct = fields['pol.stopLossPct'].value as number;
        rec.threshold = `Exit trigger ${fmtPct(pct, 1)} below the acquisition price`;
        rec.thresholdValue = pct;
        const trig = met('stopLossPrice');
        const acq = met('acquisitionPrice');
        const cmp = fin('mkt.cmp');
        inputs.push(acq, trig, cmp);
        if (trig.value === null) {
          reasons.push(notComputed('Trigger price', 'stopLossPrice'));
          break;
        }
        const cmpRec = fields['mkt.cmp'];
        if (!cmpRec || cmpRec.status === 'not-applicable' || cmp.value === null) {
          rec.status = 'conditional';
          rec.actual = `Trigger ${fmtRupees(trig.value)} (acquisition ${fmtRupees(acq.value)})`;
          rec.actualValue = trig.value;
          rec.finding = `Not listed at the appraisal date; the stop-loss is to be set at ${fmtRupees(trig.value)} per share and monitored daily from listing (${clause})`;
          reasons.push(rec.finding);
          break;
        }
        rec.actualValue = cmp.value;
        rec.actual = `Price ${fmtRupees(cmp.value)} vs trigger ${fmtRupees(trig.value)}`;
        if (cmpRec.stale?.status === 'stale') {
          rec.status = 'manual-review';
          reasons.push(`Market price is stale: ${cmpRec.stale.message}`);
          break;
        }
        decide(cmp.value > trig.value, metricLow('stopLossPrice') || cmpRec.status === 'low-confidence', `Stop-loss triggered: ${fmtRupees(cmp.value)} is at or below the trigger ${fmtRupees(trig.value)}`, `Price ${fmtRupees(cmp.value)} is ${fmtPct((cmp.value / trig.value - 1) * 100, 1)} above the trigger ${fmtRupees(trig.value)}`);
        break;
      }
      case 'R8':
      case 'R9':
      case 'R12': {
        const cfg = {
          R8: { p: 'pol.maxIssuer', m: 'issuerAfter', used: 'exp.issuer', what: 'Investment in the issuer' },
          R9: { p: 'pol.annualLimit', m: 'annualAfter', used: 'exp.ipoYtd', what: 'IPO investments this financial year' },
          R12: { p: 'pol.ipoSubLimit', m: 'ipoBookAfter', used: 'exp.ipoOutstanding', what: 'IPO book' },
        }[rule.id]!;
        const limit = fields[cfg.p].value as number;
        rec.threshold = `Not above ${fmtCrore(limit)}`;
        rec.thresholdValue = limit;
        if (!proposedSet) {
          reasons.push('Proposed investment amount not set');
          break;
        }
        const used = fin(cfg.used);
        const prop = met('proposedInvestment');
        const tot = met(cfg.m);
        inputs.push(used, prop, tot);
        if (tot.value === null || used.value === null || prop.value === null) {
          reasons.push(notComputed(cfg.what, cfg.m));
          break;
        }
        rec.actualValue = tot.value;
        rec.actual = fmtCrore(tot.value);
        rec.utilisation = { limit, used: used.value, proposed: prop.value, total: tot.value, headroom: limit - tot.value, utilisationPct: (tot.value / limit) * 100, unit: 'INR' };
        rec.comparison = '<=';
        decide(tot.value <= limit + 1e-6, lowConf([used]) || metricLow(cfg.m), `${cfg.what} would be ${fmtCrore(tot.value)}, above ${fmtCrore(limit)}`, `${cfg.what} ${fmtCrore(tot.value)} of ${fmtCrore(limit)} (${fmtPct((tot.value / limit) * 100, 1)} used)`);
        break;
      }
      case 'R10':
      case 'R11': {
        const cfg = rule.id === 'R10' ? { p: 'pol.cmeDirectPct', m: 'directCmeAfterPct', used: 'exp.directCme', what: 'Direct CME' } : { p: 'pol.cmeAggregatePct', m: 'aggregateCmeAfterPct', used: 'exp.aggregateCme', what: 'Aggregate CME' };
        const pct = fields[cfg.p].value as number;
        rec.threshold = `Not above ${fmtPct(pct, 0)} of net worth`;
        rec.thresholdValue = pct;
        if (!proposedSet) {
          reasons.push('Proposed investment amount not set');
          break;
        }
        const nw = fin('exp.netWorth');
        const used = fin(cfg.used);
        const prop = met('proposedInvestment');
        const after = met(cfg.m);
        inputs.push(nw, used, prop, after);
        if (after.value === null || nw.value === null || used.value === null || prop.value === null) {
          reasons.push(notComputed(cfg.what, cfg.m));
          break;
        }
        const limitInr = (nw.value * pct) / 100;
        rec.actualValue = after.value;
        rec.actual = `${fmtPct(after.value)} of net worth (${fmtCrore(used.value + prop.value)})`;
        rec.utilisation = { limit: limitInr, used: used.value, proposed: prop.value, total: used.value + prop.value, headroom: limitInr - used.value - prop.value, utilisationPct: ((used.value + prop.value) / limitInr) * 100, unit: 'INR' };
        rec.comparison = '<=';
        decide(after.value <= pct + 1e-9, lowConf([nw, used]) || metricLow(cfg.m), `${cfg.what} would be ${fmtPct(after.value)} of net worth, above ${fmtPct(pct, 0)}`, `${cfg.what} ${fmtPct(after.value)} of net worth against ${fmtPct(pct, 0)}`);
        break;
      }
      case 'R13': {
        const max = fields['pol.exposureMaxAgeDays'].value as number;
        rec.threshold = `Exposure data not older than ${max} days`;
        rec.thresholdValue = max;
        const age = met('exposureAgeDays');
        inputs.push(fin('exp.asOf'), age);
        const asOf = txt('exp.asOf') ?? (fields['exp.asOf']?.value as string | null);
        rec.comparison = '<=';
        if (confirmationNote) reasons.push(confirmationNote);
        if (age.value === null) {
          reasons.push('Exposure summary date not available');
          break;
        }
        const asOfLow = fields['exp.asOf']?.status === 'low-confidence';
        if (confirmed) {
          rec.comparison = null;
          rec.actualValue = confirmed.age;
          rec.actual = `${confirmed.age} days since ${fmtDate(confirmed.currentOn)}, when its figures were confirmed current (summary as on ${fmtDate(asOf)}, ${age.value} days old)`;
          decide(
            confirmed.age <= max,
            asOfLow,
            `The figures of the exposure summary were confirmed current on ${fmtDate(confirmed.currentOn)}, ${confirmed.age} days before the appraisal date; limit checks need refreshed data`,
            `${confirmed.by} confirmed that the figures of the exposure summary as on ${fmtDate(asOf)} are current on ${fmtDate(confirmed.currentOn)}, ${confirmed.age} days before the appraisal date`,
          );
          break;
        }
        rec.actualValue = age.value;
        rec.actual = `${age.value} days (as on ${fmtDate(asOf)})`;
        decide(age.value <= max, asOfLow, `Exposure summary as on ${fmtDate(asOf)} is ${age.value} days old at the appraisal date; limit checks need refreshed data, or a record that its figures are current`, `Exposure summary as on ${fmtDate(asOf)} is ${age.value} days old`);
        break;
      }
    }
    if (['R6', 'R8', 'R9', 'R10', 'R11', 'R12'].includes(rule.id)) holdIfStale();
  }

  // ------------------------------------------------------------- summary and blocking
  const version = fields['pol.version'];
  const eff = fields['pol.effectiveDate'];
  const blockReasons: string[] = [];
  const policyDocPresent = !!version?.primary && version.primary.citation.docType === 'INVESTMENT_POLICY';
  if (!policyDocPresent) blockReasons.push('No Investment Policy document has been ingested and read');
  if (!version || !OK_FIELD.has(version.status)) blockReasons.push('Policy version could not be confirmed');
  if (!eff || !OK_FIELD.has(eff.status)) blockReasons.push('Policy effective date could not be confirmed');
  else if (typeof eff.value === 'string' && toTime(eff.value) > toTime(params.appraisalDate)) blockReasons.push(`Policy effective date ${fmtDate(eff.value)} is after the appraisal date`);
  const unverified = records.filter((r) => r.mandatory && r.status !== 'not-applicable' && !r.policyTextVerified);
  if (unverified.length) blockReasons.push(`Thresholds not verified from the policy text for ${unverified.map((r) => r.ruleId).join(', ')}`);
  const manual = records.filter((r) => r.mandatory && r.status === 'manual-review');
  if (manual.length) blockReasons.push(`Mandatory checks in manual review: ${manual.map((r) => `${r.ruleId} ${r.rule}`).join('; ')}`);
  const counts: Record<ComplianceStatus, number> = { pass: 0, fail: 0, conditional: 0, 'manual-review': 0, 'not-applicable': 0 };
  for (const r of records) counts[r.status]++;
  const blocked = blockReasons.length > 0;
  const fails = records.filter((r) => r.mandatory && r.status === 'fail');
  const conds = records.filter((r) => r.mandatory && r.status === 'conditional');
  let outcome: string;
  if (blocked) outcome = `Conclusion withheld until resolved: ${blockReasons[0]}${blockReasons.length > 1 ? ` (+${blockReasons.length - 1} more)` : ''}`;
  else if (fails.length) outcome = `Policy breach in ${fails.map((r) => `${r.ruleId} (${r.clause.toLowerCase()})`).join(', ')}: the proposal needs IC exception approval or a change in amount`;
  else if (conds.length) outcome = `Mandatory checks pass, with conditions on ${conds.map((r) => r.ruleId).join(', ')}`;
  else outcome = 'All mandatory checks pass';
  return {
    records,
    summary: {
      policyVersion: typeof version?.value === 'string' ? version.value : null,
      policyEffectiveDate: typeof eff?.value === 'string' ? eff.value : null,
      policyVerified: policyDocPresent && unverified.length === 0 && !!version && OK_FIELD.has(version.status),
      conclusionBlocked: blocked,
      blockReasons,
      counts,
      indicativeOutcome: `Indicative only, for the Investment Committee: ${outcome}.`,
    },
  };
}

