import { inCells } from './spatial';
import * as G from './geom';
import type { Pt } from './geom';
import type { Shape } from './engine';
import { exprRefs, type Expr } from './expr';
import type { Id, TableCell } from './model';
import { approximateRoots, polynomialRoots, type Polynomial, type Scalar } from './numerical';

export const ANALYSIS_NAMES = {
  roots: '零点', extrema: '驻点与极值', monotonic: '单调区间', integral: '定积分',
  between: '两曲线面积', length: '函数弧长', inverse: '反求自变量',
} as const;
export type Analysis = keyof typeof ANALYSIS_NAMES;
export type Range = [number, number];
export type Bounds = [number, number, number, number];
export type MathDef =
  | { op: 'implicit' | 'inequality'; expression: Expr; sys: Id; bounds: Bounds; resolution: number }
  | { op: 'region'; mode: 'union' | 'intersection' | 'difference'; sources: Id[]; sys: Id; bounds: Bounds; resolution: number }
  | { op: 'analysis'; method: Analysis; sources: Id[]; range: Range; tolerance: number; branch?: number; target?: Expr }
  | { op: 'tangent' | 'normal'; source: Id; sys: Id; atX: Expr }
  | { op: 'sample'; expressions: Expr[]; names: string[]; range: Range; count: number }
  | { op: 'residual'; sources: [Id, Id]; xColumn: number; yColumn: number }
  | { op: 'area'; source: Id }
  | { op: 'boundary'; source: Id }
  | { op: 'band'; source: Id; sys: Id; count: number }
  | { op: 'circle-tangent'; sources: [Id, Id]; branch: number }
  | { op: 'common-tangent'; sources: [Id, Id]; branch: number }
  | { op: 'ellipse-tangent'; sources: [Id, Id] }
  | { op: 'implicit-tangent'; sources: [Id, Id] }
  | { op: 'conic-equation'; source: Id; sys: Id }
  | { op: 'dataset'; rows: number[][]; names: string[] }
  | { op: 'solutions'; sources: [Id, Id]; sys: Id; row?: number }
  | { op: 'scatter'; source: Id; sys: Id; xColumn: number; yColumn: number; row?: number }
  | { op: 'coefficient'; source: Id; degree: 1 | 2; index: number; xColumn: number; yColumn: number }
  | { op: 'family'; expression: Expr; sys: Id; bounds: Bounds; count: number; mode: 'curves' | 'upper' | 'lower' }
  | { op: 'region-extremum'; source: Id; expression: Expr; sys: Id; maximum: boolean }
  | { op: 'ellipse'; sources: [Id, Id]; length: Expr }
  | { op: 'point'; method: 'foot' | 'ratio' | 'circumcenter' | 'orthocenter' | 'incenter' | 'centroid' | 'tangent-circle' | 'rotate-offset'; sources: Id[]; amount?: Expr; branch?: number }
  | { op: 'vector'; method: 'sum' | 'difference' | 'project' | 'dot' | 'x' | 'y'; sources: Id[]; sys?: Id }
  | { op: 'sequence'; source: Id; start: Expr; count: number; tolerance: number };

export function mathParents(d: MathDef): Id[] {
  const ids = 'sources' in d ? [...d.sources] : 'source' in d ? [d.source] : [];
  if ('sys' in d && d.sys !== undefined) ids.push(d.sys);
  for (const e of expressions(d)) exprRefs(e, ids);
  return [...new Set(ids)];
}

function expressions(d: MathDef): Expr[] {
  const result: Expr[] = [];
  for (const key of ['expression', 'atX', 'target', 'amount', 'length', 'start'] as const) {
    const value = (d as Partial<Record<typeof key, Expr>>)[key];
    if (value) result.push(value);
  }
  if (d.op === 'sample') result.push(...d.expressions);
  return result;
}

type MathContext = {
  get(id: Id): Shape | undefined;
  scalar(e: Expr, x?: number, y?: number): number | undefined;
  call(id: Id, x: number): number | undefined;
  slope(id: Id, x: number): number | undefined;
  polynomial(id: Id): Polynomial | undefined;
  mathDef(id: Id): MathDef | undefined;
  breaks(id: Id, lo: number, hi: number): number[];
};

const finite = (n?: number): n is number => n !== undefined && Number.isFinite(n);
const number = (v?: number): Shape | undefined => finite(v) ? { k: 'num', q: { v, u: 'none' } } : undefined;
const point = (p?: Pt): Shape | undefined => p && G.finite(p) ? { k: 'pt', p } : undefined;
const rowNumber = (x: TableCell | undefined): number | undefined => typeof x === 'number' && finite(x) ? x : undefined;
const numericCell = (x?: number): TableCell => finite(x) ? x : 'undefined';
const table = (names: string[], rows: TableCell[][]): Shape => ({ k: 'table', cols: names.map(name => ({ name, unit: '' })), rows });
const cellText = (text: string): TableCell => ({ text, markup: '' });

export function mathClass(d: MathDef) {
  switch (d.op) {
    case 'implicit': case 'ellipse': case 'family': case 'boundary': return 'plot';
    case 'region-extremum': return 'point';
    case 'inequality': case 'region': case 'band': return 'interior';
    case 'sample': case 'dataset': case 'sequence': case 'residual': return 'table';
    case 'area': return 'measure';
    case 'ellipse-tangent': case 'implicit-tangent': case 'circle-tangent': case 'common-tangent': return 'straight';
    case 'conic-equation': return 'measure';
    case 'analysis': return d.method === 'roots' || d.method === 'extrema' || d.method === 'monotonic'
      ? d.branch === undefined ? 'table' : 'measure' : 'measure';
    case 'point': return 'point';
    case 'solutions': case 'scatter': return d.row === undefined ? 'point-set' : 'point';
    case 'coefficient': return 'measure';
    case 'vector': return ['sum', 'difference', 'project'].includes(d.method) ? 'straight' : 'measure';
    case 'tangent': case 'normal': return 'straight';
  }
}

export function mathName(d: MathDef): string {
  switch (d.op) {
    case 'analysis': return ANALYSIS_NAMES[d.method];
    case 'implicit': return '隐式曲线';
    case 'inequality': return '不等式区域';
    case 'region': return { union: '区域并集', intersection: '区域交集', difference: '区域差集' }[d.mode];
    case 'sample': return '动态值表';
    case 'dataset': return '数据表';
    case 'residual': return '拟合残差';
    case 'area': return '坐标面积';
    case 'boundary': return '区域边界';
    case 'band': return '曲线间区域';
    case 'ellipse-tangent': return '椭圆切线';
    case 'implicit-tangent': return '隐式曲线切线';
    case 'conic-equation': return '椭圆方程';
    case 'circle-tangent': return '圆的切线';
    case 'common-tangent': return '公切线';
    case 'sequence': return '迭代序列';
    case 'scatter': return d.row === undefined ? '散点集' : '表中点';
    case 'solutions': return d.row === undefined ? '函数解集' : '函数解点';
    case 'coefficient': return '拟合系数';
    case 'ellipse': return '椭圆';
    case 'family': return d.mode === 'curves' ? '曲线族' : '数值包络';
    case 'region-extremum': return d.maximum ? '区域最大值点' : '区域最小值点';
    case 'tangent': return '切线';
    case 'normal': return '法线';
    case 'vector': return '向量运算';
    case 'point': return { foot: '垂足', ratio: '定比分点', circumcenter: '外心', orthocenter: '垂心', incenter: '内心', centroid: '重心',
      'tangent-circle': '切点', 'rotate-offset': '定长定角点' }[d.method];
  }
}

type System = Extract<Shape, { k: 'sys' }>;
const inPage = (s: System, x: number, y: number) => G.add(s.origin, G.add(G.mul(s.ux, x), G.mul(s.uy, y)));

export function evaluateMath(d: MathDef, ctx: MathContext): Shape | undefined {
  const get = ctx.get;
  const p = (id: Id) => { const s = get(id); return s?.k === 'pt' ? s.p : undefined; };
  const sys = 'sys' in d && d.sys !== undefined ? get(d.sys) : undefined;
  switch (d.op) {
    case 'implicit': case 'inequality': case 'region': {
      if (sys?.k !== 'sys') return undefined;
      return implicit(d, ctx, sys);
    }
    case 'family': {
      if (sys?.k !== 'sys') return undefined;
      const [lo, hi, first, last] = d.bounds, count = Math.min(160, Math.max(2, d.count));
      const inputs = Array.from({ length: count }, (_, i) => first + (last - first) * i / (count - 1));
      const width = 500;
      const paths: Pt[][] = [];
      const sample = (f: Scalar) => {
        let segment: Pt[] = [];
        for (let i = 0; i <= width; i++) {
          const x = lo + (hi - lo) * i / width, y = f(x);
          if (!finite(y)) {
            if (segment.length > 1) paths.push(segment);
            segment = [];
          } else segment.push(inPage(sys, x, y));
        }
        if (segment.length > 1) paths.push(segment);
      };
      if (d.mode === 'curves') for (const t of inputs) sample(x => ctx.scalar(d.expression, x, t));
      else sample(x => {
        const values = inputs.map(t => ctx.scalar(d.expression, x, t)).filter(finite);
        return values.length ? (d.mode === 'upper' ? Math.max(...values) : Math.min(...values)) : undefined;
      });
      return { k: 'paths', paths };
    }
    case 'region-extremum': {
      const s = get(d.source);
      if (sys?.k !== 'sys' || (s?.k !== 'region' && s?.k !== 'poly')) return undefined;
      const det = G.cross(sys.ux, sys.uy);
      if (Math.abs(det) <= G.EPS) return undefined;
      let best: Pt | undefined, value = d.maximum ? -Infinity : Infinity;
      for (const polygon of s.k === 'region' ? s.cells : [s.pts]) for (const p of polygon) {
        const delta = G.sub(p, sys.origin), x = G.cross(delta, sys.uy) / det, y = G.cross(sys.ux, delta) / det;
        const candidate = ctx.scalar(d.expression, x, y);
        if (finite(candidate) && (d.maximum ? candidate > value : candidate < value)) { value = candidate; best = p; }
      }
      return point(best);
    }
    case 'analysis': return analysis(d, ctx);
    case 'tangent': case 'normal': {
      if (sys?.k !== 'sys') return undefined;
      const x = ctx.scalar(d.atX);
      if (!finite(x)) return undefined;
      const y = ctx.call(d.source, x), slope = ctx.slope(d.source, x);
      if (!finite(y) || !finite(slope)) return undefined;
      const a = inPage(sys, x, y);
      const delta = d.op === 'normal' ? G.sub(sys.uy, G.mul(sys.ux, slope)) : G.add(sys.ux, G.mul(sys.uy, slope));
      return { k: 'line', s: { a, b: G.add(a, delta), ext: 'line' } };
    }
    case 'sample': {
      const [a, b] = d.range, n = Math.max(1, Math.min(5000, Math.floor(d.count)));
      return table(d.names, Array.from({ length: n }, (_, i) => {
        const x = a + (b - a) * i / Math.max(1, n - 1);
        return [x, ...d.expressions.map(e => numericCell(ctx.scalar(e, x)))];
      }));
    }
    case 'dataset': return table(d.names, d.rows);
    case 'residual': {
      const data = get(d.sources[0]);
      if (data?.k !== 'table') return undefined;
      return table(['x', '观测值', '拟合值', '残差'], data.rows.flatMap(row => {
        const x = rowNumber(row[d.xColumn]), y = rowNumber(row[d.yColumn]);
        if (!finite(x) || !finite(y)) return [];
        const v = ctx.call(d.sources[1], x);
        return [[x, y, numericCell(v), numericCell(finite(v) ? y - v : undefined)]];
      }));
    }
    case 'boundary': {
      const source = get(d.source);
      if (source?.k === 'poly') return { k: 'paths', paths: [[...source.pts, source.pts[0]]] };
      if (source?.k !== 'region') return undefined;
      const edges = new Map<string, Pt[]>();
      const key = (p: Pt) => p.x.toPrecision(11) + ',' + p.y.toPrecision(11);
      for (const cell of source.cells) for (const [i, a] of cell.entries()) {
        const b = cell[(i + 1) % cell.length], x = key(a), y = key(b);
        if (x === y) continue;
        const k = x < y ? x + '/' + y : y + '/' + x;
        if (!edges.delete(k)) edges.set(k, [a, b]);
      }
      return { k: 'paths', paths: [...edges.values()] };
    }
    case 'band': {
      if (sys?.k !== 'sys') return undefined;
      const analysis = ctx.mathDef(d.source);
      if (analysis?.op !== 'analysis' || analysis.method !== 'between') return undefined;
      const [f, g] = analysis.sources, [a, b] = analysis.range, cells: Pt[][] = [];
      const count = Math.min(4000, Math.max(20, d.count));
      const limits = [...new Set([a, ...ctx.breaks(f, a, b), ...(g === undefined ? [] : ctx.breaks(g, a, b)), b])].sort((x, y) => x - y);
      let area = 0;
      const values = (x: number) => {
        const y = ctx.call(f, x), z = g === undefined ? 0 : ctx.call(g, x);
        return finite(y) && finite(z) ? [Math.min(y, z), Math.max(y, z)] : undefined;
      };
      for (let j = 1; j < limits.length; j++) {
        const lo = limits[j - 1], hi = limits[j], samples = Math.max(1, Math.ceil(count * (hi - lo) / (b - a)));
        let x = lo, prev = values(x);
        for (let i = 1; i <= samples; i++) {
          const next = lo + (hi - lo) * i / samples, y = values(next);
          if (prev && y) {
            cells.push([inPage(sys, x, prev[0]), inPage(sys, next, y[0]), inPage(sys, next, y[1]), inPage(sys, x, prev[1])]);
            area += (next - x) * (prev[1] - prev[0] + y[1] - y[0]) / 2;
          }
          x = next; prev = y;
        }
      }
      return { k: 'region', cells, area, scale: Math.abs(G.cross(sys.ux, sys.uy)) };
    }
    case 'area': {
      const s = get(d.source);
      return number(s?.k === 'region' ? s.area : undefined);
    }
    case 'circle-tangent': {
      const a = p(d.sources[0]), circle = get(d.sources[1]);
      if (!a || circle?.k !== 'circle') return undefined;
      const { c, r } = circle.c, v = G.sub(a, c), distance = G.len(v);
      if (r <= G.EPS || distance < r - G.EPS) return undefined;
      // 圆上两支合并，保留第一支。移到圆外后第二支自动恢复。
      const onCircle = Math.abs(distance - r) <= G.EPS;
      if (onCircle && d.branch === 1) return undefined;
      const radial = G.mul(v, 1 / distance);
      const side = onCircle ? 0 : (d.branch === 1 ? -1 : 1) * Math.sqrt((distance - r) * (distance + r));
      const direction = G.add(G.mul(radial, -side), G.mul({ x: -radial.y, y: radial.x }, r));
      return { k: 'line', s: { a, b: G.add(a, direction), ext: 'line' } };
    }
    case 'common-tangent': {
      const a = get(d.sources[0]), b = get(d.sources[1]);
      if (a?.k !== 'circle' || b?.k !== 'circle') return undefined;
      const center = G.sub(b.c.c, a.c.c), distance = G.len(center);
      if (distance <= G.EPS) return undefined;
      const orientation = d.branch < 2 ? 1 : -1, relative = (a.c.r - orientation * b.c.r) / distance;
      if (Math.abs(relative) > 1 || d.branch % 2 === 1 && Math.abs(relative) === 1) return undefined;
      const u = G.mul(center, 1 / distance), v = { x: -u.y, y: u.x };
      const n = G.add(G.mul(u, relative), G.mul(v, (d.branch % 2 ? -1 : 1) * Math.sqrt(1 - relative ** 2)));
      const p = G.add(a.c.c, G.mul(n, a.c.r));
      return { k: 'line', s: { a: p, b: G.add(p, { x: -n.y, y: n.x }), ext: 'line' } };
    }
    case 'conic-equation': {
      const ellipse = ctx.mathDef(d.source);
      if (sys?.k !== 'sys' || ellipse?.op !== 'ellipse') return undefined;
      const [a, b] = ellipse.sources.map(p), length = ctx.scalar(ellipse.length);
      if (!a || !b || !finite(length)) return undefined;
      const radius = length / 2, c = G.dist(a, b) / 2, minor2 = (radius - c) * (radius + c);
      if (!(minor2 > 0)) return undefined;
      const axis = G.unit(G.sub(b, a)) ?? { x: 1, y: 0 }, normal = { x: -axis.y, y: axis.x };
      const off = G.sub(sys.origin, G.mid(a, b));
      const U = [G.dot(sys.ux, axis), G.dot(sys.uy, axis), G.dot(off, axis)];
      const V = [G.dot(sys.ux, normal), G.dot(sys.uy, normal), G.dot(off, normal)];
      const f = (n: number) => String(Number(n.toPrecision(7)));
      const linear = (p: number[]) => '(' + f(p[0]) + 'x + ' + f(p[1]) + 'y + ' + f(p[2]) + ')';
      return { k: 'text', text: linear(U) + '² / ' + f(radius * radius) + ' + ' + linear(V) + '² / ' + f(minor2) + ' = 1' };
    }
    case 'implicit-tangent': {
      const curve = ctx.mathDef(d.sources[0]), a = p(d.sources[1]);
      if (curve?.op !== 'implicit' || !a) return undefined;
      const system = get(curve.sys);
      if (system?.k !== 'sys') return undefined;
      const det = G.cross(system.ux, system.uy), delta = G.sub(a, system.origin);
      if (Math.abs(det) <= G.EPS) return undefined;
      const x = G.cross(delta, system.uy) / det, y = G.cross(system.ux, delta) / det;
      const step = 1e-5 * Math.max(1, Math.abs(x), Math.abs(y));
      const values = [ctx.scalar(curve.expression, x + step, y), ctx.scalar(curve.expression, x - step, y),
        ctx.scalar(curve.expression, x, y + step), ctx.scalar(curve.expression, x, y - step)];
      if (!values.every(finite)) return undefined;
      const dx = (values[0] - values[1]) / (2 * step), dy = (values[2] - values[3]) / (2 * step);
      const tangent = G.add(G.mul(system.ux, -dy), G.mul(system.uy, dx));
      if (G.len(tangent) < G.EPS) return undefined;
      const v = ctx.scalar(curve.expression, x, y);
      if (!finite(v) || Math.abs(v) > 0.025 * Math.hypot(dx, dy)) return undefined;
      return { k: 'line', s: { a, b: G.add(a, tangent), ext: 'line' } };
    }
    case 'ellipse-tangent': {
      const d0 = ctx.mathDef(d.sources[0]), a = p(d.sources[1]);
      const focus = d0?.op === 'ellipse' ? d0.sources.map(p) : undefined;
      if (!focus?.[0] || !focus[1] || !a || d0?.op !== 'ellipse') return undefined;
      const sum = ctx.scalar(d0.length);
      if (!finite(sum) || Math.abs(G.dist(a, focus[0]) + G.dist(a, focus[1]) - sum) > Math.max(.02, sum * .0001)) return undefined;
      const p0 = G.unit(G.sub(a, focus[0])), p1 = G.unit(G.sub(a, focus[1]));
      if (!p0 || !p1) return undefined;
      const n = G.add(p0, p1);
      if (G.len(n) <= G.EPS) return undefined;
      return { k: 'line', s: { a, b: G.add(a, { x: -n.y, y: n.x }), ext: 'line' } };
    }
    case 'coefficient': return number(fit(get(d.source), d.degree, d.xColumn, d.yColumn)?.[d.index]);
    case 'solutions': {
      const data = get(d.sources[0]);
      if (sys?.k !== 'sys' || data?.k !== 'table') return undefined;
      const asPoint = (row: TableCell[]) => {
        const x = rowNumber(row[0]), y = finite(x) ? ctx.call(d.sources[1], x) : undefined;
        return finite(x) && finite(y) ? point(inPage(sys, x, y)) : undefined;
      };
      if (d.row !== undefined) return data.rows[d.row] && asPoint(data.rows[d.row]);
      return { k: 'multi', items: data.rows.flatMap(row => { const p = asPoint(row); return p ? [p] : []; }) };
    }
    case 'scatter': {
      const rows = get(d.source);
      if (sys?.k !== 'sys' || rows?.k !== 'table') return undefined;
      const fromRow = (row: TableCell[]) => {
        const x = rowNumber(row[d.xColumn]), y = rowNumber(row[d.yColumn]);
        return finite(x) && finite(y) ? point(inPage(sys, x, y)) : undefined;
      };
      if (d.row !== undefined) return rows.rows[d.row] && fromRow(rows.rows[d.row]);
      return { k: 'multi', items: rows.rows.flatMap(row => { const value = fromRow(row); return value ? [value] : []; }) };
    }
    case 'ellipse': {
      const a = p(d.sources[0]), b = p(d.sources[1]), total = ctx.scalar(d.length);
      if (!a || !b || !finite(total) || total <= G.dist(a, b)) return undefined;
      const center = G.mul(G.add(a, b), 0.5), c = G.dist(a, b) / 2, major = total / 2, minor = Math.sqrt((major - c) * (major + c));
      const u = c > G.EPS ? G.mul(G.sub(b, a), 1 / (2 * c)) : { x: 1, y: 0 }, v = { x: -u.y, y: u.x };
      const parameters = Array.from({ length: 361 }, (_, i) => i / 360);
      return { k: 'paths', paths: [parameters.map(t => G.add(center, G.add(G.mul(u, major * Math.cos(G.TAU * t)), G.mul(v, minor * Math.sin(G.TAU * t)))))], parameters: [parameters] };
    }
    case 'point': return point(geometricPoint(d, ctx, p));
    case 'vector': {
      const line = (id: Id) => { const s = get(id); return s?.k === 'line' ? s.s : undefined; };
      const a = line(d.sources[0]), b = line(d.sources[1]);
      if (!a) return undefined;
      const u = G.sub(a.b, a.a), v = b && G.sub(b.b, b.a);
      const coordinates = (p: Pt) => {
        if (sys?.k !== 'sys') return { x: p.x * 2.54 / 96, y: -p.y * 2.54 / 96 };
        const det = G.cross(sys.ux, sys.uy);
        return Math.abs(det) > G.EPS ? { x: G.cross(p, sys.uy) / det, y: G.cross(sys.ux, p) / det } : undefined;
      };
      if (d.method === 'x' || d.method === 'y') return number(coordinates(u)?.[d.method]);
      if (!v) return undefined;
      let w: Pt;
      if (d.method === 'dot' || d.method === 'project') {
        const c = coordinates(u), e = coordinates(v);
        if (!c || !e) return undefined;
        const dot = G.dot(c, e);
        if (d.method === 'dot') return number(dot);
        const length2 = G.dot(e, e);
        if (!length2) return undefined;
        w = G.mul(v, dot / length2);
      } else w = d.method === 'sum' ? G.add(u, v) : G.sub(u, v);
      return { k: 'line', s: { a: a.a, b: G.add(a.a, w), ext: 'segment' } };
    }
    case 'sequence': {
      let x = ctx.scalar(d.start);
      if (!finite(x)) return undefined;
      const rows: TableCell[][] = [[0, x, 'undefined']];
      for (let i = 1; i <= Math.min(10000, d.count); i++) {
        const y = ctx.call(d.source, x);
        if (!finite(y)) { rows.push([i, 'undefined', 'undefined']); break; }
        const change = Math.abs(y - x);
        rows.push([i, y, change]); x = y;
        if (change <= d.tolerance) break;
      }
      return table(['n', 'xₙ', '变化量'], rows);
    }
  }
}

function analysis(d: Extract<MathDef, { op: 'analysis' }>, ctx: MathContext): Shape | undefined {
  const [lo, hi] = d.range, [a, b] = d.sources, eps = Math.max(1e-12, Math.min(0.01, d.tolerance));
  if (!(finite(lo) && finite(hi) && hi > lo)) return undefined;
  const raw = (x: number) => ctx.call(a, x);
  const second = (x: number) => b === undefined ? 0 : ctx.call(b, x);
  const f = (x: number) => { const u = raw(x), v = second(x); return finite(u) && finite(v) ? u - v : undefined; };
  const slope = (x: number) => ctx.slope(a, x);
  let coefficients = ctx.polynomial(a);
  const other = b === undefined ? [0] : ctx.polynomial(b);
  if (coefficients && other) {
    const p = coefficients;
    coefficients = Array.from({ length: Math.max(p.length, other.length) }, (_, i) => (p[i] ?? 0) - (other[i] ?? 0));
  } else coefficients = undefined;
  const breaks = [...ctx.breaks(a, lo, hi), ...(b === undefined ? [] : ctx.breaks(b, lo, hi))].sort((x, y) => x - y);
  const roots = (value: Scalar, poly?: Polynomial) => poly ? polynomialRoots(poly, lo, hi, eps) : approximateRoots(value, lo, hi, 1600, eps);
  if (d.method === 'roots' || d.method === 'inverse') {
    const target = d.target ? ctx.scalar(d.target) : 0;
    if (!finite(target)) return undefined;
    const g = (x: number) => { const y = f(x); return finite(y) ? y - target : undefined; };
    if (coefficients) coefficients[0] -= target;
    const all = coefficients?.every(v => v === 0);
    const rs = all ? [] : roots(g, coefficients).filter(x => finite(g(x)));
    if (d.branch !== undefined || d.method === 'inverse') return number(rs[d.branch ?? 0]);
    if (all) return table(['解集', '左端', '右端'], [[cellText('整个区间'), lo, hi]]);
    return table(['x', '残差', '覆盖'], rs.length ? rs.map(x => [x, Math.abs(g(x)!), cellText(coefficients ? '多项式区间分解' : '有限采样')])
      : [['undefined', 'undefined', cellText(coefficients ? '区间内无根' : '未检出根，区间未穷尽')]]);
  }
  if (d.method === 'extrema' || d.method === 'monotonic') {
    const p = ctx.polynomial(a), dp = p?.slice(1).map((c, i) => c * (i + 1));
    const cuts = [...new Set([lo, ...roots(slope, dp), ...breaks, hi])].sort((x, y) => x - y);
    if (d.method === 'monotonic') {
      return table(['左端', '右端', '区间趋势', '覆盖'], cuts.slice(1).map((right, i) => {
        const left = cuts[i], v = slope((left + right) / 2);
        return [left, right, cellText(!finite(v) ? '未判定' : v > eps ? '递增' : v < -eps ? '递减' : '平坦或未判定'), cellText(dp ? '多项式区间分解' : '有限采样')];
      }));
    }
    const candidates = cuts.flatMap((x, i) => {
      const v = raw(x);
      if (!finite(v)) return [];
      if (i === 0 || i === cuts.length - 1) return [[x, v, cellText('端点')]];
      const l = slope((cuts[i - 1] + x) / 2), r = slope((cuts[i + 1] + x) / 2);
      if (!finite(l) || !finite(r)) return [[x, v, cellText('待判定')]];
      return [[x, v, cellText(l > eps && r < -eps ? '极大' : l < -eps && r > eps ? '极小' : '驻点或分段点')]];
    });
    return d.branch === undefined ? table(['x', 'f(x)', '类型'], candidates) : number(rowNumber(candidates[d.branch]?.[0]));
  }
  const integrand = d.method === 'length' ? (x: number) => { const v = slope(x); return finite(v) ? Math.hypot(1, v) : undefined; }
    : d.method === 'between' ? (x: number) => { const v = f(x); return finite(v) ? Math.abs(v) : undefined; } : raw;
  const cuts = [...new Set([lo, ...breaks.filter(x => lo < x && x < hi), ...(d.method === 'between' ? roots(f, coefficients).filter(x => lo < x && x < hi) : []), hi])].sort((x, y) => x - y);
  let sum = 0;
  for (let i = 1; i < cuts.length; i++) {
    const value = integrate(integrand, cuts[i - 1], cuts[i], eps / (cuts.length - 1));
    if (!finite(value)) return undefined;
    sum += value;
  }
  return number(sum);
}

function integrate(f: Scalar, lo: number, hi: number, tolerance: number): number | undefined {
  const simpson = (h: number, a: number, m: number, b: number) => h * (a + 4 * m + b) / 6;
  let budget = 32000;
  const rec = (a: number, b: number, u: number, m: number, v: number, whole: number, tol: number, depth: number): number | undefined => {
    budget -= 2;
    if (budget < 0) return undefined;
    const c = (a + b) / 2, l = f((a + c) / 2), r = f((c + b) / 2);
    if (!finite(l) || !finite(r)) return undefined;
    const left = simpson(c - a, u, l, m), right = simpson(b - c, m, r, v), diff = left + right - whole;
    if (Math.abs(diff) <= 15 * tol) {
      // 五个等距样本可能恰好全在波峰或零点，用三点高斯求积独立核对。
      budget -= 2;
      if (budget < 0) return undefined;
      const offset = (b - a) * Math.sqrt(3 / 5) / 2;
      const low = f(c - offset), high = f(c + offset);
      if (!finite(low) || !finite(high)) return undefined;
      const gauss = (b - a) * (5 * (low + high) + 8 * m) / 18;
      const estimate = left + right + diff / 15;
      if (Math.abs(gauss - estimate) <= tol) return estimate;
    }
    if (!depth) return undefined;
    const x = rec(a, c, u, l, m, left, tol / 2, depth - 1), y = rec(c, b, m, r, v, right, tol / 2, depth - 1);
    return finite(x) && finite(y) ? x + y : undefined;
  };
  const a = f(lo), b = f(hi), m = f((lo + hi) / 2);
  return finite(a) && finite(b) && finite(m) ? rec(lo, hi, a, m, b, simpson(hi - lo, a, m, b), tolerance, 16) : undefined;
}

function fit(shape: Shape | undefined, degree: number, xColumn: number, yColumn: number): number[] | undefined {
  if (shape?.k !== 'table') return undefined;
  const rows = shape.rows.flatMap(row => {
    const x = rowNumber(row[xColumn]), y = rowNumber(row[yColumn]);
    return finite(x) && finite(y) ? [{ x, y }] : [];
  });
  if (rows.length < degree + 1) return undefined;
  const center = rows.reduce((s, p) => s + p.x / rows.length, 0);
  const scale = rows.reduce((s, p) => Math.max(s, Math.abs(p.x - center)), 0);
  if (scale === 0) return undefined;
  const n = degree + 1, matrix = Array.from({ length: n }, () => Array<number>(n + 1).fill(0));
  for (const { x, y } of rows) {
    const u = (x - center) / scale;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) matrix[i][j] += u ** (i + j);
      matrix[i][n] += y * u ** i;
    }
  }
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(matrix[j][i]) > Math.abs(matrix[pivot][i])) pivot = j;
    [matrix[i], matrix[pivot]] = [matrix[pivot], matrix[i]];
    if (Math.abs(matrix[i][i]) < 1e-12) return undefined;
    const denom = matrix[i][i];
    matrix[i] = matrix[i].map(v => v / denom);
    for (let j = 0; j < n; j++) if (j !== i) {
      const factor = matrix[j][i];
      matrix[j] = matrix[j].map((v, k) => v - factor * matrix[i][k]);
    }
  }
  const [a, b, c = 0] = matrix.map(row => row[n]), quadratic = c / (scale * scale);
  return [a - b * center / scale + quadratic * center * center, b / scale - 2 * quadratic * center, quadratic];
}

function geometricPoint(d: Extract<MathDef, { op: 'point' }>, ctx: MathContext, p: (id: Id) => Pt | undefined): Pt | undefined {
  const [i, j, k] = d.sources, a = p(i), b = p(j), c = p(k);
  if (!a) return undefined;
  if (d.method === 'foot') {
    const line = ctx.get(j);
    if (line?.k !== 'line') return undefined;
    const t = G.projectParam(line.s, a);
    return finite(t) ? G.add(line.s.a, G.mul(G.sub(line.s.b, line.s.a), t)) : undefined;
  }
  if (d.method === 'tangent-circle') {
    const circle = ctx.get(j);
    if (circle?.k !== 'circle') return undefined;
    const { c, r } = circle.c, v = G.sub(a, c), n = G.dot(v, v);
    if (n === 0 || r <= G.EPS) return undefined;
    if (Math.abs(Math.sqrt(n) - r) <= G.EPS) return a;
    if (n < r * r) return undefined;
    return G.add(c, G.add(G.mul(v, r * r / n), G.mul({ x: -v.y, y: v.x }, (d.branch === 1 ? -1 : 1) * r * Math.sqrt(n - r * r) / n)));
  }
  if (!b) return undefined;
  if (d.method === 'ratio' || d.method === 'rotate-offset') {
    const t = d.amount && ctx.scalar(d.amount);
    if (!finite(t)) return undefined;
    if (d.method === 'ratio') return G.add(a, G.mul(G.sub(b, a), t));
    return G.rotatePt(b, a, t * Math.PI / 180);
  }
  if (!c) return undefined;
  if (d.method === 'centroid') return G.mul(G.add(G.add(a, b), c), 1 / 3);
  if (Math.abs(G.cross(G.sub(b, a), G.sub(c, a))) <= G.EPS) return undefined;
  if (d.method === 'incenter') {
    const u = G.dist(b, c), v = G.dist(c, a), w = G.dist(a, b);
    return G.mul(G.add(G.add(G.mul(a, u), G.mul(b, v)), G.mul(c, w)), 1 / (u + v + w));
  }
  const circle = G.circleThrough3(a, b, c);
  return d.method === 'circumcenter' ? circle?.c : circle && G.sub(G.add(G.add(a, b), c), G.mul(circle.c, 2));
}

function implicit(d: Extract<MathDef, { op: 'implicit' | 'inequality' | 'region' }>, ctx: MathContext, sys: System): Shape | undefined {
  const [x0, x1, y0, y1] = d.bounds, n = Math.max(12, Math.min(220, Math.floor(d.resolution)));
  if (!(x1 > x0 && y1 > y0)) return undefined;
  const score = (p: Pt) => {
    if (d.op !== 'region') {
      const v = ctx.scalar(d.expression, p.x, p.y);
      return v === undefined ? NaN : d.op === 'inequality' ? (v ? 1 : -1) : v;
    }
    const q = inPage(sys, p.x, p.y);
    const [a, b] = d.sources.map(id => contains(ctx.get(id), q));
    if (a === undefined || b === undefined) return NaN;
    return (d.mode === 'union' ? a || b : d.mode === 'intersection' ? a && b : a && !b) ? 1 : -1;
  };
  const grid = Array.from({ length: n + 1 }, (_, j) => Array.from({ length: n + 1 }, (_, i) => {
    const p = { x: x0 + (x1 - x0) * i / n, y: y0 + (y1 - y0) * j / n };
    return { p, v: score(p) };
  }));
  const shapes: Pt[][] = [];
  const cross = (a: { p: Pt; v: number }, b: { p: Pt; v: number }) => G.add(a.p, G.mul(G.sub(b.p, a.p), a.v / (a.v - b.v)));
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = grid[j][i], b = grid[j][i + 1], c = grid[j + 1][i + 1], e = grid[j + 1][i];
    for (const tri of [[a, b, c], [a, c, e]]) {
      if (tri.some(v => !finite(v.v))) continue;
      const output: Pt[] = [];
      for (const [index, u] of tri.entries()) {
        const v = tri[(index + 1) % 3];
        if (d.op === 'implicit' ? u.v === 0 && v.v !== 0 : u.v >= 0) output.push(u.p);
        if (u.v * v.v < 0) output.push(cross(u, v));
        if (d.op === 'implicit' && u.v === 0 && v.v === 0 && tri[(index + 2) % 3].v !== 0) output.push(u.p);
      }
      if (d.op === 'implicit' ? output.length === 2 : output.length >= 3) shapes.push(output);
    }
  }
  const paths = shapes.map(path => path.map(p => inPage(sys, p.x, p.y)));
  if (d.op === 'implicit') return { k: 'paths', paths };
  return { k: 'region', cells: paths, area: shapes.reduce((sum, p) => sum + G.polygonArea(p), 0), scale: Math.abs(G.cross(sys.ux, sys.uy)) };
}

export function contains(s: Shape | undefined, p: Pt): boolean | undefined {
  switch (s?.k) {
    case 'circle': return G.dist(s.c.c, p) <= s.c.r;
    case 'disk': return G.dist(s.c, p) <= s.r;
    case 'poly': return G.inPolygon(p, s.pts);
    case 'sector': {
      const delta = G.sub(p, s.c), distance = G.len(delta);
      if (distance > s.r) return false;
      if (!s.segment) return distance <= G.EPS || G.arcIncludesDirection(s, p);
      const middle = s.a0 + s.sweep / 2;
      return delta.x * Math.cos(middle) - delta.y * Math.sin(middle) >= s.r * Math.cos(s.sweep / 2) - G.EPS;
    }
    case 'region': return inCells(s.cells, p);
    default: return undefined;
  }
}
