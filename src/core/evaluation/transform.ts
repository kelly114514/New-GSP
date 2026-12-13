/** 几何变换及其对形状的作用。 */
import * as G from '../geom';
import { cmToPx } from '../expr';
import type { Pt } from '../geom';
import { imageBox } from '../image';
import { byId, type Def, type Page } from '../model';
import { warpBounds, warpCells, type WarpMesh } from '../warp';
import {
  angleMeasure,
  arcShape,
  markedSweep,
  numOf,
  plainOf,
  pointOf,
  qOf,
  signedRatio,
  straightOf,
  type Get,
  type Shape,
} from './values';

/** 平移/旋转/缩放/反射共同的点映射：f 映射点，scale 是长度比例，flip 表示反向（反射）。 */
interface TMap { f: (p: Pt) => Pt | undefined; scale: number; flip: boolean }

export function transformOf(d: Def, get: Get, page: Page): TMap | undefined {
  switch (d.k) {
    case 'translate': {
      const by = d.by;
      if (by.mode === 'vector') { const a = pointOf(get, by.from), b = pointOf(get, by.to); if (!a || !b) return undefined; const v = G.sub(b, a); return { f: p => G.add(p, v), scale: 1, flip: false }; }
      if (by.mode === 'rect') {
        const dx = by.dxBy !== undefined ? qOf(get, by.dxBy)?.v : by.dx, dy = by.dyBy !== undefined ? qOf(get, by.dyBy)?.v : by.dy;
        if (dx === undefined || dy === undefined) return undefined;
        const px = (by.dxBy === undefined ? by.dxPx : undefined) ?? cmToPx(dx);
        const py = (by.dyBy === undefined ? by.dyPx : undefined) ?? cmToPx(dy);
        return { f: p => ({ x: p.x + px, y: p.y - py }), scale: 1, flip: false };
      }
      const dist = numOf(get, by.dist);
      const marker = 'marker' in by.angle ? byId(page, by.angle.m)?.def : undefined;
      const ang = 'marker' in by.angle ? (marker?.k === 'angle-mark' ? markedSweep(marker, get) : undefined) : numOf(get, by.angle);
      if (dist === undefined || ang === undefined) return undefined;
      const rad = (ang * Math.PI) / 180;
      const px = by.distPx ?? cmToPx(dist);
      return { f: p => ({ x: p.x + px * Math.cos(rad), y: p.y - px * Math.sin(rad) }), scale: 1, flip: false };
    }
    case 'rotate': {
      const c = pointOf(get, d.center); if (!c) return undefined;
      let deg: number | undefined;
      if (d.angle.mode === 'fixed') deg = d.angle.deg;
      else if (d.angle.mode === 'value') deg = qOf(get, d.angle.m)?.v;
      else if (d.angle.mode === 'mark') {
        const mark = byId(page, d.angle.m)?.def;
        if (mark?.k === 'angle-mark') deg = markedSweep(mark, get);
      }
      else { const a = pointOf(get, d.angle.a), v = pointOf(get, d.angle.v), b = pointOf(get, d.angle.b); deg = a && v && b ? angleMeasure(a, v, b) : undefined; }
      if (deg === undefined) return undefined;
      const rad = (deg * Math.PI) / 180;
      return { f: p => G.rotatePt(p, c, rad), scale: 1, flip: false };
    }
    case 'dilate': {
      const c = pointOf(get, d.center); if (!c) return undefined;
      let k: number | undefined;
      if (d.ratio.mode === 'fixed') k = d.ratio.den === 0 ? undefined : d.ratio.num / d.ratio.den;
      else if (d.ratio.mode === 'value') k = plainOf(get, d.ratio.m);
      else if (d.ratio.c !== undefined) k = signedRatio(pointOf(get, d.ratio.a), pointOf(get, d.ratio.b), pointOf(get, d.ratio.c));
      else { const a = straightOf(get, d.ratio.a), b = straightOf(get, d.ratio.b); const lb = b && G.dist(b.a, b.b); k = a && lb && lb > G.EPS ? G.dist(a.a, a.b) / lb : undefined; }
      if (k === undefined || !Number.isFinite(k)) return undefined;
      return { f: p => G.dilatePt(p, c, k!), scale: Math.abs(k), flip: false };
    }
    case 'reflect': {
      const m = straightOf(get, d.mirror); if (!m || G.dist(m.a, m.b) < G.EPS) return undefined;
      return { f: p => G.reflectPt(p, m), scale: 1, flip: true };
    }
    default: return undefined;
  }
}

/** 把一个图形整体做变换；不支持的图形（数值、文本、函数等）返回 undefined。 */
export function mapShape(s: Shape, t: TMap): Shape | undefined {
  const all = (pts: Pt[]) => { const out: Pt[] = []; for (const p of pts) { const q = t.f(p); if (!q || !G.finite(q)) return undefined; out.push(q); } return out; };
  switch (s.k) {
    case 'pt': { const r = all([s.p]); return r && { k: 'pt', p: r[0] }; }
    case 'line': { const r = all([s.s.a, s.s.b]); return r && { k: 'line', s: { a: r[0], b: r[1], ext: s.s.ext } }; }
    case 'box': {
      if (!s.image) return undefined;
      const corners = all(s.image.corners), clips = s.image.clips?.map(all);
      if (!corners || clips?.some(clip => !clip)) return undefined;
      const src = s.image.mesh;
      if (src) {
        // 取样变换的结果再做普通变换：逐个格点映射，格点无定义时对应格子不画。
        const pts = new Float64Array(src.pts.length);
        for (let k = 0; k < pts.length; k += 2) { const q = Number.isFinite(src.pts[k]) ? t.f({ x: src.pts[k], y: src.pts[k + 1] }) : undefined; pts[k] = q && G.finite(q) ? q.x : NaN; pts[k + 1] = q && G.finite(q) ? q.y : NaN; }
        const mesh: WarpMesh = { nx: src.nx, ny: src.ny, pts, cells: src.cells.slice() };
        warpCells(mesh, 1, (i, j) => src.cells[j * src.nx + i] === 1);
        const b = warpBounds(mesh);
        if (!b) return undefined;
        const box = [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];
        return { k: 'box', ...imageBox(box), image: { ...s.image, corners: box, clips: undefined, mesh } };
      }
      return { k: 'box', ...imageBox(corners), image: { ...s.image, corners, clips: clips as Pt[][] | undefined } };
    }
    case 'paths': {
      const paths = s.paths.map(all);
      if (paths.some(p => p === undefined)) return undefined;
      return { ...s, paths: paths as Pt[][], openEnds: s.openEnds && all(s.openEnds), arrows: s.arrows?.map(pair => all(pair) as [Pt, Pt]) };
    }
    case 'poly': { const r = all(s.pts); return r && { k: 'poly', pts: r }; }
    case 'circle': { const r = all([s.c.c]); return r && { k: 'circle', c: { c: r[0], r: s.c.r * t.scale } }; }
    case 'disk': { const r = all([s.c]); return r && { k: 'disk', c: r[0], r: s.r * t.scale }; }
    case 'arc': {
      const r = all([s.c, s.from]); if (!r) return undefined;
      return arcShape(r[0], s.r * t.scale, G.angleOf(r[0], r[1]), t.flip ? -s.sweep : s.sweep, s.reverse);
    }
    case 'sector': {
      const from = { x: s.c.x + s.r * Math.cos(s.a0), y: s.c.y - s.r * Math.sin(s.a0) };
      const r = all([s.c, from]); if (!r) return undefined;
      return { k: 'sector', c: r[0], r: s.r * t.scale, a0: G.angleOf(r[0], r[1]), sweep: t.flip ? -s.sweep : s.sweep, segment: s.segment };
    }
    default: return undefined;
  }
}
