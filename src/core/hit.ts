import { inCells, visitNearby } from './spatial';
/** 命中测试与框选。半径是原版实测的物理像素数（页面坐标 1 单位 = 1 物理像素）。 */
import { isLine, type Shape } from './engine';
import { warpHit } from './warp';
import * as G from './geom';
import type { Pt } from './geom';
import { formatTableCell, type Id, type Obj, type Page } from './model';
import { classOf } from './construct';
import type { Results } from './engine';
import { iterationDisplay, visitShapes } from './iteration-display';

export type Power = 'low' | 'mid' | 'high';
const R = {
  low: { point: 10, line: 5, circleOut: 6, circleIn: 7 },
  mid: { point: 15, line: 9, circleOut: 10, circleIn: 11 },
  high: { point: 21, line: 15, circleOut: 16, circleIn: 17 },
};
/** 页面坐标 → 物理像素的放大倍数（= 屏幕缩放）。页面坐标是 96 dpi 的逻辑像素（和原版文件一致），命中半径按物理像素定义，所以要除以它。 */
export const view = { zoom: 1 };
export const hitRadii = (p: Power) => { const r = R[p], k = 1 / view.zoom; return { point: r.point * k, line: r.line * k, circleOut: r.circleOut * k, circleIn: r.circleIn * k }; };

export interface Rect { x0: number; y0: number; x1: number; y1: number }
export const normRect = (a: Pt, b: Pt): Rect => ({ x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) });
const inRect = (p: Pt, r: Rect) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
const rectCenter = (r: Rect) => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });

type RoundArc = Extract<Shape, { k: 'arc' | 'sector' }>;
const arcPoint = (s: RoundArc, angle: number): Pt => ({ x: s.c.x + s.r * Math.cos(angle), y: s.c.y - s.r * Math.sin(angle) });

/** 弧与框相交时，弧端点在框内，或弧与框的一条边相交。 */
function arcHitsRect(s: RoundArc, r: Rect, from: Pt, to: Pt): boolean {
  if (inRect(from, r) || inRect(to, r)) return true;
  if (!G.circleHitsRect({ c: s.c, r: s.r }, r)) return false;
  for (const [vertical, edge] of [[true, r.x0], [true, r.x1], [false, r.y0], [false, r.y1]] as const) {
    const fixed = vertical ? s.c.x : s.c.y, along = vertical ? s.c.y : s.c.x;
    const distance = Math.abs(edge - fixed);
    if (distance > s.r) continue;
    const half = Math.sqrt(s.r - distance) * Math.sqrt(s.r + distance);
    for (const x of [along - half, along + half]) {
      const p = vertical ? { x: edge, y: x } : { x, y: edge };
      if (inRect(p, r) && G.arcIncludesDirection(s, p)) return true;
    }
  }
  return false;
}

// 画过的表格使用实际排版尺寸，避免分数表头增高后命中范围仍按纯文本估算。
export const tableSizes = new WeakMap<Shape, { w: number; h: number }>();
export const valueBounds = new WeakMap<Shape, Rect>();

/** 文本、按钮、图片等盒形对象的外框。 */
export function boxOf(o: Obj, r: Shape | undefined): Rect | undefined {
  if (!r) return undefined;
  const actualValue = valueBounds.get(r);
  if (actualValue) return actualValue;
  if (r.k === 'box') return { x0: r.at.x, y0: r.at.y, x1: r.at.x + r.w, y1: r.at.y + r.h };
  if (o.at && (r.k === 'num' || r.k === 'coords' || r.k === 'text' || r.k === 'table' || r.k === 'func')) {
    const actual = r.k === 'table' ? tableSizes.get(r) : undefined;
    if (actual) return { x0: o.at.x, y0: o.at.y, x1: o.at.x + actual.w, y1: o.at.y + actual.h };
    const scale = Math.max(1, (o.font?.size ?? (r.k === 'table' ? 14 : 18)) / (r.k === 'table' ? 14 : 18));
    // 表格的尺寸与 render.ts 的 drawTable 一致（没有画布时按每字符约 7.9 像素估算列宽）。
    const tableW = r.k === 'table' ? Array.from({ length: Math.max(1, r.cols.length) }, (_, i) => {
      const cell = (value: number) => Number.isFinite(value) ? (r.intFirst && i === 0 ? String(value) : value.toFixed(2)) : '∞';
      const width = r.rows.reduce((max, row) => Math.max(max, formatTableCell(row[i], cell).length), r.cols[i]?.name.length ?? 0);
      return width * 7.9 * scale + 10 * scale;
    }).reduce((a, b) => a + b, 0) : 0;
    const w = r.k === 'table' ? tableW : 150 * scale, h = r.k === 'table' ? (22 + 20 * r.rows.length) * scale : 20 * scale;
    return { x0: o.at.x, y0: o.at.y, x1: o.at.x + w, y1: o.at.y + h };
  }
  return undefined;
}

function distTo(shape: Shape, p: Pt, rad: (typeof R)['low']): number | undefined {
  switch (shape.k) {
    case 'pt': { const d = G.dist(shape.p, p); return d <= rad.point ? d : undefined; }
    case 'line': { const d = G.distToStraight(shape.s, p); return d <= rad.line ? d : undefined; }
    case 'circle': { const d = G.dist(shape.c.c, p) - shape.c.r; return d >= 0 ? (d <= rad.circleOut ? d : undefined) : -d <= rad.circleIn ? -d : undefined; }
    case 'arc': {
      const d = Math.abs(G.dist(shape.c, p) - shape.r);
      if (G.arcIncludesDirection(shape, p)) return d <= rad.circleOut ? d : undefined;
      const e = Math.min(G.dist(p, shape.from), G.dist(p, shape.to));
      return e <= rad.line ? e : undefined;
    }
    case 'paths': {
      let best = Infinity;
      for (const path of shape.paths) for (let i = 0; i + 1 < path.length; i++) best = Math.min(best, G.distToStraight({ a: path[i], b: path[i + 1], ext: 'segment' }, p));
      return best <= rad.line ? best : undefined;
    }
    default: return undefined;
  }
}

function insideRegion(shape: Shape, p: Pt): boolean {
  switch (shape.k) {
    case 'region': return inCells(shape.cells, p);
    case 'poly': return G.inPolygon(p, shape.pts);
    case 'disk': return G.dist(shape.c, p) <= shape.r;
    case 'sector': {
      const d = G.dist(shape.c, p);
      if (d > shape.r) return false;
      if (!shape.segment) return d === 0 || G.arcIncludesDirection(shape, p);
      // 弓形占弦朝向弧中点的一侧。这也适用于超过半圆的弓形。
      const middle = shape.a0 + shape.sweep / 2, offset = G.sub(p, shape.c);
      return offset.x * Math.cos(middle) - offset.y * Math.sin(middle) >= shape.r * Math.cos(shape.sweep / 2) - G.EPS;
    }
    default: return false;
  }
}

/** 返回点击处所有命中的对象，按优先级排序：点 > 线/圆/弧/轨迹 > 区域 > 文字盒。 */
export function hitAll(page: Page, results: Results, p: Pt, power: Power, opts: { skip?: Set<Id>; classes?: string[] } = {}): Id[] {
  const rad = hitRadii(power);
  const images = !opts.classes || opts.classes.includes('unknown') ? iterationDisplay(page, results, true, opts.skip) : undefined;
  const pts: { id: Id; d: number }[] = [], paths: { id: Id; d: number }[] = [], regions: Id[] = [], boxes: Id[] = [];
  for (const o of page.objects) {
    if (o.hidden || o.unselectable || opts.skip?.has(o.id)) continue;
    if (opts.classes && !opts.classes.includes(classOf(o, page))) continue;
    const r = results.get(o.id);
    if (!r?.shape || r.status !== 'ok') continue;
    const s = images?.get(o.id)?.shape ?? r.shape;
    let pointDist = Infinity, pathDist = Infinity, inRegion = false, inBox = false;
    const check = (it: Shape) => {
      // 每个迭代象是一个可选对象。比较最近的子图形，避免把同一 ID 反复送去求交。
      if (it.k === 'pt') pointDist = Math.min(pointDist, distTo(it, p, rad) ?? Infinity);
      else if (it.k === 'line' || it.k === 'circle' || it.k === 'arc' || it.k === 'paths') pathDist = Math.min(pathDist, distTo(it, p, rad) ?? Infinity);
      else if (it.k === 'poly' || it.k === 'disk' || it.k === 'sector' || it.k === 'region') inRegion ||= insideRegion(it, p);
      else if (s.k === 'multi' && it.k === 'box') inBox ||= p.x >= it.at.x && p.x <= it.at.x + it.w && p.y >= it.at.y && p.y <= it.at.y + it.h;
    };
    if (!visitNearby(s, p, Math.max(rad.point, rad.line), it => visitShapes(it, check))) visitShapes(s, check);
    if (pointDist < Infinity) { pts.push({ id: o.id, d: pointDist }); continue; }
    if (pathDist < Infinity) { paths.push({ id: o.id, d: pathDist }); continue; }
    if (inBox) { boxes.push(o.id); continue; }
    if (inRegion) { regions.push(o.id); continue; }
    const b = boxOf(o, s);
    if (s.k === 'box' && s.image && (!G.inPolygon(p, s.image.corners) || s.image.clips?.some(clip => !G.inPolygon(p, clip)) || (s.image.mesh && !warpHit(s.image.mesh, p)))) continue;
    if (b && p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1) boxes.push(o.id);
  }
  // 后创建的对象在上面：同一优先级内先看距离，再看创建顺序（后者优先）
  // 悬停时每帧都走这里，多数时候没有候选或只有一个，不必为排序建表。
  if (pts.length + paths.length + regions.length + boxes.length <= 1) return [...pts.map(x => x.id), ...paths.map(x => x.id), ...boxes, ...regions];
  const order = new Map(page.objects.map((o, i) => [o.id, i]));
  pts.sort((a, b) => a.d - b.d || order.get(b.id)! - order.get(a.id)!);
  paths.sort((a, b) => a.d - b.d || order.get(b.id)! - order.get(a.id)!);
  regions.sort((a, b) => order.get(b)! - order.get(a)!);
  boxes.sort((a, b) => order.get(b)! - order.get(a)!);
  return [...pts.map(x => x.id), ...paths.map(x => x.id), ...boxes, ...regions];
}

/** 框选：任何部分与矩形相交即选中。 */
export function hitRect(page: Page, results: Results, rect: Rect): Id[] {
  const out: Id[] = [];
  const images = iterationDisplay(page, results);
  for (const o of page.objects) {
    if (o.hidden || o.unselectable) continue;
    const r = results.get(o.id);
    if (!r?.shape || r.status !== 'ok') continue;
    if (shapeHitsRect(o, images.get(o.id)?.shape ?? r.shape, rect)) out.push(o.id);
  }
  return out;
}

export function shapeHitsRect(o: Obj, s: Shape, rect: Rect): boolean {
  if (s.k === 'multi') return s.items.some(it => shapeHitsRect(o, it, rect));
  {
    let hit = false;
    switch (s.k) {
      case 'pt': hit = inRect(s.p, rect); break;
      case 'line': hit = G.straightHitsRect(s.s.a, s.s.b, rect, s.s.ext); break;
      case 'circle': hit = G.circleHitsRect(s.c, rect); break;
      case 'arc': hit = arcHitsRect(s, rect, s.from, s.to); break;
      case 'poly': {
        hit = G.inPolygon(rectCenter(rect), s.pts) || s.pts.some((q, i) => G.segmentHitsRect(q, s.pts[(i + 1) % s.pts.length], rect));
        break;
      }
      case 'region': hit = s.cells.some(pts => shapeHitsRect(o, { k: 'poly', pts }, rect)); break;
      case 'disk': hit = G.circleHitsRect({ c: s.c, r: s.r }, rect) || insideRegion(s, rectCenter(rect)); break;
      case 'sector': {
        const from = arcPoint(s, s.a0), to = arcPoint(s, s.a0 + s.sweep);
        hit = insideRegion(s, rectCenter(rect)) || arcHitsRect(s, rect, from, to) || (s.segment
          ? G.segmentHitsRect(from, to, rect)
          : G.segmentHitsRect(from, s.c, rect) || G.segmentHitsRect(s.c, to, rect));
        break;
      }
      case 'paths': hit = s.paths.some(pa => pa.some((q, i) => i + 1 < pa.length && G.segmentHitsRect(q, pa[i + 1], rect))); break;
      default: { const b = boxOf(o, s); hit = !!b && !(b.x1 < rect.x0 || b.x0 > rect.x1 || b.y1 < rect.y0 || b.y0 > rect.y1); }
    }
    return hit;
  }
}

export function nearestPointId(page: Page, results: Results, p: Pt, radius: number, skip?: Set<Id>): Id | undefined {
  let best: Id | undefined, bd = radius + 1e-9;
  for (const o of page.objects) {
    if (o.hidden || o.unselectable || skip?.has(o.id) || classOf(o, page) !== 'point') continue;
    const s = results.get(o.id)?.shape;
    if (s?.k !== 'pt') continue;
    const d = G.dist(s.p, p);
    if (d <= bd) { bd = d; best = o.id; }
  }
  return best;
}

export { isLine };
