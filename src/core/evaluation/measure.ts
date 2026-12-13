/** 长度、数值、坐标和角度度量。 */
import * as G from '../geom';
import { CM, q, type Q } from '../expr';
import { byId, type Def, type Page } from '../model';
import { BISECTOR_PARAMETER_SCALE, projectToPath } from './path';
import {
  angleMeasure,
  circleOf,
  isCirc,
  isLine,
  markedSweep,
  OK,
  pointOf,
  sh,
  signedRatio,
  straightOf,
  toSys,
  UNDEF,
  type EvalCtx,
  type Get,
  type Result,
} from './values';

const measureNum = (v: number | undefined, u: Q['u'] = 'none'): Result => (v === undefined || !Number.isFinite(v) ? UNDEF : OK({ k: 'num', q: q(v, u) }));
const measureCm = (px: number) => px / CM;
export function evalMeasure(d: Extract<Def, { k: 'measure' }>, get: Get, page: Page, angleUnit: EvalCtx['angleUnit'] = 'deg'): Result {
  const num = measureNum, cm = measureCm;
  const [r0, r1, r2] = d.refs;
  switch (d.m) {
    case 'length': { const s = straightOf(get, r0); return num(s && cm(G.dist(s.a, s.b)), 'distance'); }
    case 'distance': {
      const a = pointOf(get, r0); if (!a) return UNDEF;
      const b = pointOf(get, r1);
      if (b) return num(cm(G.dist(a, b)), 'distance');
      const l = straightOf(get, r1); return num(l && cm(G.dist(a, G.pointAt(l, G.projectParam({ ...l, ext: 'line' }, a) ?? 0))), 'distance');
    }
    case 'perimeter': {
      const s = sh(get, r0);
      if (s?.k === 'poly') return num(cm(G.polygonPerimeter(s.pts)), 'distance');
      if (s?.k === 'disk') return num(cm(G.TAU * s.r), 'distance');
      if (s?.k !== 'sector') return UNDEF;
      const sweep = Math.abs(s.sweep), sides = s.segment ? 2 * Math.sin(sweep / 2) : 2;
      return num(cm(s.r * (sides + sweep)), 'distance');
    }
    case 'circumference': { const c = circleOf(get, r0); return num(c && cm(G.TAU * c.r), 'distance'); }
    case 'angle': {
      const a = pointOf(get, r0), v = pointOf(get, r1), b = pointOf(get, r2);
      const deg = a && v && b ? angleMeasure(a, v, b) : undefined;
      if (deg === undefined) return UNDEF;
      const signed = deg > 180 ? deg - 360 : deg;
      return num(angleUnit === 'deg' ? Math.abs(signed) : signed, 'angle');
    }
    case 'markedangle': {
      const mark = byId(page, r0)?.def;
      const deg = mark?.k === 'angle-mark' ? markedSweep(mark, get) : undefined;
      return num(deg === undefined || angleUnit !== 'deg' ? deg : Math.abs(deg), 'angle');
    }
    case 'area': {
      const s = sh(get, r0);
      if (s?.k === 'region') return num(s.area * s.scale / (CM * CM));
      if (s?.k === 'poly') return num(G.polygonArea(s.pts) / (CM * CM), 'none');
      if (s?.k === 'disk') return num((Math.PI * s.r * s.r) / (CM * CM));
      if (s?.k === 'circle') return num((Math.PI * s.c.r * s.c.r) / (CM * CM));
      if (s?.k === 'sector') { const sweep = Math.abs(s.sweep); return num((s.r * s.r * (s.segment ? sweep - Math.sin(sweep) : sweep)) / 2 / (CM * CM)); }
      return UNDEF;
    }
    case 'arcangle': case 'arclength': {
      let sweepA: number | undefined, r: number | undefined;
      if (d.refs.length === 3) { const c = circleOf(get, r0), a = pointOf(get, r1), b = pointOf(get, r2); if (c && a && b) { sweepA = G.sweep(G.angleOf(c.c, a), G.angleOf(c.c, b)); r = c.r; } }
      else { const s = sh(get, r0); if (s?.k === 'arc') { sweepA = Math.abs(s.sweep); r = s.r; } }
      if (sweepA === undefined || r === undefined) return UNDEF;
      return d.m === 'arcangle' ? num((sweepA * 180) / Math.PI, 'angle') : num(cm(r * sweepA), 'distance');
    }
    case 'radius': { const c = circleOf(get, r0); return num(c && cm(c.r), 'distance'); }
    case 'ratio': {
      // 三点：AC 在 AB 方向上的有向比。原版 example-36.gsp 用 O、单位点、x 轴上的点之比画正态曲线，原版左右两半对称，
      // 说明点在 O 左侧时比为负。
      if (d.refs.length === 3) return num(signedRatio(pointOf(get, r0), pointOf(get, r1), pointOf(get, r2)));
      const a = straightOf(get, r0), b = straightOf(get, r1); const lb = b && G.dist(b.a, b.b); return num(a && lb ? G.dist(a.a, a.b) / lb : undefined); }
    case 'pointvalue': {
      const p = pointOf(get, r0); const path = sh(get, r1); if (!p || !path) return UNDEF;
      const pr = projectToPath(path, p);
      const scale = byId(page, r1)?.def.k === 'bisect' ? BISECTOR_PARAMETER_SCALE : 1;
      if (!pr) {
        // 路径退化（如长度为 0 的线段）时，路径上的点仍取它自己的路径参数（圆柱 圆锥 圆台的形成.gsp 的圆锥面）
        const own = byId(page, r0)?.def;
        return own?.k === 'onpath' && own.path === r1 && own.edge === undefined && !own.abs && path.k !== 'circle' && Number.isFinite(own.t) ? num(own.t / scale) : UNDEF;
      }
      return num(path.k === 'circle' ? ((((pr.t % G.TAU) + G.TAU) % G.TAU) / G.TAU) : pr.t / scale);
    }
    case 'abscissa': case 'ordinate': {
      const p = pointOf(get, r0), s = sh(get, r1); if (!p || s?.k !== 'sys') return UNDEF;
      const c = toSys(s, p); return num(c && (d.m === 'abscissa' ? c.x : c.y));
    }
    case 'coords': { const p = pointOf(get, r0), s = sh(get, r1); if (!p || s?.k !== 'sys') return UNDEF; const c = toSys(s, p); return c ? OK({ k: 'coords', x: c.x, y: c.y }) : UNDEF; }
    case 'coordradius': case 'coordangle': {
      const p = pointOf(get, r0), s = sh(get, r1), c = p && s?.k === 'sys' ? toSys(s, p) : undefined;
      if (!c) return UNDEF;
      // 原点处的极角按 0 计（等高线试验.gsp 等的原版画面里依赖它的数值都有定义）。
      return d.m === 'coordradius' ? num(Math.hypot(c.x, c.y)) : num(Math.hypot(c.x, c.y) < G.EPS ? 0 : (Math.atan2(c.y, c.x) * 180 / Math.PI + 360) % 360, 'angle');
    }
    case 'coorddist': {
      const a = pointOf(get, r0), b = pointOf(get, r1), s = sh(get, r2); if (!a || !b || s?.k !== 'sys') return UNDEF;
      const ca = toSys(s, a), cb = toSys(s, b); return num(ca && cb && Math.hypot(ca.x - cb.x, ca.y - cb.y));
    }
    case 'slope': {
      const l = straightOf(get, r0), s = sh(get, r1); if (!l || s?.k !== 'sys') return UNDEF;
      const ca = toSys(s, l.a), cb = toSys(s, l.b); if (!ca || !cb || Math.abs(cb.x - ca.x) < 1e-12) return UNDEF;
      return num((cb.y - ca.y) / (cb.x - ca.x));
    }
    case 'equation': {
      const sp = sh(get, r0), s = sh(get, r1); if (s?.k !== 'sys') return UNDEF;
      if (isLine(sp)) {
        const ca = toSys(s, sp.s.a), cb = toSys(s, sp.s.b); if (!ca || !cb) return UNDEF;
        const dx = cb.x - ca.x, dy = cb.y - ca.y;
        if (Math.abs(dx) < 1e-12) return OK({ k: 'text', text: `x = ${fmt(ca.x)}`, eq: { kind: 'line', vertical: true, m: 0, b: 0, x: ca.x } });
        const m = dy / dx, b0 = ca.y - m * ca.x;
        return OK({ k: 'text', text: `y = ${fmt(m)}x ${b0 < 0 ? '-' : '+'} ${fmt(Math.abs(b0))}`, eq: { kind: 'line', vertical: false, m, b: b0, x: 0 } });
      }
      if (isCirc(sp)) {
        const c = toSys(s, sp.c.c); if (!c) return UNDEF;
        const a = G.dot(s.ux, s.ux), b = 2 * G.dot(s.ux, s.uy), c2 = G.dot(s.uy, s.uy);
        if (Math.abs(a - c2) > a * 1e-12 || Math.abs(b) > a * 1e-12) {
          const x = '(x ' + (c.x < 0 ? '+ ' : '− ') + fmt(Math.abs(c.x)) + ')';
          const y = '(y ' + (c.y < 0 ? '+ ' : '− ') + fmt(Math.abs(c.y)) + ')';
          const mixed = Math.abs(b) <= a * 1e-12 ? '' : (b < 0 ? ' − ' : ' + ') + Number((Math.abs(b) / a).toPrecision(10)) + x + y;
          return OK({ k: 'text', text: x + '²' + mixed + ' + ' + Number((c2 / a).toPrecision(10)) + y + '² = ' + Number((sp.c.r ** 2 / a).toPrecision(10)) });
        }
        const r = sp.c.r / Math.hypot(s.ux.x, s.ux.y);
        return OK({ k: 'text', text: `(x ${c.x < 0 ? '+' : '-'} ${fmt(Math.abs(c.x))})² + (y ${c.y < 0 ? '+' : '-'} ${fmt(Math.abs(c.y))})² = ${fmt(r * r)}`, eq: { kind: 'circle', cx: c.x, cy: c.y, r } });
      }
      return UNDEF;
    }
  }
}
const fmt = (v: number) => v.toFixed(2);
