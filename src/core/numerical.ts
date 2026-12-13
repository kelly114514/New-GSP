import type { Expr, EvalEnv } from './expr';
import { evalExpr, isRadianMode } from './expr';

export type Scalar = (x: number) => number | undefined;
export type Polynomial = number[];

function trim(p: Polynomial): Polynomial {
  while (p.length > 1 && p.at(-1) === 0) p.pop();
  return p;
}

export function polynomial(e: Expr, env: EvalEnv): Polynomial | undefined {
  if (e.t === 'x') return [0, 1];
  if (e.t === 'num' || e.t === 'ref') {
    const v = evalExpr(e, env)?.v;
    return v !== undefined && Number.isFinite(v) ? [v] : undefined;
  }
  if (e.t === 'neg') return polynomial(e.a, env)?.map(x => -x);
  if (e.t !== 'bin') return undefined;
  const a = polynomial(e.a, env), b = polynomial(e.b, env);
  if (!a || !b) return undefined;
  let p: Polynomial;
  if (e.op === '+' || e.op === '-') {
    p = Array.from({ length: Math.max(a.length, b.length) }, (_, i) => (a[i] ?? 0) + (e.op === '+' ? 1 : -1) * (b[i] ?? 0));
  } else if (e.op === '*') {
    if (a.length + b.length > 26) return undefined;
    p = multiply(a, b);
  } else if (e.op === '/') {
    if (b.length !== 1 || b[0] === 0) return undefined;
    p = a.map(x => x / b[0]);
  } else {
    if (b.length !== 1 || !Number.isInteger(b[0]) || b[0] < 0 || b[0] > 24 || (a.length - 1) * b[0] > 24) return undefined;
    p = [1];
    for (let i = 0; i < b[0]; i++) p = multiply(p, a);
  }
  return p.every(Number.isFinite) ? trim(p) : undefined;
}

function multiply(a: Polynomial, b: Polynomial): Polynomial {
  const p = Array<number>(a.length + b.length - 1).fill(0);
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) p[i + j] += a[i] * b[j];
  return p;
}

const horner = (p: Polynomial, x: number) => p.reduceRight((sum, c) => sum * x + c, 0);
const signsDiffer = (a: number, b: number) => a < 0 && b > 0 || a > 0 && b < 0;

function bisect(f: Scalar, lo: number, hi: number, y0: number, tolerance: number): number | undefined {
  for (let i = 0; i < 72 && hi - lo > tolerance; i++) {
    const mid = lo + (hi - lo) / 2, value = f(mid);
    if (value === undefined || !Number.isFinite(value)) return undefined;
    if (value === 0) return mid;
    if (signsDiffer(y0, value)) hi = mid;
    else { lo = mid; y0 = value; }
  }
  return lo + (hi - lo) / 2;
}

function unique(values: number[], tolerance: number): number[] {
  const sorted = values.sort((a, b) => a - b);
  return sorted.filter((x, i) => i === 0 || x - sorted[i - 1] > 4 * tolerance);
}

/** 用导数的零点划分单调区间，包含偶重根。 */
export function polynomialRoots(p: Polynomial, lo: number, hi: number, tolerance = 1e-12): number[] {
  p = trim([...p]);
  if (p.length < 2) return [];
  if (p.length === 2) {
    const x = -p[0] / p[1];
    return x >= lo && x <= hi ? [x] : [];
  }
  const f = (x: number) => horner(p, x);
  const extrema = polynomialRoots(p.slice(1).map((c, i) => c * (i + 1)), lo, hi, tolerance);
  const ends = unique([lo, ...extrema, hi], tolerance);
  const y = ends.map(f);
  const zero = y.map((v, i) => Math.abs(v) <= 16 * Number.EPSILON * Math.max(Number.MIN_VALUE, horner(p.map(Math.abs), Math.abs(ends[i]))));
  const roots = ends.filter((_, i) => zero[i]);
  for (let i = 1; i < ends.length; i++) {
    if (zero[i - 1] || zero[i] || !signsDiffer(y[i - 1], y[i])) continue;
    const x = bisect(f, ends[i - 1], ends[i], y[i - 1], tolerance);
    if (x !== undefined) roots.push(x);
  }
  return unique(roots, tolerance);
}

/** 对一般表达式查找变号区间和残差极小值。有限采样无法保证覆盖所有根。 */
export function approximateRoots(f: Scalar, lo: number, hi: number, samples = 750, tolerance = 1e-9): number[] {
  if (!(hi > lo)) return [];
  const n = Math.max(32, Math.min(4096, Math.ceil(samples)));
  const xs = Array.from({ length: n + 1 }, (_, i) => lo + (hi - lo) * i / n);
  const ys = xs.map(x => { const y = f(x); return y !== undefined && Number.isFinite(y) ? y : NaN; });
  if (ys.every(y => y === 0)) return [];
  const roots: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    if (ys[i] === 0 && (ys[i - 1] !== 0 || ys[i + 1] !== 0)) roots.push(xs[i]);
    if (i > 0 && signsDiffer(ys[i - 1], ys[i])) {
      const x = bisect(f, xs[i - 1], xs[i], ys[i - 1], tolerance / 1024);
      const y = x === undefined ? undefined : f(x);
      const localScale = Math.abs(ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1]);
      const scale = Number.isFinite(localScale) ? Math.max(1, localScale) : 1;
      if (x !== undefined && y !== undefined && Math.abs(y) <= tolerance * scale) roots.push(x);
    }
    if (i < 1 || i >= n || !Number.isFinite(ys[i]) || !(Math.abs(ys[i]) < Math.abs(ys[i - 1]) && Math.abs(ys[i]) < Math.abs(ys[i + 1]))) continue;
    let a = xs[i - 1], b = xs[i + 1];
    for (let step = 0; step < 56 && b - a > tolerance; step++) {
      const l = a + (b - a) / 3, r = b - (b - a) / 3;
      if (Math.abs(f(l) ?? Infinity) <= Math.abs(f(r) ?? Infinity)) b = r;
      else a = l;
    }
    const mid = (a + b) / 2, value = Math.abs(f(mid) ?? Infinity);
    const edge = Math.min(Math.abs(ys[i - 1]), Math.abs(ys[i + 1]));
    if (value <= Math.min(tolerance, edge * 1e-6)) roots.push(mid);
  }
  return unique(roots, tolerance * 8);
}

/** 找出解析式中可定位的定义域边界，供绘图分段。 */
export function domainBreaks(e: Expr, env: EvalEnv, lo: number, hi: number, resolve: (id: number) => Expr | undefined): number[] {
  const values: number[] = [], stack = new Set<number>();
  let budget = 2_000;
  const add = (e: Expr) => {
    const p = polynomial(e, env);
    if (p) values.push(...polynomialRoots(p, lo, hi));
  };
  const visit = (e: Expr, arg?: Expr) => {
    if (--budget < 0) return;
    const substituteArg = (x: Expr) => arg ? substitute(x, arg) : x;
    const roots = (x: Expr) => add(substituteArg(x));
    switch (e.t) {
      case 'bin':
        if (e.op === '/') roots(e.b);
        visit(e.a, arg); visit(e.b, arg); break;
      case 'relation':
        if (e.op !== '&&' && e.op !== '||') roots({ t: 'bin', op: '-', a: e.a, b: e.b });
        visit(e.a, arg); visit(e.b, arg); break;
      case 'conditional': visit(e.test, arg); visit(e.yes, arg); visit(e.no, arg); break;
      case 'choice': visit(e.a, arg); visit(e.b, arg); break;
      case 'fn':
        if (['sqrt', 'ln', 'log', 'abs'].includes(e.name)) roots(e.a);
        if (['tan', 'sec', 'csc', 'cot'].includes(e.name)) {
          const p = polynomial(substituteArg(e.a), env);
          if (p?.length === 2) {
            const period = isRadianMode() ? Math.PI : 180;
            const shift = e.name === 'tan' || e.name === 'sec' ? period / 2 : 0;
            const a = p[0] + p[1] * lo, b = p[0] + p[1] * hi;
            const start = Math.ceil((Math.min(a, b) - shift) / period);
            const end = Math.floor((Math.max(a, b) - shift) / period);
            if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && end - start < 10000) {
              for (let k = start; k <= end; k++) values.push((shift + k * period - p[0]) / p[1]);
            }
          }
        }
        visit(e.a, arg); break;
      case 'neg': visit(e.a, arg); break;
      case 'slope': case 'call': {
        visit(e.a, arg);
        const source = resolve(e.func);
        if (!source || stack.has(e.func)) break;
        stack.add(e.func);
        visit(source, arg ? substitute(e.a, arg) : e.a);
        stack.delete(e.func);
      }
    }
  };
  visit(e);
  return unique(values, 1e-11);
}

function substitute(e: Expr, x: Expr): Expr {
  switch (e.t) {
    case 'x': return x;
    case 'bin': case 'choice': case 'relation': return { ...e, a: substitute(e.a, x), b: substitute(e.b, x) };
    case 'conditional': return { ...e, test: substitute(e.test, x), yes: substitute(e.yes, x), no: substitute(e.no, x) };
    case 'fn': case 'neg': case 'call': case 'inverse': case 'slope': return { ...e, a: substitute(e.a, x) };
    default: return e;
  }
}

export function numericalSlope(f: Scalar, x: number): number | undefined {
  const y = f(x);
  if (y === undefined || !Number.isFinite(y)) return undefined;
  const h = Math.max(1, Math.abs(x)) * 1e-5;
  const ends = [f(x - h), f(x - h / 2), f(x + h / 2), f(x + h)];
  if (ends.some(v => v === undefined || !Number.isFinite(v))) return undefined;
  const [a, b, c, d] = ends as number[];
  const left = (3 * y - 4 * b + a) / h, right = (-3 * y + 4 * c - d) / h;
  const near = (c - b) / h, wide = (d - a) / (2 * h);
  const tolerance = 2e-5 * Math.max(1, Math.abs(left), Math.abs(right));
  return Math.abs(left - right) <= tolerance && Math.abs(near - wide) <= tolerance ? (left + right) / 2 : undefined;
}
