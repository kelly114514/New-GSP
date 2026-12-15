/** 解析求交、曲线交点排序和按取值上下文缓存。 */
import * as G from '../geom';
import { setRadianMode, type Expr } from '../expr';
import type { Circ, Pt, Straight } from '../geom';
import { byId, type Def, type Id, type Page } from '../model';
import { approximateRoots, polynomial, polynomialRoots } from '../numerical';
import type { Evaluation } from './context';
import { functionEnv, functionExpression, functionValue } from './functions';
import {
  fromSys,
  isCirc,
  isLine,
  MISSING,
  OK,
  sh,
  toSys,
  UNDEF,
  type EvalCtx,
  type Get,
  type Result,
  type Results,
  type Shape,
} from './values';

const intersectionStraight = (s?: Shape): Straight | undefined => isLine(s) ? s.s : undefined;
const intersectionCircle = (s?: Shape): Circ | undefined => (isCirc(s) ? s.c : s?.k === 'arc' ? { c: s.c, r: s.r } : undefined);
const intersectionOnArc = (s: Shape | undefined, p: Pt) => s?.k !== 'arc' || G.arcIncludesDirection(s, p);
function validIntersection(p: Pt | undefined, a: Shape | undefined, b: Shape | undefined, points: Pt[],
  straight: Straight | undefined, raw: ReturnType<typeof G.intersectLineCircleRaw> | undefined): p is Pt {
  return !!p && (!raw || !!straight && G.paramOk(straight.ext, raw[points.indexOf(p)].t)) &&
    intersectionOnArc(a, p) && intersectionOnArc(b, p);
}

function* plotSegments(shape: Extract<Shape, { k: 'paths' }>) {
  for (const [part, path] of shape.paths.entries()) {
    const values = shape.parameters?.[part];
    if (!values) continue;
    for (let i = 0; i + 1 < path.length; i++) {
      const margin = G.EPS * Math.max(1, values[i + 1] - values[i]);
      yield { segment: { a: path[i], b: path[i + 1], ext: 'segment' as const }, lo: values[i] - margin, hi: values[i + 1] + margin };
    }
  }
}

/** 新建曲线交点按所选第一条曲线的方向编号。旧课件中的交点继续使用其原有定义。 */
const curveHitCache = new WeakMap<Get, Map<string, Pt[]>>();

export function findCurveIntersections(page: Page, results: Results, a: Id, b: Id, angleUnit?: EvalCtx['angleUnit']): Pt[] {
  const previous = setRadianMode(angleUnit === 'rad');
  try { return curveHits(a, b, id => results.get(id) ?? MISSING, page); }
  finally { setRadianMode(previous); }
}

function curveHits(a: Id, b: Id, get: Get, page: Page, topGet?: Get): Pt[] {
  if (get !== topGet) return findCurveHits(a, b, get, page);
  let cache = curveHitCache.get(get);
  if (!cache) { cache = new Map(); curveHitCache.set(get, cache); }
  const key = a + ':' + b, saved = cache.get(key);
  if (saved) return saved;
  const points = findCurveHits(a, b, get, page);
  cache.set(key, points);
  return points;
}

function findCurveHits(a: Id, b: Id, get: Get, page: Page): Pt[] {
  const graph = (id: Id) => {
    const d = byId(page, id)?.def;
    if (d?.k !== 'plot') return undefined;
    const f = byId(page, d.func)?.def, sys = sh(get, d.sys), shape = sh(get, id);
    if (f?.k !== 'func' || f.form && f.form !== 'y=f(x)' || sys?.k !== 'sys' || shape?.k !== 'paths') return undefined;
    const lo = d.lo ?? shape.parameters?.[0]?.[0], hi = d.hi ?? shape.parameters?.at(-1)?.at(-1);
    if (lo === undefined || hi === undefined || !(hi > lo)) return undefined;
    return { d, sys, lo, hi, expr: functionExpression(page, d.func), f: functionValue(get, page, d.func) };
  };
  const ga = graph(a), gb = graph(b), g = ga ?? gb, other = ga ? sh(get, b) : sh(get, a);
  const h = ga && gb && ga.d.sys === gb.d.sys ? gb : undefined;
  const line = intersectionStraight(other), circle = intersectionCircle(other);
  if (g && (h || line || circle)) {
    const xy = line && [toSys(g.sys, line.a), toSys(g.sys, line.b)];
    const lo = Math.max(g.lo, h?.lo ?? g.lo), hi = Math.min(g.hi, h?.hi ?? g.hi);
    const endpointAllowed = (x: number) => [g, h].every(p => !p || !(p.d.openLo && x <= p.lo || p.d.openHi && x >= p.hi));
    const map = (x: number) => {
      const y = g.f(x);
      return y !== undefined && endpointAllowed(x) ? fromSys(g.sys, x, y) : undefined;
    };
    if (hi < lo) return [];
    if (line && xy?.[0] && xy[1] && Math.abs(xy[0].x - xy[1].x) < 1e-12) {
      const x = xy[0].x, p = x >= lo && x <= hi ? map(x) : undefined;
      return p && G.paramOk(line.ext, G.projectParam(line, p) ?? Infinity) ? [p] : [];
    }
    const expr: Expr | undefined = g.expr && h?.expr ? { t: 'bin', op: '-', a: g.expr, b: h.expr } : undefined;
    const env = functionEnv(get, page);
    let coefficients = expr && polynomial(expr, env);
    let lineM: number | undefined, lineB: number | undefined;
    if (xy?.[0] && xy[1]) {
      lineM = (xy[1].y - xy[0].y) / (xy[1].x - xy[0].x);
      lineB = xy[0].y - lineM * xy[0].x;
      coefficients = g.expr && polynomial({ t: 'bin', op: '-', a: g.expr, b: {
        t: 'bin', op: '+', a: { t: 'bin', op: '*', a: { t: 'num', v: lineM }, b: { t: 'x' } }, b: { t: 'num', v: lineB },
      } }, env);
    }
    const residual = (x: number) => {
      const y = g.f(x);
      if (y === undefined || !endpointAllowed(x)) return undefined;
      if (h) { const w = h.f(x); return w === undefined ? undefined : y - w; }
      if (lineM !== undefined && lineB !== undefined) return y - lineM * x - lineB;
      const p = fromSys(g.sys, x, y);
      return circle && (G.dist(p, circle.c) - circle.r);
    };
    const rs = coefficients ? polynomialRoots(coefficients, lo, hi) : approximateRoots(residual, lo, hi, Math.max(g.d.samples, h?.d.samples ?? 0), 1e-10);
    const points = rs.flatMap(x => {
      const p = map(x);
      if (!p || h && h.f(x) === undefined || line && !G.paramOk(line.ext, G.projectParam(line, p) ?? Infinity) || !intersectionOnArc(other, p)) return [];
      return [p];
    });
    if (line && !ga) points.sort((p, q) => (G.projectParam(line, p) ?? 0) - (G.projectParam(line, q) ?? 0));
    return points;
  }
  const sa = sh(get, a), sb = sh(get, b);
  const segments = (s?: Shape): Straight[] => {
    if (s?.k === 'line') return [s.s];
    const paths = s?.k === 'paths' ? s.paths : s?.k === 'poly' && s.pts.length ? [[...s.pts, s.pts[0]]] : [];
    return paths.flatMap(p => p.slice(1).map((b, i) => ({ a: p[i], b, ext: 'segment' })));
  };
  const s = segments(sa), t = segments(sb), ca = intersectionCircle(sa), cb = intersectionCircle(sb), points: Pt[] = [];
  const add = (p: Pt) => {
    if (intersectionOnArc(sa, p) && intersectionOnArc(sb, p) && !points.some(q => G.dist(p, q) <= 1e-7)) points.push(p);
  };
  if (ca) for (const line of t) G.intersectStraightCircle(line, ca).forEach(add);
  else if (cb) for (const line of s) G.intersectStraightCircle(line, cb).forEach(add);
  else {
    const tagged = t.map(line => ({ line, min: Math.min(line.a.x, line.b.x), max: Math.max(line.a.x, line.b.x) })).sort((x, y) => x.min - y.min);
    for (const line of s) {
      const min = Math.min(line.a.x, line.b.x), max = Math.max(line.a.x, line.b.x);
      for (const next of tagged) {
        if (line.ext === 'segment' && next.min > max + G.EPS) break;
        if (line.ext === 'segment' && next.max < min - G.EPS && next.line.ext === 'segment') continue;
        const p = G.intersectStraights(line, next.line);
        if (p) add(p);
      }
    }
  }
  return points;
}

export function axisDirections(page: Page) {
  const reversedAxisPaths = new Set<Id>();
  const derivedLines = new Map<Id, Id[]>();
  for (const { id, def } of page.objects) {
    if (def.k === 'sys') reversedAxisPaths.add(def.axisY);
    else if (def.k === 'axis-line' && def.axis === 'y') reversedAxisPaths.add(id);
    else if (def.k === 'parallel' || def.k === 'perp') {
      const children = derivedLines.get(def.line);
      if (children) children.push(id);
      else derivedLines.set(def.line, [id]);
    }
  }
  // Set 会遍历新加入的派生线。撤消重排后，仍按依赖传递参照线的路径方向。
  for (const parent of reversedAxisPaths) for (const child of derivedLines.get(parent) ?? []) reversedAxisPaths.add(child);
  return reversedAxisPaths;
}

/** 一次点击共用同一份轴方向表。复用正式求交的分支、相切和弧范围规则。 */
export function intersectionProbe(page: Page, results: Results) {
  const ctx = { reversedAxisPaths: axisDirections(page) };
  const get: Get = id => results.get(id) ?? MISSING;
  return (d: Extract<Def, { k: 'inter' }>) => evalIntersection(d, get, page, ctx).shape;
}

export function evalIntersection(d: Extract<Def, { k: 'inter' }>, get: Get, page: Page, ctx: Pick<Evaluation, 'topGet' | 'reversedAxisPaths'>): Result {
  if (d.curve) {
    const p = curveHits(d.a, d.b, get, page, ctx.topGet)[d.branch];
    return p ? OK({ k: 'pt', p }) : UNDEF;
  }
  const a = sh(get, d.a), b = sh(get, d.b), onArc = intersectionOnArc;
  const sa = intersectionStraight(a), sb = intersectionStraight(b), ca = intersectionCircle(a), cb = intersectionCircle(b);
  let pts: Pt[] = [];
  // 两条普通 y=f(x) 曲线的交点按第一条曲线的采样顺序编号；其余组合暂不推断原版的分支顺序。
  if (a?.k === 'paths' && b?.k === 'paths') {
    const da = byId(page, d.a)?.def, db = byId(page, d.b)?.def;
    const fa = da?.k === 'plot' ? byId(page, da.func)?.def : undefined;
    const fb = db?.k === 'plot' ? byId(page, db.func)?.def : undefined;
    if (da?.k !== 'plot' || db?.k !== 'plot' || da.sys !== db.sys ||
      fa?.k !== 'func' || fb?.k !== 'func' || (fa.form ?? 'y=f(x)') !== 'y=f(x)' || (fb.form ?? 'y=f(x)') !== 'y=f(x)') return UNDEF;
    // 同坐标系中的函数图像沿自变量递增，只比较自变量区间重合的线段。
    const second = [...plotSegments(b)];
    let start = 0;
    for (const { segment, lo, hi } of plotSegments(a)) {
      const candidates: { p: Pt; t: number }[] = [];
      while (start < second.length && second[start].hi < lo) start++;
      for (let j = start; j < second.length && second[j].lo <= hi; j++) {
        const { a: p, b: q } = second[j].segment;
        const pad = G.EPS * Math.max(1, Math.abs(segment.b.x - segment.a.x), Math.abs(segment.b.y - segment.a.y), Math.abs(q.x - p.x), Math.abs(q.y - p.y));
        if (Math.max(segment.a.x, segment.b.x) + pad < Math.min(p.x, q.x) || Math.max(p.x, q.x) + pad < Math.min(segment.a.x, segment.b.x) ||
          Math.max(segment.a.y, segment.b.y) + pad < Math.min(p.y, q.y) || Math.max(p.y, q.y) + pad < Math.min(segment.a.y, segment.b.y)) continue;
        const hit = G.intersectStraights(segment, second[j].segment);
        if (hit) candidates.push({ p: hit, t: G.projectParam(segment, hit) ?? 0 });
      }
      candidates.sort((x, y) => x.t - y.t);
      for (const { p } of candidates) {
        if (pts.some(x => G.dist(x, p) < G.EPS)) continue;
        if (pts.length === d.branch) return OK({ k: 'pt', p });
        pts.push(p);
      }
    }
    const alternate = d.alternate ? pts[1 - d.branch] : undefined;
    return alternate ? OK({ k: 'pt', p: alternate }) : UNDEF;
  }
  const polygon = a?.k === 'poly' ? a : b?.k === 'poly' ? b : undefined, boundaryLine = a?.k === 'poly' ? sb : sa;
  if (polygon && boundaryLine) {
    for (let i = 0; i < polygon.pts.length; i++) {
      const p = G.intersectStraights(boundaryLine, { a: polygon.pts[i], b: polygon.pts[(i + 1) % polygon.pts.length], ext: 'segment' });
      if (p && (G.projectParam(boundaryLine, p) ?? -1) > 1e-14 && !pts.some(q => G.dist(q, p) < G.EPS)) pts.push(p);
    }
    pts.sort((p, q) => (G.projectParam(boundaryLine, p) ?? 0) - (G.projectParam(boundaryLine, q) ?? 0));
    return pts[d.branch] ? OK({ k: 'pt', p: pts[d.branch] }) : UNDEF;
  }
  // 方法 98 也出现在圆与轨迹的交点中，例如从圆锥曲线上截取两点。
  const pl = a?.k === 'paths' ? a : b?.k === 'paths' ? b : undefined;
  const st = pl === a ? sb : sa, circle = pl === a ? cb : ca, other = pl === a ? b : a;
  if (pl && (st || circle)) {
    for (const path of pl.paths) for (let i = 0; i + 1 < path.length; i++) {
      const segment: Straight = { a: path[i], b: path[i + 1], ext: 'segment' };
      const q = st && G.intersectStraights(segment, st);
      const hits = circle ? G.intersectStraightCircle(segment, circle) : q ? [q] : [];
      for (const hit of hits) {
        if (!onArc(other, hit) || pts.some(p => G.dist(p, hit) < G.EPS)) continue;
        if (!st && pts.length === d.branch) return OK({ k: 'pt', p: hit });
        pts.push(hit);
      }
    }
    if (st) {
      // 方法 98 的直线与曲线交点沿直线编号。纵轴在原版从上往下编号。
      const direction = G.sub(st.b, st.a);
      const sign = ctx.reversedAxisPaths.has(pl === a ? d.b : d.a) ? -1 : 1;
      pts.sort((p, q) => sign * G.dot(G.sub(p, q), direction));
      const hit = pts[Math.min(d.branch, pts.length - 1)];
      return hit ? OK({ k: 'pt', p: hit }) : UNDEF;
    }
    return UNDEF;
  }
  // 分支号指的是整条直线/整个圆的第几个交点（射线、线段、弧的范围放在选定之后再检查），
  // 所以射线从圆心出发时，朝前的那个交点是 1 号而不是 0 号。
  let raw: ReturnType<typeof G.intersectLineCircleRaw> | undefined;
  let branch = d.branch;
  const straight = sa ?? sb, round = ca ?? cb;
  if (sa && sb) { const p = G.intersectStraights(sa, sb); pts = p ? [p] : []; }
  else if (straight && round) {
    raw = G.intersectLineCircleRaw(straight, round);
    // 直线与弧求交时，原版的分支号按直线方向从远端数起（与圆相反；原版夹具 ia1/ia2：直线 D→E 时分支 0 在右端，反向后在左端；圆的夹具 io/ip 与新版一致）
    const arc = a?.k === 'arc' || b?.k === 'arc';
    const reversed = ctx.reversedAxisPaths.has(sa ? d.a : d.b);
    if (raw.length === 2 && arc !== reversed) raw.reverse();
    pts = raw.map(x => x.p);
    // 已有的两条分支在相切时汇合，射线、线段及弧的范围照常检查。
    if (raw.length === 1 && branch === 1) branch = 0;
  }
  else if (ca && cb) pts = G.intersectCircles(ca, cb);
  const preferred = pts[branch];
  if (validIntersection(preferred, a, b, pts, straight, raw)) return OK({ k: 'pt', p: preferred });
  const alternate = d.alternate ? pts[1 - d.branch] : undefined;
  return validIntersection(alternate, a, b, pts, straight, raw) ? OK({ k: 'pt', p: alternate }) : UNDEF;
}
