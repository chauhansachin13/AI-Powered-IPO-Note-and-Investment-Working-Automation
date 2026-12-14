#!/usr/bin/env node
// Accuracy gate. Fails (exit code 1) when the build is broken or any accuracy figure falls below
// the floor recorded in docs/accuracy-baseline.json. Run it after every change:
//
//   node scripts/accuracy-gate.mjs                     typecheck, npm test, eval (Tonbo) and holdout
//   node scripts/accuracy-gate.mjs --quick             the same without npm test
//   node scripts/accuracy-gate.mjs --update-baseline   also raise the floor to today's figures
//                                                      (refused while anything is below the old floor)
//   node scripts/accuracy-gate.mjs --cases a,b,c       holdout cases to score (default: the baseline's
//                                                      list, else every data/gold/<case>.json but tonbo)
//   node scripts/accuracy-gate.mjs --update-baseline --accept-lower "why"
//                                                      record a lower figure on purpose; the reason is
//                                                      kept in the baseline's history and must be told
//                                                      to the user
//
// What it checks:
//   - npm run typecheck and npm test pass (npm test is skipped with --quick)
//   - npm run eval passes its own targets, and every row of its results table is at or above the floor
//     (gold values, calculations, traceability, policy outcomes, note sections, productivity)
//   - npm run holdout, per case: share of gold values correct, values wrong while presented as
//     reliable, right values flagged by a plausibility rule, note sections populated, calculations
//     computed and critical fields missing are
//     no worse than the floor
// With no baseline file yet, a passing run records one.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_FILE = path.join(ROOT, 'docs', 'accuracy-baseline.json');
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined;
};

const problems = [];
const lowered = [];
const notes = [];
const say = (s) => console.log(s);

function npm(label, args) {
  const t0 = Date.now();
  const r = spawnSync(NPM, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
  });
  const secs = Math.round((Date.now() - t0) / 1000);
  const ok = r.status === 0;
  say(`${ok ? 'ok  ' : 'FAIL'} ${label} (${secs} s)`);
  if (!ok) {
    const tail = `${r.stdout ?? ''}\n${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}`.trim().split('\n').slice(-40).join('\n');
    problems.push(`${label} failed (exit ${r.status}). Last lines:\n${tail}`);
  }
  return { ok, stdout: r.stdout ?? '' };
}

/** "100.0% (102/102)" -> { num: 102, den: 102 }; "93.8%" -> { pct: 93.8 }; "100.0% (323 values)" -> { pct: 100 } */
function parseResult(cell) {
  const frac = /\((\d[\d,]*)\s*\/\s*(\d[\d,]*)\)/.exec(cell);
  if (frac) return { num: Number(frac[1].replace(/,/g, '')), den: Number(frac[2].replace(/,/g, '')) };
  const p = /(-?\d+(?:\.\d+)?)\s*%/.exec(cell);
  if (p) return { pct: Number(p[1]) };
  return null;
}

function parseEval(text) {
  const rows = {};
  let inTable = false;
  for (const line of text.split('\n')) {
    if (/^\|\s*Target\b/.test(line)) {
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    if (!line.startsWith('|')) {
      if (Object.keys(rows).length) break;
      continue;
    }
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 5 || /^-+$/.test(cells[1])) continue;
    const parsed = parseResult(cells[3]);
    if (parsed) rows[cells[1]] = { result: cells[3], status: cells[4] ?? '', ...parsed };
  }
  return rows;
}

export function parseHoldout(text) {
  const byCase = {};
  let current = null;
  for (const line of text.split('\n')) {
    const row = /^\|\s*([A-Za-z0-9_-]+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\([\d.]+%\)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|/.exec(line);
    if (row && row[1] !== 'all' && row[1] !== 'Case') {
      byCase[row[1]] = {
        gold: +row[2],
        correct: +row[3],
        wrongReliable: +row[4],
        wrongFlagged: +row[5],
        disagree: +row[6],
        missing: +row[7],
      };
      // values a plausibility rule flagged (kept, marked low-confidence): right and wrong
      const fl = /\|\s*(\d+) right, (\d+) wrong\s*\|\s*$/.exec(line);
      if (fl) {
        byCase[row[1]].flaggedRight = +fl[1];
        byCase[row[1]].flaggedWrong = +fl[2];
      }
      continue;
    }
    const head = /^Case `([^`]+)`/.exec(line);
    if (head) current = head[1];
    if (current && byCase[current] && /^Case statistics:/.test(line)) {
      const sec = /note sections populated ([\d.]+)%/.exec(line);
      const calc = /(\d+)\/(\d+) calculations computed/.exec(line);
      const crit = /(\d+) critical and (\d+) non-critical fields missing/.exec(line);
      if (sec) byCase[current].sectionsPct = +sec[1];
      if (calc) byCase[current].calcsComputed = +calc[1];
      if (crit) byCase[current].criticalMissing = +crit[1];
    }
  }
  return byCase;
}

const EPS = 1e-9;
function compareEval(now, base, acceptLower) {
  for (const [label, b] of Object.entries(base ?? {})) {
    const n = now[label];
    if (!n) {
      problems.push(`eval: the row "${label}" is no longer in the results table`);
      continue;
    }
    // the productivity estimate includes this run's machine time, so it moves from run to run; it is
    // held to the 60% target below instead of to a floor
    if (/productivity/i.test(label)) continue;
    let worse = false;
    if (b.den !== undefined && n.den !== undefined) worse = n.num / n.den < b.num / b.den - EPS;
    else if (b.pct !== undefined && n.pct !== undefined) worse = n.pct < b.pct - 0.05;
    if (worse) (acceptLower ? lowered : problems).push(`eval: "${label}" is ${n.result}, below the floor ${b.result}`);
  }
}

export function compareHoldout(now, base, acceptLower, sink = { problems, lowered }) {
  for (const [name, b] of Object.entries(base ?? {})) {
    const n = now[name];
    if (!n) {
      sink.problems.push(`holdout: no result for case "${name}"`);
      continue;
    }
    const out = acceptLower ? sink.lowered : sink.problems;
    if (n.correct / n.gold < b.correct / b.gold - EPS) out.push(`holdout ${name}: ${n.correct}/${n.gold} gold values correct, below the floor ${b.correct}/${b.gold}`);
    if (n.wrongReliable > b.wrongReliable) out.push(`holdout ${name}: ${n.wrongReliable} values wrong while presented as reliable (floor ${b.wrongReliable})`);
    // a right value flagged as implausible counts as correct and moves no other figure: this is the
    // only place a false alarm of a plausibility rule shows (none on the cases before the rules)
    if (n.flaggedRight === undefined) sink.problems.push(`holdout ${name}: the "Flagged by a plausibility rule" column is missing from the results`);
    else if (n.flaggedRight > (b.flaggedRight ?? 0)) out.push(`holdout ${name}: ${n.flaggedRight} right values flagged by a plausibility rule (floor ${b.flaggedRight ?? 0})`);
    if (b.sectionsPct !== undefined && (n.sectionsPct ?? 0) < b.sectionsPct - 0.05) out.push(`holdout ${name}: note sections populated ${n.sectionsPct}%, below the floor ${b.sectionsPct}%`);
    if (b.calcsComputed !== undefined && (n.calcsComputed ?? 0) < b.calcsComputed) out.push(`holdout ${name}: ${n.calcsComputed} calculations computed, below the floor ${b.calcsComputed}`);
    if (b.criticalMissing !== undefined && (n.criticalMissing ?? Infinity) > b.criticalMissing) out.push(`holdout ${name}: ${n.criticalMissing} critical fields missing (floor ${b.criticalMissing})`);
  }
}

function defaultCases() {
  const dir = path.join(ROOT, 'data', 'gold');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f !== 'tonbo.json' && fs.existsSync(path.join(ROOT, 'data', 'cases', f.replace(/\.json$/, '.case.json'))))
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
}

function main() {
  const base = fs.existsSync(BASELINE_FILE) ? JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')) : null;
  const casesArg = option('--cases');
  const cases = casesArg ? casesArg.split(',').map((s) => s.trim()).filter(Boolean) : base?.holdout?.cases ?? defaultCases();
  const acceptLower = option('--accept-lower');
  if (flag('--accept-lower') && !acceptLower) {
    console.error('--accept-lower needs a reason in quotes');
    process.exit(2);
  }

  say(`Accuracy gate in ${ROOT}`);
  npm('npm run typecheck', ['run', 'typecheck']);
  if (!flag('--quick')) npm('npm test', ['test']);
  const ev = npm('npm run eval (Tonbo, against the problem statement targets)', ['run', 'eval']);
  const evalNow = parseEval(ev.stdout);
  if (!Object.keys(evalNow).length) problems.push('eval: could not read the results table from its output');
  for (const [label, r] of Object.entries(evalNow)) {
    if (/not met/i.test(r.status)) problems.push(`eval: "${label}" is ${r.result}, target not met`);
    if (/note sections/i.test(label) && r.pct !== undefined && r.pct < 90) problems.push(`eval: note sections populated ${r.pct}% on Tonbo, below the 90% target`);
    if (/productivity/i.test(label) && r.pct !== undefined && r.pct < 60) problems.push(`eval: productivity ${r.pct}%, below the 60% target`);
  }

  let holdNow = {};
  if (cases.length) {
    const ho = npm(`npm run holdout (${cases.length} cases)`, ['run', 'holdout', '--', '--case', cases.join(',')]);
    holdNow = parseHoldout(ho.stdout);
  } else notes.push('holdout: no cases to score');

  if (base) {
    compareEval(evalNow, base.eval, !!acceptLower);
    compareHoldout(holdNow, base.holdout?.byCase, !!acceptLower);
  } else notes.push('No baseline yet: a passing run records one.');

  say('');
  say('Tonbo (eval):');
  for (const [label, r] of Object.entries(evalNow)) say(`  ${label}: ${r.result}${r.status ? ` [${r.status}]` : ''}`);
  if (Object.keys(holdNow).length) {
    say('Holdout (per case): correct/gold, wrong (reliable), sections populated, calculations computed, critical missing');
    let c = 0;
    let g = 0;
    let w = 0;
    for (const [name, r] of Object.entries(holdNow)) {
      c += r.correct;
      g += r.gold;
      w += r.wrongReliable;
      say(`  ${name}: ${r.correct}/${r.gold}, ${r.wrongReliable} wrong, ${r.sectionsPct ?? '?'}% sections, ${r.calcsComputed ?? '?'} calculations, ${r.criticalMissing ?? '?'} critical missing, flagged by a rule ${r.flaggedRight ?? '?'} right / ${r.flaggedWrong ?? '?'} wrong`);
    }
    say(`  all: ${c}/${g} (${g ? ((100 * c) / g).toFixed(1) : '0.0'}%), ${w} wrong while presented as reliable`);
  }
  for (const n of notes) say(`note: ${n}`);
  for (const l of lowered) say(`ACCEPTED LOWER (${acceptLower}): ${l}`);

  const passed = problems.length === 0;
  if (passed && (flag('--update-baseline') || !base)) {
    const next = {
      updatedAt: new Date().toISOString(),
      note: 'Floor for scripts/accuracy-gate.mjs. Raise it with --update-baseline; never lower it without a reason the user is told.',
      eval: evalNow,
      holdout: { cases: Object.keys(holdNow), byCase: holdNow },
      history: [
        ...(base?.history ?? []),
        { at: new Date().toISOString(), event: base ? 'raised' : 'recorded', ...(acceptLower ? { acceptedLower: acceptLower, items: lowered } : {}) },
      ],
    };
    fs.mkdirSync(path.dirname(BASELINE_FILE), { recursive: true });
    fs.writeFileSync(BASELINE_FILE, JSON.stringify(next, null, 2) + '\n');
    say(`Baseline ${base ? 'updated' : 'recorded'}: ${path.relative(ROOT, BASELINE_FILE)}`);
  }

  if (!passed) {
    say('');
    say('GATE FAILED:');
    for (const p of problems) say(`- ${p}`);
    process.exit(1);
  }
  say('');
  say('GATE PASSED');
}

// run as a script; the tests import the parsers alone
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
