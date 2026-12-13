/** 求值的形状、状态和公用几何取值函数。 */
import * as G from '../geom';
import { isRadianMode, type Q } from '../expr';
import type { Circ, Pt, Straight } from '../geom';
import { parentsOf, type Def, type DisplayPrefs, type Id, type Num, type TableCell } from '../model';
import type { WarpMesh } from '../warp';

export type Shape =
  | { k: 'pt'; p: Pt }
  | { k: 'line'; s: Straight; axisOrigin?: Pt; axisUnit?: Pt }
  | { k: 'circle'; c: Circ }
  | { k: 'arc'; c: Pt; r: number; a0: number; sweep: number; from: Pt; to: Pt; reverse?: true }
  | { k: 'poly'; pts: Pt[] }
  | { k: 'region'; cells: Pt[][]; scale: number; area: number }
  | { k: 'disk'; c: Pt; r: number }
  | { k: 'sector'; c: Pt; r: number; a0: number; sweep: number; segment: boolean }
  | { k: 'num'; q: Q }
  | { k: 'coords'; x: number; y: number }
  | { k: 'text'; text: string; eq?: { kind: 'line'; vertical: boolean; m: number; b: number; x: number } | { kind: 'circle'; cx: number; cy: number; r: number } }
  | { k: 'paths'; paths: Pt[][]; colors?: (string | undefined)[][]; parameters?: number[][]; openEnds?: Pt[]; arrows?: [Pt, Pt][] }
  | { k: 'sys'; origin: Pt; ux: Pt; uy: Pt }
  | { k: 'func'; heightPaths?: Pt[][] }
  | { k: 'table'; cols: { name: string; unit: string }[]; rows: TableCell[][]; intFirst?: boolean }
  | { k: 'box'; at: Pt; w: number; h: number; image?: { data: string; mime: string; corners: Pt[]; clips?: Pt[][]; mesh?: WarpMesh }; textValues?: (Extract<Shape, { k: 'num' | 'coords' }> | undefined)[] }
  | { k: 'multi'; items: Shape[]; colors?: (string | undefined)[]; stateIndices?: number[] } // 迭代象、非点对象轨迹
  | { k: 'iter'; states: Result[][]; chain?: Result[][]; zeroDepth?: true; layers?: IterationLayers }; // 每个状态是各前像的取值
/** 单映射每层一个状态。多映射记录各层在平坦状态数组中的起始索引。 */
type IterationLayers = { first: number } | { starts: { depth: number; index: number }[] };
export type Status = 'ok' | 'undefined' | 'missing' | 'unsupported';
export interface Result { shape?: Shape; status: Status; color?: string }
export type Results = Map<Id, Result>;

export function tableCellOf(shape: Shape | undefined, precision: number): TableCell {
  precision = Math.max(0, Math.min(100, precision));
  if (shape?.k === 'coords') return [Number(shape.x.toFixed(precision)), Number(shape.y.toFixed(precision))];
  if (shape?.k !== 'num' || Number.isNaN(shape.q.v)) return 'undefined';
  const { v } = shape.q;
  if (v === Infinity) return 'positive-infinity';
  if (v === -Infinity) return 'negative-infinity';
  return v;
}
export interface EvalCtx {
  /** 当前页面显示区域（页面坐标），函数图像据此取样。 */
  view?: { x0: number; y0: number; x1: number; y1: number };
  /** 普通度数取无向夹角，有向度和弧度取带方向的夹角。 */
  angleUnit?: DisplayPrefs['angleUnit'];
  /** 动画运行时状态：不写入文档定义，暂停或关闭文档后即丢弃。 */
  tOverride?: Map<Id, number>;
  valOverride?: Map<Id, number>;
  posOverride?: Map<Id, Pt>;
}

export const OK = (shape: Shape): Result => ({ shape, status: 'ok' });
export const UNDEF: Result = { status: 'undefined' };
export const MISSING: Result = { status: 'missing' };
export const SKIPPED_LOCUS: Result = { status: 'ok' };

export const isPt = (s?: Shape): s is Extract<Shape, { k: 'pt' }> => s?.k === 'pt';
export const isLine = (s?: Shape): s is Extract<Shape, { k: 'line' }> => s?.k === 'line';
export const isCirc = (s?: Shape): s is Extract<Shape, { k: 'circle' }> => s?.k === 'circle';

/** 计算对象 id 的求值依赖函数（驱动点被替换后用于轨迹取样）。 */
export type Get = (id: Id) => Result;

export function sh(get: Get, id: Id): Shape | undefined { return get(id).shape; }
export function pointOf(get: Get, id: Id): Pt | undefined { const s = sh(get, id); return isPt(s) ? s.p : undefined; }
/** 三点标记比和比值度量都取 AC 在 AB 方向上的有向比。 */
export function signedRatio(a?: Pt, b?: Pt, c?: Pt): number | undefined {
  if (!a || !b || !c) return undefined;
  const ab = G.sub(b, a), lengthSquared = G.dot(ab, ab);
  return lengthSquared > G.EPS * G.EPS ? G.dot(G.sub(c, a), ab) / lengthSquared : undefined;
}
export function straightOf(get: Get, id: Id): Straight | undefined { const s = sh(get, id); return isLine(s) ? s.s : undefined; }
export function circleOf(get: Get, id: Id): Circ | undefined {
  const s = sh(get, id);
  if (isCirc(s)) return s.c;
  if (s?.k === 'arc') return { c: s.c, r: s.r };
  return undefined;
}
/** 数值型对象（度量、参数、计算）的值。 */
/** 数值对象的值。非零数除以零的计算结果是 ∞（只用于显示和计算链），几何、计数等其他用途一律当作无定义。 */
export function qOf(get: Get, id: Id): Q | undefined { const s = sh(get, id); return s?.k === 'num' && Number.isFinite(s.q.v) ? s.q : undefined; }
export function qOfRaw(get: Get, id: Id): Q | undefined { const s = sh(get, id); return s?.k === 'num' ? s.q : undefined; }
/** 当作普通数用的数值（坐标、比、次数…）：角度按文档单位，弧度制文档里是弧度值（环形跑道.gsp 以角度算出的横坐标在原版按弧度绘制）。 */
export function plainOf(get: Get, id: Id): number | undefined { const v = qOf(get, id); return v === undefined ? undefined : v.u === 'angle' && isRadianMode() ? (v.v * Math.PI) / 180 : v.v; }
export function numOf(get: Get, n: Num, scale = 1): number | undefined {
  if ('fixed' in n) return n.fixed;
  if ('pts' in n) { const [a, v, b] = n.pts.map(i => pointOf(get, i)); return a && v && b ? angleMeasure(a, v, b) : undefined; }
  const v = qOf(get, n.m)?.v; return v === undefined ? undefined : v * scale;
}

export function arcShape(c: Pt, r: number, a0: number, sweep: number, reverse = false): Shape {
  return { k: 'arc', c, r, a0, sweep, from: { x: c.x + r * Math.cos(a0), y: c.y - r * Math.sin(a0) }, to: { x: c.x + r * Math.cos(a0 + sweep), y: c.y - r * Math.sin(a0 + sweep) }, ...(reverse ? { reverse: true } : {}) };
}

/** 角度度量：从边 b→a 逆时针转到 b→c，取 0..360 度。 */
export function angleMeasure(a: Pt, v: Pt, b: Pt): number | undefined {
  if (G.dist(a, v) < G.EPS || G.dist(b, v) < G.EPS) return undefined;
  return (G.sweep(G.angleOf(v, a), G.angleOf(v, b)) * 180) / Math.PI;
}

export function markedSweep(d: Extract<Def, { k: 'angle-mark' }>, get: Get): number | undefined {
  const a = pointOf(get, d.a), v = pointOf(get, d.v), b = pointOf(get, d.b);
  const ccw = a && v && b ? angleMeasure(a, v, b) : undefined;
  if (ccw === undefined) return undefined;
  const cw = ccw === 0 ? 0 : ccw - 360;
  switch (d.mode) {
    case 'ccw': return ccw;
    case 'cw': return cw;
    case 'reflex': return ccw <= 180 ? ccw - 360 : ccw;
    default: return ccw <= 180 ? ccw : cw;
  }
}

export function systemUnit(s: Extract<Shape, { k: 'sys' }>) { return s; }
export function toSys(sys: Extract<Shape, { k: 'sys' }>, p: Pt): { x: number; y: number } | undefined {
  const d = G.sub(p, sys.origin), ux = sys.ux, uy = sys.uy, det = G.cross(ux, uy);
  if (Math.abs(det) < G.EPS) return undefined;
  return { x: G.systemCoordinate(d.x, d.y, ux.x, ux.y, uy.x, uy.y, det, true), y: G.systemCoordinate(d.x, d.y, ux.x, ux.y, uy.x, uy.y, det, false) };
}
export function fromSys(sys: Extract<Shape, { k: 'sys' }>, x: number, y: number): Pt {
  return { x: G.systemPosition(sys.origin.x, x, sys.ux.x, y, sys.uy.x), y: G.systemPosition(sys.origin.y, x, sys.ux.y, y, sys.uy.y) };
}

/** 定义对象创建后不再就地改依赖，父对象列表可以按定义对象缓存（计算对象每次都要遍历表达式树）。 */
const parentsCache = new WeakMap<Def, Id[]>();
export function parentsMemo(d: Def): Id[] {
  let par = parentsCache.get(d);
  if (!par) parentsCache.set(d, par = parentsOf(d));
  return par;
}
