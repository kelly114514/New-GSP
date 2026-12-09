/** 参数颜色变换：分量归一化、灰度、RGB、HSV 和单参数光谱。 */
import type { Results } from './engine';
import type { Def, Obj } from './model';
type Coloring = Extract<Def, { k: 'colorize' }>;
export function parameterColor(d: Coloring, values: number[]): string | undefined {
  if (!values.every(Number.isFinite) || d.to === d.from) return undefined;
  const normalize = (v: number) => {
    const t = (v - d.from) / (d.to - d.from);
    if (d.cycle === 'none') return Math.max(0, Math.min(1, t));
    if (d.cycle === 'one') return t - Math.floor(t);
    const p = ((t % 2) + 2) % 2; return p <= 1 ? p : 2 - p;
  };
  const v = values.map(normalize);
  let rgb: number[];
  // RGB、HSV 的三个参数在文件里按 [B, G, R]、[V, S, H] 的顺序存放（原版夹具 reference/raw/runtime/color_fixture.ts：
  // 参数 (1,0,0) 的 RGB 显示为纯蓝，(0.333,1,1) 的 HSV 显示为 (84,0,0)；棋盘.gsp 截图的红绿两色同理）
  if (d.mode === 'gray') rgb = [v[0], v[0], v[0]];
  else if (d.mode === 'rgb') rgb = [v[2], v[1], v[0]];
  else if (d.mode === 'hsv') {
    const [V, S, H] = v;
    const h = (H % 1) * 6, c = S * V, x = c * (1 - Math.abs(h % 2 - 1)), m = V - c;
    rgb = (h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x]).map(n => n + m);
  } else {
    const w = 3850 + 2900 * v[0], rise = (n: number) => 1 - n * n;
    rgb = w < 4400 ? [(4400 - w) / 600, 0, 1]
      : w < 5100 ? [0, rise((5100 - w) / 700), rise((w - 4400) / 700)]
      : w < 6450 ? [rise((6450 - w) / 1350), rise((w - 5100) / 1350), 0] : [1, 0, 0];
  }
  return `#${rgb.map(n => Math.max(0, Math.min(255, Math.round(n * 255))).toString(16).padStart(2, '0')).join('')}`;
}

/** 对象显示用的颜色，优先取求值时计算的着色。 */
export function objectColor(o: Obj, results: Results): string {
  const computed = results.get(o.id)?.color;
  if (computed) return computed;
  const cb = o.colorBy;
  if (!cb) return o.style.color;
  const s = results.get(cb.param)?.shape;
  if (s?.k !== 'num' || cb.to === cb.from) return o.style.color;
  let u = (s.q.v - cb.from) / (cb.to - cb.from);
  if (cb.cycle === 'none') u = Math.min(1, Math.max(0, u));
  else if (cb.cycle === 'one') u -= Math.floor(u);
  else { const w = ((u % 2) + 2) % 2; u = w <= 1 ? w : 2 - w; }
  if (cb.mode === 'gray') { const g = Math.round(u * 255); return `rgb(${g},${g},${g})`; }
  return `hsl(${Math.round(u * 300)},85%,45%)`;
}
