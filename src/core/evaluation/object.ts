/** 按对象定义分派求值，复用页面或子状态提供的取值函数。 */
import * as G from '../geom';
import { parameterColor } from '../color';
import { CM, evalExpr, q } from '../expr';
import type { Pt } from '../geom';
import { imageBox, imageCorners } from '../image';
import { imageHeightPaths, readHeightMask } from '../image-height';
import { evaluateMath } from '../math';
import { byId, type Obj, type Page } from '../model';
import { domainBreaks, polynomial } from '../numerical';
import type { Evaluation } from './context';
import { evalCustomImage } from './custom-image';
import { callFunc, evalCalculation, functionEnv, functionExpression, heightMasks } from './functions';
import { evalIntersection } from './intersection';
import { evalIterate, evalIterImage, evalIterTable, underState } from './iteration';
import { evalLocus } from './locus';
import { evalMeasure } from './measure';
import { BISECTOR_PARAMETER_SCALE, pathPointAt, polygonEdgePoint, projectToPath } from './path';
import { evalPcurve, evalPcurvePoint, evalPlot, functionPlotPoint } from './plot';
import { mapShape, transformOf } from './transform';
import {
  arcShape,
  circleOf,
  fromSys,
  markedSweep,
  MISSING,
  OK,
  parentsMemo,
  plainOf,
  pointOf,
  qOf,
  sh,
  straightOf,
  toSys,
  UNDEF,
  type Get,
  type Result,
  type Results,
  type Shape,
} from './values';

export function evalObject(o: Obj, get: Get, page: Page, ctx: Evaluation, results: Results): Result {
  const d = o.def;
  const moving = ctx.posOverride?.get(o.id);
  if (moving) return OK({ k: 'pt', p: moving });
  // 按钮的动作目标可能暂时无定义。按钮的位置独立，点击时再处理各个目标。
  if (d.k === 'button') return OK({ k: 'box', at: d.at, w: d.w, h: d.h });
  // 迭代和迭代象不要求所有父对象当前都有定义：前像换成别的值之后，某些对象才有定义
  if (d.k === 'iterate') return evalIterate(d, get, page, ctx, results);
  if (d.k === 'iterimg') return evalIterImage(d, get, page, ctx, results);
  if (d.k === 'itertable') return evalIterTable(d, get, page, ctx, results);
  // 轨迹在路径上重新求值，当前驱动位置的无定义不影响其它样本。
  if (d.k === 'locus') return evalLocus(d, o, page, get, results, ctx);
  if (d.k === 'iterpt') {
    const m = get(d.img).shape; const last = m?.k === 'multi' ? m.items[m.items.length - 1] : undefined;
    if (last?.k === 'pt') return OK(last);
    // 迭代 0 次：迭代点就是原象本身（素数表.gsp：迭代次数取自数值 0.37，外层迭代仍要用它）
    if (m?.k === 'multi' && m.items.length === 0) {
      const img = byId(page, d.img)?.def, io = img?.k === 'iterimg' ? byId(page, img.iter) : undefined;
      if (img?.k === 'iterimg' && io?.def.k === 'iterate') { const r = underState(io.def, io.def.pre.map(id => get(id)), get, page, ctx, results)(img.src); return r.shape?.k === 'pt' ? OK(r.shape) : UNDEF; }
    }
    return UNDEF;
  }
  if (d.k === 'custom-image') return evalCustomImage(d, get, page, ctx, results);
  // 文字里插入的数值无定义时原版照样显示文字（该处写“未定义”，正六边形点的迭代说明截图）；只有锚点决定文字是否有定义
  if (d.k === 'text') {
    if (d.anchor === undefined || !d.off) return OK({ k: 'box', at: d.at, w: d.w, h: d.h });
    const anchor = get(d.anchor), ap = anchor.shape?.k === 'pt' ? anchor.shape.p : undefined;
    return ap ? OK({ k: 'box', at: { x: ap.x + d.off.x, y: ap.y + d.off.y }, w: d.w, h: d.h }) : anchor.status === 'missing' || anchor.status === 'unsupported' ? MISSING : UNDEF;
  }
  if (d.k === 'custom-point') {
    const source = get(d.src);
    if (source.shape?.k !== 'pt') return UNDEF;
    return underState({ k: 'iterate', pre: [d.pre], maps: [[d.img]], body: [...new Set([...d.body, d.img])], depth: { fixed: 1 } }, [source], get, page, ctx, results)(d.img);
  }
  const par = parentsMemo(d);
  // 父对象缺结果：保留定义，等待条件恢复
  // 表达式按分支读取数值，未执行的分支允许有暂时无定义的依赖。
  const lazy = d.k === 'func' || d.k === 'calc' || d.k === 'math';
  for (const id of lazy ? [] : par) { const r = get(id); if (r.status === 'missing' || r.status === 'unsupported') return MISSING; if (r.status !== 'ok') return r.status === 'undefined' ? UNDEF : MISSING; }
  switch (d.k) {
    case 'free': { const p = ctx.posOverride?.get(o.id) ?? { x: d.x, y: d.y }; return Number.isFinite(p.x) && Number.isFinite(p.y) ? OK({ k: 'pt', p }) : UNDEF; }
    case 'onpath': {
      const shape = sh(get, d.path), override = ctx.tOverride?.get(o.id);
      if (d.edge !== undefined && override === undefined) {
        const p = shape?.k === 'poly' ? polygonEdgePoint(shape.pts, d.edge, d.t) : undefined;
        return p ? OK({ k: 'pt', p }) : UNDEF;
      }
      const t = override ?? d.t;
      if (d.abs && shape?.k === 'line') {
        const { a, b, ext } = shape.s, len = G.dist(a, b);
        if (len === 0) return UNDEF;
        const px = ext === 'line' ? t : ext === 'ray' ? Math.max(0, t) : Math.max(0, Math.min(len, t));
        return OK({ k: 'pt', p: { x: a.x + ((b.x - a.x) / len) * px, y: a.y + ((b.y - a.y) / len) * px } });
      }
      const parent = byId(page, d.path)?.def;
      const p = parent?.k === 'pcurve' ? evalPcurvePoint(parent, get, page, t) : pathPointAt(shape, t, parent?.k === 'locus' && parent.colored === true);
      return p ? OK({ k: 'pt', p }) : UNDEF;
    }
    case 'combine': { const path = sh(get, d.path), p = pointOf(get, d.src); const pr = p && projectToPath(path, p); return pr ? OK({ k: 'pt', p: pr.p }) : UNDEF; }
    case 'mid': { const s = straightOf(get, d.seg); return s ? OK({ k: 'pt', p: G.mid(s.a, s.b) }) : UNDEF; }
    case 'inter': return evalIntersection(d, get, page, ctx);
    case 'translate': case 'rotate': case 'dilate': case 'reflect': {
      const src = sh(get, d.src); if (!src) return UNDEF;
      const tm = transformOf(d, get, page); if (!tm) return UNDEF;
      const out = mapShape(src, tm);
      return out ? OK(out) : UNDEF;
    }
    case 'axispt': { const sys = sh(get, d.sys), v = plainOf(get, d.value); return sys?.k === 'sys' && v !== undefined ? OK({ k: 'pt', p: d.axis === 'x' ? fromSys(sys, v, 0) : fromSys(sys, 0, v) }) : UNDEF; }
    case 'plotfix': { const sys = sh(get, d.sys); return sys?.k === 'sys' ? OK({ k: 'pt', p: fromSys(sys, d.x, d.y) }) : UNDEF; }
    case 'plotxy': {
      const sys = sh(get, d.sys), x = qOf(get, d.x), y = qOf(get, d.y), px = plainOf(get, d.x), py = plainOf(get, d.y);
      if (sys?.k !== 'sys' || !x || !y || px === undefined || py === undefined) return UNDEF;
      const a = y.u === 'angle' ? y.v * Math.PI / 180 : y.v;
      return OK({ k: 'pt', p: d.polar ? fromSys(sys, px * Math.cos(a), px * Math.sin(a)) : fromSys(sys, px, py) });
    }
    case 'colorize': {
      const r = get(d.src), values = d.params.map(id => plainOf(get, id) ?? NaN), color = parameterColor(d, values);
      return color && r.status === 'ok' ? { ...r, color } : UNDEF;
    }
    case 'axis-line': {
      const circle = d.mode === 'circle' ? circleOf(get, d.unit) : undefined;
      const origin = circle?.c ?? (d.origin !== undefined ? pointOf(get, d.origin) : undefined);
      const seg = straightOf(get, d.unit), value = qOf(get, d.unit);
      const scale = circle?.r ?? (seg ? G.dist(seg.a, seg.b) : value ? value.v * CM : NaN);
      if (!origin || !Number.isFinite(scale) || scale <= 0) return UNDEF;
      const v = d.axis === 'x' ? { x: 1, y: 0 } : { x: 0, y: -1 };
      return OK({ k: 'line', s: { a: origin, b: G.add(origin, G.mul(v, scale)), ext: 'line' }, axisOrigin: origin, axisUnit: G.mul(v, scale) });
    }
    case 'axis-unit': {
      const axis = sh(get, d.axis);
      if (axis?.k !== 'line') return UNDEF;
      const origin = (d.origin !== undefined ? pointOf(get, d.origin) : undefined) ?? axis.axisOrigin ?? axis.s.a;
      const distance = d.distance ?? (axis.axisUnit ? G.len(axis.axisUnit) : G.dist(axis.s.a, axis.s.b));
      return OK({ k: 'pt', p: d.direction === 'x' ? { x: origin.x + distance, y: origin.y } : { x: origin.x, y: origin.y - distance } });
    }
    case 'pointval': {
      const pdef = byId(page, d.path)?.def, v0 = d.value !== undefined ? qOf(get, d.value) : d.fixed !== undefined ? q(d.fixed) : undefined;
      if (pdef?.k === 'plot') {
        const sys = sh(get, pdef.sys), func = byId(page, pdef.func)?.def;
        if (sys?.k !== 'sys' || !v0) return UNDEF;
        const x = v0.v, form = func?.k === 'func' ? func.form : undefined;
        // 与 evalPlot 一致，极坐标的角度和半径不使用直角坐标采样区间。
        if (form !== 'r=f(t)' && form !== 't=f(r)') {
          if (pdef.lo !== undefined && (x < pdef.lo || pdef.openLo && x === pdef.lo)) return UNDEF;
          if (pdef.hi !== undefined && (x > pdef.hi || pdef.openHi && x === pdef.hi)) return UNDEF;
        }
        const value = callFunc(get, page, pdef.func, q(x));
        if (!value) return UNDEF;
        const p = functionPlotPoint(sys, form, x, value.v);
        return G.finite(p) ? OK({ k: 'pt', p }) : UNDEF;
      }
      const path = sh(get, d.path); if (!path || !v0) return UNDEF;
      if (pdef?.k === 'pcurve') {
        const p = evalPcurvePoint(pdef, get, page, v0.v);
        return p ? OK({ k: 'pt', p }) : UNDEF;
      }
      // 原版按值绘点：线段含两端，采样轨迹只含起点和末端之前的取值。
      // 点无定义时依赖它的图片也消失；鼠标投影与普通附着点仍按各自的规则限位。
      if (path.k === 'line' && path.s.ext === 'segment' && (v0.v < 0 || v0.v > 1)) return UNDEF;
      if (path.k === 'paths' && pdef?.k === 'locus' && (v0.v < 0 || v0.v >= 1)) return UNDEF;
      const scale = path.k === 'circle' ? G.TAU : pdef?.k === 'bisect' ? BISECTOR_PARAMETER_SCALE : 1;
      const p = pathPointAt(path, v0.v * scale); return p ? OK({ k: 'pt', p }) : UNDEF;
    }
    case 'seg': case 'ray': case 'line': {
      const a = pointOf(get, d.a), b = pointOf(get, d.b);
      if (!a || !b || !G.finite(a) || !G.finite(b)) return UNDEF;
      // 早期新版把切线保存为经过给定点和隐藏切点的直线。
      if (d.k === 'line' && G.dist(a, b) <= G.EPS) {
        const target = byId(page, d.b)?.def;
        const m = target?.k === 'math' ? target.math : undefined;
        if (m?.op === 'point' && m.method === 'tangent-circle' && m.sources[0] === d.a) {
          const circle = circleOf(get, m.sources[1]);
          if (!circle || circle.r <= G.EPS || m.branch === 1) return UNDEF;
          const v = G.sub(a, circle.c);
          return OK({ k: 'line', s: { a, b: G.add(a, { x: -v.y, y: v.x }), ext: 'line' } });
        }
      }
      return OK({ k: 'line', s: { a, b, ext: d.k === 'seg' ? 'segment' : d.k } });
    }
    case 'parallel': case 'perp': {
      const p = pointOf(get, d.pt), l = straightOf(get, d.line); if (!p || !l) return UNDEF;
      let v = G.sub(l.b, l.a); if (G.len(v) < G.EPS) return UNDEF;
      if (d.k === 'perp') v = { x: -v.y, y: v.x };
      return OK({ k: 'line', s: { a: p, b: G.add(p, v), ext: 'line' } });
    }
    case 'bisect': {
      const a = pointOf(get, d.a), v = pointOf(get, d.v), b = pointOf(get, d.b); if (!a || !v || !b) return UNDEF;
      const ua = G.unit(G.sub(a, v)), ub = G.unit(G.sub(b, v)); if (!ua || !ub) return UNDEF;
      const dir = G.add(ua, ub);
      if (G.len(dir) < 1e-9) return UNDEF;
      return OK({ k: 'line', s: { a: v, b: G.add(v, dir), ext: 'ray' } });
    }
    case 'circle': { const c = pointOf(get, d.c), p = pointOf(get, d.p); return c && p ? OK({ k: 'circle', c: { c, r: G.dist(c, p) } }) : UNDEF; }
    case 'circle-seg': {
      // 以圆心和半径绘圆：半径可以是线段，也可以是距离度量值/计算结果（单位厘米）
      const c = pointOf(get, d.c), s = straightOf(get, d.seg), rv = sh(get, d.seg);
      const r = s ? G.dist(s.a, s.b) : rv?.k === 'num' && Number.isFinite(rv.q.v) ? rv.q.v * CM : undefined;
      return c && r !== undefined && Number.isFinite(r) && r >= 0 ? OK({ k: 'circle', c: { c, r } }) : UNDEF;
    }
    case 'arc-circle': {
      const c = circleOf(get, d.circle), a = pointOf(get, d.a), b = pointOf(get, d.b); if (!c || !a || !b) return UNDEF;
      const a0 = G.angleOf(c.c, a), sweep = G.sweep(a0, G.angleOf(c.c, b));
      return OK(arcShape(c.c, c.r, a0, sweep));
    }
    case 'arc3': {
      const a = pointOf(get, d.a), b = pointOf(get, d.b), c = pointOf(get, d.c); if (!a || !b || !c) return UNDEF;
      const circ = G.circleThrough3(a, b, c); if (!circ) return UNDEF;
      const aa = G.angleOf(circ.c, a), ab = G.angleOf(circ.c, b), ac = G.angleOf(circ.c, c);
      const ccw = G.sweep(aa, ab) < G.sweep(aa, ac);
      return OK(ccw ? arcShape(circ.c, circ.r, aa, G.sweep(aa, ac)) : arcShape(circ.c, circ.r, ac, G.sweep(ac, aa), true));
    }
    case 'arc-center': {
      const c = pointOf(get, d.c), a = pointOf(get, d.a), b = pointOf(get, d.b);
      if (!c || !a || !b || G.dist(c, a) < G.EPS || G.dist(c, b) < G.EPS) return UNDEF;
      const a0 = G.angleOf(c, a);
      return OK(arcShape(c, G.dist(c, a), a0, G.sweep(a0, G.angleOf(c, b))));
    }
    case 'angle-mark': {
      const a = pointOf(get, d.a), v = pointOf(get, d.v), b = pointOf(get, d.b);
      const u = a && v && G.unit(G.sub(a, v)), w = b && v && G.unit(G.sub(b, v));
      if (!v || !u || !w) return UNDEF;
      if (d.appearance) {
        const degrees = markedSweep(d, get);
        if (degrees === undefined) return UNDEF;
        const sweep = Math.abs(degrees) * Math.PI / 180;
        const start = G.angleOf(v, (degrees < 0 ? b : a)!);
        const radius = [16, 20, 24, 30][d.appearance.size] ?? 24;
        const count = Math.min(32, Math.max(1, d.count));
        const shapes: Shape[] = [];
        const fill = d.appearance.fill;
        const color = fill === 0xfefefe ? undefined : '#' + [fill & 255, (fill >>> 8) & 255, (fill >>> 16) & 255].map(n => n.toString(16).padStart(2, '0')).join('');
        if (Math.abs(sweep - Math.PI / 2) < 1e-12) {
          const corner = (r: number) => [G.add(v, G.mul(u, r)), G.add(v, G.mul(G.add(u, w), r)), G.add(v, G.mul(w, r))];
          shapes.push({ k: 'poly', pts: [v, ...corner(radius / Math.SQRT2)] });
          for (let i = 0; i < count; i++) shapes.push({ k: 'paths', paths: [corner((radius + i * 4) / Math.SQRT2)] });
        } else {
          shapes.push({ k: 'sector', c: v, r: radius, a0: start, sweep, segment: false });
          for (let i = 0; i < count; i++) shapes.push(arcShape(v, radius + i * 4, start, sweep));
        }
        return OK({ k: 'multi', items: shapes, ...(color ? { colors: [color] } : {}) });
      }
      const size = 12;
      if (Math.abs(G.dot(u, w)) < 1e-7) return OK({ k: 'paths', paths: [[G.add(v, G.mul(u, size)), G.add(v, G.mul(G.add(u, w), size)), G.add(v, G.mul(w, size))]] });
      const a0 = G.angleOf(v, a!), sweep = G.sweep(a0, G.angleOf(v, b!));
      return OK({ k: 'paths', paths: Array.from({ length: Math.max(1, d.count) }, (_, j) => Array.from({ length: 25 }, (_, i) => ({ x: v.x + (size + 4 * j) * Math.cos(a0 + sweep * i / 24), y: v.y - (size + 4 * j) * Math.sin(a0 + sweep * i / 24) }))) });
    }
    case 'segment-mark': {
      const line = straightOf(get, d.seg);
      if (!line || line.ext !== 'segment') return UNDEF;
      const u = G.unit(G.sub(line.b, line.a));
      if (!u || !Number.isFinite(d.t)) return UNDEF;
      const normal = { x: -u.y, y: u.x }, at = G.pointAt(line, d.t);
      const count = Math.min(32, Math.max(1, Math.trunc(d.count)));
      const paths = Array.from({ length: count }, (_, i) => {
        const center = G.add(at, G.mul(u, (i - (count - 1) / 2) * 4 - 2));
        if (d.mode === 'tick') return [G.add(center, G.mul(normal, -6)), G.add(center, G.mul(normal, 6))];
        const tail = G.add(center, G.mul(u, -4)), tip = G.add(center, G.mul(u, 4));
        return [G.add(tail, G.mul(normal, -7.5)), tip, G.add(tail, G.mul(normal, 7.5))];
      });
      return d.mode === 'filled' ? OK({ k: 'multi', items: paths.map(pts => ({ k: 'poly', pts })) }) : OK({ k: 'paths', paths });
    }
    case 'poly': { const pts = d.pts.map(id => pointOf(get, id)); return pts.every(Boolean) && pts.length >= 3 ? OK({ k: 'poly', pts: pts as Pt[] }) : UNDEF; }
    case 'circle-int': { const c = circleOf(get, d.circle); return c ? OK({ k: 'disk', c: c.c, r: c.r }) : UNDEF; }
    case 'arc-int': { const s = sh(get, d.arc); return s?.k === 'arc' ? OK({ k: 'sector', c: s.c, r: s.r, a0: s.a0, sweep: s.sweep, segment: d.mode === 'segment' }) : UNDEF; }
    case 'math': {
      const funcs = functionEnv(get, page);
      const shape = evaluateMath(d.math, {
        get: id => sh(get, id),
        scalar: (e, x, y) => evalExpr(e, functionEnv(get, page, x === undefined ? undefined : q(x), undefined, y === undefined ? undefined : q(y)))?.v,
        call: (id, x) => callFunc(get, page, id, q(x))?.v,
        slope: (id, x) => funcs.slope?.(id, q(x))?.v,
        mathDef: id => {
          const d = byId(page, id)?.def;
          return d?.k === 'math' ? d.math : undefined;
        },
        polynomial: id => {
          const expr = functionExpression(page, id);
          return expr && polynomial(expr, funcs);
        },
        breaks: (id, lo, hi) => {
          const expr = functionExpression(page, id);
          return expr ? domainBreaks(expr, funcs, lo, hi, id => functionExpression(page, id)) : [];
        },
      });
      return shape ? OK(shape) : UNDEF;
    }
    case 'plot': return evalPlot(d, get, page, ctx);
    case 'pcurve': return evalPcurve(d, get, page);
    case 'measure': return evalMeasure(d, get, page, ctx.angleUnit);
    case 'param': return OK({ k: 'num', q: q(ctx.valOverride?.get(o.id) ?? d.value, d.unit) });
    case 'calc': {
      const v = evalCalculation(get, page, d.expr, ctx.iterCache);
      // 类型号为“无单位”的计算，结果不带距离单位（0959：无单位 × 距离的结果，原版显示为纯数字；角度单位的例子见工具兼容测试，不在此列）。
      return v ? OK({ k: 'num', q: d.unit !== 'none' && v.u === 'none' ? q(v.v, d.unit) : d.unit === 'none' && v.u === 'distance' ? q(v.v, 'none') : v }) : UNDEF;
    }
    case 'func': return functionExpression(page, o.id) ? OK({ k: 'func' }) : UNDEF;
    case 'picfunc': {
      const source = sh(get, d.stroke), sys = sh(get, d.sys);
      if (sys?.k !== 'sys') return UNDEF;
      if (!d.height) return byId(page, d.stroke)?.def.k === 'stroke' || (source?.k === 'box' && source.image && d.profile?.length) ? OK({ k: 'func' }) : UNDEF;
      if (source?.k !== 'box' || !source.image) return UNDEF;
      const png = d.heightRaster ?? (source.image.mime === 'image/png' ? source.image.data : undefined);
      if (!png) return { status: 'unsupported' };
      let cached = heightMasks.get(d);
      if (cached?.png !== png) {
        cached = { png, mask: readHeightMask(png) };
        heightMasks.set(d, cached);
      }
      if (!cached.mask) return { status: 'unsupported' };
      const convert = (points: Pt[]) => points.map(p => toSys(sys, p)).filter((p): p is Pt => p !== undefined);
      const corners = convert(source.image.corners);
      if (corners.length !== 4) return UNDEF;
      const clips = (source.image.clips ?? []).map(convert);
      return OK({ k: 'func', heightPaths: imageHeightPaths(cached.mask, corners, clips) });
    }
    case 'table': {
      const cols = d.cols.map(id => ({ name: byId(page, id)?.label ?? '', unit: qOf(get, id)?.u ?? 'none' }));
      return OK({ k: 'table', cols, rows: d.rows });
    }
    case 'sys': {
      const origin = pointOf(get, d.origin), ux = pointOf(get, d.unitX), uy = pointOf(get, d.unitY);
      const ax = sh(get, d.axisX), ay = sh(get, d.axisY);
      if (ax?.k === 'line' && ay?.k === 'line') {
        const org = origin ?? ax.axisOrigin ?? ay.axisOrigin ?? G.intersectStraights(ax.s, ay.s);
        if (org) return OK({ k: 'sys', origin: org, ux: ax.axisUnit ?? (ux ? G.sub(ux, org) : G.sub(ax.s.b, ax.s.a)), uy: ay.axisUnit ?? (uy ? G.sub(uy, org) : G.sub(ay.s.b, ay.s.a)) });
      }
      return origin && ux && uy ? OK({ k: 'sys', origin, ux: G.sub(ux, origin), uy: G.sub(uy, origin) }) : UNDEF;
    }
    case 'image': {
      let corners: Pt[];
      const placement = d.placement;
      if (placement?.kind === 'center') {
        const center = pointOf(get, placement.center);
        if (!center) return UNDEF;
        const w = d.w * placement.sx, h = d.h * placement.sy;
        const c = Math.cos(placement.angle), s = Math.sin(placement.angle);
        const x = { x: w * c, y: w * s }, y = { x: -h * s, y: h * c };
        const a = G.sub(center, G.mul(G.add(x, y), 0.5));
        corners = [a, G.add(a, x), G.add(G.add(a, x), y), G.add(a, y)];
      } else if (placement?.kind === 'corners') {
        const a = pointOf(get, placement.pts[0]), b = pointOf(get, placement.pts[1]);
        if (!a || !b) return UNDEF;
        if (placement.pts.length === 2) {
          const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
          corners = imageCorners({ at: { x, y }, w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) });
        } else {
          const c = pointOf(get, placement.pts[2]);
          if (!c) return UNDEF;
          corners = [a, G.add(a, G.sub(b, c)), b, c];
        }
      } else corners = imageCorners(d);
      const clip = d.clip !== undefined ? sh(get, d.clip) : undefined;
      if (corners.some(p => !G.finite(p)) || (d.clip !== undefined && clip?.k !== 'poly')) return UNDEF;
      return OK({ k: 'box', ...imageBox(corners), image: { data: d.data, mime: d.mime, corners, ...(clip?.k === 'poly' ? { clips: [clip.pts] } : {}) } });
    }
    case 'image-clip': {
      const source = sh(get, d.src), mask = sh(get, d.clip);
      if (source?.k !== 'box' || !source.image || mask?.k !== 'poly') return UNDEF;
      return OK({ ...source, image: { ...source.image, clips: [...(source.image.clips ?? []), mask.pts] } });
    }
    case 'stroke': return OK({ k: 'paths', paths: [d.pts] });
    case 'unknown': return { status: 'unsupported' };
  }
}
