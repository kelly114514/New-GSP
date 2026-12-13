/** 表达式、函数、导数和图片高度求值。 */
import * as G from '../geom';
import { derive, evalExpr, q, setRadianMode, type EvalEnv, type Expr, type Q } from '../expr';
import type { Pt } from '../geom';
import { imageHeightAt, type HeightMask } from '../image-height';
import { compileFuncValue } from '../iterfast';
import { byId, type Def, type Id, type Page } from '../model';
import { numericalSlope } from '../numerical';
import type { IterCache } from './context';
import { MISSING, qOf, qOfRaw, sh, toSys, UNDEF, type EvalCtx, type Get, type Results } from './values';

/** 页面上某个函数（含绘图函数）在 x 处的值（声音按钮等不经过求值缓存的用法）。 */
export function evalFunction(page: Page, results: Results, id: Id, x: number, angleUnit?: EvalCtx['angleUnit']): number | undefined {
  const old = setRadianMode(angleUnit === 'rad');
  try { return callFunc(id2 => results.get(id2) ?? UNDEF, page, id, q(x))?.v; } finally { setRadianMode(old); }
}

export function evaluateExpression(page: Page, results: Results, expr: Expr, angleUnit?: EvalCtx['angleUnit']): Q | undefined {
  const old = setRadianMode(angleUnit === 'rad');
  try { return evalCalculation(id => results.get(id) ?? MISSING, page, expr); } finally { setRadianMode(old); }
}

export function evalCalculation(get: Get, page: Page, expr: Expr, iterCache?: IterCache): Q | undefined {
  let cached = iterCache?.calculations.get(get);
  if (!cached || cached.page !== page) {
    cached = { page, env: { ...functionEnv(get, page), ref: id => qOfRaw(get, id) } };
    iterCache?.calculations.set(get, cached);
  }
  return evalExpr(expr, cached.env);
}

export const heightMasks = new WeakMap<Def, { png: string; mask: HeightMask | undefined }>();

/** 绘图函数在 x 处的值：笔迹折线在坐标系里与竖线 x 相交处 y 的平均；x 超出笔迹范围时无定义。 */
function picValue(get: Get, page: Page, d: Extract<Def, { k: 'picfunc' }>, x: number): Q | undefined {
  const sys = sh(get, d.sys), source = byId(page, d.stroke);
  if (sys?.k !== 'sys') return undefined;
  let paths: Pt[][];
  if (source?.def.k === 'stroke') paths = [source.def.pts];
  else {
    const shape = sh(get, d.stroke);
    if (shape?.k !== 'box' || !shape.image || !d.profile) return undefined;
    const [p, px, , py] = shape.image.corners;
    paths = d.profile.map(path => path.map(q => ({ x: p.x + q.x * (px.x - p.x) + q.y * (py.x - p.x), y: p.y + q.x * (px.y - p.y) + q.y * (py.y - p.y) })));
    const clips = shape.image.clips;
    if (clips) paths = paths.flatMap(path => { const pieces: Pt[][] = []; let part: Pt[] = []; for (const p of path) { if (clips.every(clip => G.inPolygon(p, clip))) part.push(p); else if (part.length) { pieces.push(part); part = []; } } if (part.length) pieces.push(part); return pieces; });
  }
  let sum = 0, n = 0;
  for (const path of paths) {
    const pts = path.map(p => toSys(sys, p)).filter((p): p is Pt => !!p);
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1];
      if (a.x === b.x || x < Math.min(a.x, b.x) || x > Math.max(a.x, b.x)) continue;
      sum += a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x); n++;
    }
  }
  return n ? q(sum / n) : undefined;
}

/** 用户函数的值。 */
const derivativeCache = new WeakMap<Def, { source: Expr; expr: Expr | undefined }>();
/** 来源关系优先于显示用缓存，编辑原函数后导函数与高阶导函数立即跟随。 */
export function functionExpression(page: Page, id: Id, visiting = new Set<Id>()): Expr | undefined {
  const f = byId(page, id);
  if (f?.def.k !== 'func' || visiting.has(id)) return undefined;
  if (f.def.derivativeOf === undefined) return f.def.expr;
  visiting.add(id);
  const source = functionExpression(page, f.def.derivativeOf, visiting);
  visiting.delete(id);
  if (!source) return undefined;
  const cached = derivativeCache.get(f.def);
  if (cached?.source === source) return cached.expr;
  const expr = derive(source, true); derivativeCache.set(f.def, { source, expr }); return expr;
}

/** 函数图像采样用的 x→y：能编译成闭包就编译（与 callFunc 逐位相同），否则逐个 x 走通用求值器。 */
export function functionValue(get: Get, page: Page, id: Id): (x: number) => number | undefined {
  const fast = compileFuncValue(page, id, rid => { const s = sh(get, rid); return s?.k === 'num' && s.q.u === 'none' ? s.q.v : undefined; });
  return fast ?? (x => callFunc(get, page, id, q(x))?.v);
}

export function callFunc(get: Get, page: Page, id: Id, arg: Q, stack = new Set<Id>()): Q | undefined {
  const f = byId(page, id);
  if (f?.def.k === 'picfunc') {
    if (!f.def.height) return picValue(get, page, f.def, arg.v);
    const result = sh(get, id);
    const value = result?.k === 'func' && result.heightPaths ? imageHeightAt(result.heightPaths, arg.v) : undefined;
    return value === undefined ? undefined : q(value);
  }
  if (!f || f.def.k !== 'func') return undefined;
  const expr = f.def.derivativeOf === undefined ? f.def.expr : functionExpression(page, id);
  if (!expr || stack.has(id)) return undefined;
  stack.add(id);
  try {
    const source = f.def.derivativeOf;
    if (source !== undefined && !callFunc(get, page, source, arg, stack)) return undefined;
    const env = functionEnv(get, page, arg, stack);
    if (source !== undefined) {
      const original = functionExpression(page, source);
      if (original && needsSmoothnessCheck(original) && numericalSlope(x => callFunc(get, page, source, q(x), stack)?.v, arg.v) === undefined) return undefined;
    }
    const value = evalExpr(expr, env);
    if (value && Number.isFinite(value.v)) return value;
    if (source === undefined) return undefined;
    const slope = numericalSlope(x => callFunc(get, page, source, q(x, arg.u), stack)?.v, arg.v);
    return slope === undefined ? undefined : q(slope);
  } finally { stack.delete(id); }
}

function needsSmoothnessCheck(e: Expr): boolean {
  switch (e.t) {
    case 'conditional': case 'choice': case 'call': case 'inverse': case 'slope': return true;
    case 'fn': return ['abs', 'sgn', 'trunc', 'round'].includes(e.name) || needsSmoothnessCheck(e.a);
    case 'neg': return needsSmoothnessCheck(e.a);
    case 'bin': return needsSmoothnessCheck(e.a) || needsSmoothnessCheck(e.b);
    default: return false;
  }
}

export function functionEnv(get: Get, page: Page, x?: Q, stack = new Set<Id>(), y?: Q): EvalEnv {
  return {
    ref: id => qOf(get, id), x, y,
    call: (id, arg) => callFunc(get, page, id, arg, stack),
    inverse: (id, arg, lo, hi) => {
      const f = (x: number) => callFunc(get, page, id, q(x), stack)?.v;
      const a = f(lo), b = f(hi), target = arg.v;
      if (a === undefined || b === undefined || a === b || target < Math.min(a, b) || target > Math.max(a, b)) return undefined;
      if (target === a) return q(lo);
      if (target === b) return q(hi);
      // 只在用户选中的单调分支上反解，并在返回前核对原函数残差。
      const increasing = b > a;
      for (let i = 0; i < 63 && hi - lo > 1e-12 * Math.max(1, Math.abs(lo), Math.abs(hi)); i++) {
        const mid = (lo + hi) / 2, y = f(mid);
        if (y === undefined) return undefined;
        if ((y < target) === increasing) lo = mid;
        else hi = mid;
      }
      const x = (lo + hi) / 2, value = f(x);
      return value !== undefined && Math.abs(value - target) <= 1e-8 * Math.max(1, Math.abs(target)) ? q(x) : undefined;
    },
    slope: (id, arg) => {
      const f = (x: number) => callFunc(get, page, id, q(x, arg.u), stack)?.v;
      if (f(arg.v) === undefined) return undefined;
      const source = functionExpression(page, id);
      const expr = source && derive(source, true);
      if (!expr || needsSmoothnessCheck(source)) {
        const v = numericalSlope(f, arg.v);
        return v === undefined ? undefined : q(v);
      }
      return evalExpr(expr, functionEnv(get, page, arg, stack));
    },
  };
}
