/** 路径参数、运动方向和投影。 */
import * as G from '../geom';
import type { Pt } from '../geom';
import { byId, type Def, type Id, type Page } from '../model';
import { evalPcurvePoint } from './plot';
import { MISSING, type Results, type Shape } from './values';

/** 原版角平分线的参数以两条单位臂向量之和为方向，再乘此系数。 */
export const BISECTOR_PARAMETER_SCALE = 15 * Math.sqrt(10);

/** 路径上的点：参数到坐标。 */
export function pathPointAt(path: Shape | undefined, t: number, continuous = false): Pt | undefined {
  if (!path) return undefined;
  switch (path.k) {
    case 'line': return G.pointAt(path.s, G.clampParam(path.s.ext, t));
    case 'circle': return { x: path.c.c.x + path.c.r * Math.cos(t), y: path.c.c.y - path.c.r * Math.sin(t) };
    case 'arc': { const u = Math.min(1, Math.max(0, t)); const a = path.a0 + path.sweep * (path.reverse ? 1 - u : u); return { x: path.c.x + path.r * Math.cos(a), y: path.c.y - path.r * Math.sin(a) }; }
    case 'poly': return polyPerimeterPoint(path.pts, t);
    case 'disk': return { x: path.c.x + path.r * Math.cos(t), y: path.c.y - path.r * Math.sin(t) };
    case 'sector': { const u = Math.min(1, Math.max(0, t)); const a = path.a0 + path.sweep * u; return { x: path.c.x + path.r * Math.cos(a), y: path.c.y - path.r * Math.sin(a) }; }
    case 'paths': {
      const count = path.paths.reduce((n, part) => n + part.length, 0);
      const index = t * (count - 1);
      let i = Math.min(count - 1, Math.max(0, continuous ? index : Math.round(index)));
      if (i < 0) return undefined;
      for (const part of path.paths) {
        if (i < part.length) {
          const j = Math.floor(i), a = part[j], b = part[j + 1];
          return i === j ? a : b ? G.pointAt({ a, b, ext: 'segment' }, i - j) : undefined;
        }
        i -= part.length;
      }
      return undefined;
    }
  }
  return undefined;
}

export function polyPerimeterPoint(pts: Pt[], t: number): Pt | undefined {
  const { edge, t: u } = polygonEdgeAt(pts, t);
  return polygonEdgePoint(pts, edge, u);
}

export function polygonEdgeAt(pts: Pt[], t: number): { edge: number; t: number } {
  const total = G.polygonPerimeter(pts);
  if (total < G.EPS) return { edge: 0, t: 0 };
  let want = (((t % 1) + 1) % 1) * total;
  for (let edge = 0; edge < pts.length; edge++) {
    const length = G.dist(pts[edge], pts[(edge + 1) % pts.length]);
    if (want <= length) return { edge, t: length < G.EPS ? 0 : want / length };
    want -= length;
  }
  return { edge: 0, t: 0 };
}

export function polygonEdgePoint(pts: Pt[], edge: number, t: number): Pt | undefined {
  if (pts.length < 2) return undefined;
  const a = pts[edge], b = pts[(edge + 1) % pts.length];
  return a && b ? G.add(a, G.mul(G.sub(b, a), t)) : undefined;
}

/** 运动的临时参数仍按周长比例计算，以便按页面距离控制速度。 */
export function motionPathParameter(d: Extract<Def, { k: 'onpath' }>, shape: Shape | undefined): number {
  if (d.edge === undefined || shape?.k !== 'poly' || !shape.pts[d.edge]) return d.t;
  const pts = shape.pts;
  const total = G.polygonPerimeter(pts);
  if (total < G.EPS) return 0;
  let length = 0;
  for (let i = 0; i < d.edge; i++) length += G.dist(pts[i], pts[i + 1]);
  return (length + d.t * G.dist(pts[d.edge], pts[(d.edge + 1) % pts.length])) / total;
}

/** 把点投影到路径，返回参数与最近点；用于约束拖动与"在路径上放点"。 */
/** 路径是不是某个坐标系的坐标轴。 */
export function isAxisLine(page: Page, id: Id): boolean { return page.objects.some(o => o.def.k === 'sys' && (o.def.axisX === id || o.def.axisY === id)); }
export function pathUsesPixelDistance(page: Page, id: Id): boolean {
  const def = byId(page, id)?.def, kind = def?.k;
  // 以坐标轴为参照线的垂线/平行线同样按像素计（原版单位 200 像素）。
  if (def && (def.k === 'parallel' || def.k === 'perp') && (byId(page, def.line)?.def.k === 'axis-line' || isAxisLine(page, def.line))) return true;
  return kind === 'axis-line' || isAxisLine(page, id);
}

/** 新建点使用路径的默认单位，已有点按文档里存的单位投影。 */
export function projectOnPath(page: Page, results: Results, pathId: Id, p: Pt, absolute = pathUsesPixelDistance(page, pathId)): { t: number; p: Pt; abs?: true; side?: { edge: number; t: number } } | undefined {
  const shape = results.get(pathId)?.shape, def = byId(page, pathId)?.def;
  if (shape?.k === 'paths' && (def?.k === 'pcurve' || (def?.k === 'locus' && def.colored))) {
    const pr = projectToSampledSegments(shape, p);
    if (!pr || def.k !== 'pcurve') return pr;
    const point = evalPcurvePoint(def, id => results.get(id) ?? MISSING, page, pr.t);
    return point && { t: pr.t, p: point };
  }
  const pr = projectToPath(shape, p);
  if (!pr) return undefined;
  if (shape?.k === 'line' && absolute) return { ...pr, t: pr.t * G.dist(shape.s.a, shape.s.b), abs: true };
  return pr;
}

function projectToSampledSegments(path: Extract<Shape, { k: 'paths' }>, p: Pt): { t: number; p: Pt } | undefined {
  const count = path.paths.reduce((n, part) => n + part.length, 0);
  let best: { t: number; p: Pt } | undefined, distance = Infinity, offset = 0;
  for (const [i, part] of path.paths.entries()) {
    const params = path.parameters?.[i];
    for (let j = 0; j < part.length; j++) {
      const a = part[j], b = part[j + 1] ?? a;
      const seg = { a, b, ext: 'segment' as const };
      const u = G.clampParam('segment', G.projectParam(seg, p) ?? 0);
      const point = G.pointAt(seg, u), d = G.dist(point, p);
      if (d >= distance) continue;
      distance = d;
      const t = params ? params[j] + ((params[j + 1] ?? params[j]) - params[j]) * u : (offset + j + u) / Math.max(1, count - 1);
      best = { t, p: point };
    }
    offset += part.length;
  }
  return best;
}

export function projectToPath(path: Shape | undefined, p: Pt): { t: number; p: Pt; side?: { edge: number; t: number } } | undefined {
  if (!path) return undefined;
  switch (path.k) {
    case 'line': { const t = G.projectParam(path.s, p); if (t === undefined) return undefined; const tc = G.clampParam(path.s.ext, t); return { t: tc, p: G.pointAt(path.s, tc) }; }
    case 'circle': case 'disk': {
      const c = path.k === 'circle' ? path.c.c : path.c, r = path.k === 'circle' ? path.c.r : path.r;
      const t = G.angleOf(c, p);
      return { t, p: { x: c.x + r * Math.cos(t), y: c.y - r * Math.sin(t) } };
    }
    case 'arc': case 'sector': {
      const c = path.c, r = path.r, ang = G.angleOf(c, p);
      const off = path.sweep < 0 ? G.sweep(ang, path.a0) : G.sweep(path.a0, ang), length = Math.abs(path.sweep);
      const u = length < G.EPS ? 0 : off <= length ? off / length : off - length < G.TAU - off ? 1 : 0;
      const a = path.a0 + path.sweep * u;
      return { t: path.k === 'arc' && path.reverse ? 1 - u : u, p: { x: c.x + r * Math.cos(a), y: c.y - r * Math.sin(a) } };
    }
    case 'poly': {
      const pts = path.pts, total = G.polygonPerimeter(pts);
      let best: { t: number; p: Pt; d: number; side: { edge: number; t: number } } | undefined, acc = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length], seg = { a, b, ext: 'segment' as const }, tt = G.projectParam(seg, p);
        const l = G.dist(a, b);
        if (tt !== undefined) {
          const u = G.clampParam('segment', tt), pp = G.pointAt(seg, u), d = G.dist(pp, p);
          if (!best || d < best.d) best = { t: total < G.EPS ? 0 : (acc + l * u) / total, p: pp, d, side: { edge: i, t: u } };
        }
        acc += l;
      }
      return best && { t: best.t, p: best.p, side: best.side };
    }
    case 'paths': {
      const pts = path.paths.flat();
      let bi = -1, bd = Infinity;
      pts.forEach((q2, i) => { const d = G.dist(q2, p); if (d < bd) { bd = d; bi = i; } });
      return bi < 0 ? undefined : { t: pts.length > 1 ? bi / (pts.length - 1) : 0, p: pts[bi] };
    }
  }
  return undefined;
}
