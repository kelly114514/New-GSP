/** 画板上的迭代象可以重合，课件中的各层状态和对象引用仍各自保留。 */
import { objectColor } from './color';
import type { Results, Shape } from './engine';
import { finite, TAU, type Pt } from './geom';
import type { Id, Obj, Page } from './model';

type Multi = Extract<Shape, { k: 'multi' }>;
interface DisplayImage {
  shape: Multi;
  /** 拣出的图形仍用原层索引，与其它点型迭代象交错绘制。 */
  indices: number[];
}

/** 按绘制顺序遍历迭代象或轨迹，内层颜色优先。 */
export function visitShapes(shape: Shape, visit: (s: Shape, color?: string) => void, color?: string) {
  if (shape.k !== 'multi') { visit(shape, color); return; }
  shape.items.forEach((item, i) => visitShapes(item, visit, shape.colors?.[i] ?? color));
}

const pointKey = (p: Pt) => `${p.x},${p.y}`;
const comparePoint = (a: Pt, b: Pt) => a.x - b.x || a.y - b.y;

function polygonKey(pts: Pt[]): string | undefined {
  if (!pts.length || !pts.every(finite)) return undefined;
  let start = 0, repeated = false;
  for (let i = 1; i < pts.length; i++) {
    const cmp = comparePoint(pts[i], pts[start]);
    if (cmp < 0) { start = i; repeated = false; }
    else if (cmp === 0) repeated = true;
  }
  // 最小顶点重复的自交路径只比较原始序列，避免误合并不同走向。
  if (repeated) return pts.map(pointKey).join(';');
  const step = comparePoint(pts[(start + 1) % pts.length], pts[(start + pts.length - 1) % pts.length]) <= 0 ? 1 : -1;
  return Array.from({ length: pts.length }, (_, i) => pointKey(pts[(start + step * i + pts.length) % pts.length])).join(';');
}

function arcKey(a0: number, sweep: number): string {
  const start = (sweep < 0 ? a0 + sweep : a0) % TAU;
  return `${start < 0 ? start + TAU : start},${Math.abs(sweep)}`;
}

function geometryKey(s: Shape): string | undefined {
  switch (s.k) {
    case 'pt': return finite(s.p) ? `p:${pointKey(s.p)}` : undefined;
    case 'line': {
      const { a, b, ext } = s.s;
      if (!finite(a) || !finite(b)) return undefined;
      const dx = b.x - a.x, dy = b.y - a.y;
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return undefined;
      if (ext === 'segment') return comparePoint(a, b) < 0 ? `s:${pointKey(a)};${pointKey(b)}` : `s:${pointKey(b)};${pointKey(a)}`;
      if (ext === 'line') {
        if (!dx) return `lx:${a.x}`;
        if (!dy) return `ly:${a.y}`;
      }
      const horizontal = Math.abs(dx) >= Math.abs(dy);
      const main = horizontal ? dx : dy;
      const slope = (horizontal ? dy : dx) / main;
      const axis = horizontal ? 'x' : 'y';
      if (ext === 'ray') return `r:${pointKey(a)};${axis},${Math.sign(main)},${slope}`;
      const offset = horizontal ? a.y - slope * a.x : a.x - slope * a.y;
      return Number.isFinite(offset) ? `l:${axis},${slope},${offset}` : undefined;
    }
    case 'circle': return finite(s.c.c) && Number.isFinite(s.c.r) ? `c:${pointKey(s.c.c)},${s.c.r}` : undefined;
    case 'disk': return finite(s.c) && Number.isFinite(s.r) ? `d:${pointKey(s.c)},${s.r}` : undefined;
    case 'arc': case 'sector': return finite(s.c) && [s.r, s.a0, s.sweep].every(Number.isFinite)
      ? `${s.k}:${pointKey(s.c)},${s.r},${arcKey(s.a0, s.sweep)},${s.k === 'sector' && s.segment}` : undefined;
    case 'poly': {
      const key = polygonKey(s.pts);
      return key === undefined ? undefined : `g:${key}`;
    }
    case 'paths':
      return s.paths.every(path => path.every(finite)) && (!s.arrows || s.arrows.every(pair => pair.every(finite)))
        ? `t:${JSON.stringify([s.paths, s.arrows])}` : undefined;
    default: return undefined;
  }
}

function appearance(o: Obj, s: Shape, base: string, override?: string): string {
  const { width, dash, pointSize, fillAlpha } = o.style;
  const color = override ?? base;
  switch (s.k) {
    case 'pt': return `${color}/${pointSize}`;
    case 'poly': case 'disk': case 'sector': return `${color}/${o.def.k === 'segment-mark' ? 1 : fillAlpha ?? 0.5}`;
    case 'line': case 'circle': case 'arc': case 'paths': {
      // 虚线的相位取决于起笔方向，尤其是反向的线段和弧。
      const direction = dash === 'solid' ? '' : s.k === 'line' ? Math.sign(comparePoint(s.s.b, s.s.a)) : s.k === 'arc' ? Math.sign(s.sweep) : '';
      const sampled = s.k === 'paths' && s.colors ? `${base}/${JSON.stringify(s.colors)}` : '';
      return `${color}/${width === 0 ? 1 : width}/${dash}/${direction}/${sampled}`;
    }
    default: return color;
  }
}

interface Owner { image: Obj; index: number }
interface Matches { style: string; owner: Owner; extras?: Owner[]; conflict?: true; original?: true }

function collect(images: Obj[], originals: Obj[], results: Results): Map<Id, DisplayImage> {
  const groups = new Map<string, Matches>();
  const kinds = new Set<Shape['k']>();
  const complexKeys = new WeakMap<Shape, string | undefined>();
  const keyOf = (s: Shape) => {
    if (s.k !== 'paths' && s.k !== 'poly') return geometryKey(s);
    if (!complexKeys.has(s)) complexKeys.set(s, geometryKey(s));
    return complexKeys.get(s);
  };
  for (const image of images) {
    const shape = results.get(image.id)?.shape;
    if (!shape) continue;
    const base = objectColor(image, results);
    let index = 0;
    visitShapes(shape, (s, color) => {
      const current = index++;
      const key = keyOf(s);
      if (key === undefined) return;
      kinds.add(s.k);
      const style = appearance(image, s, base, color), prior = groups.get(key);
      if (!prior) { groups.set(key, { style, owner: { image, index: current } }); return; }
      if (prior.conflict) return;
      // 同位置不同颜色或样式可以是有意的叠放，保留这些图形原有的顺序。
      if (prior.style !== style) { prior.conflict = true; prior.extras = undefined; return; }
      (prior.extras ??= []).push(prior.owner);
      prior.owner = { image, index: current };
    });
  }
  for (const o of originals) {
    const shape = results.get(o.id)?.shape;
    if (!shape) continue;
    const base = objectColor(o, results);
    visitShapes(shape, (s, color) => {
      // 普通点有独立的轮廓和点型，迭代点的像素块有单独的绘制规则。
      if (s.k === 'pt' || !kinds.has(s.k)) return;
      const key = keyOf(s);
      const prior = key === undefined ? undefined : groups.get(key);
      if (!prior || prior.conflict) return;
      if (prior.style === appearance(o, s, base, color)) prior.original = true;
      else { prior.conflict = true; prior.extras = undefined; }
    });
  }
  const dropped = new Map<Id, Set<number>>();
  const drop = ({ image, index }: Owner) => {
    let indices = dropped.get(image.id);
    if (!indices) dropped.set(image.id, indices = new Set());
    indices.add(index);
  };
  for (const match of groups.values()) {
    if (match.conflict) continue;
    match.extras?.forEach(drop);
    if (match.original) drop(match.owner);
  }
  const display = new Map<Id, DisplayImage>();
  for (const [id, skip] of dropped) {
    const items: Shape[] = [], colors: (string | undefined)[] = [], indices: number[] = [];
    let index = 0;
    visitShapes(results.get(id)!.shape!, (s, color) => {
      const i = index++;
      if (skip.has(i)) return;
      items.push(s); colors.push(color); indices.push(i);
    });
    display.set(id, { shape: { k: 'multi', items, ...(colors.some(Boolean) ? { colors } : {}) }, indices });
  }
  return display;
}

interface Cached {
  page: Page;
  inputs: { object: Obj; def: Obj['def']; hidden: boolean; style: Obj['style']; colorBy: Obj['colorBy'] }[];
  display: ReadonlyMap<Id, DisplayImage>;
}
const cache = new WeakMap<Results, Cached>();
const empty: ReadonlyMap<Id, DisplayImage> = new Map();
const sameStyle = (a: Obj['style'], b: Obj['style']) =>
  a.color === b.color && a.dash === b.dash && a.width === b.width && a.pointSize === b.pointSize && a.fillAlpha === b.fillAlpha;

/** 绘制和命中共用可见图形，普通对象优先于其重合的迭代图形。 */
export function iterationDisplay(page: Page, results: Results, hideHidden = true, skip?: ReadonlySet<Id>): ReadonlyMap<Id, DisplayImage> {
  if (!page.objects.some(o => o.def.k === 'iterimg' && (!hideHidden || !o.hidden))) return empty;
  // 编辑文字时跳过的对象不会参与几何去重，仍可走普通的缓存路径。
  const scoped = !hideHidden || (skip?.size && page.objects.some(o => skip.has(o.id) && o.def.k !== 'text'));
  const saved = scoped ? undefined : cache.get(results);
  if (saved?.page === page && saved.inputs.length === page.objects.length && saved.inputs.every(({ object, def, hidden, style, colorBy }, i) =>
    object === page.objects[i] && def === object.def && hidden === object.hidden && sameStyle(style, object.style) && colorBy === object.colorBy)) return saved.display;
  const visible = page.objects.filter(o => (!hideHidden || !o.hidden) && !skip?.has(o.id));
  const display = collect(visible.filter(o => o.def.k === 'iterimg'), visible.filter(o => o.def.k !== 'iterimg'), results);
  if (!scoped) cache.set(results, { page, inputs: page.objects.map(object => ({ object, def: object.def, hidden: object.hidden, style: { ...object.style }, colorBy: object.colorBy })), display });
  return display;
}
