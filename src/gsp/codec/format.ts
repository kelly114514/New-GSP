/** 读写共用的文件类型、记录编号和标签计数。 */
import type { Doc, FuncForm, LabelFamily, Page } from '../../core/model';

export class Unsupported extends Error {}
export interface DecodeResult { doc: Doc; source: Source; notes: string[] }
export interface Source { kind: 'gsp' | 'ngsp' | 'new'; bytes?: Uint8Array; protectedReason?: string; unmodifiedJson?: string }
export type EncodeResult = { ok: true; bytes: Uint8Array; source: Source; ext: 'gsp' | 'ngsp'; notes?: string[] } | { ok: false; reason: string; unsupported: string[] };
export const LABEL_FAMILIES: Partial<Record<number, LabelFamily>> = { 2402: 'straight', 2403: 'circle', 2405: 'disk', 2406: 'locus', 2412: 'arc', 2413: 'sector' };
export const LABEL_COUNT_TAGS = [2401, ...Object.keys(LABEL_FAMILIES).map(Number)];
export const labelCount = (page: Page, tag: number) => {
  const family = LABEL_FAMILIES[tag];
  return tag === 2401 ? page.labelCounter : family ? page.labelCounters?.[family] ?? 0 : 0;
};
export function writeLabelCount(view: DataView, offset: number, tag: number, count: number) {
  if (tag === 2401 || tag === 2402) {
    view.setUint16(offset, count % 26, true);
    view.setUint16(offset + 2, Math.floor(count / 26), true);
  } else view.setUint16(offset + 2, count + 1, true);
}

export const PATH_TYPE = { seg: 14, ray: 13, line: 12, circle: 28 } as const;
export const MEASURE: Record<string, [number, number, number]> = { // [方法, 大类, 类型]；引用 sys 的度量会再追加坐标系
  markedangle: [120, 7, 49], length: [36, 7, 48], distance: [37, 7, 48], arclength: [44, 7, 48], perimeter: [39, 7, 48], circumference: [40, 7, 48], radius: [46, 7, 48], angle: [41, 7, 49], arcangle: [43, 7, 49], area: [42, 7, 50], ratio: [47, 7, 51],
  abscissa: [65, 7, 51], ordinate: [66, 7, 51], coorddist: [86, 7, 51], slope: [87, 7, 51], pointvalue: [94, 7, 51],
  coordradius: [124, 7, 51], coordangle: [125, 7, 49],
};

export interface CoordinateSource { coordinateCache?: string | null }
export interface PictureLayerSource { pictureLayer?: number }
export interface AxisSource { axisRole?: 'axisX' | 'axisY'; axisPi?: boolean }

/** 构造 2311：22 字节文本头 + 令牌载荷。布局来自原版样本：参数与计算/函数在 +30 起的 40 字节里不同。 */
export const FUNC_FORMS: FuncForm[] = ['y=f(x)', 'x=f(y)', 'r=f(t)', 't=f(r)'];
export const isPolygonPathType = (type: number) => type === 15 || (type >= 52 && type <= 60);
/** 坐标轴上的点：文件里 t=0.5 在原点，单位是 200 个页面像素（与单位长度无关，原版采集 pl5/pl6）；x 轴朝单位点方向增大，y 轴朝单位点的反方向（屏幕向下）增大。读完整页后换算成沿“原点→单位点”的比例。 */
export const AXIS_PX = 200;
