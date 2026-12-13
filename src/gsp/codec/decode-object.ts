/** 按原版方法和类型识别对象定义。 */
import { BISECTOR_PARAMETER_SCALE } from '../../core/engine';
import { CM } from '../../core/expr';
import type { Def, Id } from '../../core/model';
import { exactPixels, upx } from './binary';
import type { RawObj } from './parse';

type Mk = (r: RawObj, p: (i: number) => Id) => Def | undefined;
/** 旋转/极坐标平移的记录里同时有 −sinθ、cosθ 和角度字段：较老的课件把角度字段写成弧度，所以以 sin/cos 为准校验，不符时取 sin/cos 的角度（度）。 */
function angleDeg(v: DataView): number {
  const field = v.getFloat64(20, true), sc = (Math.atan2(-v.getFloat64(4, true), v.getFloat64(12, true)) * 180) / Math.PI;
  const diff = ((field - sc) % 360 + 540) % 360 - 180;
  return Math.abs(diff) < 1e-6 ? field : sc;
}

/** 迭代（方法 76：次数存在记录里；89：次数取自第一个父对象）。2314：[u16 0][u16 到随机位置][u16 只显示最终迭代][u16 前像数 P][u16 映射数 M][u16 0][u32 盐][u32 次数][u32 0]；
 *  父对象 = [次数对象] + 前像×P + 初象×(P×M，按映射排) + 目标和初象依赖的那部分后代。 */
const decodeIterate: Mk = (r, p) => {
  if (r.cat !== 14 || r.kind !== 64 || !r.d2314 || r.d2314.byteLength < 20) return undefined;
  const dv = new DataView(r.d2314.buffer, r.d2314.byteOffset, r.d2314.byteLength);
  const fin = dv.getUint16(4, true), P = dv.getUint16(6, true), M = dv.getUint16(8, true), lead = r.method === 89 ? 1 : 0;
  // 偏移 2 的 u16 为 1：对话框“到随机位置”，前像中的路径点每层取随机位置（谢氏（随机）.gsp、IFS-五角繁星的三种作法.gsp）
  const random = dv.getUint16(2, true);
  if (fin > 1 || random > 1 || P < 1 || M < 1 || r.parents.length < lead + P + P * M) return undefined;
  const at = (a: number, n: number) => Array.from({ length: n }, (_, i) => p(a + i));
  const maps = Array.from({ length: M }, (_, j) => at(lead + P + j * P, P));
  return { k: 'iterate', pre: at(lead, P), maps, body: at(lead + P + P * M, r.parents.length - lead - P - P * M), depth: lead ? { param: p(0) } : { fixed: dv.getUint32(16, true) }, ...(fin ? { finalOnly: true } : {}), ...(random ? { random: true } : {}), salt: dv.getUint32(12, true) };
};
export const DECODERS: Record<number, Mk> = {
  0: r => (r.pos ? { k: 'free', x: r.pos[0], y: r.pos[1] } : undefined),
  1: (r, p) => (r.parents.length === 1 ? { k: 'mid', seg: p(0) } : undefined),
  2: (r, p) => (r.cat === 2 && r.parents.length === 2 ? { k: 'seg', a: p(0), b: p(1) } : undefined),
  63: (r, p) => (r.parents.length === 2 ? { k: 'line', a: p(0), b: p(1) } : undefined),
  64: (r, p) => (r.parents.length === 2 ? { k: 'ray', a: p(0), b: p(1) } : undefined),
  3: (r, p) => (r.parents.length === 2 ? { k: 'circle', c: p(0), p: p(1) } : undefined),
  4: (r, p) => (r.parents.length === 2 && r.cat === 3 ? { k: 'circle-seg', c: p(0), seg: p(1) } : undefined),
  5: (r, p) => (r.parents.length === 2 ? { k: 'perp', pt: p(0), line: p(1) } : undefined),
  6: (r, p) => (r.parents.length === 2 ? { k: 'parallel', pt: p(0), line: p(1) } : undefined),
  7: (r, p) => (r.parents.length === 3 ? { k: 'bisect', a: p(0), v: p(1), b: p(2) } : undefined),
  8: (r, p) => (r.cat === 4 && r.parents.length >= 3 ? { k: 'poly', pts: r.parents.map((_, i) => p(i)) } : undefined),
  98: (r, p) => (r.parents.length === 2 && r.p3 && r.p3.byteLength >= 8 ? { k: 'inter', a: p(0), b: p(1), branch: r.p3.getUint32(4, true) } : undefined),
  9: (r, p) => (r.parents.length === 2 ? { k: 'inter', a: p(0), b: p(1), branch: 0 } : undefined),
  93: (r, p) => (r.cat === 1 && r.kind === 45 && r.parents.length === 2 ? { k: 'inter', a: p(0), b: p(1), branch: 0 } : undefined),
  10: (r, p) => (r.cat === 5 && r.parents.length === 1 ? { k: 'circle-int', circle: p(0) } : undefined),
  11: (r, p) => (r.parents.length === 2 ? { k: 'inter', a: p(0), b: p(1), branch: 0 } : undefined),
  12: (r, p) => (r.parents.length === 2 ? { k: 'inter', a: p(0), b: p(1), branch: 1 } : undefined),
  13: (r, p) => (r.parents.length === 2 ? { k: 'inter', a: p(0), b: p(1), branch: 0 } : undefined),
  14: (r, p) => (r.parents.length === 2 ? { k: 'inter', a: p(0), b: p(1), branch: 1 } : undefined),
  69: (r, p) => (r.parents.length === 3 && r.cat === 1 && r.kind === 56 ? { k: 'plotxy', x: p(0), y: p(1), sys: p(2) } : undefined),
  70: (r, p) => (r.parents.length === 3 && r.cat === 1 && r.kind === 56 ? { k: 'plotxy', x: p(0), y: p(1), sys: p(2), polar: true } : undefined),
  68: (r, p) => (r.parents.length === 1 && r.cat === 1 && r.kind === 56 && r.p3 && r.p3.byteLength >= 20 ? { k: 'plotfix', sys: p(0), x: r.p3.getFloat64(4, true) * Math.cos(r.p3.getFloat64(12, true)), y: r.p3.getFloat64(4, true) * Math.sin(r.p3.getFloat64(12, true)) } : undefined),
  123: (r, p) => (r.parents.length === 1 && r.cat === 1 && r.kind === 56 && r.p3 && r.p3.byteLength >= 12 ? { k: 'pointval', path: p(0), fixed: r.p3.getFloat64(4, true) } : undefined),
  109: (r, p) => (r.parents.length === 2 && r.cat === 1 && r.kind === 56 ? { k: 'axispt', axis: 'y', value: p(0), sys: p(1) } : undefined),
  110: (r, p) => (r.parents.length === 2 && r.cat === 1 && r.kind === 56 ? { k: 'axispt', axis: 'x', value: p(0), sys: p(1) } : undefined),
  95: (r, p) => (r.parents.length === 2 && r.cat === 1 && r.kind === 56 ? { k: 'pointval', path: p(1), value: p(0) } : undefined),
  67: (r, p) => (r.parents.length === 1 && r.cat === 1 && r.kind === 56 && r.p3 && r.p3.byteLength >= 20 ? { k: 'plotfix', sys: p(0), x: r.p3.getFloat64(4, true), y: r.p3.getFloat64(12, true) } : undefined),
  15: (r, p) => {
    if (r.parents.length !== 1 || !r.p3 || r.p3.byteLength < 4) return undefined;
    const pt = r.p3.getUint16(2, true);
    if (pt === 28 && r.p3.byteLength >= 20) return { k: 'onpath', path: p(0), t: Math.atan2(r.p3.getFloat64(12, true), r.p3.getFloat64(4, true)) };   // (cosθ, sinθ)，θ 为数学方向：实测点在圆心正上方时第二分量 +1
    if ([12, 13, 14].includes(pt) && r.p3.byteLength >= 12) return { k: 'onpath', path: p(0), t: r.p3.getFloat64(4, true) };
    if (pt === 44 && r.p3.byteLength === 12) return { k: 'onpath', path: p(0), t: r.p3.getFloat64(4, true) * BISECTOR_PARAMETER_SCALE };
    if ((pt === 46 || pt === 47) && r.p3.byteLength >= 12) return { k: 'onpath', path: p(0), t: r.p3.getFloat64(4, true) - 0.5 };   // 垂线/平行线：模型里 t=0 在所过的点，沿参照线向量（垂线转 90°）走 t 倍
    if (pt === 67 && r.p3.byteLength >= 12) return { k: 'onpath', path: p(0), t: r.p3.getFloat64(4, true) };
    if (pt === 16 && r.p3.byteLength >= 20) return { k: 'onpath', path: p(0), t: Math.atan2(-r.p3.getFloat64(12, true), r.p3.getFloat64(4, true)) };
    if ([42, 58, 90, 99].includes(pt) && r.p3.byteLength === 12) return { k: 'onpath', path: p(0), t: r.p3.getFloat64(4, true) };
    return undefined;
  },
  16: (r, p) => (r.parents.length === 3 ? { k: 'translate', src: p(0), by: { mode: 'vector', from: p(1), to: p(2) } } : undefined),
  17: (r, p) => (r.parents.length === 1 && r.p3 && r.p3.byteLength >= 52 ? { k: 'translate', src: p(0), by: { mode: 'rect', dx: r.p3.getFloat64(4, true) / CM, dy: r.p3.getFloat64(24, true) / CM, ...exactPixels('dxPx', r.p3.getFloat64(4, true)), ...exactPixels('dyPx', r.p3.getFloat64(24, true)) } } : undefined),   // 记录同时有像素值和显示值；显示值的单位可能是厘米、英寸或像素，只有像素值可靠
  18: (r, p) => (r.parents.length === 2 && r.p3 && r.p3.byteLength >= 20 ? { k: 'translate', src: p(0), by: { mode: 'rect', dx: r.p3.getFloat64(4, true) / CM, dy: 0, ...exactPixels('dxPx', r.p3.getFloat64(4, true)), dyBy: p(1) } } : undefined),
  19: (r, p) => (r.parents.length === 2 && r.p3 && r.p3.byteLength >= 20 ? { k: 'translate', src: p(0), by: { mode: 'rect', dx: 0, dy: r.p3.getFloat64(4, true) / CM, ...exactPixels('dyPx', r.p3.getFloat64(4, true)), dxBy: p(1) } } : undefined),
  20: (r, p) => (r.parents.length === 3 ? { k: 'translate', src: p(0), by: { mode: 'rect', dx: 0, dy: 0, dxBy: p(1), dyBy: p(2) } } : undefined),
  21: (r, p) => (r.parents.length === 1 && r.p3 && r.p3.byteLength >= 60 ? { k: 'translate', src: p(0), by: { mode: 'polar', angle: { fixed: angleDeg(r.p3) }, dist: { fixed: r.p3.getFloat64(32, true) / CM }, ...exactPixels('distPx', r.p3.getFloat64(32, true)) } } : undefined),
  27: (r, p) => (r.parents.length === 2 && r.p3 && r.p3.byteLength >= 28 ? { k: 'rotate', src: p(0), center: p(1), angle: { mode: 'fixed', deg: angleDeg(r.p3) } } : undefined),
  29: (r, p) => (r.parents.length === 3 ? { k: 'rotate', src: p(0), center: p(1), angle: { mode: 'value', m: p(2) } } : undefined),
  28: (r, p) => (r.parents.length === 5 ? { k: 'rotate', src: p(0), center: p(1), angle: { mode: 'marked', a: p(2), v: p(3), b: p(4) } } : undefined),
  22: (r, p) => (r.parents.length === 4 && r.p3 && r.p3.byteLength >= 20 ? { k: 'translate', src: p(0), by: { mode: 'polar', dist: { fixed: r.p3.getFloat64(4, true) / CM }, ...exactPixels('distPx', r.p3.getFloat64(4, true)), angle: { pts: [p(1), p(2), p(3)] } } } : undefined),
  24: (r, p) => (r.parents.length === 2 && r.p3 && r.p3.byteLength >= 28 ? { k: 'translate', src: p(0), by: { mode: 'polar', dist: { m: p(1) }, angle: { fixed: angleDeg(r.p3) } } } : undefined),
  23: (r, p) => (r.parents.length === 2 && r.p3?.byteLength === 28 ? { k: 'translate', src: p(0), by: { mode: 'polar', dist: { fixed: r.p3.getFloat64(4, true) / CM }, ...exactPixels('distPx', r.p3.getFloat64(4, true)), angle: { m: p(1) } } } : undefined),
  25: (r, p) => (r.parents.length === 5 ? { k: 'translate', src: p(0), by: { mode: 'polar', dist: { m: p(4) }, angle: { pts: [p(1), p(2), p(3)] } } } : undefined),
  26: (r, p) => (r.parents.length === 3 ? { k: 'translate', src: p(0), by: { mode: 'polar', dist: { m: p(2) }, angle: { m: p(1) } } } : undefined),
  117: (r, p) => (r.parents.length === 2 && r.p3?.byteLength === 28 ? { k: 'translate', src: p(0), by: { mode: 'polar', dist: { fixed: r.p3.getFloat64(4, true) / CM }, ...exactPixels('distPx', r.p3.getFloat64(4, true)), angle: { m: p(1), marker: true } } } : undefined),
  118: (r, p) => (r.parents.length === 3 ? { k: 'translate', src: p(0), by: { mode: 'polar', dist: { m: p(2) }, angle: { m: p(1), marker: true } } } : undefined),
  33: (r, p) => (r.parents.length === 3 ? { k: 'dilate', src: p(0), center: p(1), ratio: { mode: 'value', m: p(2) } } : undefined),
  30: (r, p) => (r.parents.length === 2 && r.p3 && r.p3.byteLength >= 12 ? { k: 'dilate', src: p(0), center: p(1), ratio: { mode: 'fixed', num: r.p3.getFloat64(4, true), den: 1 } } : undefined),
  32: (r, p) => (r.parents.length === 5 ? { k: 'dilate', src: p(0), center: p(1), ratio: { mode: 'marked', a: p(2), b: p(3), c: p(4) } } : undefined),
  31: (r, p) => (r.parents.length === 4 ? { k: 'dilate', src: p(0), center: p(1), ratio: { mode: 'marked', a: p(2), b: p(3) } } : undefined),
  34: (r, p) => (r.parents.length === 2 ? { k: 'reflect', src: p(0), mirror: p(1) } : undefined),
  79: (r, p) => (r.parents.length === 3 ? { k: 'arc-circle', circle: p(0), a: p(1), b: p(2) } : undefined),
  80: (r, p) => (r.cat === 12 && r.kind === 67 && r.parents.length === 3 ? { k: 'arc-center', c: p(0), a: p(1), b: p(2) } : undefined),
  75: (r, p) => {
    if (!r.p3 || r.p3.byteLength < 24) return undefined;
    const flags = r.p3.getUint32(4, true), mode = ({ 0x10: 'color', 0x20: 'gray', 0x30: 'rgb', 0x40: 'hsv' } as const)[(flags & 0xf0) as 0x10 | 0x20 | 0x30 | 0x40];
    if (!mode || (flags & 15) > 2 || r.parents.length !== (mode === 'rgb' || mode === 'hsv' ? 4 : 2)) return undefined;
    return { k: 'colorize', src: p(0), params: r.parents.slice(1).map((_, i) => p(i + 1)), mode, cycle: (['none', 'one', 'two'] as const)[flags & 15], from: r.p3.getFloat64(8, true), to: r.p3.getFloat64(16, true) };
  },
  81: (r, p) => (r.parents.length === 3 ? { k: 'arc3', a: p(0), b: p(1), c: p(2) } : undefined),
  82: (r, p) => (r.cat === 13 && r.kind === 68 && r.parents.length === 1 ? { k: 'arc-int', arc: p(0), mode: 'sector' } : undefined),
  83: (r, p) => (r.cat === 13 && r.kind === 69 && r.parents.length === 1 ? { k: 'arc-int', arc: p(0), mode: 'segment' } : undefined),
  // 自定义变换作用于图片：父对象 [象点, 源图片, 驱动点, …依赖链]；2003 偏移 4 是允许失真度，2306 偏移 16 是采样数（原版夹具 fixtures-p1/pic96）
  96: (r, p) => {
    if (r.cat !== 6 || r.kind !== 91 || r.parents.length < 3 || !r.p3 || r.p3.byteLength < 12 || !r.d2306 || r.d2306.length < 20) return undefined;
    const samples = new DataView(r.d2306.buffer, r.d2306.byteOffset, r.d2306.length).getUint32(16, true), distortion = r.p3.getFloat64(4, true);
    if (!samples || !Number.isFinite(distortion)) return undefined;
    return { k: 'custom-image', img: p(0), src: p(1), pre: p(2), body: r.parents.slice(3).map((_, i) => p(i + 3)), samples, distortion };
  },
  101: (r, p) => (r.cat === 1 && r.kind === 89 && r.parents.length >= 4 ?{ k: 'custom-point', img: p(0), src: p(1), pre: p(2), body: r.parents.slice(3).map((_, i) => p(i + 3)) } : undefined),
  102: (r, p) => (r.cat === 6 && r.kind === 90 && r.parents.length >= 3 ? { k: 'locus', colored: true, out: p(0), driver: p(2), samples: r.d2306 && r.d2306.length >= 20 ? new DataView(r.d2306.buffer, r.d2306.byteOffset, r.d2306.length).getUint32(16, true) : 500 } : undefined),
  121: (r, p) => {
    const v = r.d2319;
    if (r.cat !== 19 || r.kind !== 96 || r.parents.length !== 1 || v?.byteLength !== 16 || v.getUint32(12, true) !== 1) return undefined;
    const t = v.getFloat64(0, true), count = v.getUint16(8, true), mode = ({ 0: 'tick', 1: 'arrow', 3: 'filled' } as const)[v.getUint16(10, true) as 0 | 1 | 3];
    return mode && Number.isFinite(t) && count >= 1 && count <= 32 ? { k: 'segment-mark', seg: p(0), t, count, mode } : undefined;
  },
  119: (r, p) => (r.parents.length === 3 ? { k: 'rotate', src: p(0), center: p(1), angle: { mode: 'mark', m: p(2) } } : undefined),
  92: (r, p) => {   // 迭代数据表：[迭代, 数值初象…]；位置在 2317
    if (r.cat !== 17 || r.kind !== 84 || r.parents.length < 2 || !r.d2317 || r.d2317.byteLength < 16) return undefined;
    const dv = new DataView(r.d2317.buffer, r.d2317.byteOffset, r.d2317.byteLength);
    r.rect = [upx(dv.getInt16(12, true)), upx(dv.getInt16(14, true)), 0, 0];
    return { k: 'itertable', iter: p(0), cols: r.parents.slice(1).map((_, i) => p(i + 1)) };
  },
  76: decodeIterate,
  89: decodeIterate,
  77: (r, p) => (r.cat === 15 && r.kind === 65 && r.parents.length === 2 ? { k: 'iterimg', src: p(0), iter: p(1) } : undefined),
};
