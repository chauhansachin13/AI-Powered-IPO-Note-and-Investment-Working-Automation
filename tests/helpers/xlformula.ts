// A small evaluator for the Excel formula subset the IPO Working uses (arithmetic, comparisons,
// &, POWER, INT, ABS, MAX, MIN, AVERAGE, IF, AND, OR, COUNTIF), so tests can recompute every
// live formula from the workbook itself and compare it with the engine.

import type ExcelJS from 'exceljs';

type V = number | string | boolean | null | V[];

const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

export class Evaluator {
  private memo = new Map<string, V>();
  constructor(private wb: ExcelJS.Workbook) {}

  cell(sheet: string, addr: string): V {
    const key = `${sheet}!${addr}`;
    if (this.memo.has(key)) return this.memo.get(key)!;
    const ws = this.wb.getWorksheet(sheet);
    if (!ws) throw new Error(`No sheet ${sheet}`);
    const c = ws.getCell(addr);
    const v: any = c.value;
    let out: V;
    if (v && typeof v === 'object' && 'formula' in v) out = this.evaluate(v.formula, sheet);
    else if (v instanceof Date) out = (v.getTime() - EXCEL_EPOCH) / 86400000;
    else if (v === undefined) out = null;
    else out = v as V;
    this.memo.set(key, out);
    return out;
  }

  evaluate(formula: string, sheet: string): V {
    const p = new Parser(formula, sheet, this);
    const v = p.expr();
    if (p.pos < p.src.length) throw new Error(`Unparsed: ${formula.slice(p.pos)}`);
    return v;
  }

  range(sheet: string, a: string, b: string): V[] {
    const [c1, r1] = split(a);
    const [c2, r2] = split(b);
    const out: V[] = [];
    for (let r = r1; r <= r2; r++) for (let c = col(c1); c <= col(c2); c++) out.push(this.cell(sheet, `${letters(c)}${r}`));
    return out;
  }
}

function split(a: string): [string, number] {
  const m = /^\$?([A-Z]+)\$?(\d+)$/.exec(a)!;
  return [m[1], +m[2]];
}
const col = (s: string) => s.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const letters = (n: number): string => (n <= 0 ? '' : letters(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)));
const num = (v: V): number => (typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : v === null ? 0 : Number.isFinite(Number(v)) ? Number(v) : NaN);

class Parser {
  pos = 0;
  constructor(public src: string, private sheet: string, private ev: Evaluator) {}
  private ws() {
    while (this.src[this.pos] === ' ') this.pos++;
  }
  private peek(s: string) {
    this.ws();
    return this.src.startsWith(s, this.pos);
  }
  private eat(s: string) {
    if (!this.peek(s)) throw new Error(`Expected ${s} at ${this.pos} in ${this.src}`);
    this.pos += s.length;
  }
  expr(): V {
    const a = this.concat();
    for (const op of ['<=', '>=', '<>', '<', '>', '=']) {
      if (this.peek(op)) {
        this.pos += op.length;
        const b = this.concat();
        const [x, y] = typeof a === 'string' || typeof b === 'string' ? [String(a), String(b)] : [num(a), num(b)];
        switch (op) {
          case '<=': return x <= y;
          case '>=': return x >= y;
          case '<>': return x !== y;
          case '<': return x < y;
          case '>': return x > y;
          default: return x === y;
        }
      }
    }
    return a;
  }
  private concat(): V {
    let a = this.additive();
    while (this.peek('&')) {
      this.pos++;
      a = `${a ?? ''}${this.additive() ?? ''}`;
    }
    return a;
  }
  private additive(): V {
    let a = this.term();
    for (;;) {
      if (this.peek('+')) { this.pos++; a = num(a) + num(this.term()); }
      else if (this.peek('-')) { this.pos++; a = num(a) - num(this.term()); }
      else return a;
    }
  }
  private term(): V {
    let a = this.power();
    for (;;) {
      if (this.peek('*')) { this.pos++; a = num(a) * num(this.power()); }
      else if (this.peek('/')) { this.pos++; a = num(a) / num(this.power()); }
      else return a;
    }
  }
  private power(): V {
    let a = this.unary();
    while (this.peek('^')) {
      this.pos++;
      a = Math.pow(num(a), num(this.unary()));
    }
    return a;
  }
  private unary(): V {
    if (this.peek('-')) {
      this.pos++;
      return -num(this.unary());
    }
    return this.primary();
  }
  private args(): V[] {
    this.eat('(');
    const out: V[] = [];
    if (this.peek(')')) { this.pos++; return out; }
    for (;;) {
      out.push(this.arg());
      if (this.peek(',')) { this.pos++; continue; }
      this.eat(')');
      return out;
    }
  }
  private arg(): V {
    // a range argument (A1:B9 or Sheet!A1:B9) is passed as an array
    this.ws();
    const m = /^(?:([A-Za-z_][A-Za-z0-9_]*)!)?(\$?[A-Z]+\$?\d+):(\$?[A-Z]+\$?\d+)/.exec(this.src.slice(this.pos));
    if (m) {
      this.pos += m[0].length;
      return this.ev.range(m[1] ?? this.sheet, m[2].replace(/\$/g, ''), m[3].replace(/\$/g, ''));
    }
    return this.expr();
  }
  private primary(): V {
    this.ws();
    const rest = this.src.slice(this.pos);
    let m = /^\d+(\.\d+)?(E[-+]?\d+)?/i.exec(rest);
    if (m) { this.pos += m[0].length; return parseFloat(m[0]); }
    if (rest[0] === '"') {
      const end = this.src.indexOf('"', this.pos + 1);
      const s = this.src.slice(this.pos + 1, end);
      this.pos = end + 1;
      return s;
    }
    if (rest[0] === '(') { this.pos++; const v = this.expr(); this.eat(')'); return v; }
    m = /^([A-Za-z_][A-Za-z0-9_]*)!(\$?[A-Z]+\$?\d+)/.exec(rest);
    if (m) { this.pos += m[0].length; return this.ev.cell(m[1], m[2].replace(/\$/g, '')); }
    m = /^([A-Z]+)\(/.exec(rest);
    if (m) {
      this.pos += m[1].length;
      const a = this.args();
      const flat = (xs: V[]): V[] => xs.flatMap((x) => (Array.isArray(x) ? flat(x) : [x]));
      switch (m[1]) {
        case 'POWER': return Math.pow(num(a[0]), num(a[1]));
        case 'INT': return Math.floor(num(a[0]));
        case 'ABS': return Math.abs(num(a[0]));
        case 'MAX': return Math.max(...flat(a).map(num));
        case 'MIN': return Math.min(...flat(a).map(num));
        case 'AVERAGE': { const xs = flat(a).filter((x) => typeof x === 'number') as number[]; return xs.reduce((s, x) => s + x, 0) / xs.length; }
        case 'IF': return a[0] ? a[1] : (a[2] ?? false);
        case 'AND': return a.every(Boolean);
        case 'OR': return a.some(Boolean);
        case 'COUNTIF': {
          const xs = flat([a[0]]);
          const crit = String(a[1]);
          if (crit === '<>') return xs.filter((x) => x !== null && x !== '').length;
          return xs.filter((x) => String(x) === crit).length;
        }
        default: throw new Error(`Function ${m[1]} not supported`);
      }
    }
    m = /^(\$?[A-Z]+\$?\d+)/.exec(rest);
    if (m) { this.pos += m[0].length; return this.ev.cell(this.sheet, m[1].replace(/\$/g, '')); }
    throw new Error(`Cannot parse at ${this.pos}: ${rest.slice(0, 20)}`);
  }
}
