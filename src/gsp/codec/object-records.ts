/** 对象头、样式、标签、工具前提和其他共用记录。 */
import type { Results } from '../../core/engine';
import { CM } from '../../core/expr';
import {
  baseGeometryDef,
  defaultValueDisplay,
  isPointDef,
  VALUE_DISPLAYS,
  type Def,
  type DisplayPrefs,
  type FuncForm,
  type Id,
  type Obj,
  type Page,
} from '../../core/model';
import { toolGivenSlot } from '../../core/tooling';
import { ANIMATION_SPEED_FIELDS, originalAnimationOptions } from '../animation';
import { originalFontName } from '../fonts';
import { Buf, enc, fpx, hex, type Out } from './binary';
import { exprTokens, numTokens } from './expressions';
import { FUNC_FORMS, Unsupported, type PictureLayerSource } from './format';

export interface SysRole { role: string; two: boolean; piX: boolean; piY: boolean; unitX: Id }
export interface Ctx { styles: string[]; notes: Set<string>; fonts: string[]; images: Map<Obj, number>; results: Results; index: Map<Id, number>; page: Page; display: DisplayPrefs; sysRole: Map<Id, SysRole>; measureCount: number; labelCounts: number[] }

export function header(method: number, cat: number, kind: number, o: Obj, mode: 'point' | 'line' | 'region' | 'plain', extra?: { b2?: number }): Uint8Array {
  const b = new Buf(28);
  b.u16(method).u16(o.hidden ? 1 : 0).u16(o.trace ? 1 : 0).u16(cat).u16(kind);
  const [r, g, bl] = hex(o.style.color);
  const dashCode = o.style.dash === 'solid' ? 2 : o.style.dash === 'dash' ? 1 : 0;
  if (mode === 'point') { b.b[10] = 0x21; b.b[11] = o.style.pointSize; }
  else if (mode === 'line') { b.b[10] = (dashCode << 4) | o.style.width; b.b[11] = 1; }
  else { b.b[10] = 0x21; b.b[11] = 1; }
  if (extra?.b2 !== undefined) b.b[2] = extra.b2;
  b.b[12] = r; b.b[13] = g; b.b[14] = bl;
  b.b[16] = 0xff; b.b[17] = mode === 'region' ? Math.round((o.style.fillAlpha ?? 0.5) * 255) : 0xff;
  b.b[18] = 0x39; b.b[19] = 0x20; b.b[20] = 0xc1; b.b[21] = 0xbd; b.b[22] = 0xf0; b.b[23] = 0xff;
  return b.b;
}
/** 坐标轴的线型、线宽和点大小也存在对象头里（全库有虚线、线宽 0 的坐标轴）；缺省的 0x21 / 1 就是实线、线宽 1、点大小 1。 */
export function axisStyle(hdr: Uint8Array, o: Obj) {
  hdr[10] = ((o.style.dash === 'solid' ? 2 : o.style.dash === 'dash' ? 1 : 0) << 4) | o.style.width;
  hdr[11] = o.style.pointSize;
}
export function parentsRec(ids: number[]): Uint8Array { const b = new Buf(4 + ids.length * 4); b.u32(ids.length); ids.forEach(i => b.u32(i)); return b.b; }
export function labelRec(text: string, visible: boolean, atPoint: boolean, custom = false, at?: { dx?: number; dy?: number; point?: boolean; region?: 'circle-int' | 'arc-int' }): [Uint8Array, Uint8Array] {
  const t = enc.encode(text);
  const dx = at?.region === 'circle-int' ? -13 : at?.region === 'arc-int' ? -33 : atPoint || at?.point ? 8 : -5;
  const dy = at?.region === 'circle-int' ? -34 : at?.region === 'arc-int' ? -8 : 5;
  const b = new Buf((25 + t.length + 1) & ~1);
  b.u16(6).u16(visible ? 1 : 0).u16(custom ? 1 : 0).i16(at?.dx !== undefined ? at.dx + 2 : dx).i16(at?.dy !== undefined ? at.dy - 1 : dy);
  if (at?.region) { b.o = 14; b.f64(at.region === 'circle-int' ? Math.PI / 2 : 0.25); }
  else if (!atPoint) { b.o = 12; b.f64(0.25); }
  b.o = 22; b.u16(t.length); b.b.set(t, 24);
  return [b.b, new Uint8Array(2)];
}
export function geometryLabelRecord(o: Obj): Uint8Array {
  const { k } = o.def;
  const pointLabel = k === 'free' || k === 'onpath' || k === 'mid' || k === 'inter';
  const region = k === 'circle-int' || k === 'arc-int' ? k : undefined;
  return labelRec(o.label!, o.labelShown, pointLabel, !!o.toolLabel, { dx: o.labelDx, dy: o.labelDy, point: isPointDef(o.def), region })[0];
}
/** 度量和计算的名字：2005 夹在数值记录和 2008 之间（全库 2005 的位置、长度和标志位统计，样本 99table.gsp、example-36.gsp）。
 * 记录首个 u16 在原版文件里 6、7 都出现（同样的标志位下两种都有），读取时不用它，这里沿用函数的 6。 */
export function valueLabel(o: Obj): [number, Uint8Array][] {
  return o.label === undefined ? [] : [[2005, labelRec(o.label, o.labelShown, true, !!o.toolLabel)[0]]];
}
/** 轨迹和函数图像的名字：2005 后面跟 2008（样式表序号，写入时统一换成本对象的序号）；全库 cat 6 对象的记录次序是 2306、2005、2008。 */
export function nameRecs(o: Obj): [number, Uint8Array][] {
  return o.label === undefined ? [] : [...valueLabel(o), [2008, new Uint8Array(2)]];
}
export function valueDisplayCode(o: Obj): number { return VALUE_DISPLAYS.indexOf(o.valueDisplay ?? defaultValueDisplay(o)); }
export function textRec2307(o: Obj, decimals: number): Uint8Array {
  const at = o.at;
  const b = new Buf(32); b.u32(0x8fc).u32(22).u32(4).u16(at ? fpx(at.x) : 10).u16(at ? fpx(at.y) : 5).u16(3); b.b.set(enc.encode('<0>'), 18); b.o = 22; b.u16(0).u16(6).u16(valueDisplayCode(o)).u16(decimals).u16(0); return b.b;
}

export function pictureLayerOf(o: Obj | undefined): number | undefined {
  return (o?.src as PictureLayerSource | undefined)?.pictureLayer;
}
export function record2311(kind: 'param' | 'calc' | 'func', tokens: number[], opts: { plain?: boolean; decimals?: number; valueDisplay?: number; unit?: 'none' | 'angle' | 'distance'; refs?: boolean; at?: { x: number; y: number }; form?: FuncForm } = {}): Uint8Array {
  const tokBytes = tokens.length * 2;
  const b = new Buf(22 + 30 + 40 + tokBytes);
  b.u32(0x8fc).u32(22).u32(4).i16(Math.round(opts.at?.x ?? 10)).i16(Math.round(opts.at?.y ?? 5)).u16(3); b.b.set(enc.encode('<0>'), 18);
  b.o = 22;
  b.u16(0);
  b.u16(6).u16(kind === 'param' ? 3 : opts.valueDisplay ?? 0).u16(kind === 'param' ? (opts.decimals ?? 0) : (opts.decimals ?? 2)).u16(0);
  b.u32(2311).u32(60 + tokBytes).u32(48).u16(tokens.length).u16(kind === 'func' ? Math.max(0, FUNC_FORMS.indexOf(opts.form ?? 'y=f(x)')) : 4).u16(0).u16(kind === 'param' ? (opts.plain ? 1 : 3) : 0);
  if (kind === 'param') {
    const unit = opts.unit ?? 'none', dec = opts.decimals ?? 0;
    if (unit === 'angle') b.f64(Math.PI / 36).f64(0).f64(Math.PI * 2).f64(Math.PI / 4).f64(1);
    else if (unit === 'distance') b.f64(CM).f64(0).f64(3862.3).f64(CM).f64(1);
    else b.f64(Math.pow(10, -dec)).f64(-100).f64(100).f64(1).f64(1);
  } else if (opts.refs) {
    // 带引用的计算：原版样本里这一段为指针残值和 -2 哨兵，写入同样形状的数据
    b.u32(0).u32(0x0012fa56).u32(0).u32(0).u32(0).u32(0x0012fa56).u32(0xfffffffe).u32(0).u32(0xfffffffe).u32(0);
  } else { b.u32(8).skip(36); }
  for (const t of tokens) b.u16(t);
  return b.b;
}
export function rect2211(at: { x: number; y: number }, w = 100, h = 25): Uint8Array { const b = new Buf(8); b.u16(fpx(at.x)).u16(fpx(at.y)).u16(fpx(at.x + w)).u16(fpx(at.y + h)); return b.b; }
/** 变换（平移/旋转/缩放/反射）链上最初的那个原象的定义。 */
export function underlyingDef(cx: Ctx, def: Def): Def {
  for (let i = 0; i < 50 && (def.k === 'translate' || def.k === 'rotate' || def.k === 'dilate' || def.k === 'reflect'); i++) {
    const src = cx.page.objects.find(x => x.id === (def as { src: Id }).src);
    if (!src) break;
    def = src.def;
  }
  return def;
}

/** 变换得到的对象在文件里的类别/类型/样式种类：与原象相同（样本：线段→线段 2/14，圆→圆 3/28，三角形内部→4/52 …）；认不出的原象拒绝写出。 */
export function transformClass(cx: Ctx, srcId: Id): { cat: number; kind: number; mode: 'point' | 'line' | 'region' | 'plain' } {
  const src = cx.page.objects.find(x => x.id === srcId);
  const d = src ? baseGeometryDef(cx.page, src.def) : undefined;
  if (!d) throw new Unsupported('变换的原象不存在');
  if (isPointDef(d)) return { cat: 1, kind: 4, mode: 'point' };
  switch (d.k) {
    case 'image': return { cat: 16, kind: d.drawing ? 98 : 78, mode: 'plain' };
    case 'image-clip': return { cat: 16, kind: 78, mode: 'plain' };
    case 'seg': return { cat: 2, kind: 14, mode: 'line' };
    case 'ray': return { cat: 2, kind: 13, mode: 'line' };
    case 'line': case 'parallel': case 'perp': return { cat: 2, kind: 12, mode: 'line' };
    case 'bisect': return { cat: 2, kind: 13, mode: 'line' }; // 变换后的角平分线是射线类型
    case 'circle': case 'circle-seg': return { cat: 3, kind: 28, mode: 'line' };
    case 'arc-circle': case 'arc3': case 'arc-center': return { cat: 12, kind: 67, mode: 'line' };
    case 'poly': return { cat: 4, kind: d.pts.length === 3 ? 52 : d.pts.length === 4 ? 53 : d.pts.length === 5 ? 54 : 55, mode: 'region' };
    case 'circle-int': return { cat: 5, kind: 16, mode: 'region' };
    case 'arc-int': return { cat: 13, kind: d.mode === 'sector' ? 68 : 69, mode: 'region' };
    default: throw new Unsupported(`${d.k} 的变换`);
  }
}

export function need<T>(v: T | undefined, what: string): T { if (v === undefined) throw new Unsupported(what); return v; }

export function objectPrecision(cx: Ctx, o: Obj, unit?: string): number {
  const value = o.decimals ?? (unit === 'angle' ? cx.display.anglePrec : unit === 'distance' ? cx.display.distPrec : cx.display.otherPrec);
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new Unsupported('对象显示精度超出原版格式范围');
  return value;
}

/** 本页样式表的一项：[u16 字体序号][u16 字号像素][u16 粗 1/2][u16 斜 1/2][u16 下划线 1/2][u16 1 ×5]，缺省项全为 0（原版自己的文件也这样）。 */
// 后三项是文字颜色，每个分量存“值 + 1”（1 即 0、256 即 255）：0338 的点标签样式 (1,256,1,1)… 对应红色、0522 的 (…,1,1,256) 对应蓝色（原版截图核对）。
const styleColorParts = (color?: string): number[] => { const m = /^#([0-9a-f]{6})$/i.exec(color ?? ''); return m ? [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) + 1) : [1, 1, 1]; };
export const styleKey = (fonts: string[], f?: import('../../core/model').FontSpec) => f ? [Math.max(0, fonts.indexOf(originalFontName(f.name))), Math.round(f.size), f.bold ? 2 : 1, f.italic ? 2 : 1, f.underline ? 2 : 1, 1, 1, ...styleColorParts(f.color)].join(',') : '0,0,0,0,0,0,0,0,0,0';
export const ownFont = (o: Obj) => (o.def.k === 'text' ? undefined : o.font);
export function styleIndex(cx: Ctx, o: Obj): number { const i = cx.styles.indexOf(styleKey(cx.fonts, ownFont(o))); return i < 0 ? cx.styles.indexOf(styleKey(cx.fonts)) : i; }

export type AnimateButton = Extract<import('../../core/model').ButtonAction, { type: 'animate' }>;
export function animationRecord(action: AnimateButton): Uint8Array {
  const flags = { forward: 0, backward: 1, bounce: 2, random: 3 }[action.direction] << 12;
  const speed = typeof action.speed === 'number' ? action.speed : ANIMATION_SPEED_FIELDS[action.speed];
  const count = Math.max(1, action.targets.length);
  const record = new Buf(4 + 32 * count);
  record.u16(62);
  for (let i = 0; i < count; i++) record.v.setFloat32(4 + 32 * i + 16, 25600, true);
  if (action.gspOptions) {
    const source = originalAnimationOptions(action.gspOptions);
    if (!source) throw new Unsupported('动画按钮的原版记录不完整');
    if (source.length === 36) {
      for (let i = 0; i < count; i++) record.b.set(source.subarray(4, 36), 4 + 32 * i);
    } else if (source.length === 4 + 32 * count) {
      record.b.set(source);
    } else {
      throw new Unsupported('动画按钮的原版记录不完整');
    }
  }
  for (let i = 0; i < count; i++) {
    const base = 4 + 32 * i;
    if (i === 0 || record.v.getFloat32(base + 4, true) === 0) {
      record.v.setUint16(base + 2, (record.v.getUint16(base + 2, true) & ~0xb000) | flags | (action.once ? 0x8000 : 0), true);
      record.v.setFloat32(base + 4, speed, true);
    }
  }
  return record.b;
}

export function encodeToolGiven(out: Out, o: Obj, cx: Ctx) {
  const d = o.def, slot = need(toolGivenSlot(d), '工具前提条件类型');
  out.rec(2000, header(0, slot.cat, slot.kind, o, 'plain'));
  const func = slot.kind === 57, unit = slot.kind === 60 ? 'distance' : slot.kind === 49 ? 'angle' : 'none';
  const at = o.at ?? { x: 10, y: 5 };
  if (slot.cat === 11) {
    const tokens = func ? exprTokens({ t: 'x' }, () => { throw new Unsupported('函数前提占位引用'); })
      : numTokens(d.k === 'param' ? d.value : 1, unit, true);
    out.rec(2311, record2311(func ? 'func' : 'param', tokens, { at, ...(func ? {} : { unit }) }));
  }
  const name = o.label ?? (d.k === 'param' || d.k === 'func' ? d.name : undefined);
  if (name !== undefined || slot.cat === 11) {
    const [label] = labelRec(name ?? (func ? 'f' : 't'), o.labelShown, true, !!o.toolLabel);
    new DataView(label.buffer).setUint16(0, 7, true);
    out.rec(2005, label);
    out.rec(2008, new Buf(2).u16(styleIndex(cx, o)).b);
  }
  if (slot.cat === 1) out.rec(2201, new Uint8Array(16));
  else out.rec(2211, rect2211(at, 54, 31));
  out.rec(2007);
}

export function selectionRecord(ids: readonly Id[], index: ReadonlyMap<Id, number>): Uint8Array {
  const b = new Buf(ids.length * 4);
  for (const id of ids) b.u32(need(index.get(id), '保存时选中的对象'));
  return b.b;
}
