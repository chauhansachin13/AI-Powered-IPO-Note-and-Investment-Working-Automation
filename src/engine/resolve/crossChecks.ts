// Internal cross-checks between resolved fields: statement totals, offer arithmetic, anchor book
// arithmetic, shareholding percentages, market capitalisation and P/E. A pass corroborates the
// fields involved (single-source or low-confidence readings become "validated"), unless the check
// cannot confirm (an inequality) or one of its figures is flagged as implausible; a failure is
// recorded on the fields it points at and raised as an exception. Tolerances come from the precision each
// figure is disclosed to, so rounding in the source is never reported as an error.

import type { FieldRecord } from '../types';
import type { CasePeriods } from './reconcile';
import { fmtIndian } from '../util/numbers';
import { periodName } from '../catalog/periods';
import { fieldLabel } from '../catalog/fields';

export interface CrossCheckResult {
  id: string;
  label: string;
  status: 'pass' | 'fail' | 'skipped';
  fieldIds: string[];
  expected: number | null;
  actual: number | null;
  tolerance: number | null;
  detail: string;
  /** an equality that may confirm its figures (not a bound, not a check that never confirms): the kind a second reading's arithmetic gate counts */
  confirms?: boolean;
}

/** A field's value, the precision it is disclosed to, and its figure at the floor price (the value itself unless it depends on the price). */
interface Got {
  v: number;
  p: number;
  floor: number;
}

type Get = (id: string) => Got | null;

interface Check {
  id: string;
  label: string;
  fields: string[];
  /** returns [actual (as stated), expected (from the other fields), tolerance]; `opt` reads a field that may be absent */
  eval: (g: (id: string) => Got, opt: Get) => [number, number, number];
  describe: (actual: number, expected: number, g: (id: string) => Got, opt: Get) => string;
  /** what a failure may mean, added to its detail */
  hint?: string;
  /** a reason the check is not run on these fields at all (it stands in for another check that ran) */
  notRun?: (fields: Record<string, FieldRecord>) => string | null;
  /** what the allowed difference is measured in, so it can be shown with its unit */
  unit: 'money' | 'rupees' | 'pct' | 'shares' | 'times';
  /** relation instead of equality */
  relation?: 'lte';
  /**
   * A reason the equality does not apply to these figures, given a difference beyond the tolerance
   * (`opt` reads a field that may be absent). The check is then reported as not run, with the
   * reason: it neither corroborates the fields nor counts against them.
   */
  notApplicable?: (actual: number, expected: number, opt: Get, fields?: Record<string, FieldRecord>) => string | null;
  /**
   * false: the check can fail values but never confirms one. An inequality (a floor not above the
   * cap) or a bound passes for figures misread on both sides, so its pass says nothing about them.
   */
  promotes?: false;
  /**
   * The fields a failure points at (default: all of them). The others keep their status and get a
   * note: a P/E that does not fit the price band says nothing against the price band.
   */
  blames?: string[];
}

/** The allowed difference between the stated and the computed figure, in the unit of the check. */
function allowance(tol: number, unit: Check['unit']): string {
  const n = (v: number) => Number(v.toPrecision(3)).toLocaleString('en-IN', { maximumFractionDigits: 6 });
  if (unit === 'shares') return tol < 1 ? 'no difference allowed' : `allowed difference ${n(tol)} shares`;
  if (tol < 1e-6) return 'no difference allowed';
  if (unit === 'money') return `allowed difference ₹${n(tol / 1e6)} mn (rounding of the stated figures)`;
  if (unit === 'rupees') return `allowed difference ₹${n(tol)}`;
  if (unit === 'pct') return `allowed difference ${n(tol)} percentage points`;
  return `allowed difference ${n(tol)}x`;
}

const half = (p: number) => p / 2;
const pct = (x: number) => `${fmtIndian(x, 4)}%`;
const mn = (x: number) => `₹${fmtIndian(x / 1e6, 2)} mn`;
const sh = (x: number) => fmtIndian(x, 0);

function statementChecks(periods: CasePeriods): Check[] {
  const out: Check[] = [];
  for (const P of [...periods.annual, ...periods.stub]) {
    const f = (k: string) => `${k}@${P}`;
    out.push(
      {
        id: `bs-balance@${P}`,
        label: `Balance sheet balances (${periodName(P)})`,
        fields: [f('fin.totalAssets'), f('fin.totalEquityAndLiabilities')],
        eval: (g) => [g(f('fin.totalAssets')).v, g(f('fin.totalEquityAndLiabilities')).v, half(g(f('fin.totalAssets')).p) + half(g(f('fin.totalEquityAndLiabilities')).p)],
        describe: (a, e) => `Total assets ${mn(a)} vs total equity and liabilities ${mn(e)}`,
        unit: 'money',
      },
      {
        id: `bs-assets@${P}`,
        label: `Assets add up (${periodName(P)})`,
        fields: [f('fin.totalAssets'), f('fin.currentAssets'), f('fin.nonCurrentAssets')],
        eval: (g) => [g(f('fin.totalAssets')).v, g(f('fin.currentAssets')).v + g(f('fin.nonCurrentAssets')).v, half(g(f('fin.totalAssets')).p) + half(g(f('fin.currentAssets')).p) + half(g(f('fin.nonCurrentAssets')).p)],
        describe: (a, e) => `Total assets ${mn(a)} vs current + non-current ${mn(e)}`,
        unit: 'money',
      },
      {
        id: `bs-liabilities@${P}`,
        label: `Equity and liabilities add up (${periodName(P)})`,
        fields: [f('fin.totalEquityAndLiabilities'), f('fin.totalEquity'), f('fin.nonCurrentLiabilities'), f('fin.currentLiabilities')],
        eval: (g) => [
          g(f('fin.totalEquityAndLiabilities')).v,
          g(f('fin.totalEquity')).v + g(f('fin.nonCurrentLiabilities')).v + g(f('fin.currentLiabilities')).v,
          half(g(f('fin.totalEquityAndLiabilities')).p) + half(g(f('fin.totalEquity')).p) + half(g(f('fin.nonCurrentLiabilities')).p) + half(g(f('fin.currentLiabilities')).p),
        ],
        describe: (a, e) => `Total ${mn(a)} vs equity + non-current + current liabilities ${mn(e)}`,
        unit: 'money',
      },
      {
        id: `pl-income@${P}`,
        label: `Total income adds up (${periodName(P)})`,
        fields: [f('fin.totalIncome'), f('fin.revenue'), f('fin.otherIncome')],
        eval: (g) => [g(f('fin.totalIncome')).v, g(f('fin.revenue')).v + g(f('fin.otherIncome')).v, half(g(f('fin.totalIncome')).p) + half(g(f('fin.revenue')).p) + half(g(f('fin.otherIncome')).p)],
        describe: (a, e) => `Total income ${mn(a)} vs revenue + other income ${mn(e)}`,
        unit: 'money',
      },
      {
        id: `pl-pbt@${P}`,
        label: `Profit before exceptional items and tax (${periodName(P)})`,
        fields: [f('fin.pbtPreExceptional'), f('fin.totalIncome'), f('fin.totalExpenses')],
        eval: (g) => [g(f('fin.pbtPreExceptional')).v, g(f('fin.totalIncome')).v - g(f('fin.totalExpenses')).v, half(g(f('fin.pbtPreExceptional')).p) + half(g(f('fin.totalIncome')).p) + half(g(f('fin.totalExpenses')).p)],
        describe: (a, e) => `PBT before exceptional items ${mn(a)} vs total income - total expenses ${mn(e)}`,
        unit: 'money',
      },
    );
  }
  return out;
}

const ISSUE_CHECKS: Check[] = [
  {
    id: 'offer-split',
    label: 'Offer = fresh issue + offer for sale',
    fields: ['issue.totalOfferShares', 'issue.freshIssueShares', 'issue.ofsShares'],
    eval: (g) => [g('issue.totalOfferShares').v, g('issue.freshIssueShares').v + g('issue.ofsShares').v, 0.5],
    describe: (a, e) => `Total offer ${sh(a)} shares vs fresh issue + OFS ${sh(e)}`,
    unit: 'shares',
    // An offer table may show the employee reservation on a row of its own, taken out of the fresh
    // issue and the offer for sale in proportion. The parts it prints then fall short of the total
    // by their share of the reservation: never by more than the reservation itself.
    notApplicable: (a, e, opt) => {
      const emp = opt('issue.employeeReservationShares');
      const short = a - e;
      return emp && emp.v > 0 && short > 0 && short <= emp.v + 0.5
        ? `the fresh issue and the offer for sale fall short of the total offer by ${sh(short)} shares, within the employee reservation of ${sh(emp.v)} shares (an offer table that shows the reservation on a row of its own states a part without its share of it)`
        : null;
    },
  },
  {
    id: 'offer-categories',
    label: 'Offer = QIB (net of anchor) + anchor + NII + retail + employee portions',
    fields: ['issue.totalOfferShares', 'issue.qibSharesExAnchor', 'anchor.shares', 'issue.niiShares', 'issue.retailShares', 'issue.employeeReservationShares'],
    eval: (g) => [
      g('issue.totalOfferShares').v,
      g('issue.qibSharesExAnchor').v + g('anchor.shares').v + g('issue.niiShares').v + g('issue.retailShares').v + g('issue.employeeReservationShares').v,
      0.5,
    ],
    describe: (a, e) => `Total offer ${sh(a)} shares vs sum of categories ${sh(e)}`,
    unit: 'shares',
  },
  {
    id: 'portions-100',
    label: 'QIB, NII and retail portions total 100%',
    fields: ['issue.qibPortionPct', 'issue.niiPortionPct', 'issue.retailPortionPct'],
    eval: (g) => [g('issue.qibPortionPct').v + g('issue.niiPortionPct').v + g('issue.retailPortionPct').v, 100, 1e-9],
    describe: (a) => `Portions total ${a}%`,
    unit: 'pct',
  },
  {
    id: 'price-band-rule',
    label: 'Cap price within 120% of floor price (SEBI ICDR)',
    fields: ['issue.priceBandHigh', 'issue.priceBandLow'],
    eval: (g) => [g('issue.priceBandHigh').v, g('issue.priceBandLow').v * 1.2, 1e-9],
    describe: (a, e) => `Cap ₹${fmtIndian(a)} vs 120% of floor ₹${fmtIndian(e)}`,
    unit: 'rupees',
    relation: 'lte',
    promotes: false,
  },
  {
    id: 'price-band-order',
    label: 'Floor price not above cap price',
    fields: ['issue.priceBandLow', 'issue.priceBandHigh'],
    eval: (g) => [g('issue.priceBandLow').v, g('issue.priceBandHigh').v, 1e-9],
    describe: (a, e) => `Floor ₹${fmtIndian(a)} vs cap ₹${fmtIndian(e)}`,
    unit: 'rupees',
    relation: 'lte',
    promotes: false,
  },
  {
    id: 'size-at-cap',
    label: 'Offer size at cap = offer shares x cap - employee discount',
    fields: ['issue.sizeAtCap', 'issue.totalOfferShares', 'issue.priceBandHigh', 'issue.employeeReservationShares', 'issue.employeeDiscount'],
    eval: (g) => [
      g('issue.sizeAtCap').v,
      g('issue.totalOfferShares').v * g('issue.priceBandHigh').v - g('issue.employeeReservationShares').v * g('issue.employeeDiscount').v,
      half(g('issue.sizeAtCap').p),
    ],
    describe: (a, e) => `Stated ${mn(a)} vs computed ${mn(e)} (employee discount deducted)`,
    unit: 'money',
  },
  {
    id: 'size-at-floor',
    label: 'Offer size at floor = offer shares x floor - employee discount',
    fields: ['issue.sizeAtFloor', 'issue.totalOfferShares', 'issue.priceBandLow', 'issue.employeeReservationShares', 'issue.employeeDiscount'],
    eval: (g) => [
      g('issue.sizeAtFloor').v,
      // share counts as they stand at the floor price, where they depend on the price
      g('issue.totalOfferShares').floor * g('issue.priceBandLow').v - g('issue.employeeReservationShares').floor * g('issue.employeeDiscount').v,
      half(g('issue.sizeAtFloor').p),
    ],
    describe: (a, e) => `Stated ${mn(a)} vs computed ${mn(e)} (employee discount deducted)`,
    unit: 'money',
  },
  {
    id: 'mcap-at-cap',
    label: 'Post-issue market capitalisation at cap = post-issue shares x cap',
    fields: ['val.mcapAtCap', 'cap.postIssueShares', 'issue.priceBandHigh'],
    eval: (g, opt) => {
      const a = g('val.mcapAtCap').v;
      const tol = half(g('val.mcapAtCap').p);
      const gross = g('cap.postIssueShares').v * g('issue.priceBandHigh').v;
      if (Math.abs(a - gross) <= tol + 1e-9 * Math.max(1, gross)) return [a, gross, tol];
      const er = opt('issue.employeeReservationShares');
      const ed = opt('issue.employeeDiscount');
      if (er && ed && er.v > 0 && ed.v > 0) {
        const net = gross - er.v * ed.v;
        if (Math.abs(a - net) <= tol + 1e-9 * Math.max(1, net)) return [a, net, tol];
      }
      return [a, gross, tol];
    },
    describe: (a, e, g, opt) => {
      const gross = g('cap.postIssueShares').v * g('issue.priceBandHigh').v;
      const er = opt('issue.employeeReservationShares');
      const ed = opt('issue.employeeDiscount');
      const usedNet = er && ed && Math.abs(e - (gross - er.v * ed.v)) < 1 && Math.abs(gross - e) >= 1;
      return `Stated ${mn(a)} vs computed ${mn(e)}${usedNet ? ' (employee discount deducted)' : ''}`;
    },
    unit: 'money',
  },
  {
    id: 'mcap-at-floor',
    label: 'Post-issue market capitalisation at floor = post-issue shares x floor',
    fields: ['val.mcapAtFloor', 'cap.postIssueShares', 'issue.priceBandLow'],
    eval: (g, opt) => {
      const a = g('val.mcapAtFloor').v;
      const tol = half(g('val.mcapAtFloor').p);
      const gross = g('cap.postIssueShares').floor * g('issue.priceBandLow').v;
      if (Math.abs(a - gross) <= tol + 1e-9 * Math.max(1, gross)) return [a, gross, tol];
      const er = opt('issue.employeeReservationShares');
      const ed = opt('issue.employeeDiscount');
      if (er && ed && er.floor > 0 && ed.v > 0) {
        const net = gross - er.floor * ed.v;
        if (Math.abs(a - net) <= tol + 1e-9 * Math.max(1, net)) return [a, net, tol];
      }
      return [a, gross, tol];
    },
    describe: (a, e, g, opt) => {
      const gross = g('cap.postIssueShares').floor * g('issue.priceBandLow').v;
      const er = opt('issue.employeeReservationShares');
      const ed = opt('issue.employeeDiscount');
      const usedNet = er && ed && Math.abs(e - (gross - er.floor * ed.v)) < 1 && Math.abs(gross - e) >= 1;
      return `Stated ${mn(a)} vs computed ${mn(e)}${usedNet ? ' (employee discount deducted)' : ''}`;
    },
    unit: 'money',
  },
  {
    id: 'anchor-amount',
    label: 'Anchor amount = anchor shares x anchor price',
    fields: ['anchor.amount', 'anchor.shares', 'anchor.price'],
    eval: (g) => [g('anchor.amount').v, g('anchor.shares').v * g('anchor.price').v, half(g('anchor.amount').p) + 0.5],
    describe: (a, e) => `Stated ₹${fmtIndian(a, 0)} vs computed ₹${fmtIndian(e, 0)}`,
    unit: 'rupees',
  },
  {
    id: 'anchor-mf-share',
    label: 'Mutual fund share of the anchor book',
    fields: ['anchor.mfPct', 'anchor.mfShares', 'anchor.shares'],
    eval: (g) => [g('anchor.mfPct').v, (g('anchor.mfShares').v / g('anchor.shares').v) * 100, g('anchor.mfPct').p || 0.01],
    describe: (a, e) => `Stated ${pct(a)} vs computed ${pct(e)}`,
    unit: 'pct',
  },
  {
    id: 'promoter-pre',
    label: 'Promoter holding before the offer',
    fields: ['cap.promoterPrePct', 'cap.promoterPreShares', 'cap.preIssueShares'],
    eval: (g) => [g('cap.promoterPrePct').v, (g('cap.promoterPreShares').v / g('cap.preIssueShares').v) * 100, g('cap.promoterPrePct').p || 0.01],
    describe: (a, e) => `Stated ${pct(a)} vs computed ${pct(e)}`,
    notApplicable: (_a, _e, _opt, fields) =>
      fields?.['cap.promoterPrePct']?.primary?.notes?.some((n) => /fully diluted/i.test(n))
        ? 'Promoter percentage is stated on a fully diluted basis, whereas pre-issue share count is issued equity capital'
        : null,
    unit: 'pct',
  },
  {
    id: 'promoter-post',
    label: 'Promoter holding after the offer',
    fields: ['cap.promoterPostPct', 'cap.promoterPreShares', 'cap.promoterOfsShares', 'cap.postIssueShares'],
    eval: (g) => [g('cap.promoterPostPct').v, ((g('cap.promoterPreShares').v - g('cap.promoterOfsShares').v) / g('cap.postIssueShares').v) * 100, g('cap.promoterPostPct').p || 0.01],
    describe: (a, e) => `Stated ${pct(a)} vs computed ${pct(e)}`,
    unit: 'pct',
  },
];

/** True when a field has no value a check can use. */
function unresolved(fields: Record<string, FieldRecord>, id: string): boolean {
  const r = fields[id];
  return !r || UNRESOLVED.has(r.status) || typeof r.value !== 'number';
}

/**
 * Both P/E figures of an advertisement come from one EPS, so before rounding the P/E at the cap is
 * the P/E at the floor times cap / floor. The prices are exact: only the printed rounding of the two
 * ratios is allowed. A lost digit in one P/E figure fails it. It never confirms them, and a failure
 * says nothing against the price band.
 */
const PE_BAND_RATIO: Check = {
  id: 'pe-band-ratio',
  label: 'P/E at cap = P/E at floor x cap / floor',
  fields: ['val.peAtCap', 'val.peAtFloor', 'issue.priceBandHigh', 'issue.priceBandLow'],
  eval: (g) => {
    const R = g('issue.priceBandHigh').v / g('issue.priceBandLow').floor;
    return [g('val.peAtCap').v, g('val.peAtFloor').v * R, half(g('val.peAtCap').p || 0.01) + R * half(g('val.peAtFloor').p || 0.01)];
  },
  describe: (a, e, g) => `Stated ${fmtIndian(a)}x; expected ${fmtIndian(g('val.peAtFloor').v)} x ${fmtIndian(g('issue.priceBandHigh').v)} / ${fmtIndian(g('issue.priceBandLow').floor)} = ${fmtIndian(e, 2)}x`,
  hint: 'One of the two P/E figures may be misread (a lost digit)',
  unit: 'times',
  promotes: false,
  blames: ['val.peAtCap', 'val.peAtFloor'],
};

/**
 * Where the offer size at a price cannot be worked out exactly (the employee reservation or its
 * discount was not read, or there is none), it still cannot exceed every offer share at that price,
 * nor fall below every share at the price less the discount: a part of the offer read as its whole
 * fails it. Never confirms the size, and a failure says nothing against the shares or the price.
 */
function sizeBound(at: 'cap' | 'floor'): Check {
  const size = at === 'cap' ? 'issue.sizeAtCap' : 'issue.sizeAtFloor';
  const price = at === 'cap' ? 'issue.priceBandHigh' : 'issue.priceBandLow';
  const shares = (g: (id: string) => Got) => (at === 'cap' ? g('issue.totalOfferShares').v : g('issue.totalOfferShares').floor);
  const range = (g: (id: string) => Got, opt: Get): [number, number] => {
    const top = shares(g) * g(price).v;
    const d = opt('issue.employeeDiscount');
    return [d ? shares(g) * (g(price).v - d.v) : top, top];
  };
  return {
    id: `size-bound-at-${at}`,
    label: `Offer size at ${at} against offer shares x ${at} price`,
    fields: [size, 'issue.totalOfferShares', price],
    // the nearest figure the range allows: the difference is how far outside the range the size is
    eval: (g, opt) => {
      const [lo, hi] = range(g, opt);
      const S = g(size).v;
      return [S, Math.min(hi, Math.max(lo, S)), half(g(size).p) + 1e-9 * hi];
    },
    describe: (a, _e, g, opt) => {
      const [lo, hi] = range(g, opt);
      const d = opt('issue.employeeDiscount');
      return d
        ? `Stated ${mn(a)}; offer shares x ${at} price = ${mn(hi)}, and with the employee discount of ₹${fmtIndian(d.v)} on every share ${mn(lo)}`
        : `Stated ${mn(a)}; offer shares x ${at} price = ${mn(hi)} (no employee discount was read; one could explain a difference below that figure)`;
    },
    unit: 'money',
    promotes: false,
    blames: [size],
    // only where the exact check cannot run for want of the employee inputs
    notRun: (fields) =>
      unresolved(fields, 'issue.employeeReservationShares') || unresolved(fields, 'issue.employeeDiscount') ? null : `the offer size at ${at} is checked exactly (size-at-${at})`,
  };
}

function peChecks(periods: CasePeriods): Check[] {
  const P = periods.latestAnnual;
  if (!P) return [];
  const eps = `fin.epsDiluted@${P}`;
  const ratioTol = (price: number, e: { v: number; p: number }, target: { p: number }) => (price * half(e.p || 0.01)) / (e.v * e.v) + half(target.p || 0.01);
  return [
    {
      id: 'pe-at-cap',
      label: `P/E at cap = cap price / diluted EPS (${P})`,
      fields: ['val.peAtCap', 'issue.priceBandHigh', eps],
      eval: (g) => [g('val.peAtCap').v, g('issue.priceBandHigh').v / g(eps).v, ratioTol(g('issue.priceBandHigh').v, g(eps), g('val.peAtCap'))],
      describe: (a, e) => `Stated ${fmtIndian(a)}x vs computed ${fmtIndian(e, 4)}x`,
      unit: 'times',
    },
    {
      id: 'pe-at-floor',
      label: `P/E at floor = floor price / diluted EPS (${P})`,
      fields: ['val.peAtFloor', 'issue.priceBandLow', eps],
      eval: (g) => [g('val.peAtFloor').v, g('issue.priceBandLow').v / g(eps).v, ratioTol(g('issue.priceBandLow').v, g(eps), g('val.peAtFloor'))],
      describe: (a, e) => `Stated ${fmtIndian(a)}x vs computed ${fmtIndian(e, 4)}x`,
      unit: 'times',
    },
  ];
}

const UNRESOLVED = new Set(['missing', 'conflict', 'not-applicable']);

/**
 * The figure at the floor price for a value that depends on the offer price: the one most of the
 * readings in use give for this very value (an advertisement printed in three newspapers is read
 * three times, and one misread digit must not fail the check for the other two), the reading shown
 * where they are level. The value itself where no reading carries a floor figure.
 */
export function floorFigure(r: FieldRecord, v: number): number {
  if (r.override) return v;
  const inUse = r.candidates.filter((k) => k.value === v && typeof k.atFloor === 'number' && !(r.setAside ?? []).some((x) => x.candidateId === k.id));
  if (!inUse.length) return v;
  const votes = new Map<number, number>();
  for (const k of inUse) votes.set(k.atFloor!, (votes.get(k.atFloor!) ?? 0) + 1);
  const top = Math.max(...votes.values());
  const leaders = [...votes.keys()].filter((f) => votes.get(f) === top);
  const shown = r.primary && r.primary.value === v ? r.primary.atFloor : undefined;
  return leaders.length > 1 && typeof shown === 'number' && leaders.includes(shown) ? shown : leaders[0];
}

export function runCrossChecks(fields: Record<string, FieldRecord>, periods: CasePeriods): CrossCheckResult[] {
  const checks = [...statementChecks(periods), ...ISSUE_CHECKS, sizeBound('cap'), sizeBound('floor'), ...peChecks(periods), PE_BAND_RATIO];
  const results: CrossCheckResult[] = [];
  // the checks whose pass confirms their fields
  const confirming = new Set<string>();
  for (const c of checks) {
    if (c.notRun?.(fields)) continue;
    const recs = c.fields.map((id) => fields[id]);
    const bad = c.fields.filter((id, i) => !recs[i] || UNRESOLVED.has(recs[i].status) || typeof recs[i].value !== 'number');
    if (bad.length) {
      results.push({ id: c.id, label: c.label, status: 'skipped', fieldIds: c.fields, expected: null, actual: null, tolerance: null, detail: `Not run: ${bad.map((b) => `${fieldLabel(b)} is ${(fields[b]?.status ?? 'missing').replace(/-/g, ' ')}`).join('; ')}` });
      continue;
    }
    // a figure the source does not print, worked out from the other figures of this check, cannot
    // be checked against them: the check would repeat the arithmetic and pass whatever was read
    const keyOf = (id: string) => id.split('@')[0];
    const circular = c.fields.filter((id, i) => {
      const r = recs[i];
      if (r.override) return false;
      const others = new Set(c.fields.filter((x) => x !== id).map(keyOf));
      const inUse = r.candidates.filter((k) => !(r.setAside ?? []).some((x) => x.candidateId === k.id));
      return inUse.length > 0 && inUse.every((k) => !!k.derivedFrom?.length && k.derivedFrom.every((d) => others.has(d)));
    });
    if (circular.length) {
      results.push({
        id: c.id,
        label: c.label,
        status: 'skipped',
        fieldIds: c.fields,
        expected: null,
        actual: null,
        tolerance: null,
        detail: `Not run: ${circular.map((id) => fieldLabel(id)).join(' and ')} ${circular.length > 1 ? 'are' : 'is'} not printed in the source but worked out from the other figures of this check, so the check would only repeat that arithmetic`,
      });
      continue;
    }
    const got = (r: FieldRecord): Got => {
      const v = r.value as number;
      return { v, p: r.override ? 0 : r.primary?.precision ?? 0, floor: floorFigure(r, v) };
    };
    const g = (id: string) => got(fields[id]);
    const opt: Get = (id) => {
      const r = fields[id];
      return r && !UNRESOLVED.has(r.status) && typeof r.value === 'number' ? got(r) : null;
    };
    const [actual, expected, tol] = c.eval(g, opt);
    const ok = c.relation === 'lte' ? actual <= expected + tol : Math.abs(actual - expected) <= tol + 1e-9 * Math.max(1, Math.abs(expected));
    const diff = Math.abs(actual - expected);
    const truncNote = ok && c.relation !== 'lte' && diff > tol / 2 + 1e-12 && /pct|Pct/.test(c.fields[0]) ? ' (stated figure truncated, not rounded)' : '';
    const detail = `${c.describe(actual, expected, g, opt)}${c.relation === 'lte' ? '' : `; ${allowance(tol, c.unit)}`}${truncNote}${!ok && c.hint ? `. ${c.hint}` : ''}`;
    if (!ok && c.notApplicable) {
      const why = c.notApplicable(actual, expected, opt, fields);
      if (why) {
        results.push({ id: c.id, label: c.label, status: 'skipped', fieldIds: c.fields, expected, actual, tolerance: tol, detail: `Not run as an equality: ${why}. ${c.describe(actual, expected, g, opt)}` });
        continue;
      }
    }
    results.push({ id: c.id, label: c.label, status: ok ? 'pass' : 'fail', fieldIds: c.fields, expected, actual, tolerance: tol, detail, ...(c.relation !== 'lte' && c.promotes !== false ? { confirms: true } : {}) });
    // a pass confirms nothing when the check cannot, or when one of its figures is flagged as
    // implausible, or carries a second reading of its page image that no check could settle:
    // figures that fit a doubtful one are not shown to be right by it
    if (ok && c.promotes !== false && !recs.some((r) => r.flags?.length || r.secondReading?.effect === 'unconfirmed')) confirming.add(c.id);
    const blamed = new Set(c.blames ?? c.fields);
    const pointsAt = c.fields.filter((id) => blamed.has(id)).map((id) => fieldLabel(id)).join(' and ');
    c.fields.forEach((id, i) => {
      const r = recs[i];
      if (ok) r.notes = [...(r.notes ?? []), `Cross-check passed: ${c.label} (${detail})`];
      else if (blamed.has(id)) r.validation = { status: 'fail', messages: [...r.validation.messages, `${c.label}: ${detail}`] };
      else r.notes = [...(r.notes ?? []), `Cross-check failed: ${c.label} (${detail}); the check points at ${pointsAt}`];
    });
  }
  // A passed check corroborates its fields; a failed one means at least one of them is wrong, so
  // none of them is shown as validated until a reviewer has looked (a failure outweighs a pass).
  const touched = new Set(results.filter((x) => x.status !== 'skipped').flatMap((x) => x.fieldIds));
  for (const id of touched) {
    const r = fields[id];
    if (r.validation.status === 'fail') {
      if (r.status === 'validated' || r.status === 'single-source') r.status = 'low-confidence';
    } else if (
      results.some((x) => x.status === 'pass' && confirming.has(x.id) && x.fieldIds.includes(id)) &&
      (r.status === 'single-source' || r.status === 'low-confidence') &&
      // a value flagged as implausible, or one a second reading disputes unsettled, waits for a person, whatever adds up with it
      !r.flags?.length &&
      r.secondReading?.effect !== 'unconfirmed' &&
      // figures that add up say nothing about where they were read: a value read without its
      // chapter stays one to check (the note above still records the passed check)
      !r.primary?.chapterNotFound
    ) {
      r.status = 'validated';
    }
  }
  // Even when anchor.shares is in conflict, verify that anchor.amount matches at least one share
  // candidate x anchor.price so a misassigned sub-table total can never remain single-source.
  const aAmt = fields['anchor.amount'];
  const aPrice = fields['anchor.price'];
  const aShares = fields['anchor.shares'];
  if (
    aAmt &&
    !aAmt.override &&
    !UNRESOLVED.has(aAmt.status) &&
    typeof aAmt.value === 'number' &&
    aPrice &&
    !UNRESOLVED.has(aPrice.status) &&
    typeof aPrice.value === 'number' &&
    aShares &&
    aShares.status === 'conflict'
  ) {
    const shareVals = aShares.candidates
      .filter((k) => typeof k.value === 'number' && !(aShares.setAside ?? []).some((x) => x.candidateId === k.id))
      .map((k) => k.value as number);
    const tol = half(aAmt.primary?.precision ?? 0) + 0.5;
    if (shareVals.length && !shareVals.some((s) => Math.abs(aAmt.value! as number - s * (aPrice.value as number)) <= tol)) {
      const msg = `Anchor amount ₹${fmtIndian(aAmt.value as number, 0)} does not equal any candidate anchor share count (${shareVals.map((s) => sh(s)).join(', ')}) x ₹${fmtIndian(aPrice.value as number, 2)}`;
      aAmt.validation = { status: 'fail', messages: [...aAmt.validation.messages, msg] };
      if (aAmt.status === 'validated' || aAmt.status === 'single-source') aAmt.status = 'low-confidence';
      results.push({ id: 'anchor-amount-guard', label: 'Anchor amount vs conflicting anchor share counts', status: 'fail', fieldIds: ['anchor.amount', 'anchor.shares', 'anchor.price'], expected: null, actual: aAmt.value as number, tolerance: tol, detail: msg });
    }
  }
  return results;
}
