/** 函数图像和参数曲线的视域与采样。 */
import * as G from '../geom';
import { q } from '../expr';
import type { Pt, Straight } from '../geom';
import { byId, parentsOf, type Def, type FuncForm, type Id, type Page } from '../model';
import { domainBreaks } from '../numerical';
import { callFunc, functionEnv, functionExpression, functionValue } from './functions';
import { fromSys, OK, sh, toSys, UNDEF, type EvalCtx, type Get, type Result, type Shape } from './values';

function sampleFunction(f: (x: number) => number | undefined, x0: number, x1: number, n: number, toPt: (x: number, y: number) => Pt, clipY: [number, number], stride: number, breaks: number[] = [], ends?: { openLo?: true; openHi?: true }): Extract<Shape, { k: 'paths' }> {
  const paths: Pt[][] = [], parameters: number[][] = [];
  let cur: Pt[] = [], params: number[] = [];
  let last: number | undefined;
  const close = () => {
    if (cur.length > 1) { paths.push(cur); parameters.push(params); }
    cur = []; params = [];
  };
  const [y0, y1] = clipY;
  const span = Math.max(1e-9, y1 - y0);
  const samples: number[] = [...breaks];
  const cuts = new Set(breaks);
  for (let i = 0; i < n + stride; i += stride) samples.push(i >= n ? x1 : x0 + ((x1 - x0) * i) / n);
  let cut = 0;
  for (const x0 of new Set(samples.sort((a, b) => a - b))) {
    const delta = Math.min((x1 - samples[0]) * 1e-7, 1e-8 * Math.max(1, Math.abs(x0)));
    const x = x0 === samples[0] && ends?.openLo ? x0 + delta : x0 === x1 && ends?.openHi ? x0 - delta : x0;
    if (breaks[cut] === x0) { close(); last = undefined; cut++; }
    const y = x !== x0 || !cuts.has(x0) ? f(x) : undefined;
    const point = y !== undefined && Number.isFinite(y) ? toPt(x, y) : undefined;
    if (y === undefined || !point || !G.finite(point)) {
      close();
      last = undefined;
      continue;
    }
    // 渐近线附近相邻点异号且都远超出视图，或跳变特别大时断开。
    if (last !== undefined && ((Math.sign(y) !== Math.sign(last) && Math.min(Math.abs(y), Math.abs(last)) > span) || Math.abs(y - last) > Math.max(40 * span, 1e6))) {
      close();
    }
    last = y;
    cur.push(point); params.push(x);
  }
  close();
  return { k: 'paths', paths, parameters };
}
/** 以 a→b 为 0→1，求直线在矩形内的参数区间。 */
export function viewParamRange(s: Straight, v: NonNullable<EvalCtx['view']>, margin = 0.5): [number, number] | undefined {
  const mx = (v.x1 - v.x0) * margin, my = (v.y1 - v.y0) * margin, r = { x0: v.x0 - mx, y0: v.y0 - my, x1: v.x1 + mx, y1: v.y1 + my };
  const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
  let t0 = -Infinity, t1 = Infinity;
  for (const [p, q] of [[-dx, s.a.x - r.x0], [dx, r.x1 - s.a.x], [-dy, s.a.y - r.y0], [dy, r.y1 - s.a.y]] as const) {
    if (Math.abs(p) < 1e-12) { if (q < 0) return undefined; continue; }
    const t = q / p; if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
  }
  return Number.isFinite(t0) && Number.isFinite(t1) && t0 < t1 ? [t0, t1] : undefined;
}

export function dependsChain(page: Page, id: Id): Set<Id> {
  const out = new Set<Id>([id]);
  const map = new Map(page.objects.map(o => [o.id, o]));
  const walk = (x: Id) => { for (const p of parentsOf(map.get(x)?.def ?? { k: 'unknown', note: '' })) if (!out.has(p)) { out.add(p); walk(p); } };
  walk(id);
  return out;
}

function plotSysCorners(sys: Extract<Shape, { k: 'sys' }>, view = { x0: 0, y0: 0, x1: 1200, y1: 800 }): Pt[] {
  return [{ x: view.x0, y: view.y0 }, { x: view.x1, y: view.y0 }, { x: view.x0, y: view.y1 }, { x: view.x1, y: view.y1 }]
    .map(c => toSys(sys, c)).filter((p): p is Pt => !!p);
}

export function initialPlotDomain(sys: Shape | undefined, view: EvalCtx['view'], sideways: boolean) {
  if (sys?.k !== 'sys') return undefined;
  const axis = sideways ? 'y' : 'x';
  const values = plotSysCorners(sys, view).map(c => c[axis]);
  if (values.length) return { lo: Math.min(...values), hi: Math.max(...values) };
  return undefined;
}

export function functionPlotPoint(sys: Extract<Shape, { k: 'sys' }>, form: FuncForm | undefined, input: number, value: number): Pt {
  if (form === 'x=f(y)') return fromSys(sys, value, input);
  if (form === 'r=f(t)' || form === 't=f(r)') {
    const radius = form === 'r=f(t)' ? value : input, angle = (form === 'r=f(t)' ? input : value) * Math.PI / 180;
    return fromSys(sys, radius * Math.cos(angle), radius * Math.sin(angle));
  }
  return fromSys(sys, input, value);
}

export function evalPlot(d: Extract<Def, { k: 'plot' }>, get: Get, page: Page, ctx: EvalCtx): Result {
  const sysShape = sh(get, d.sys);
  if (sysShape?.k !== 'sys' || get(d.func).status !== 'ok') return UNDEF;
  const corners = plotSysCorners(sysShape, ctx.view);
  if (!corners.length) return UNDEF;
  const xs = corners.map(c => c.x), ys = corners.map(c => c.y);
  const fd = byId(page, d.func)?.def, form = fd?.k === 'func' ? fd.form : undefined;
  const value = functionValue(get, page, d.func);
  const intervals = Math.max(1, Math.min(0xfffffffe, Math.floor(d.samples) - 1));
  const maxEvaluations = 100_000;
  if (form === 'r=f(t)' || form === 't=f(r)') {
    // 极坐标：角度按度；r=f(θ) 扫一整圈，θ=f(r) 的 r 扫到视图最远的角
    const far = Math.max(...corners.map(c => Math.hypot(c.x, c.y)));
    const m = Math.min(intervals, maxEvaluations), paths: G.Pt[][] = []; let cur: G.Pt[] = [];
    for (let i = 0; i <= m; i++) {
      const u = form === 'r=f(t)' ? (i / m) * 360 : (i / m) * far, w = value(u);
      if (w === undefined) { if (cur.length > 1) paths.push(cur); cur = []; continue; }
      cur.push(functionPlotPoint(sysShape, form, u, w));
    }
    if (cur.length > 1) paths.push(cur);
    return OK({ k: 'paths', paths });
  }
  const sideways = form === 'x=f(y)', along = sideways ? ys : xs, across = sideways ? xs : ys;
  const visibleMin = Math.min(...along), visibleMax = Math.max(...along);
  const lo = d.lo ?? visibleMin, hi = d.hi ?? visibleMax;
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(intervals) || !(hi > lo)) return UNDEF;
  const toPoint = (u: number, v: number) => functionPlotPoint(sysShape, form, u, v);
  // 图像的样本也用于求交和构造附着点，固定定义域要保留窗口外的样本。
  const stride = Math.max(1, Math.ceil(intervals / maxEvaluations));
  const expression = functionExpression(page, d.func);
  const breaks = expression ? domainBreaks(expression, functionEnv(get, page), lo, hi, id => functionExpression(page, id)).filter(x => {
    const y = value(x), h = (hi - lo) * 1e-8;
    const left = value(x - h), right = value(x + h);
    return y === undefined || left !== undefined && right !== undefined && Math.abs(left - right) > 1e-5 * Math.max(1, Math.abs(y));
  }).filter(x => x > lo && x < hi) : [];
  const shape = sampleFunction(value, lo, hi, intervals, toPoint, [Math.min(...across), Math.max(...across)], stride, breaks, d);
  const openEnds = breaks.flatMap(x => {
    const h = Math.max(1, Math.abs(x)) * 1e-8;
    const a = value(x - h), b = value(x + h);
    return a !== undefined && b !== undefined && Math.abs(a - b) < Math.max(1, Math.abs(a), Math.abs(b)) * 1e-5
      ? [toPoint(x, (a + b) / 2)] : [];
  });
  for (const [enabled, x] of [[d.openLo, d.lo], [d.openHi, d.hi]] as const) {
    if (!enabled || x === undefined) continue;
    const y = value(x);
    if (y !== undefined) openEnds.push(toPoint(x, y));
  }
  if (openEnds.length) shape.openEnds = openEnds;
  if (d.endpointMark === 0) return OK(shape);
  const arrows: [Pt, Pt][] = [];
  const tangent = (hi - lo) / Math.max(intervals, 100);
  for (const [end, inner] of [[d.lo, lo + tangent], [d.hi, hi - tangent]] as const) {
    if (end === undefined || end === d.lo && d.openLo || end === d.hi && d.openHi || end < visibleMin || end > visibleMax) continue;
    const a = value(end), b = value(inner);
    if (a !== undefined && b !== undefined && Number.isFinite(a) && Number.isFinite(b)) arrows.push([toPoint(end, a), toPoint(inner, b)]);
  }
  return OK(arrows.length ? { ...shape, arrows } : shape);
}

export function evalPcurvePoint(d: Extract<Def, { k: 'pcurve' }>, get: Get, page: Page, u: number): Pt | undefined {
  const sys = sh(get, d.sys);
  if (sys?.k !== 'sys') return undefined;
  const t = d.lo + (d.hi - d.lo) * Math.min(1, Math.max(0, u));
  const a = callFunc(get, page, d.fx, q(t)), b = callFunc(get, page, d.fy, q(t));
  if (!a || !b || !Number.isFinite(a.v) || !Number.isFinite(b.v)) return undefined;
  if (!d.polar) return fromSys(sys, a.v, b.v);
  const ang = b.u === 'angle' ? b.v * Math.PI / 180 : b.v;
  return fromSys(sys, a.v * Math.cos(ang), a.v * Math.sin(ang));
}

export function evalPcurve(d: Extract<Def, { k: 'pcurve' }>, get: Get, page: Page): Result {
  const sys = sh(get, d.sys);
  if (sys?.k !== 'sys' || get(d.fx).status !== 'ok' || get(d.fy).status !== 'ok') return UNDEF;
  const n = Math.max(2, Math.min(5000, d.samples)), paths: Pt[][] = [], parameters: number[][] = [];
  let cur: Pt[] = [], params: number[] = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n, point = evalPcurvePoint(d, get, page, u);
    if (!point) {
      if (cur.length > 1) { paths.push(cur); parameters.push(params); }
      cur = []; params = []; continue;
    }
    cur.push(point); params.push(u);
  }
  if (cur.length > 1) { paths.push(cur); parameters.push(params); }
  return paths.length ? OK({ k: 'paths', paths, parameters }) : UNDEF;
}
