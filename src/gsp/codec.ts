/** 文件编解码：原版 .gsp（已用原版生成的样本核实的子集）与新版课件 .ngsp（完整、无损）。 */
import { checkGspStructure, readRecords, type RecordEntry } from './records';
import { buttonSize } from '../core/button';
import { hasStructure, isCoordinateCacheMarkup, isPlainTextMarkup, isTableTextMarkup, readRichText, readRichTextRuns, readRichTextTree, type RichNode } from './richtext';
import { bitmapPng, legacyBitmap } from './bitmap';
import { ANIMATION_SPEED_FIELDS, animationSpeedFromFile, originalAnimationOptions } from './animation';
import { fontRecord, originalFontName } from './fonts';
import { compareContent, describeDifference, sourceSnapshot } from './semantic';
import { type FuncForm, DEFAULT_DISPLAY, TEXT_CATS, TEXT_DEFAULTS, TEXT_REF, VALUE_DISPLAYS, baseGeometryDef, byId, defaultValueDisplay, formatTableCell, type DisplayPrefs, type TextStyle, newDoc, emptyPage, defaultStyle, parentsOf, isArcDef, isCircleDef, isPointDef, isStraightDef, pageAutoSnap, pageDisplay, type Def, type Doc, type EmbeddedTool, type Id, type LabelFamily, type Obj, type Page, type Style, type TableCell, type TableTextCell } from '../core/model';
import { CM, cmToPx, evalExpr, EXPR_PRECEDENCE, type Expr } from '../core/expr';
import { BISECTOR_PARAMETER_SCALE, evaluatePage, evaluateTargets, polygonEdgeAt, tableCellOf, type Results } from '../core/engine';
import { imageBox, imageCorners, type Affine } from '../core/image';
import { isExternalActionUrl, legacyHelpTopic } from '../core/link';
import { toolGivenSlot } from '../core/tooling';
import { measureName as measureTitle } from '../ui/render';

export class Unsupported extends Error {}
export interface DecodeResult { doc: Doc; source: Source; notes: string[] }
export interface Source { kind: 'gsp' | 'ngsp' | 'new'; bytes?: Uint8Array; protectedReason?: string; unmodifiedJson?: string }
export type EncodeResult = { ok: true; bytes: Uint8Array; source: Source; ext: 'gsp' | 'ngsp'; notes?: string[] } | { ok: false; reason: string; unsupported: string[] };

const NGSP_MAGIC = 'NGSP1\n';
const LABEL_FAMILIES: Partial<Record<number, LabelFamily>> = { 2402: 'straight', 2403: 'circle', 2405: 'disk', 2406: 'locus', 2412: 'arc', 2413: 'sector' };
const LABEL_COUNT_TAGS = [2401, ...Object.keys(LABEL_FAMILIES).map(Number)];
const labelCount = (page: Page, tag: number) => {
  const family = LABEL_FAMILIES[tag];
  return tag === 2401 ? page.labelCounter : family ? page.labelCounters?.[family] ?? 0 : 0;
};
function writeLabelCount(view: DataView, offset: number, tag: number, count: number) {
  if (tag === 2401 || tag === 2402) {
    view.setUint16(offset, count % 26, true);
    view.setUint16(offset + 2, Math.floor(count / 26), true);
  } else view.setUint16(offset + 2, count + 1, true);
}
const enc = new TextEncoder(), dec = new TextDecoder('utf-8');
const gbk = new TextDecoder('gbk');
/** 老工具混用 UTF-8 与简体中文代码页；先严格解 UTF-8，失败才按 GBK 解，原始工具段仍原样保留。 */
function legacyText(bytes: Uint8Array, preferGbk = false): string {
  if (preferGbk) return gbk.decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return gbk.decode(bytes); }
}
/** 文件里的位置是 96 dpi 的逻辑像素（原版实测：150% 缩放下用真实鼠标在物理 300 像素处放点，文件里是 200；文本框命中范围 = 文件里的矩形 × 1.5）。新版的页面坐标也是逻辑像素（视图按屏幕缩放放大），所以读写不需要换算，只取整。 */
const fpx = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v)));   // 有符号 16 位，写入时按补码存放
const upx = (v: number) => v;
const hex = (c: string) => c.length === 7 ? [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)) : [0, 0, 0];
const rgb = (r: number, g: number, b: number) => `#${[r, g, b].map(x => x.toString(16).padStart(2, '0')).join('')}`;

/** 对默认厘米换算不能精确复原的记录，额外保留原始像素数。 */
function exactPixels<K extends string>(field: K, px: number): Partial<Record<K, number>> {
  return cmToPx(px / CM) === px ? {} : { [field]: px } as Record<K, number>;
}

// ======================= 编码 =======================
class Out {
  chunks: Uint8Array[] = [];
  rec(tag: number, data: Uint8Array = new Uint8Array()) {
    const b = new Uint8Array(8 + data.length), v = new DataView(b.buffer);
    v.setUint32(0, data.length, true); v.setUint32(4, tag, true); b.set(data, 8); this.chunks.push(b);
  }
  bytes(): Uint8Array { const n = this.chunks.reduce((s, c) => s + c.length, 0), r = new Uint8Array(n); let o = 0; for (const c of this.chunks) { r.set(c, o); o += c.length; } return r; }
}
class Buf {
  v: DataView; b: Uint8Array; o = 0;
  constructor(n: number) { this.b = new Uint8Array(n); this.v = new DataView(this.b.buffer); }
  u16(x: number) { this.v.setUint16(this.o, x, true); this.o += 2; return this; }
  i16(x: number) { this.v.setInt16(this.o, x, true); this.o += 2; return this; }
  u32(x: number) { this.v.setUint32(this.o, x, true); this.o += 4; return this; }
  f64(x: number) { this.v.setFloat64(this.o, x, true); this.o += 8; return this; }
  skip(n: number) { this.o += n; return this; }
}

function compat(kind: 'file' | 'page' | 'tool'): Uint8Array {
  const prefix = new Uint8Array(16), view = new DataView(prefix.buffer);
  const versions = { file: [5, 5, 5, 3, 3, 4], page: [1, 4, 4, 1, 1, 2], tool: [2, 4, 4, 3, 3, 4] };
  versions[kind].forEach((v, i) => view.setUint16(i * 2, v, true));
  const msg = enc.encode('文档内容暂不兼容。');
  const part = (n: number) => { const b = new Uint8Array(2 + n + 1); new DataView(b.buffer).setUint16(0, n, true); b.fill(32, 2, 2 + n); b.set(msg, 2); return b; };
  const bits = kind === 'file' ? [prefix, part(121), part(121), part(87)] :
    kind === 'tool' ? [prefix, new Uint8Array(4), part(120), new Uint8Array([6]), part(93)] :
      [prefix, new Uint8Array(4), part(66), new Uint8Array(1), part(121)];
  const out = new Uint8Array(bits.reduce((s, b) => s + b.length, 0)); let i = 0; for (const b of bits) { out.set(b, i); i += b.length; } return out;
}

const PATH_TYPE = { seg: 14, ray: 13, line: 12, circle: 28 } as const;
const MEASURE: Record<string, [number, number, number]> = { // [方法, 大类, 类型]；引用 sys 的度量会再追加坐标系
  markedangle: [120, 7, 49], length: [36, 7, 48], distance: [37, 7, 48], arclength: [44, 7, 48], perimeter: [39, 7, 48], circumference: [40, 7, 48], radius: [46, 7, 48], angle: [41, 7, 49], arcangle: [43, 7, 49], area: [42, 7, 50], ratio: [47, 7, 51],
  abscissa: [65, 7, 51], ordinate: [66, 7, 51], coorddist: [86, 7, 51], slope: [87, 7, 51], pointvalue: [94, 7, 51],
  coordradius: [124, 7, 51], coordangle: [125, 7, 49],
};

interface SysRole { role: string; two: boolean; piX: boolean; piY: boolean; unitX: Id }
interface Ctx { styles: string[]; notes: Set<string>; fonts: string[]; images: Map<Obj, number>; results: Results; index: Map<Id, number>; page: Page; display: DisplayPrefs; sysRole: Map<Id, SysRole>; measureCount: number; labelCounts: number[] }

function header(method: number, cat: number, kind: number, o: Obj, mode: 'point' | 'line' | 'region' | 'plain', extra?: { b2?: number }): Uint8Array {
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
function axisStyle(hdr: Uint8Array, o: Obj) {
  hdr[10] = ((o.style.dash === 'solid' ? 2 : o.style.dash === 'dash' ? 1 : 0) << 4) | o.style.width;
  hdr[11] = o.style.pointSize;
}
function parentsRec(ids: number[]): Uint8Array { const b = new Buf(4 + ids.length * 4); b.u32(ids.length); ids.forEach(i => b.u32(i)); return b.b; }
function labelRec(text: string, visible: boolean, atPoint: boolean, custom = false, at?: { dx?: number; dy?: number; point?: boolean; region?: 'circle-int' | 'arc-int' }): [Uint8Array, Uint8Array] {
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
function geometryLabelRecord(o: Obj): Uint8Array {
  const { k } = o.def;
  const pointLabel = k === 'free' || k === 'onpath' || k === 'mid' || k === 'inter';
  const region = k === 'circle-int' || k === 'arc-int' ? k : undefined;
  return labelRec(o.label!, o.labelShown, pointLabel, !!o.toolLabel, { dx: o.labelDx, dy: o.labelDy, point: isPointDef(o.def), region })[0];
}
/** 度量和计算的名字：2005 夹在数值记录和 2008 之间（全库 2005 的位置、长度和标志位统计，样本 99table.gsp、example-36.gsp）。
 * 记录首个 u16 在原版文件里 6、7 都出现（同样的标志位下两种都有），读取时不用它，这里沿用函数的 6。 */
function valueLabel(o: Obj): [number, Uint8Array][] {
  return o.label === undefined ? [] : [[2005, labelRec(o.label, o.labelShown, true, !!o.toolLabel)[0]]];
}
/** 轨迹和函数图像的名字：2005 后面跟 2008（样式表序号，写入时统一换成本对象的序号）；全库 cat 6 对象的记录次序是 2306、2005、2008。 */
function nameRecs(o: Obj): [number, Uint8Array][] {
  return o.label === undefined ? [] : [...valueLabel(o), [2008, new Uint8Array(2)]];
}
function valueDisplayCode(o: Obj): number { return VALUE_DISPLAYS.indexOf(o.valueDisplay ?? defaultValueDisplay(o)); }
function textRec2307(o: Obj, decimals: number): Uint8Array {
  const at = o.at;
  const b = new Buf(32); b.u32(0x8fc).u32(22).u32(4).u16(at ? fpx(at.x) : 10).u16(at ? fpx(at.y) : 5).u16(3); b.b.set(enc.encode('<0>'), 18); b.o = 22; b.u16(0).u16(6).u16(valueDisplayCode(o)).u16(decimals).u16(0); return b.b;
}


// ---- 表达式/参数记录（2311）：令牌流。数字 0-9、小数点 0x0a、( 0x0b、) 0x0c、x 0x0f；+ - * / ^ 为 0x1000..0x1004；引用第 i 个父对象为 0x6000+i；度/厘米单位 0x0101/0x0201 ----
const OPS = { '+': 0x1000, '-': 0x1001, '*': 0x1002, '/': 0x1003, '^': 0x1004 } as const;
const OPS_BY_TOKEN = new Map<number, keyof typeof OPS>(Object.entries(OPS).map(([k, v]) => [v, k as keyof typeof OPS]));
/** 函数令牌 0x2000+n，后面是自变量，以 ) 结束（原版真实鼠标采集 + 画板截图核对数值得出）。 */
const FN_NAMES = ['sin', 'cos', 'tan', 'arcsin', 'arccos', 'arctan', 'abs', 'sqrt', 'ln', 'log', 'sgn', 'round', 'trunc'] as const;
const UNIT_TOKEN = { angle: 0x0101, distance: 0x0201 } as const;

function numTokens(v: number, unit?: 'angle' | 'distance' | 'none', scientific = false): number[] {
  const t: number[] = [];
  if (!Number.isFinite(v)) throw new Unsupported('非有限数值');
  if (v < 0) t.push(0x1001);
  const [mantissa, exponent] = String(Math.abs(v)).split('e');
  const exp = Number(exponent);
  let literal = mantissa;
  // 原版计算把小常量保存成连续的十进制数字，不能改写成会改变表达式结构的乘方。
  if (exponent !== undefined && !scientific) {
    const digits = mantissa.replace('.', '');
    literal = exp < 0 ? '0.' + '0'.repeat(-exp - 1) + digits : digits + '0'.repeat(exp + 1 - digits.length);
  }
  for (const ch of literal) t.push(ch === '.' ? 0x0a : ch.charCodeAt(0) - 48);
  if (unit && unit !== 'none') t.push(UNIT_TOKEN[unit]);
  if (exponent !== undefined && scientific) {
    const decoded = Number(mantissa) * Math.pow(10, exp);
    if (!Number.isFinite(decoded) || Math.abs(decoded / Math.abs(v) - 1) > 1e-11) throw new Unsupported('科学计数法的数值超出可写精度');
    t.push(OPS['*'], 1, 0, OPS['^'], ...numTokens(exp));
  }
  return t;
}

function exprTokens(e: Expr, refIndex: (id: Id) => number, out: number[] = [], parent = 0): number[] {
  switch (e.t) {
    case 'num': { if (e.c && !e.u) { out.push(e.c === 'pi' ? 0x0d : 0x0e); return out; } const n = numTokens(e.v, e.u); if (e.v < 0 && parent > 0) out.push(0x0b, ...n, 0x0c); else out.push(...n); return out; }
    case 'x': out.push(0x0f); return out;
    case 'ref': out.push(0x6000 + refIndex(e.id)); return out;
    case 'neg': { const wrap = parent >= 4; if (wrap) out.push(0x0b); out.push(0x1001); exprTokens(e.a, refIndex, out, 3); if (wrap) out.push(0x0c); return out; }   // (−1)^x 的负号要加括号，否则读回来成了 −(1^x)
    case 'bin': {
      const p = EXPR_PRECEDENCE[e.op], wrap = p < parent, power = e.op === '^';
      if (wrap) out.push(0x0b);
      exprTokens(e.a, refIndex, out, power ? p + 1 : p); out.push(OPS[e.op]); exprTokens(e.b, refIndex, out, power ? p : p + 1);
      if (wrap) out.push(0x0c);
      return out;
    }
    case 'fn': { const i = (FN_NAMES as readonly string[]).indexOf(e.name); if (i < 0) throw new Unsupported(`函数 ${e.name}`); out.push(0x2000 + i); exprTokens(e.a, refIndex, out, 0); out.push(0x0c); return out; }
    case 'y': case 'conditional': case 'relation': case 'choice': case 'inverse': case 'slope': throw new Unsupported('扩展表达式');
    case 'call': out.push(0x7000 + refIndex(e.func)); exprTokens(e.a, refIndex, out, 0); out.push(0x0c); return out;   // 自定义函数：0x7000+父对象序号，后接自变量和 )（原版采集：点画板上的函数）
  }
}

function tokensToExpr(tokens: number[], refId: (i: number) => Id): Expr {
  let i = 0;
  const peek = () => tokens[i];
  function number(): Expr {
    let s = '';
    while (i < tokens.length && (tokens[i] <= 9 || tokens[i] === 0x0a)) { s += tokens[i] === 0x0a ? '.' : String(tokens[i]); i++; }
    let u: 'angle' | 'distance' | undefined;
    if (peek() === 0x0100) { i++; return { t: 'num', v: Number(s) * 180 / Math.PI, u: 'angle' }; }
    if (peek() === 0x0101 || peek() === 0x0102) { u = 'angle'; i++; } else if (peek() === 0x0201) { u = 'distance'; i++; }
    return { t: 'num', v: Number(s), u };
  }
  function atom(): Expr {
    const t = peek();
    if (t === undefined) throw new Unsupported('表达式不完整');
    if (t === 0x0b) { i++; const e = sum(); if (peek() !== 0x0c) throw new Unsupported('括号不配对'); i++; return e; }
    if (t === 0x0f) { i++; return { t: 'x' }; }
    if (t === 0x0d || t === 0x0e) { i++; return { t: 'num', v: t === 0x0d ? Math.PI : Math.E, c: t === 0x0d ? 'pi' : 'e' }; }
    if (t >= 0x2000 && t < 0x2000 + FN_NAMES.length) { i++; const a = sum(); if (peek() !== 0x0c) throw new Unsupported('函数括号不配对'); i++; return { t: 'fn', name: FN_NAMES[t - 0x2000], a }; }
    if (t >= 0x6000 && t < 0x7000) { i++; return { t: 'ref', id: refId(t - 0x6000) }; }
    if (t >= 0x7000 && t < 0x8000) { i++; const a = sum(); if (peek() !== 0x0c) throw new Unsupported('函数括号不配对'); i++; return { t: 'call', func: refId(t - 0x7000), a }; }
    if (t <= 9 || t === 0x0a) return number();
    throw new Unsupported(`表达式令牌 0x${t.toString(16)}`);
  }
  function primary(): Expr {
    const a = atom(), t = peek();
    if (t === 0x0100 || t === 0x0101 || t === 0x0102 || t === 0x0201) {
      i++;
      return { t: 'bin', op: '*', a, b: { t: 'num', v: t === 0x0100 ? 180 / Math.PI : 1, u: t === 0x0201 ? 'distance' : 'angle' } };
    }
    return a;
  }
  function power(): Expr { const a = primary(); if (peek() === OPS['^']) { i++; return { t: 'bin', op: '^', a, b: unary() }; } return a; }
  function unary(): Expr { if (peek() === OPS['+']) { i++; return unary(); } /* 0x1005 是旧式负号：原版另存时写成 0x1001 */ if (peek() === OPS['-'] || peek() === 0x1005) { i++; return { t: 'neg', a: unary() }; } return power(); }
  function prod(): Expr { let a = unary(); while (peek() === OPS['*'] || peek() === OPS['/']) { const op = OPS_BY_TOKEN.get(tokens[i++])!; a = { t: 'bin', op: op as '*' | '/', a, b: unary() }; } return a; }
  function sum(): Expr { let a = prod(); while (peek() === OPS['+'] || peek() === OPS['-']) { const op = OPS_BY_TOKEN.get(tokens[i++])!; a = { t: 'bin', op: op as '+' | '-', a, b: prod() }; } return a; }
  const e = sum();
  if (i < tokens.length) throw new Unsupported('表达式有多余内容');
  return e;
}
// ---- 图片（1300 资源 + 类别 16 对象）：原版样本 i01–i03 及 205 个样例 ----
function b64ToBytes(b64: string): Uint8Array { const bin = atob(b64), r = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) r[i] = bin.charCodeAt(i); return r; }
function bytesToB64(b: Uint8Array): string { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); }
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** PNG 的像素宽高（IHDR）；不是 PNG 返回 undefined。 */
function pngSize(b: Uint8Array): { w: number; h: number } | undefined {
  if (b.length < 24 || PNG_MAGIC.some((m, i) => b[i] !== m)) return undefined;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return { w: v.getUint32(16), h: v.getUint32(20) };
}
/** 原版文件里 1300 记录补过偶数字节，PNG 末尾可能多一个字节：按 IEND 截断。 */
function trimPng(b: Uint8Array): Uint8Array {
  for (let i = b.length - 8; i >= 8; i--) if (b[i] === 0x49 && b[i + 1] === 0x45 && b[i + 2] === 0x4e && b[i + 3] === 0x44) return b.subarray(0, i + 8);
  return b;
}
function imageResource(d: { data: string; mime: string }): { bytes: Uint8Array; w: number; h: number } {
  if (d.mime !== 'image/png') throw new Unsupported(`图片格式 ${d.mime}（只有 PNG 能写成原版格式）`);
  const bytes = b64ToBytes(d.data), sz = pngSize(bytes);
  if (!sz || !sz.w || !sz.h) throw new Unsupported('图片数据不是有效的 PNG');
  return { bytes, w: sz.w, h: sz.h };
}
function rec1300(bytes: Uint8Array, w: number, h: number): Uint8Array {
  const n = (8 + bytes.length + 1) & ~1, b = new Uint8Array(n), v = new DataView(b.buffer); v.setUint32(0, w, true); v.setUint32(4, h, true); b.set(bytes, 8); return b;
}

/** 只在写出 PNG 的路径替换旧 BMP 数据。来源课件及 .ngsp 的模型保留 BMP。 */
function bitmapImagesForGsp(doc: Doc, readBack?: Doc): Doc {
  const converted = new Map<string, string>();
  const pages = doc.pages.map((page, pi) => {
    if (!page.objects.some(o => o.def.k === 'image' && o.def.mime === 'image/bmp')) return page;
    const objects = page.objects.map((o, i) => {
      if (o.def.k !== 'image' || o.def.mime !== 'image/bmp') return o;
      const stored = readBack?.pages[pi]?.objects[i]?.def;
      if (readBack && (stored?.k !== 'image' || stored.mime !== 'image/png')) return o;
      const transparentWhite = (o.src as { whiteBitmapKey?: true } | undefined)?.whiteBitmapKey === true;
      const key = `${Number(transparentWhite)}:${o.def.data}`;
      let data = converted.get(key);
      if (data === undefined) {
        const png = bitmapPng(b64ToBytes(o.def.data), transparentWhite);
        if (!png) throw new Unsupported('旧位图不是可无损转换的 24/32 位无压缩 BMP');
        data = bytesToB64(png);
        converted.set(key, data);
      }
      return { ...o, def: { ...o.def, mime: 'image/png', data } };
    });
    return { ...page, objects };
  });
  return converted.size ? { ...doc, pages } : doc;
}

// ---- 方程度量（2300 富文本）----
type Eq = { kind: 'line'; vertical: boolean; m: number; b: number; x: number } | { kind: 'circle'; cx: number; cy: number; r: number };
const runT = (t: string) => `<T${enc.encode(t).length.toString(16).toUpperCase()}x${t}>`;
/** 已观察到替换或仍需复测的字体名，继续提示转存新版格式。 */
function requireOriginalFont(name: string): string {
  if (!name.trim() || name.includes('\0') || ['arial narrow', '方正姚体'].includes(name.trim().toLowerCase())) {
    throw new Unsupported(`原版不能保留字体 ${name}`);
  }
  return originalFontName(name);
}
/** 文本节点所需的字体：公式的括号和叶节点也可能各自使用独立字体。 */
function richFonts(node: RichNode): string[] {
  switch (node.t) {
    case 'run': case 'ref': return [node.font.name];
    case 'paren': return [node.font.name, ...richFonts(node.body)];
    case 'row': case 'col': return node.items.flatMap(richFonts);
    case 'frac': return [...richFonts(node.num), ...richFonts(node.den)];
    case 'sup': case 'sub': return [...(node.font ? [node.font.name] : []), ...richFonts(node.base), ...richFonts(node.t === 'sup' ? node.exp : node.sub)];
    case 'root': return richFonts(node.body);
  }
}
function richStyle(f: import('../core/model').FontSpec, fonts: string[]): string {
  const i = fonts.indexOf(requireOriginalFont(f.name));
  if (i < 0 || !Number.isFinite(f.size) || f.size <= 0 || !/^#[0-9a-f]{6}$/i.test(f.color)) throw new Unsupported('文字字体或颜色');
  const X = (v: number) => v.toString(16).toUpperCase(), [r, g, b] = hex(f.color);
  return `#${X(Math.max(1, Math.round(f.size)))}P${i ? X(i) : ''}W${f.bold ? 2 : 1}S${f.italic ? 2 : 1}U${f.underline ? 2 : 1}R${X(r + 1)}G${X(g + 1)}L${X(b + 1)}`;
}
/** 保留分段样式、嵌入引用和已识别的公式结构。 */
function richTextMarkup(d: Extract<Def, { k: 'text' }>, fonts: string[]): string | undefined {
  if (!d.runs?.length && !(d.math && d.mathText === d.text)) return undefined;
  const style = (font: import('../core/model').FontSpec, content: string) => `<S${richStyle(font, fonts)}${content}>`;
  const ref = (index: number, mode = '') => {
    if (!Number.isInteger(index) || index < 0 || index >= (d.refs?.length ?? 0)) throw new Unsupported('文字插入对象序号');
    const n = index + (d.anchor === undefined ? 1 : 2);
    if (n > 0xffff) throw new Unsupported('文字插入对象序号超出原版格式范围');
    const digits = mode || n >= 10 ? n.toString(16).toUpperCase().padStart(4, '0') : n.toString(16).toUpperCase();
    return `<?x${mode}${digits}>`;
  };
  const contents = (text: string) => {
    if (!d.refs?.length) return runT(text);
    let result = '', at = 0;
    for (const match of text.matchAll(TEXT_REF)) {
      if (match.index > at) result += runT(text.slice(at, match.index));
      result += ref(Number(match[1]), match[2]); at = match.index + match[0].length;
    }
    if (at < text.length) result += runT(text.slice(at));
    return result;
  };
  const tree = (node: RichNode): string => {
    switch (node.t) {
      case 'run': return style(node.font, runT(node.text));
      case 'ref': return style(node.font, ref(node.index, node.mode));
      // 原版读取空的水平容器 <H> 时会退出，空文字占位可保留公式的空操作数。
      case 'row': return node.items.length ? `<H${node.items.map(tree).join('')}>` : EMPTY_RUN;
      case 'col': return `<VL${node.items.map(tree).join('')}>`;
      case 'frac': return `</${tree(node.num)}${tree(node.den)}>`;
      case 'sup': case 'sub': {
        const markup = node.t === 'sup' ? `<+${tree(node.base)}${tree(node.exp)}>` : `<-${tree(node.base)}${tree(node.sub)}>`;
        return node.font ? style(node.font, markup) : markup;
      }
      case 'root': return `<R${tree(node.body)}>`;
      case 'paren': {
        if (!node.vector) return style(node.font, `<(${tree(node.body)}>`);
        const items = node.body.t === 'row' ? node.body.items : [node.body];
        return style(node.font, `<{<VL${items.map(tree).join('')}>>`);
      }
    }
  };
  if (d.math && d.mathText === d.text) return style(d.font, tree(d.math));
  if (!d.runs || d.runs.map(r => r.text).join('') !== d.text) throw new Unsupported('文字分段与正文不一致');
  const lines: string[] = [''];
  for (const run of d.runs) {
    const pieces = run.text.split('\n');
    pieces.forEach((piece, i) => { if (i) lines.push(''); if (piece) lines[lines.length - 1] += style(run.font, contents(piece)); });
  }
  return style(d.font, `<VL${lines.map(line => `<H${line || EMPTY_RUN}>`).join('')}>`);
}
const EMPTY_RUN = "<T''>";
const fix2 = (v: number) => Math.max(0, Math.abs(v) - 1e-9).toFixed(2);   // 恰在 .xx5 的值原版（样本 4.445 → 4.44）按舍去处理
const dashNum = (v: number) => (v < 0 ? '–' : '') + fix2(v);
const dashTerm = (v: number) => ` ${v < 0 ? '–' : '+'} ${fix2(v)}`;
/** 富文本 2300 记录：0x8fc 头（总长、4、x、y、文本长度）+ 标记文本。 */
function rich2300(text: string, at?: { x: number; y: number }): Uint8Array {
  const tb = enc.encode(text), field = (18 + tb.length + 1 + 1) & ~1, recLen = (18 + tb.length + 1 + 3) & ~3;
  const t = new Buf(recLen); t.u32(0x8fc).u32(field).u32(4).u16(at ? fpx(at.x) : 10).u16(at ? fpx(at.y) : 5).u16(tb.length); t.b.set(tb, 18); return t.b;
}

interface CoordinateSource { coordinateCache?: string | null }
interface PictureLayerSource { pictureLayer?: number }
interface AxisSource { axisRole?: 'axisX' | 'axisY'; axisPi?: boolean }

function pictureLayerOf(o: Obj | undefined): number | undefined {
  return (o?.src as PictureLayerSource | undefined)?.pictureLayer;
}

function readCoordinateCache(data: Uint8Array): string | null {
  if (data.length < 20) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const end = 18 + view.getUint16(16, true);
  if (view.getUint32(0, true) !== 2300 || view.getUint32(8, true) !== 4 || data[end] !== 0) return null;
  const bytes = data.subarray(18, end);
  if (!bytes.length || !isCoordinateCacheMarkup(bytes)) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return null; }
}
/** 方程度量的标记文本。原版样本：直线 3 种形式（斜截式、x = 常数、y = 常数），圆 5 种形式；当前适用的形式序号写在最外层 <?N，不适用的形式里数值位置是 <T''>。圆只有一般形式有样本，其余四种按样本的结构推出。 */
function equationMarkup(name: string, eq: Eq): string {
  const pre = eq.kind === 'line' ? `<?1<H<SO4<SS2${runT(name)}>>${runT(': ')}>>` : `<?1<H<H<!100><SS2${runT(name)}>>${runT(': ')}>>`;
  const X = '<SS2<T1xx>>', Y = '<SS2<T1xy>>';
  if (eq.kind === 'line') {
    const horizontal = !eq.vertical && Math.abs(eq.m) < 0.005;
    const f1 = eq.vertical || horizontal ? `${Y}${runT(' = ')}${EMPTY_RUN}${X}${EMPTY_RUN}` : `${Y}${runT(' = ')}${runT(dashNum(eq.m))}${X}${runT(dashTerm(eq.b))}`;
    const f2 = `${X}${runT(' = ')}${eq.vertical ? runT(dashNum(eq.x)) : EMPTY_RUN}`;
    const f3 = `${Y}${runT(' = ')}${horizontal ? runT(dashNum(eq.b)) : EMPTY_RUN}`;
    return `<?${eq.vertical ? 2 : horizontal ? 3 : 1}<H${pre}${f1}><H${pre}${f2}><H${pre}${f3}>>`;
  }
  const sq = (inner: string) => `<+${inner}<T1x2>>`;
  const par = (v: string, n: number) => `<H${runT('(')}${v}${runT(dashTerm(n))}${runT(')')}>`;
  const blankPar = (v: string) => `<H${runT('(')}${v}${EMPTY_RUN}${runT(')')}>`;
  const f1 = `${sq(par(X, -eq.cx))}${runT(' + ')}${sq(par(Y, -eq.cy))}${runT(' = ')}${sq(runT(fix2(eq.r)))}`;
  const f2 = `${sq(X)}${runT(' + ')}${sq(blankPar(Y))}${runT(' = ')}${sq(EMPTY_RUN)}`;
  const f3 = `${sq(blankPar(X))}${runT(' + ')}${sq(Y)}${runT(' = ')}${sq(EMPTY_RUN)}`;
  const f4 = `${sq(X)}${runT(' + ')}${sq(Y)}${runT(' = ')}${sq(EMPTY_RUN)}`;
  const frac = (a: string) => `</${sq(blankPar(a))}${sq(EMPTY_RUN)}>`;
  const f5 = `${frac(X)}${runT(' + ')}${frac(Y)}${runT(' = 1')}`;
  return `<?1<H${pre}${f1}><H${pre}${f2}><H${pre}${f3}><H${pre}${f4}><H${pre}${f5}>>`;
}


/** 构造 2311：22 字节文本头 + 令牌载荷。布局来自原版样本：参数与计算/函数在 +30 起的 40 字节里不同。 */
const FUNC_FORMS: FuncForm[] = ['y=f(x)', 'x=f(y)', 'r=f(t)', 't=f(r)'];
function record2311(kind: 'param' | 'calc' | 'func', tokens: number[], opts: { plain?: boolean; decimals?: number; valueDisplay?: number; unit?: 'none' | 'angle' | 'distance'; refs?: boolean; at?: { x: number; y: number }; form?: FuncForm } = {}): Uint8Array {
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
function rect2211(at: { x: number; y: number }, w = 100, h = 25): Uint8Array { const b = new Buf(8); b.u16(fpx(at.x)).u16(fpx(at.y)).u16(fpx(at.x + w)).u16(fpx(at.y + h)); return b.b; }
/** 变换（平移/旋转/缩放/反射）链上最初的那个原象的定义。 */
function underlyingDef(cx: Ctx, def: Def): Def {
  for (let i = 0; i < 50 && (def.k === 'translate' || def.k === 'rotate' || def.k === 'dilate' || def.k === 'reflect'); i++) {
    const src = cx.page.objects.find(x => x.id === (def as { src: Id }).src);
    if (!src) break;
    def = src.def;
  }
  return def;
}

/** 变换得到的对象在文件里的类别/类型/样式种类：与原象相同（样本：线段→线段 2/14，圆→圆 3/28，三角形内部→4/52 …）；认不出的原象拒绝写出。 */
function transformClass(cx: Ctx, srcId: Id): { cat: number; kind: number; mode: 'point' | 'line' | 'region' | 'plain' } {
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

function need<T>(v: T | undefined, what: string): T { if (v === undefined) throw new Unsupported(what); return v; }

function objectPrecision(cx: Ctx, o: Obj, unit?: string): number {
  const value = o.decimals ?? (unit === 'angle' ? cx.display.anglePrec : unit === 'distance' ? cx.display.distPrec : cx.display.otherPrec);
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new Unsupported('对象显示精度超出原版格式范围');
  return value;
}

/** 本页样式表的一项：[u16 字体序号][u16 字号像素][u16 粗 1/2][u16 斜 1/2][u16 下划线 1/2][u16 1 ×5]，缺省项全为 0（原版自己的文件也这样）。 */
// 后三项是文字颜色，每个分量存“值 + 1”（1 即 0、256 即 255）：0338 的点标签样式 (1,256,1,1)… 对应红色、0522 的 (…,1,1,256) 对应蓝色（原版截图核对）。
const styleColorParts = (color?: string): number[] => { const m = /^#([0-9a-f]{6})$/i.exec(color ?? ''); return m ? [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) + 1) : [1, 1, 1]; };
const styleKey = (fonts: string[], f?: import('../core/model').FontSpec) => f ? [Math.max(0, fonts.indexOf(originalFontName(f.name))), Math.round(f.size), f.bold ? 2 : 1, f.italic ? 2 : 1, f.underline ? 2 : 1, 1, 1, ...styleColorParts(f.color)].join(',') : '0,0,0,0,0,0,0,0,0,0';
const ownFont = (o: Obj) => (o.def.k === 'text' ? undefined : o.font);
function styleIndex(cx: Ctx, o: Obj): number { const i = cx.styles.indexOf(styleKey(cx.fonts, ownFont(o))); return i < 0 ? cx.styles.indexOf(styleKey(cx.fonts)) : i; }

type AnimateButton = Extract<import('../core/model').ButtonAction, { type: 'animate' }>;
function animationRecord(action: AnimateButton): Uint8Array {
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

function encodeObject(out: Out, o: Obj, cx: Ctx) {
  const d = o.def;
  if (o.colorBy) throw new Unsupported('按参数着色');
  if (o.unselectable) throw new Unsupported('不可选中的对象');
  const ix = (id: Id) => need(cx.index.get(id), `对象引用 #${id}`);
  const sys = cx.sysRole.get(o.id), role = sys?.role;
  let hdr: Uint8Array; let parents: number[] | undefined; let rec3: Uint8Array | undefined; let tail: [number, Uint8Array][] = [];
  let label = true;
  switch (d.k) {
    case 'free':
      hdr = header(0, 1, role === 'origin' ? 41 : 4, o, 'point');
      { const p = new Buf(16); p.f64(d.x).f64(d.y); tail = [[2201, p.b]]; }
      break;
    case 'onpath': {
      const path = need(cx.page.objects.find(x => x.id === d.path), '路径点的路径');
      const pd = underlyingDef(cx, path.def);   // 变换得到的线/圆等，路径类型取决于最初的原象
      hdr = header(15, 1, 10, o, 'point'); parents = [ix(d.path)];
      let b: Buf;
      const axisRole = path.def.k === 'axis-line' ? (path.def.axis === 'y' ? 'axisY' : 'axisX') : cx.sysRole.get(path.id)?.role;
      if (axisRole === 'axisX' || axisRole === 'axisY') {   // 坐标轴上的点：t 换算成以 200 像素为单位、0.5 在原点
        let px = d.t;
        if (!d.abs) {
          const shp = cx.results.get(path.id)?.shape;
          if (shp?.k !== 'line') throw new Unsupported('坐标轴上的点（坐标轴无定义）');
          px *= Math.hypot(shp.s.b.x - shp.s.a.x, shp.s.b.y - shp.s.a.y);
        }
        b = new Buf(12); b.u16(15).u16(38).f64(0.5 + (px * (axisRole === 'axisY' ? -1 : 1)) / AXIS_PX);
      }
      else if (pd.k === 'seg' || pd.k === 'ray' || pd.k === 'line') { b = new Buf(12); b.u16(15).u16(PATH_TYPE[pd.k]).f64(d.t); }
      else if (path.def.k === 'bisect') {
        if (d.abs) throw new Unsupported('角平分线上按固定像素距离的点');
        b = new Buf(12); b.u16(15).u16(44).f64(d.t / BISECTOR_PARAMETER_SCALE);
      }
      else if (pd.k === 'perp' || pd.k === 'parallel') {
        if (path.def.k !== pd.k) {
          if (d.abs) throw new Unsupported('变换得到的垂线/平行线上的点（绝对距离尚未验证）');
          b = new Buf(12); b.u16(15).u16(PATH_TYPE.line).f64(d.t);
          rec3 = b.b; break;
        }
        // 参照线是坐标轴时单位是 200 页面像素，否则是参照线两个定义点的向量。
        const ref = cx.page.objects.find(x => x.id === pd.line);
        const refRole = ref?.def.k === 'axis-line' ? (ref.def.axis === 'y' ? 'axisY' : 'axisX') : cx.sysRole.get(pd.line)?.role;
        const viaAxis = refRole === 'axisX' || refRole === 'axisY';
        let t = d.t;
        if (viaAxis && !d.abs) { const shp = cx.results.get(path.id)?.shape; if (shp?.k !== 'line') throw new Unsupported('垂线/平行线无定义'); t *= Math.hypot(shp.s.b.x - shp.s.a.x, shp.s.b.y - shp.s.a.y); }
        else if (!viaAxis && d.abs) throw new Unsupported('垂线/平行线上以像素计的点（参照线不是坐标轴）');
        if (refRole === 'axisY') t = -t;
        b = new Buf(12); b.u16(15).u16(pd.k === 'perp' ? 47 : 46).f64(viaAxis ? t / AXIS_PX + 0.5 : t + 0.5);
      }   // 垂线/平行线：文件里 t=0.5 在所过的点，单位是参照线两个定义点的向量（原版采集 pl2/pl3）
      else if (pd.k === 'circle' || pd.k === 'circle-seg') { b = new Buf(20); b.u16(15).u16(28).f64(Math.cos(d.t)).f64(Math.sin(d.t)); }
      else if (pd.k === 'arc-circle' || pd.k === 'arc3' || pd.k === 'arc-center') { b = new Buf(12); b.u16(15).u16(67).f64(d.t); }
      else if (pd.k === 'locus' || pd.k === 'plot' || pd.k === 'pcurve') {
        const pathType = pd.k === 'pcurve' ? 99 : pd.k === 'plot' ? 58 : pd.colored ? 90 : 42;
        b = new Buf(12); b.u16(15).u16(pathType).f64(d.t);
      }
      else if (pd.k === 'circle-int') { b = new Buf(20); b.u16(15).u16(16).f64(Math.cos(d.t)).f64(-Math.sin(d.t)); }
      else if (pd.k === 'poly') {
        let side = d.edge, u = d.t;
        if (side === undefined) {
          const shp = cx.results.get(path.id)?.shape;
          if (shp?.k !== 'poly') throw new Unsupported('多边形上的点（无法将旧周长比例换算为边）');
          ({ edge: side, t: u } = polygonEdgeAt(shp.pts, d.t));
        }
        if (!Number.isInteger(side) || side < 0 || side >= pd.pts.length || side > 0xffff || !Number.isFinite(u)) throw new Unsupported('多边形上的点参数');
        b = new Buf(20); b.u16(15).u16(pd.pts.length === 3 ? 52 : pd.pts.length === 4 ? 53 : pd.pts.length === 5 ? 54 : 55).f64(u).u16(side);
      } else throw new Unsupported(`依附于${pd.k}的点`);
      rec3 = b.b; break;
    }
    case 'mid': hdr = header(1, 1, 11, o, 'point'); parents = [ix(d.seg)]; break;
    case 'inter': {
      if (d.curve) throw new Unsupported('数值曲线交点');
      const aDef = need(cx.page.objects.find(x => x.id === d.a), '交点缺少父对象').def;
      const bDef = need(cx.page.objects.find(x => x.id === d.b), '交点缺少父对象').def;
      const A = baseGeometryDef(cx.page, aDef), B = baseGeometryDef(cx.page, bDef);
      const isRound = (def: Def) => isCircleDef(def) || isArcDef(def);
      const nC = Number(isRound(A)) + Number(isRound(B));
      const isPaths = (def: Def) => def.k === 'locus' || def.k === 'plot' || def.k === 'pcurve';
      if (A.k === 'ray' && B.k === 'poly' && d.branch === 0 && !d.alternate) {
        hdr = header(93, 1, 45, o, 'point'); parents = [ix(d.a), ix(d.b)]; break;
      }
      if (aDef.k === 'plot' && bDef.k === 'plot' && aDef.sys === bDef.sys) {
        const fa = cx.page.objects.find(x => x.id === aDef.func)?.def;
        const fb = cx.page.objects.find(x => x.id === bDef.func)?.def;
        if (fa?.k === 'func' && fb?.k === 'func' && (fa.form ?? 'y=f(x)') === 'y=f(x)' && (fb.form ?? 'y=f(x)') === 'y=f(x)') {
          if (!Number.isInteger(d.branch) || d.branch < 0 || d.branch > 0xffffffff) throw new Unsupported('曲线交点序号');
          hdr = header(98, 1, 45, o, 'point'); parents = [ix(d.a), ix(d.b)];
          rec3 = new Buf(8).u16(98).u16(0).u32(d.branch).b; break;
        }
      }
      if (((isStraightDef(A) || isRound(A)) && isPaths(B)) || ((isStraightDef(B) || isRound(B)) && isPaths(A))) {
        // 方法 98：父对象 [直线型或圆型, 曲线]，2003 = [u16 98][u16 0][u32 序号]。
        if (!Number.isInteger(d.branch) || d.branch < 0 || d.branch > 0xffffffff) throw new Unsupported('曲线交点序号');
        hdr = header(98, 1, 45, o, 'point'); parents = isPaths(A) ? [ix(d.b), ix(d.a)] : [ix(d.a), ix(d.b)];
        const b = new Buf(8); b.u16(98).u16(0).u32(d.branch); rec3 = b.b; break;
      }
      if ([A, B].some(def => !isStraightDef(def) && !isRound(def)) || d.branch < 0 || d.branch > (nC ? 1 : 0)) throw new Unsupported('弧或其它路径的交点');
      const method = nC === 0 ? 9 : nC === 1 ? 11 + d.branch : 13 + d.branch;
      hdr = header(method, 1, 45, o, 'point');
      parents = nC === 1 && isRound(A) ? [ix(d.b), ix(d.a)] : [ix(d.a), ix(d.b)]; break;
    }
    case 'translate': {
      const by = d.by;
      if (role === 'unitX' || role === 'unitY') {
        const unitX = role === 'unitX';
        hdr = header(unitX ? 52 : sys?.two ? 55 : 54, 1, 40, o, 'point', sys?.two && !unitX ? undefined : { b2: role === 'unitY' ? 4 : o.hidden ? 1 : 0 });   // 矩形/三角网格：纵轴单位点是独立的（方法 55，可见，原版采集 probe_grid2）
        parents = [role === 'unitX' ? ix(d.src) : ix(sys!.unitX)];
        const b = new Buf(12); b.u16(unitX ? 52 : sys?.two ? 55 : 54).u16(0).f64(by.mode !== 'rect' ? CM : unitX ? by.dxPx ?? cmToPx(by.dx) : by.dyPx ?? cmToPx(by.dy)); rec3 = b.b; break;
      }
      if (by.mode === 'vector') { hdr = header(16, 1, 4, o, 'point'); parents = [ix(d.src), ix(by.from), ix(by.to)]; }
      else if (by.mode === 'rect') {
        const xMarked = by.dxBy !== undefined, yMarked = by.dyBy !== undefined;
        const method = xMarked ? (yMarked ? 20 : 19) : (yMarked ? 18 : 17);
        hdr = header(method, 1, 4, o, 'point');
        parents = [ix(d.src), ...(xMarked ? [ix(by.dxBy!)] : []), ...(yMarked ? [ix(by.dyBy!)] : [])];
        if (method === 17) {
          const b = new Buf(52); b.u16(17).u16(0).f64(by.dxPx ?? cmToPx(by.dx)).f64(by.dx).u32(1).f64(by.dyPx ?? cmToPx(by.dy)).f64(by.dy).u32(1); rec3 = b.b;
        } else if (method !== 20) {
          const fixed = method === 18 ? by.dx : by.dy;
          rec3 = new Buf(28).u16(method).u16(0).f64((method === 18 ? by.dxPx : by.dyPx) ?? cmToPx(fixed)).f64(fixed).u32(1).u32(0).b;
        }
      } else {
        const dm = 'm' in by.dist, am = 'pts' in by.angle;
        if ('m' in by.angle) {
          const marker = 'marker' in by.angle;
          if ('m' in by.dist) {
            hdr = header(marker ? 118 : 26, 1, 4, o, 'point'); parents = [ix(d.src), ix(by.angle.m), ix(by.dist.m)];
          } else if ('fixed' in by.dist) {
            const method = marker ? 117 : 23;
            hdr = header(method, 1, 4, o, 'point'); parents = [ix(d.src), ix(by.angle.m)];
            rec3 = new Buf(28).u16(method).u16(0).f64(by.distPx ?? cmToPx(by.dist.fixed)).f64(by.dist.fixed).u32(1).u32(0).b;
          } else throw new Unsupported('极坐标平移距离');
          break;
        }
        if (!dm && !('fixed' in by.dist)) throw new Unsupported('极坐标平移距离');
        if (!dm && !am) {
          const th = (((by.angle as { fixed: number }).fixed) * Math.PI) / 180;
          hdr = header(21, 1, 4, o, 'point'); parents = [ix(d.src)];
          const b = new Buf(60); b.u16(21).u16(0).f64(-Math.sin(th)).f64(Math.cos(th)).f64((by.angle as { fixed: number }).fixed).u32(1).f64(by.distPx ?? cmToPx((by.dist as { fixed: number }).fixed)).f64((by.dist as { fixed: number }).fixed).u32(1); rec3 = b.b;
        } else if (dm && !am) {          // 标记距离 + 固定角度：方法 24
          const deg = (by.angle as { fixed: number }).fixed, th = (deg * Math.PI) / 180;
          hdr = header(24, 1, 4, o, 'point'); parents = [ix(d.src), ix((by.dist as { m: Id }).m)];
          const b = new Buf(36); b.u16(24).u16(0).f64(-Math.sin(th)).f64(Math.cos(th)).f64(deg).u32(1).u32(0); rec3 = b.b;
        } else if (!dm && am) {          // 固定距离 + 标记角度：方法 22
          const cmv = (by.dist as { fixed: number }).fixed;
          hdr = header(22, 1, 4, o, 'point'); parents = [ix(d.src), ...(by.angle as { pts: [Id, Id, Id] }).pts.map(ix)];
          const b = new Buf(28); b.u16(22).u16(0).f64(by.distPx ?? cmToPx(cmv)).f64(cmv).u32(1).u32(0); rec3 = b.b;
        } else {                         // 都标记：方法 25
          hdr = header(25, 1, 4, o, 'point'); parents = [ix(d.src), ...(by.angle as { pts: [Id, Id, Id] }).pts.map(ix), ix((by.dist as { m: Id }).m)];
        }
      }
      break;
    }
    case 'rotate': {
      if (d.angle.mode === 'fixed') {
        const th = (d.angle.deg * Math.PI) / 180;
        hdr = header(27, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center)];
        const b = new Buf(36); b.u16(27).u16(0).f64(-Math.sin(th)).f64(Math.cos(th)).f64(d.angle.deg).u32(1).u32(0); rec3 = b.b;
      } else if (d.angle.mode === 'marked') { hdr = header(28, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.angle.a), ix(d.angle.v), ix(d.angle.b)]; }
      else if (d.angle.mode === 'mark') { hdr = header(119, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.angle.m)]; }
      else { hdr = header(29, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.angle.m)]; }   // 角度取自参数/度量值（原版采集 s01/s02）
      break;
    }
    case 'dilate': {
      if (d.ratio.mode === 'fixed') { hdr = header(30, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center)]; const b = new Buf(12); b.u16(30).u16(0).f64(d.ratio.num / d.ratio.den); rec3 = b.b; }
      else if (d.ratio.mode === 'marked' && d.ratio.c !== undefined) { hdr = header(32, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.ratio.a), ix(d.ratio.b), ix(d.ratio.c)]; }   // 三点标记比（原版采集 r3）
      else if (d.ratio.mode === 'marked') { hdr = header(31, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.ratio.a), ix(d.ratio.b)]; }
      else { hdr = header(33, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.ratio.m)]; }
      break;
    }
    case 'plotxy': hdr = header(d.polar ? 70 : 69, 1, 56, o, 'point'); parents = [ix(d.x), ix(d.y), ix(d.sys)]; break;
    case 'pointval':   // 在路径上绘制点（值）：取自数值对象时方法 95，父对象 [数值, 路径]（样例）；固定值时方法 123，父对象 [路径]，2003 = [u16 123][u16 0][f64 值]（原版采集 pv01）
      if (d.value !== undefined) { hdr = header(95, 1, 56, o, 'point'); parents = [ix(d.value), ix(d.path)]; }
      else { hdr = header(123, 1, 56, o, 'point'); parents = [ix(d.path)]; const b = new Buf(12); b.u16(123).u16(0).f64(d.fixed ?? 0); rec3 = b.b; }
      break;
    case 'axispt': { hdr = header(d.axis === 'y' ? 109 : 110, 1, 56, o, 'point'); parents = [ix(d.value), ix(d.sys)]; const b = new Buf(12); b.u16(d.axis === 'y' ? 109 : 110).u16(0).f64(0); rec3 = b.b; break; }   // 在轴上按数值画点：父对象 [数值, 坐标系]（样例）
    case 'plotfix': { hdr = header(67, 1, 56, o, 'point'); parents = [ix(d.sys)]; const b = new Buf(20); b.u16(67).u16(0).f64(d.x).f64(d.y); rec3 = b.b; break; }   // 固定坐标的点（原版采集 px01）
    case 'reflect': hdr = header(34, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.mirror)]; break;
    case 'seg': case 'ray': case 'line': {
      if (role === 'axisX' || role === 'axisY') {
        hdr = header(58, 9, 38, o, 'plain'); axisStyle(hdr, o); parents = [ix(d.a), ix(d.b)];
        const t = new Buf(4); t.u16(role === 'axisX' ? 1 : 0).u16((role === 'axisX' ? sys?.piX : sys?.piY) ? 1 : 0);
        tail = [[2309, t.b]];
        if (o.label !== undefined) { const [l5, l8] = labelRec(o.label, o.labelShown, true, !!o.toolLabel); tail.push([2005, l5], [2008, l8]); }
        label = false; break;
      }
      const m = d.k === 'seg' ? [2, 14] : d.k === 'ray' ? [64, 13] : [63, 12];
      hdr = header(m[0], 2, m[1], o, 'line'); parents = [ix(d.a), ix(d.b)]; break;
    }
    case 'axis-unit': {
      if (d.direction !== 'y' || d.origin !== undefined) throw new Unsupported('轴单位点的方向或原点');
      const axis = cx.page.objects.find(obj => obj.id === d.axis)?.def;
      const method = d.distance !== undefined ? 55 : axis?.k === 'axis-line' && axis.mode === 'distance' && axis.axis === 'x' ? 56 : 54;
      hdr = header(method, 1, 40, o, 'point', method === 54 || method === 56 ? { b2: 4 } : undefined);
      parents = [ix(d.axis)];
      rec3 = new Buf(12).u16(method).u16(0).f64(d.distance ?? CM).b;
      break;
    }
    case 'axis-line': {
      if (d.mode === 'distance' && d.origin === undefined) throw new Unsupported('距离轴缺少原点');
      if (d.mode === 'circle' && d.origin !== undefined) throw new Unsupported('圆轴带有额外原点');
      hdr = header(d.mode === 'distance' ? 59 : 60, 9, 38, o, 'plain'); axisStyle(hdr, o);
      parents = d.mode === 'distance' ? [ix(d.origin!), ix(d.unit)] : [ix(d.unit)];
      tail = [[2309, new Buf(4).u16(d.axis === 'x' ? 1 : 0).u16(d.pi ? 1 : 0).b]];
      if (o.label !== undefined) { const [l5, l8] = labelRec(o.label, o.labelShown, true, !!o.toolLabel); tail.push([2005, l5], [2008, l8]); }
      label = false; break;
    }
    case 'parallel': hdr = header(6, 2, 46, o, 'line'); parents = [ix(d.pt), ix(d.line)]; break;
    case 'perp': hdr = header(5, 2, 47, o, 'line'); parents = [ix(d.pt), ix(d.line)]; break;
    case 'bisect': hdr = header(7, 2, 44, o, 'line'); parents = [ix(d.a), ix(d.v), ix(d.b)]; break;
    case 'circle': hdr = header(3, 3, 28, o, 'line'); parents = [ix(d.c), ix(d.p)]; break;
    case 'circle-seg': hdr = header(4, 3, 28, o, 'line'); parents = [ix(d.c), ix(d.seg)]; break;
    case 'arc-circle': hdr = header(79, 12, 67, o, 'line'); parents = [ix(d.circle), ix(d.a), ix(d.b)]; break;
    case 'arc3': hdr = header(81, 12, 67, o, 'line'); parents = [ix(d.a), ix(d.b), ix(d.c)]; break;
    case 'arc-center': hdr = header(80, 12, 67, o, 'line'); parents = [ix(d.c), ix(d.a), ix(d.b)]; break;
    case 'poly': hdr = header(8, 4, d.pts.length === 3 ? 52 : d.pts.length === 4 ? 53 : d.pts.length === 5 ? 54 : 55, o, 'region'); parents = d.pts.map(ix); break;
    case 'circle-int': hdr = header(10, 5, 16, o, 'region'); parents = [ix(d.circle)]; break;
    case 'arc-int': hdr = header(d.mode === 'sector' ? 82 : 83, 13, d.mode === 'sector' ? 68 : 69, o, 'region'); parents = [ix(d.arc)]; break;
    case 'colorize': {
      const cls = transformClass(cx, d.src);
      hdr = header(75, cls.cat, cls.kind, o, cls.mode); parents = [ix(d.src), ...d.params.map(ix)];
      const b = new Buf(24); b.u16(75).u16(0).u32(({ color: 0x10, gray: 0x20, rgb: 0x30, hsv: 0x40 }[d.mode]) | ['none', 'one', 'two'].indexOf(d.cycle)).f64(d.from).f64(d.to); rec3 = b.b; break;
    }
    case 'measure': {
      if (d.m === 'coords') {
        const pt = need(cx.page.objects.find(x => x.id === d.refs[0]), '坐标度量缺少父点');
        const shape = cx.results.get(o.id)?.shape;
        let text: string;
        if (shape?.k === 'coords') {
          text = `<?1<H<?1<H<SS2${runT(pt.label ?? 'A')}>${runT(': ')}>>${runT('(')}${runT(shape.x.toFixed(2))}${runT(', ')}${runT(shape.y.toFixed(2))}${runT(')')}>>`;
        } else {
          const cache = (o.src as CoordinateSource | undefined)?.coordinateCache;
          if (cache !== undefined) {
            const bytes = typeof cache === 'string' ? enc.encode(cache) : undefined;
            if (!bytes?.length || bytes.length > 0xffff || !isCoordinateCacheMarkup(bytes)) throw new Unsupported('坐标度量的来源缓存尚不能完整写回');
          }
          text = cache ?? EMPTY_RUN;
        }
        hdr = header(49, 0, 34, o, 'plain'); parents = d.refs.map(ix);
        tail = [[2300, rich2300(text, o.at)], ...valueLabel(o), [2008, new Buf(2).u16(++cx.measureCount).b]]; label = false; break;
      }
      if (d.m === 'equation') {
        const sp = cx.page.objects.find(x => x.id === d.refs[0]), eq = (cx.results.get(o.id)?.shape as { eq?: Eq } | undefined)?.eq;
        if (!sp || !eq) throw new Unsupported('方程度量（无数值）');
        const nm = measureTitle(cx.page, cx.results, o);
        hdr = header(eq.kind === 'line' ? 50 : 51, 0, eq.kind === 'line' ? 36 : 37, o, 'plain'); parents = d.refs.map(ix);
        tail = [[2300, rich2300(equationMarkup(nm, eq), o.at)], [2008, new Buf(2).u16(++cx.measureCount).b]]; label = false; break;
      }
      const m = MEASURE[d.m];
      if (!m) throw new Unsupported(`度量“${d.m}”`);
      const unit = (cx.results.get(o.id)?.shape as { q?: { u?: string } } | undefined)?.q?.u ?? (m[2] === 48 ? 'distance' : m[2] === 49 ? 'angle' : 'none');
      hdr = header(d.m === 'distance' && cx.results.get(d.refs[1])?.shape?.k === 'line' ? 38 : m[0], m[1], m[2], o, 'plain'); parents = d.refs.map(ix); tail = [[2307, textRec2307(o, objectPrecision(cx, o, unit))], ...valueLabel(o), [2008, new Buf(2).u16(++cx.measureCount).b]]; label = false; break;
    }
    case 'param': {
      if (d.slider) throw new Unsupported('参数滑块范围');
      const kind = d.unit === 'angle' ? 81 : d.unit === 'distance' ? 80 : 79;
      hdr = header(0, 11, kind, o, 'plain');
      const [l5, l8] = labelRec(d.name, false, true, !!o.toolLabel); const lb = new Uint8Array(l5); new DataView(lb.buffer).setUint16(0, 7, true);
      tail = [[2311, record2311('param', numTokens(d.value, d.unit, true), { plain: !d.showEdit, decimals: objectPrecision(cx, o, d.unit), unit: d.unit })], [2005, lb], [2008, l8], [2211, rect2211(o.at ?? { x: 10, y: 5 }, 54, 31)]];
      label = false; break;
    }
    case 'calc': case 'func': {
      if (d.k === 'func' && d.derivativeOf !== undefined) throw new Unsupported('保留来源关系的导函数');
      if (d.k === 'func' && d.symbol) throw new Unsupported('用“y=”记号显示的函数');
      const refs = parentsOf(d), isFn = d.k === 'func';
      const result = cx.results.get(o.id)?.shape;
      const u = result?.k === 'num' ? result.q.u : d.k === 'calc' ? d.unit : undefined;
      // 原版另存保留带引用计算（方法 48）的类型号；无引用常量计算按实际结果分类。
      const storedUnit = d.k === 'calc' && refs.length ? d.unit : u;
      const calcKind = storedUnit === 'distance' ? 48 : storedUnit === 'angle' ? 49 : 51;
      hdr = header(refs.length ? (isFn ? 71 : 48) : 0, 11, isFn ? 57 : calcKind, o, 'plain'); parents = refs.length ? refs.map(ix) : undefined;
      const toks = exprTokens(d.expr, id => need(refs.indexOf(id) < 0 ? undefined : refs.indexOf(id), '表达式引用'));
      tail = [[2311, record2311(isFn ? 'func' : 'calc', toks, { refs: refs.length > 0, decimals: isFn ? undefined : objectPrecision(cx, o, u ?? d.unit), valueDisplay: isFn ? undefined : valueDisplayCode(o), at: o.at, form: isFn ? d.form : undefined })]];
      if (!isFn) tail.push(...valueLabel(o), [2008, new Buf(2).u16(cx.measureCount++).b]);
      if (isFn) { const [l5, l8] = labelRec(d.name, false, true, !!o.toolLabel); const lb = new Uint8Array(l5); new DataView(lb.buffer).setUint16(0, 6, true); tail.push([2005, lb], [2008, l8]); }
      if (refs.length === 0) tail.push([2211, rect2211(o.at ?? { x: 10, y: 5 })]);   // 带引用的计算不写位置记录（原版会因此拒绝文件）
      label = false; break;
    }
    case 'button': {
      const a = d.action;
      let A = 0, B = 0, tparents: Id[] = [], rec3b: Uint8Array | undefined, aux = 0;
      if (a.type === 'hideshow') {
        // 第一个数 A 是（将要执行的）动作：0 隐藏、1 显示；第二个数 B 是位标志：1 显示后选定、2 淡入淡出、4 切换（原版采集 hb01，12 种组合）
        const first = a.mode === 'toggle' ? (a.first ?? 'hide') : a.mode;
        A = first === 'hide' ? 0 : 1; B = (a.select === false ? 0 : 1) | (a.fade === false ? 0 : 2) | (a.mode === 'toggle' ? 4 : 0); tparents = a.targets;
      }
      else if (a.type === 'animate') {
        // 2003（36 字节）：偏移 6 的高半字节是方向（0 向前 1 向后 2 双向 3 随机），偏移 8 的 f32 是速度（慢 4、中 24、快 80）。真实鼠标采集
        // 偏移 6 的 u16：位 12–13 是方向，0x8000 位是“只播放一次”（原版采集 v-anim、on01）
        A = 2; tparents = a.targets;
        rec3b = animationRecord(a);
      }
      else if (a.type === 'move') { A = 3; B = { slow: 0, medium: 1, fast: 2, high: 3 }[a.speed]; tparents = [a.from, a.to, ...(a.pairs ?? []).flat()]; aux = a.toInitial ? 1 : a.legacyFinal ? 0x10000 : 0; }
      else if (a.type === 'series') {
        // A=7，B 位标志：1 依序、2 取消选定、4 停止动画、8 清除追踪、16 首动作停止、32 持续时间；+16 的 u32：依序时是动作间暂停、持续时间时是时长（0.1 秒），其余为 600；父对象是被执行的按钮（原版采集 se01）
        A = 7; B = (a.mode === 'seq' ? 1 : 0) | (a.deselect ? 2 : 0) | (a.stopAnim ? 4 : 0) | (a.clearTraces ? 8 : 0) | (a.after === 'first' ? 16 : a.after === 'duration' ? 32 : 0); tparents = a.buttons;
        aux = a.mode === 'seq' ? Math.round((a.seconds ?? 0) * 10) : a.after === 'duration' ? Math.round((a.seconds ?? 0) * 10) : 600;
      }
      else if (a.type === 'link' && a.url) {
        const ub = enc.encode(a.url), total = (26 + ub.length + 1 + 3) & ~3;
        const lb = new Buf(total); lb.u32(2310).u32(total).u32(12).u16(6).u16(0).u32(0).u16(fpx(o.at?.x ?? d.at.x)).u16(fpx(o.at?.y ?? d.at.y)).u16(ub.length); lb.b.set(ub, 26);
        hdr = header(0, 10, 23, o, 'plain'); parents = undefined;
        const [l5] = labelRec(d.text, false, true, !!o.toolLabel); const lab = new Uint8Array(l5); new DataView(lab.buffer).setUint16(0, 6, true);
        const rc = new Buf(8); rc.u16(fpx(d.at.x)).u16(fpx(d.at.y)).u16(fpx(d.at.x + d.w)).u16(fpx(d.at.y + d.h));
        tail = [[2310, lb.b], [2005, lab], [2008, new Buf(2).u16(1).b], [2210, rc.b]]; label = false; break;
      }
      else if (a.type === 'link' && !a.url && a.page >= 1) {
        // 链接到页面：方法 0、无父对象；A=5，+16 的 u32 是页序号（从 0 开始）（原版采集 lb01）
        const lb = new Buf(24); lb.u32(2310).u32(24).u32(12).u16(5).u16(0).u32(a.page - 1).u16(fpx(o.at?.x ?? d.at.x)).u16(fpx(o.at?.y ?? d.at.y));
        hdr = header(0, 10, 23, o, 'plain'); parents = undefined;
        const [l5] = labelRec(d.text, false, true, !!o.toolLabel); const lab = new Uint8Array(l5); new DataView(lab.buffer).setUint16(0, 6, true);
        const rc = new Buf(8); rc.u16(fpx(d.at.x)).u16(fpx(d.at.y)).u16(fpx(d.at.x + d.w)).u16(fpx(d.at.y + d.h));
        tail = [[2310, lb.b], [2005, lab], [2008, new Buf(2).u16(1).b], [2210, rc.b]]; label = false; break;
      }
      else if (a.type === 'sound') { A = a.funcs.length === 2 ? 9 : 8; tparents = a.funcs; }
      else if (a.type === 'scroll') { A = 4; B = a.where === 'center' ? 1 : 0; tparents = [a.point]; }
      else throw new Unsupported(`${a.type} 按钮`);
      hdr = header(62, 10, 23, o, 'plain');
      parents = tparents.map(ix); rec3 = rec3b;
      const b = new Buf(24); b.u32(2310).u32(24).u32(12).u16(A).u16(B).u32(aux).u16(fpx(o.at?.x ?? d.at.x)).u16(fpx(o.at?.y ?? d.at.y));
      const [l5] = labelRec(d.text, false, true, !!o.toolLabel); const lb = new Uint8Array(l5); new DataView(lb.buffer).setUint16(0, 4, true);
      tail = [[2310, b.b], [2005, lb], [2008, new Buf(2).u16(1).b]]; label = false; break;
    }
    case 'text': {
      const rich = richTextMarkup(d, cx.fonts);
      if (d.anchor !== undefined && !d.off) throw new Unsupported('附着在点上的文本（没有偏移）');
      if (d.anchor !== undefined && !d.refs?.length) throw new Unsupported('附着文本缺少原版需要的引用对象');
      if (d.anchor !== undefined || d.refs?.length) {   // 方法 90 的首个父对象为锚点；方法 73 的父对象全为插入对象。
        const box = cx.results.get(o.id)?.shape as { at?: { x: number; y: number } } | undefined;
        const anchor = d.anchor === undefined ? undefined : cx.results.get(d.anchor);
        // 原版在两直线平行时仍保存附着文本的最后位置。只允许解码器能恢复的居中偏移。
        const cached = anchor?.status === 'undefined' && d.off?.x === -d.w / 2 && d.off.y === -d.h / 2
          && [d.at.x, d.at.y].every(value => Number.isInteger(value) && value === fpx(value));
        const at = d.anchor === undefined || cached ? d.at : box?.at;
        if (!at) throw new Unsupported('附着在点上的文本（无位置）');
        const f = d.font, X = (v: number) => v.toString(16).toUpperCase(), fi = cx.fonts.indexOf(originalFontName(f.name)), [cr, cg, cb] = hex(f.color);
        const attrs = `#${X(Math.max(1, Math.round(f.size)))}P${fi > 0 ? X(fi) : ''}${f.bold ? 'W2' : ''}${f.italic ? 'S2' : ''}${f.underline ? 'U2' : ''}${cr + cg + cb > 0 ? `R${X(cr + 1)}G${X(cg + 1)}L${X(cb + 1)}` : ''}`;
        const lead = d.anchor === undefined ? 1 : 2;
        const runs = d.text.split('\n').map(line => {
          let at = 0, content = '';
          for (const match of line.matchAll(TEXT_REF)) {
            if (match.index > at) content += runT(line.slice(at, match.index));
            const index = Number(match[1]) + lead, mode = match[2] ?? '';
            if (index > 0xffff) throw new Unsupported('文字插入对象序号超出原版格式范围');
            const digits = mode || index >= 10 ? X(index).padStart(4, '0') : X(index);
            content += `<?x${mode}${digits}>`;
            at = match.index + match[0].length;
          }
          if (at < line.length) content += runT(line.slice(at));
          return `<H${content || EMPTY_RUN}>`;
        }).join('');
        const markup = rich ?? `<S${attrs}<VL${runs}>>`, mb = enc.encode(markup);
        hdr = header(d.anchor === undefined ? 73 : 90, 0, 59, o, 'plain'); hdr.set(hex(/^#[0-9a-f]{6}$/i.test(d.font.color) ? d.font.color : '#000000'), 12); parents = [...(d.anchor === undefined ? [] : [ix(d.anchor)]), ...(d.refs ?? []).map(ix)];
        const field = (18 + mb.length + 1 + 1) & ~1, recLen = (18 + mb.length + 1 + 3) & ~3;
        const t = new Buf(recLen); t.u32(0x8fc).u32(field).u32(4).u16(fpx(at.x)).u16(fpx(at.y)).u16(mb.length); t.b.set(mb, 18);
        tail = [[2300, t.b], [2008, new Uint8Array(2)]]; label = false; break;
      }
      hdr = header(0, 0, 19, o, 'plain'); hdr.set(hex(/^#[0-9a-f]{6}$/i.test(d.font.color) ? d.font.color : '#000000'), 12);   // 对象头颜色是文字的缺省颜色
      // <T 后面的十六进制数是该段文字的 UTF-8 字节数（abc→3，“你好 123”→A，line1→5），不是字体号
      // # 后的字号按十六进制写入；原版实测其数字与页面逻辑像素的文字绘制尺寸对应。
      const f = d.font, X = (v: number) => v.toString(16).toUpperCase(), fi = cx.fonts.indexOf(originalFontName(f.name)), [cr, cg, cb] = hex(f.color);
      const attrs = `#${X(Math.max(1, Math.round(f.size)))}P${fi > 0 ? X(fi) : ''}${f.bold ? 'W2' : ''}${f.italic ? 'S2' : ''}${f.underline ? 'U2' : ''}${cr + cg + cb > 0 ? `R${X(cr + 1)}G${X(cg + 1)}L${X(cb + 1)}` : ''}`;
      const markup = rich ?? `<S${attrs}<VL${d.text.split(String.fromCharCode(10)).map(l => `<T${enc.encode(l).length.toString(16).toUpperCase()}x${l}>`).join('')}>>`, mb = enc.encode(markup);
      const field = (18 + mb.length + 1 + 1) & ~1, recLen = (18 + mb.length + 1 + 3) & ~3;
      const t = new Buf(recLen); t.u32(0x8fc).u32(field).u32(4).u16(fpx(d.at.x)).u16(fpx(d.at.y)).u16(mb.length); t.b.set(mb, 18);
      const r = new Buf(8); r.u16(fpx(d.at.x)).u16(fpx(d.at.y)).u16(fpx(d.at.x + d.w)).u16(fpx(d.at.y + d.h));
      tail = [[2300, t.b], [2008, new Uint8Array(2)], [2200, r.b]]; label = false; break;
    }
    case 'image': {
      if (d.clip !== undefined) throw new Unsupported('剪裁到多边形的图片');
      const { w, h } = imageResource(d);
      const ri = need(cx.images.get(o), '图片资源');
      const sz = new Buf(16); sz.u32(w).u32(h).u32(w).u32(h);
      tail = [[2316, sz.b]];
      let method = 0;
      const placement = d.placement;
      if (placement?.kind === 'center') {
        method = 99; parents = [ix(placement.center)];
        rec3 = new Buf(28).u16(method).u16(0).f64(placement.sx).f64(placement.sy).f64(placement.angle).b;
      } else if (placement?.kind === 'corners') {
        method = placement.pts.length === 2 ? 85 : 100;
        parents = placement.pts.map(ix);
      } else {
        const [aa, ab, tx, ac, ad, ty] = d.affine ?? [d.w, 0, d.at.x, 0, d.h, d.at.y];
        const a = new Buf(48); a.f64(aa / w).f64(ab / h).f64(tx).f64(ac / w).f64(ad / h).f64(ty);
        tail.push([2216, a.b]);
      }
      hdr = header(method, 16, d.drawing ? 98 : 78, o, 'plain'); new DataView(hdr.buffer).setUint32(20, ri, true);
      tail.push([8004, new Buf(2).u16(ri).b]); label = false; break;
    }
    case 'custom-point': {
      // 方法 101、大类 1、类型 89：父对象 [象点, 原象点, 驱动点, …依赖链]（原版夹具 fixtures-p1/pic96 的最后一个对象）
      hdr = header(101, 1, 89, o, 'point');
      parents = [ix(d.img), ix(d.src), ix(d.pre), ...d.body.map(ix)];
      break;
    }
    case 'custom-image': {
      // 方法 96、大类 6、类型 91：父对象同上，源图片在第二位；2003 = [u16 96][u16 0][f64 允许失真度]；
      // 2306 = [f64 0][f64 1][u32 采样数][u16 4][u16 1]…偏移 32 的 u32 为 1（原版夹具 warp-native.gsp）
      if (!Number.isInteger(d.samples) || d.samples < 1 || d.samples > 0xffffffff || !Number.isFinite(d.distortion)) throw new Unsupported('图片取样变换的参数');
      hdr = header(96, 6, 91, o, 'plain');
      parents = [ix(d.img), ix(d.src), ix(d.pre), ...d.body.map(ix)];
      rec3 = new Buf(12).u16(96).u16(0).f64(d.distortion).b;
      const b = new Buf(40); b.f64(0).f64(1).u32(d.samples).u16(4).u16(1); b.o = 32; b.u32(1);
      tail = [[2306, b.b]]; label = false; break;
    }
    case 'image-clip': {
      hdr = header(108, 16, 78, o, 'plain');
      new DataView(hdr.buffer).setUint32(20, cx.images.size, true);
      parents = [ix(d.src), ix(d.clip)];
      const size = new Buf(16);
      d.size.forEach(n => size.u32(n));
      tail = [[2316, size.b]]; label = false; break;
    }
    case 'table': {
      if (d.cols.length < 1) throw new Unsupported('空表格');
      const cols = d.cols.map(id => {
        const obj = cx.page.objects.find(x => x.id === id), result = cx.results.get(id), shape = result?.shape;
        if (obj?.def.k === 'text' && o.hidden) return { obj, unit: 'text' as const, live: 'undefined' as const, precision: 0 };
        if (obj?.def.k === 'measure' && obj.def.m === 'coords' && shape?.k === 'coords' && Number.isFinite(shape.x) && Number.isFinite(shape.y)) {
          return { obj, unit: 'coords' as const, live: [shape.x, shape.y] as TableCell, precision: Math.min(100, objectPrecision(cx, obj)) };
        }
        const value = obj?.def;
        if (!obj || (value?.k !== 'measure' && value?.k !== 'calc' && value?.k !== 'param') ||
          (shape?.k !== 'num' && !(value.k === 'calc' && result?.status === 'undefined'))) throw new Unsupported('表格的列不是可写入的数值');
        const unit = shape?.k === 'num' ? shape.q.u : value.k === 'calc' ? value.unit : 'none';
        if (unit === 'angle' && cx.display.angleUnit === 'rad' || unit === 'distance' && cx.display.distUnit !== 'cm') throw new Unsupported('表格的数值单位尚待原版验证');
        const precision = Math.min(100, objectPrecision(cx, obj, unit));
        return { obj, unit, live: tableCellOf(shape, precision), precision };
      });
      const invalidCell = (v: TableCell, i: number) => {
        if (cols[i].unit === 'text') return !v || typeof v !== 'object' || Array.isArray(v);
        if (cols[i].unit === 'coords') return !Array.isArray(v) || v.length !== 2 || v.some(n => !Number.isFinite(n));
        return !Number.isFinite(v) && v !== 'undefined' && v !== 'positive-infinity' && v !== 'negative-infinity';
      };
      if (d.rows.some(row => row.length !== cols.length || row.some(invalidCell))) throw new Unsupported('表格包含无法写入的单元格');
      const last = d.rows.at(-1);
      // 原版另存时只重算可见表格的最后一行，隐藏表格仍写缓存。
      if (!o.hidden && last && cols.some(({ live, precision }, i) => {
        const rounded = (v: number) => String(Number(v.toFixed(precision)));
        return formatTableCell(live, rounded) !== formatTableCell(last[i], rounded);
      })) {
        throw new Unsupported('原版会重算与当前列值不同的表格最后一行');
      }
      const run = (t: string) => `<T${enc.encode(t).length.toString(16).toUpperCase()}x${t}>`;
      const textMarkup = (cell: TableCell | null | undefined) => {
        if (cell && typeof cell === 'object' && !Array.isArray(cell) && typeof cell.markup === 'string' && typeof cell.text === 'string' &&
            readTableText(enc.encode(cell.markup))?.text === cell.text) return cell.markup;
        throw new Unsupported('表格包含无法写入的说明文字');
      };
      // 2317 正文是 (列数+2) 个 '0'，各列表头，然后每行 '0' + 各列的值。
      const heads = cols.map(({ obj, unit }, i) => unit === 'text' ? textMarkup(d.textHeaders?.[i])
        : `<H<SS2${run(' ')}><SO2<SS2${run(measureTitle(cx.page, cx.results, obj))}>>>`).join('');
      const text = '0'.repeat(cols.length + 2) + heads + d.rows.map(row => '0' + cols.map(({ unit, precision }, i) => {
        const field = (v: number) => run(v.toFixed(precision).replace(/^-/, '–'));
        const cell = row[i];
        if (unit === 'text') return textMarkup(cell);
        if (Array.isArray(cell)) return `<H<0>${run('(')}${field(cell[0])}${run(', ')}${field(cell[1])}${run(')')}>`;
        if (typeof cell === 'string') return run(formatTableCell(cell, String));
        if (typeof cell !== 'number') throw new Unsupported('表格包含无法写入的单元格');
        const value = field(cell);
        if (unit === 'angle') return `<H<H${value}><!B0>>`;
        if (unit === 'distance') return `<H<H${value}>${run('厘米')}>`;
        return `<H${value}>`;
      }).join('')).join('');
      const tb = enc.encode(text), total = (28 + tb.length + 3) & ~3;
      const t = new Buf(total); t.u32(0x90d).u32(total).u32(0x10).u16(fpx(o.at?.x ?? 10)).u16(fpx(o.at?.y ?? 34)).u16(d.rows.length + 2).u16(cols.length + 1).u16(1); t.b.set(tb, 28);
      hdr = header(91, 17, 83, o, 'plain'); parents = d.cols.map(ix);
      tail = [[2317, t.b], ...valueLabel(o), [2008, new Buf(2).u16(++cx.measureCount).b]]; label = false; break;
    }
    case 'angle-mark': {
      const a = d.appearance;
      if (!a || !Number.isInteger(d.count) || d.count < 1 || d.count > 32) throw new Unsupported('角标外观');
      hdr = header({ minor: 113, reflex: 114, ccw: 115, cw: 116 }[d.mode ?? 'minor'], 18, 95, o, 'region');
      hdr[10] = ((o.style.dash === 'solid' ? 2 : o.style.dash === 'dash' ? 1 : 0) << 4) | o.style.width;
      hdr[11] = a.size;
      parents = [ix(d.a), ix(d.v), ix(d.b)];
      tail = [[2318, new Buf(12).u16(d.count).u16(a.flags).u32(a.reserved).u32(a.fill).b]];
      break;
    }
    case 'segment-mark': {
      if (!Number.isFinite(d.t) || !Number.isInteger(d.count) || d.count < 1 || d.count > 32) throw new Unsupported('线段标记参数');
      hdr = header(121, 19, 96, o, 'line');
      parents = [ix(d.seg)];
      tail = [[2319, new Buf(16).f64(d.t).u16(d.count).u16({ tick: 0, arrow: 1, filled: 3 }[d.mode]).u32(1).b]];
      break;
    }
    case 'locus': {
      if (d.rangeFraction) throw new Unsupported('轨迹的比例采样区间');
      // 轨迹（真实鼠标采集）：父对象 = [被驱动点, 路径, 驱动点, …驱动点到被驱动点之间依赖链上的对象（含被驱动点）]
      const drv = cx.page.objects.find(x => x.id === d.driver);
      if (!drv || (d.parameter ? drv.def.k !== 'param' || d.path !== undefined : !isPointDef(baseGeometryDef(cx.page, drv.def)))) throw new Unsupported('轨迹驱动对象');
      const pathId = d.parameter ? undefined : d.path ?? (drv.def.k === 'onpath' ? drv.def.path : undefined);
      if (!d.parameter && pathId === undefined) throw new Unsupported('轨迹缺少采样路径');
      const out = cx.page.objects.find(x => x.id === d.out);
      if (!out) throw new Unsupported('轨迹的被驱动对象不存在');
      const source = baseGeometryDef(cx.page, out.def);
      const point = isPointDef(source);
      const image = !d.colored && source.k === 'image';
      if (!d.parameter && !point && !image && !['seg', 'ray', 'line', 'parallel', 'perp', 'bisect', 'circle', 'circle-seg', 'arc-circle', 'arc-center', 'arc3', 'poly', 'circle-int', 'arc-int', 'locus', 'plot', 'pcurve', 'iterimg'].includes(source.k)) throw new Unsupported('轨迹对象类型');
      const ids = new Set<Id>([d.driver]), order = cx.page.objects.map(x => x.id);
      const chain = order.filter(id => { if (id === d.driver) return false; const ob = cx.page.objects.find(x => x.id === id)!; return parentsOf(ob.def).some(pp => ids.has(pp)) && (ids.add(id), true); });
      const needed = new Set<Id>([d.out]); for (let i = chain.length - 1; i >= 0; i--) { if (needed.has(chain[i])) for (const pp of parentsOf(cx.page.objects.find(x => x.id === chain[i])!.def)) needed.add(pp); }
      const used = chain.filter(id => needed.has(id));
      if (!used.includes(d.out)) throw new Unsupported('轨迹的被驱动点不依赖驱动点');
      if (d.parameter) {
        const [lo, hi] = d.parameter.range;
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) throw new Unsupported('参数轨迹范围');
        hdr = header(97, 6, d.parameter.shapes ? 43 : 42, o, 'line');
        parents = [ix(d.out), ix(d.driver), ...used.map(ix)];
        const b = new Buf(40);
        b.f64(lo).f64(hi).u32(Math.max(2, Math.round(d.samples))).u16(4).u16(3).u32(0).u32(0).u16(0).u16(drv.def.k === 'param' && drv.def.unit === 'angle' ? 1 : 0).u32(0);
        tail = [[2306, b.b], ...nameRecs(o)]; label = false; break;
      }
      const pathShape = cx.results.get(pathId!)?.shape;
      const pathObj = need(cx.page.objects.find(x => x.id === pathId), '轨迹的采样路径不存在');
      const pathDef = baseGeometryDef(cx.page, pathObj.def);
      const circlePath = pathShape?.k === 'circle' || pathShape?.k === 'disk' || (!pathShape && ['circle', 'circle-seg', 'circle-int'].includes(pathDef.k));
      const range: [number, number] = d.pathRange ?? (circlePath ? [0, Math.PI * 2] : [0, 1]);
      hdr = d.colored ? header(102, 6, 90, o, 'line') : header(35, 6, point ? 42 : 43, o, 'line');
      parents = [ix(d.out), ix(pathId!), ix(d.driver), ...used.map(ix)];
      // 依赖链长度已写入 2002。原版方法 35 和 102 的 2306 在偏移 20 使用固定标志 4。
      const samples = image ? d.samples : Math.max(2, Math.round(d.samples));
      if (image && (!Number.isInteger(samples) || samples < 0 || samples > 0xffffffff)) throw new Unsupported('图片轨迹采样数');
      const b = new Buf(40); b.f64(range[0]).f64(range[1]).u32(samples).u32(4).u32(0).u32(0).u32(1).u32(0);
      rec3 = undefined; tail = [[2306, b.b], ...nameRecs(o)]; label = false; break;
    }
    case 'picfunc': {
      if (!d.height || d.heightRaster) throw new Unsupported('绘图函数需保存为新版课件');
      hdr = header(122, 11, 97, o, 'plain'); parents = [ix(d.stroke), ix(d.sys)];
      rec3 = new Buf(16).u16(122).u16(0).u32(3).f64(0).b;
      const body = record2311('func', [], { at: o.at });
      const view = new DataView(body.buffer);
      view.setUint32(52, 0, true);
      view.setUint32(64, 2, true);
      view.setUint32(68, 1, true);
      const [l5] = labelRec(o.label ?? 'f', false, true);
      new DataView(l5.buffer).setUint16(0, 6, true);
      tail = [[2311, body], [2005, l5], [2008, new Buf(2).u16(2).b]]; label = false; break;
    }
    case 'itertable': {   // 迭代数据表（原版采集 probe_itertable）：方法 92，大类 17，类型 84，父对象 [迭代, 数值初象…]，2317 只记位置（表内容由迭代现算）
      hdr = header(92, 17, 84, o, 'plain'); parents = [ix(d.iter), ...d.cols.map(ix)];
      const t = new Buf(28); t.u32(0x90d).u32(28).u32(0x10).u16(fpx(o.at?.x ?? 10)).u16(fpx(o.at?.y ?? 64));
      tail = [[2317, t.b], ...valueLabel(o), [2008, new Buf(2).u16(1).b]]; label = false; break;
    }
    case 'pcurve': {
      hdr = header(d.polar ? 127 : 126, 6, 99, o, 'line'); parents = [ix(d.fx), ix(d.fy), ix(d.sys)];
      const b = new Buf(40); b.f64(d.lo).f64(d.hi).u32(Math.max(2, Math.round(d.samples)));   // 原版采集：默认 750 个样本；偏移 20 处 0=直角、2=极坐标，其后与函数图像记录相同
      b.o = 20; b.u16(d.polar ? 2 : 0).u16(3).u16(0).u16(0x20).u16(0x55).u16(0x49).u16(1);
      tail = [[2306, b.b], ...nameRecs(o)]; label = false; break;
    }
    case 'plot': {
      if (d.openLo || d.openHi) throw new Unsupported('函数图像的开区间端点');
      hdr = header(72, 6, 58, o, 'line'); parents = [ix(d.func), ix(d.sys)];
      const b = new Buf(40); b.f64(d.lo ?? -15.74).f64(d.hi ?? 15.74).u32(Math.max(2, Math.round(d.samples)));   // 采样数按模型保存，不用默认值猜测来源。
      const fn = cx.page.objects.find(x => x.id === d.func)?.def;
      b.o = 20; b.u16(Math.max(0, FUNC_FORMS.indexOf(fn?.k === 'func' ? fn.form ?? 'y=f(x)' : 'y=f(x)')));
      b.o = 22; b.u16(d.flags ?? 3).u16(0).u16(0x20).u16(0x55).u16(0x49).u32(d.endpointMark ?? 1);
      tail = [[2306, b.b], ...nameRecs(o)]; label = false; break;
    }
    case 'sys': {
      hdr = header(61, 8, 39, o, 'plain'); hdr[10] = 0x20;   // 颜色取对象样式（新建坐标系的样式就是原版缺省的 #c0c0c0，全库另有 #4f4f4f 等）
      hdr[2] = d.showGrid ? 0 : 1;   // 坐标系对象的“隐藏”位就是网格的显示与否（原版采集 g0/g1：隐藏网格只改这一位）
      // 2308：网格样式（1 方形、0 极坐标、2 矩形）、格点显示（g7）
      parents = [ix(d.axisX), ix(d.axisY)]; tail = [[2308, new Uint8Array([{ square: 1, polar: 0, rect: 2, tri: 2 }[d.grid], 0, d.gridPoints ? 1 : 0, 0, 0, 0, 0, 0])]]; label = false; break;
    }
    case 'iterate': {
      if (!d.maps.length || d.maps.some(m => m.length !== d.pre.length)) throw new Unsupported('迭代的映射不完整');
      if (d.random && d.legacyRandom) throw new Unsupported('迭代使用旧新版课件的随机序列');
      const param = 'param' in d.depth ? d.depth.param : undefined;
      const body = [...d.body].map(ix).sort((a, b) => a - b);
      const dv = param !== undefined ? (cx.results.get(param)?.shape as { q?: { v: number } } | undefined)?.q?.v : 'fixed' in d.depth ? d.depth.fixed : undefined;
      hdr = header(param !== undefined ? 89 : 76, 14, 64, o, 'point');
      parents = [...(param !== undefined ? [ix(param)] : []), ...d.pre.map(ix), ...d.maps.flat().map(ix), ...body];
      const b = new Buf(24); b.u16(0).u16(d.random ? 1 : 0).u16(d.finalOnly ? 1 : 0).u16(d.pre.length).u16(d.maps.length).u16(0).u32(d.salt ?? 0x2f5f5538).u32(Math.max(0, Math.round(dv ?? 3))).u32(0);
      b.b[0] = 0; tail = [[2314, b.b]]; label = false; break;
    }
    case 'iterpt': hdr = header(88, 1, 4, o, 'point'); parents = [ix(d.img)]; break;
    case 'iterimg': {
      const src = need(cx.page.objects.find(x => x.id === d.src), '迭代象的原象');
      const mode = isPointDef(src.def) ? 'point' : ['poly', 'circle-int', 'arc-int'].includes(src.def.k) ? 'region' : 'line';
      hdr = header(77, 15, 65, o, mode); parents = [ix(d.src), ix(d.iter)]; label = false; break;
    }
    default: throw new Unsupported(`${d.k} 对象`);
  }
  // 变换得到的非点对象（线段、圆、多边形…）：类别和类型与原象相同，样式位也按原象的种类写
  if ((d.k === 'translate' || d.k === 'rotate' || d.k === 'dilate' || d.k === 'reflect') && !role) {
    const sc = transformClass(cx, d.src);
    if (sc.cat !== 1) hdr = header(hdr[0] | (hdr[1] << 8), sc.cat, sc.kind, o, sc.mode);
    if (sc.cat === 16) {
      const source = need(cx.page.objects.find(x => x.id === d.src), '图片变换的原象');
      const image = underlyingDef(cx, source.def);
      const size = new Buf(16);
      if (image.k === 'image-clip') {
        // 旋转、再平移后的象仍沿用源图宽高与裁剪宽高，不引入新的图片资源。
        image.size.forEach(n => size.u32(n));
      } else {
        if (image.k !== 'image' || image.clip !== undefined) throw new Unsupported('图片变换的原象');
        const { w, h } = imageResource(image);
        size.u32(w).u32(h).u32(w).u32(h);
      }
      tail.push([2316, size.b]);
      label = false;
    }
  }
  const layer = pictureLayerOf(o);
  if ((hdr[6] === 4 || hdr[6] === 16) && layer !== undefined) {
    if (!Number.isInteger(layer) || layer < 0 || layer > 0xffffffff) throw new Unsupported('图片与区域的叠放顺序');
    new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength).setUint32(20, layer, true);
  }
  out.rec(2000, hdr);
  if (parents) out.rec(2002, parentsRec(parents));
  if (rec3) out.rec(2003, rec3);
  // 2008 是对象在本页样式表（1203）里的序号；没有独立字体的对象指向字号为 0 的缺省项
  const styleRec = new Buf(2).u16(styleIndex(cx, o)).b;
  for (const [t, data] of tail) if (t !== 2201) out.rec(t, t === 2008 ? styleRec : data);
  if (label && o.label !== undefined) {
    out.rec(2005, geometryLabelRecord(o));
    out.rec(2008, styleRec);
  }
  for (const [t, data] of tail) if (t === 2201) out.rec(t, data);
  out.rec(2007);
}

/** 编码为原版 .gsp。遇到没有样本依据的对象抛 Unsupported，绝不丢弃后继续保存。 */
export function encodeGsp(doc: Doc, notes: Set<string> = new Set()): Uint8Array {
  return encodeGspBytes(doc, notes);
}

function encodeGspBytes(doc: Doc, notes: Set<string>, legacyFontRecords = false, toolGivens?: ReadonlySet<Id>): Uint8Array {
  doc = bitmapImagesForGsp(doc);
  if (doc.pages.some(page => page.objects.some(o => o.group))) throw new Unsupported('对象分组');
  if (doc.tools?.some(t => t.native)) throw new Unsupported('含扩展构造的自定义工具');
  const tools = (doc.tools ?? []).map(t => t.legacy ? upgradeLegacyTool(t) : t);
  const out = new Out();
  out.chunks.push(enc.encode('GSP4'));
  const toolCount = tools.length;
  if (doc.pages.length + toolCount + 1 > 0xffff) throw new Unsupported('页与工具的总数超过原格式上限');
  const sig = new Buf(28);
  sig.u16(5).u16(doc.pages.length).u16(toolCount);
  sig.o = 12; sig.u16(1).u16(4).u16(Math.min(doc.current ?? 0, doc.pages.length - 1));
  sig.o = 18; sig.u16(1194).u16(640).u16(9).u16(doc.pages.length + toolCount + 1);
  const images = new Map<Obj, number>(), resources: Uint8Array[] = [];
  const sharedImages = new Map<string, number>();
  for (const page of doc.pages) for (const object of page.objects) {
    if (object.def.k !== 'image') continue;
    const key = `${object.def.mime}:${object.def.data}`;
    let index = sharedImages.get(key);
    if (index === undefined) {
      const { bytes, w, h } = imageResource(object.def);
      index = resources.length;
      if (index > 0xffff) throw new Unsupported('图片资源数超过原格式上限');
      resources.push(rec1300(bytes, w, h));
      sharedImages.set(key, index);
    }
    images.set(object, index);
  }
  out.rec(900, sig.b); out.rec(902, compat('file')); out.rec(1006); for (const r of resources) out.rec(1300, r); out.rec(1007); out.rec(903);
  const firstPageAngleUnit = doc.pages[0] && pageDisplay(doc, doc.pages[0]).angleUnit;
  for (const [pageIndex, page] of doc.pages.entries()) {
    const fonts = page.objects.flatMap(o => o.def.k === 'text'
      ? [o.def.font.name, ...(o.def.runs?.map(r => r.font.name) ?? []), ...(o.def.math && o.def.mathText === o.def.text ? richFonts(o.def.math) : [])]
      : o.font ? [o.font.name] : []).map(requireOriginalFont);
    const display = pageDisplay(doc, page);
    const cx = { notes, images, styles: [] as string[], fonts: ['Times New Roman', ...new Set(fonts.filter(name => name !== 'Times New Roman'))], results: evaluatePage(page, undefined, undefined, { angleUnit: display.angleUnit }), index: new Map<Id, number>(), page, display, sysRole: new Map<Id, SysRole>(), measureCount: 0, labelCounts: [] } as Ctx;
    const definitions = new Map(page.objects.map(o => [o.id, o.def]));
    page.objects.forEach((o, i) => cx.index.set(o.id, i + 1));
    for (const o of page.objects) if (o.def.k === 'sys' && !toolGivens?.has(o.id)) {
      const ctx = { two: o.def.grid === 'rect' || o.def.grid === 'tri', piX: o.def.grid === 'tri' || !!o.def.piX, piY: !!o.def.piY, unitX: o.def.unitX };
      for (const [id, role] of [[o.def.origin, 'origin'], [o.def.unitX, 'unitX'], [o.def.unitY, 'unitY'], [o.def.axisX, 'axisX'], [o.def.axisY, 'axisY']] as const) {
        // 只有自由原点和以平移定义的单位点需要改写对象头。方法 59/60 的轴直接携带尺度。
        const kind = definitions.get(id)?.k;
        if ((role === 'origin' && kind !== 'free') || ((role === 'unitX' || role === 'unitY') && kind !== 'translate')) continue;
        const prior = cx.sysRole.get(id);
        if (prior && (prior.role !== role || (role === 'unitY' && (prior.unitX !== ctx.unitX || prior.two !== ctx.two)) || (role === 'axisX' && prior.piX !== ctx.piX) || (role === 'axisY' && prior.piY !== ctx.piY))) throw new Unsupported('多个坐标系共享对象的编码角色冲突');
        cx.sysRole.set(id, { ...ctx, role });
      }
    }
    for (const o of page.objects) {
      if (o.def.k !== 'line' || cx.sysRole.has(o.id)) continue;
      const source = o.src as AxisSource | undefined;
      const role = source?.axisRole;
      if (role === 'axisX' || role === 'axisY') {
        cx.sysRole.set(o.id, { role, two: false, piX: !!source?.axisPi, piY: !!source?.axisPi, unitX: 0 });
      }
    }
    for (const o of page.objects) if (o.def.k === 'onpath' && o.def.abs && !cx.sysRole.has(o.def.path)) {
      const pathId = o.def.path;
      if (definitions.get(pathId)?.k === 'line') cx.sysRole.set(pathId, { role: 'axisX', two: false, piX: false, piY: false, unitX: 0 });
    }
    out.rec(902, compat('page'));
    const ph = new Buf(36); ph.o = 4; ph.i16(Math.round(page.scroll?.x ?? 0)).i16(Math.round(page.scroll?.y ?? 0)); ph.o = 8; ph.u16(0xea1b).u16(pageAutoSnap(page) ? 1 : 0); ph.o = 16; ph.u16(1).u16(1); ph.o = 24; ph.u32(page.objects.length); out.rec(1000, ph.b);
    // 页设置 10005：数学标签用斜体（原版改写实验确认）。其余 10002..10007 含义未知，不写。
    if (page === doc.pages[0] || page.display?.mathItalic !== undefined) out.rec(10005, new Buf(2).u16(display.mathItalic ? 1 : 0).b);
    // 无角度记录的页面按第一页的单位读取，异于第一页的继承值也需要明确写出。
    if (pageIndex === 0 || page.display?.angleUnit !== undefined || display.angleUnit !== firstPageAngleUnit) {
      const unit = display.angleUnit;
      out.rec(10042, new Buf(2).u16(unit === 'rad' ? 0 : unit === 'dir' ? 2 : 1).b);
    }
    if (page === doc.pages[0] || page.display) {
      // 原版实测：类别 0 为距离、1 为角度、2 为其他数值。
      [display.distPrec, display.anglePrec, display.otherPrec].forEach((precision, index) => {
        if (!Number.isInteger(precision) || precision < 0 || precision > 255) throw new Unsupported('显示精度超出原版格式范围');
        out.rec(10040, new Uint8Array([precision, index]));
      });
    }
    if (page === doc.pages[0] || page.display?.mathItalic !== undefined || page.display?.textStyles !== undefined) {
      TEXT_CATS.forEach(([cat], index) => {
        const style = { ...TEXT_DEFAULTS[cat].style, ...display.textStyles?.[cat] };
        if (cat === 'label' && display.textStyles?.label?.italic === undefined) style.italic = display.mathItalic;
        if (!Number.isInteger(style.size) || style.size < 1 || style.size > 0xffff) throw new Unsupported('文档文本字号超出原版格式范围');
        const name = enc.encode(requireOriginalFont(style.name)), b = new Buf((26 + name.length + 2) & ~1);
        b.u16(index).u16(0).u16(1).u16(style.size).u16(style.bold ? 2 : 1).u16(style.italic ? 2 : 1).u16(style.underline ? 2 : 1);
        for (let j = 0; j < 6; j++) b.u16(1);
        b.b.set(name, 26);
        out.rec(10044, b.b);
      });
    }
    {
      const bg = display.background;
      if (bg && /^#[0-9a-f]{6}$/i.test(bg) && bg.toLowerCase() !== '#ffffff') {
        // 颜色表按全库最常见的出厂值写，第 7 项为背景
        const table = ['ff0000', '000080', '008000', '8a66d9', '800080', '800000', 'ff00ff', bg.slice(1), 'c0c0c0', '000000', 'ff8000', '000000', '606060', '404040', 'ff0000'];
        table.forEach((c, i) => out.rec(10020, new Uint8Array([i, 0, parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16), 0])));
      }
    }
    if (page.name && page.name !== String(pageIndex + 1)) { const nb = enc.encode(page.name); const r = new Uint8Array((nb.length + 2) & ~1); r.set(nb); out.rec(1100, r); }   // 只省略与默认页序号相同的名称
    for (let t = 2400; t <= 2419; t++) {
      const bytes = new Uint8Array(6);
      if (t !== 2409 && t !== 2411) writeLabelCount(new DataView(bytes.buffer), 0, t, labelCount(page, t));
      out.rec(t, bytes);
    }
    // 本页字体表（1201）和样式表（1203）。文本的 P 序号是字体在表里的位置，各对象的 2008 是样式表序号。
    cx.styles = ['0,16,1,1,1,1,1,1,1,1', styleKey(cx.fonts)];   // 第 0 项沿用旧写法（Times New Roman 16），第 1 项是缺省项
    for (const o of page.objects) { const k = styleKey(cx.fonts, ownFont(o)); if (!cx.styles.includes(k)) cx.styles.push(k); }
    cx.fonts.forEach((name, index) => {
      if (!legacyFontRecords) { out.rec(1201, fontRecord(name)); return; }
      // 仅用于证明旧新版文件可逐字节重建，实际写出始终使用正确的字体记录。
      const utf8 = enc.encode(name), old = new Uint8Array((utf8.length + 3) & ~1);
      old[0] = index === 0 ? 1 : 0;
      old.set(utf8, 2);
      out.rec(1201, old);
    });
    for (const k of cx.styles) { const b = new Buf(20); for (const n of k.split(',')) b.u16(Number(n)); out.rec(1203, b.b); }
    for (const o of page.objects) {
      if (toolGivens?.has(o.id)) encodeToolGiven(out, o, cx);
      else encodeObject(out, o, cx);
    }
    if (page.savedSelection?.length) out.rec(9000, selectionRecord(page.savedSelection, cx.index));
    for (const t of page.transforms ?? []) {   // 自定义变换：[u32 原象序号][u32 象序号][u32 0][u32 名称长度][名称 UTF-8][4 字节补零]（原版采集 probe_custom2）
      const nb = enc.encode(t.name), b = new Buf(16 + nb.length + 4);
      b.u32(cx.index.get(t.src) ?? 0).u32(cx.index.get(t.img) ?? 0).u32(0).u32(nb.length); b.b.set(nb, 16);
      out.rec(9009, b.b);
    }
    out.rec(1001); out.rec(903);
  }
  for (const t of tools) { out.rec(902, compat('tool')); out.chunks.push(b64ToBytes(t.data)); out.rec(903); }
  out.rec(901);
  return out.bytes();
}

// ======================= 解码 =======================
interface RawObj { styleFont?: import('../core/model').FontSpec; pageFonts?: string[]; labelCustom?: boolean; bitmap?: Uint8Array; d2309?: Uint8Array; d2314?: Uint8Array; fonts?: string[]; d2308?: Uint8Array; imgIndex?: number; headIndex?: number; d2316?: Uint8Array; d2216?: Uint8Array; d2307?: Uint8Array; rect2307?: [number, number]; rect2210?: [number, number, number, number]; d2317?: Uint8Array; d2318?: DataView; d2319?: DataView; d2300?: Uint8Array; rect2200?: [number, number, number, number]; d2310?: Uint8Array; d2311?: Uint8Array; d2306?: Uint8Array; rect?: [number, number, number, number]; method: number; cat: number; kind: number; hidden: boolean; trace: boolean; color: string; dash: 'solid' | 'dash' | 'dot'; width: number; pointSize: number; alpha: number; parents: number[]; p3?: DataView; pos?: [number, number]; label?: string; labelShown: boolean; labelPos?: [number, number]; has: Set<number> }

/** 把 1002…1003 的记录打包成内嵌工具：取名称（1100）、前提条件（1204）、注释（9007），其余原样保存。 */
function isLegacyContainer(recs: readonly RecordEntry[]): boolean {
  const signature = recs.find(r => r.tag === 900)?.data;
  return signature?.[0] === 4 && signature[1] === 0;
}

function makeTool(recs: RecordEntry[], legacy = false): EmbeddedTool {
  const text = (d: Uint8Array) => { const z = d.indexOf(0); return legacyText(d.subarray(0, z < 0 ? d.length : z), legacy); };
  const n = recs.find(r => r.tag === 1100), q = recs.find(r => r.tag === 1204), c = recs.find(r => r.tag === 9007);
  const prereq: number[] = [];
  if (q && q.data.length >= 4) { const v = new DataView(q.data.buffer, q.data.byteOffset, q.data.byteLength); for (let i = 0, k = v.getUint32(0, true); i < k && 4 + 4 * i + 4 <= q.data.length; i++) prereq.push(v.getUint32(4 + 4 * i, true)); }
  const total = recs.reduce((s, r) => s + r.raw.length, 0), all = new Uint8Array(total); let o = 0;
  for (const r of recs) { all.set(r.raw, o); o += r.raw.length; }
  return { name: n ? text(n.data) : '', prereq, ...(c ? { comment: text(c.data) } : {}), data: bytesToB64(all), ...(legacy ? { legacy: true } : {}) };
}

type RawTextStyle = { name: string; size: number; bold: boolean; italic: boolean; underline: boolean };
function readPageScroll(data: Uint8Array): Page['scroll'] {
  if (data.length < 8) return { x: 0, y: 0 };
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { x: view.getInt16(4, true), y: view.getInt16(6, true) };
}

function readCurrentPage(records: readonly RecordEntry[], pages: number): number {
  const data = records.find(r => r.tag === 900)?.data;
  if (!data || data.length < 18) return 0;
  const current = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint16(16, true);
  return current < pages ? current : 0;
}

function parseRaw(recs: readonly RecordEntry[], _toolMode = false, legacyTool = false) {
  const scrolls: { x: number; y: number }[] = [];
  const snaps: boolean[] = [];
  const textTable: RawTextStyle[] = [], pageTextTables: RawTextStyle[][] = [];
  const mathItalicFlags: (boolean | undefined)[] = [];
  const precisions: number[] = [], pagePrecisions: number[][] = [], angleUnitCodes: (number | undefined)[] = []; let angleUnitCode: number | undefined; const backgrounds: (string | undefined)[] = [];
  const pages: RawObj[][] = [], counters: number[] = [], names: (string | undefined)[] = [], resources: Uint8Array[] = [], fonts: string[] = [], transforms: { src: number; img: number; name: string }[][] = [];
  const labelCounters: NonNullable<Page['labelCounters']>[] = [];
  const tools: EmbeddedTool[] = [];
  const savedSelection: number[][] = [];
  const legacy = isLegacyContainer(recs);
  let page: RawObj[] | undefined, cur: RawObj | undefined, toolRecs: RecordEntry[] | undefined;
  // 每页开头的字体表（1201）和样式表（1203 = [u16 字体序号][u16 字号像素][u16 粗 1/2][u16 斜 1/2][u16 下划线 1/2]…）。
  // 对象的 2008 是它在本页样式表里的序号：标签、数值、按钮和没有 <S…> 的文本都用这一项。依据：原版截图里
  // example-40.gsp 的点标签、参数（2008=1，Arial 12 粗）、按钮（2008=2，Arial 12）、链接按钮（2008=3，Times 14 粗斜）与样式表一致，
  // 复变换.gsp 的链接按钮（2008=1，Times 14 粗斜）和标题文字（2008=2，Times 36）也一致。
  let pageFonts: string[] = [], pageStyles: import('../core/model').FontSpec[] = [];
  for (const r of recs) {
    const v = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    // 自定义工具段：1002 … 1003，内部的对象序号是工具自己的，不能混进页面
    if (r.tag === 1002) { toolRecs = [r]; page = undefined; cur = undefined; continue; }
    if (toolRecs) { toolRecs.push(r); if (r.tag === 1003) { tools.push(makeTool(toolRecs, legacy)); toolRecs = undefined; } continue; }
    if (r.tag === 1300) resources.push(r.data);
    else if (r.tag === 1201 && !pages.some(pg => pg.length > 0) && r.data.length > 2) { const z = r.data.indexOf(0, 2); const name = legacyText(r.data.subarray(2, z < 0 ? r.data.length : z), legacyTool); fonts.push(name); if (page) pageFonts.push(name); }
    else if (r.tag === 1201 && page && page.length === 0 && r.data.length > 2) { const z = r.data.indexOf(0, 2); pageFonts.push(legacyText(r.data.subarray(2, z < 0 ? r.data.length : z), legacyTool)); }
    else if (r.tag === 1203 && page && page.length === 0 && r.data.length >= 10) {
      const size = v.getUint16(2, true);
      const comp = (at: number) => { const x = r.data.length >= at + 2 ? v.getUint16(at, true) : 1; return x >= 1 && x <= 256 ? x - 1 : 0; };
      pageStyles.push({ name: pageFonts[v.getUint16(0, true)] ?? 'Arial', size, bold: v.getUint16(4, true) === 2, italic: v.getUint16(6, true) === 2, underline: v.getUint16(8, true) === 2, color: rgb(comp(14), comp(16), comp(18)) });
    }
    else if (r.tag === 1000) { page = []; pages.push(page); pagePrecisions.push([]); pageTextTables.push([]); pageFonts = []; pageStyles = []; counters.push(0); scrolls.push(readPageScroll(r.data)); snaps.push(r.data.length >= 12 && v.getUint16(10, true) !== 0); names.push(undefined); transforms.push([]); cur = undefined; }
    else if (r.tag === 1001) { page = undefined; cur = undefined; }
    else if (r.tag === 9000 && page && r.data.length % 4 === 0) {
      const ids = savedSelection[pages.length - 1] ??= [];
      for (let at = 0; at < r.data.length; at += 4) ids.push(v.getUint32(at, true));
    }
    else if (r.tag === 9009 && page && r.data.length >= 16) { const n = v.getUint32(12, true); transforms[transforms.length - 1].push({ src: v.getUint32(0, true), img: v.getUint32(4, true), name: dec.decode(r.data.subarray(16, 16 + n)) }); }
    else if (r.tag === 1100 && page) { const z = r.data.indexOf(0); names[names.length - 1] = legacyText(r.data.subarray(0, z < 0 ? r.data.length : z), legacy); }
    // 页面设置：10040 = [精度][序号 0 距离/1 角度/2 其它]；原版参数选项逐页实测。
    else if (r.tag === 10040 && page && r.data.length >= 2) { pagePrecisions[pages.length - 1][r.data[1]] = r.data[0]; if (pages.length === 1) precisions[r.data[1]] = r.data[0]; }
    else if (r.tag === 10042 && page && r.data.length >= 2) { angleUnitCodes[pages.length - 1] = v.getUint16(0, true); if (pages.length === 1) angleUnitCode = v.getUint16(0, true); }
    // 页设置 10002..10007 是参数选项里的六个复选框；第十七轮用原版改写实验确认 10005 = 数学标签用斜体（0 则点标签、度量名、公式里的名字都是正体），
    // 10006、10007 对画面没有影响，其余含义未知。
    else if (r.tag === 10005 && page && r.data.length >= 2) mathItalicFlags[pages.length - 1] = v.getUint16(0, true) !== 0;
    // 颜色表 10020 = [u16 序号][R G B][0]，共 15 项；序号 7 是绘图区背景（全库 1,308 份有这张表，268 份背景不是白色，截图核对）
    // 每页各有一张；幂函数.gsp 第 1 页白色、第 2 页黑色
    else if (r.tag === 10020 && page && r.data.length >= 5 && v.getUint16(0, true) === 7) backgrounds[pages.length - 1] = rgb(r.data[2], r.data[3], r.data[4]);
    else if (r.tag === 10044 && page && r.data.length > 26) {
      // 六类文本的文档样式（标签、标题、数值、按钮、表格、坐标轴）：[序号][?][?][字号][粗 1/2][斜 1/2][下划线 1/2]…偏移 26 字体名
      const z = r.data.indexOf(0, 26);
      const index = v.getUint16(0, true), style = { name: dec.decode(r.data.subarray(26, z < 0 ? r.data.length : z)), size: v.getUint16(6, true), bold: v.getUint16(8, true) === 2, italic: v.getUint16(10, true) === 2, underline: v.getUint16(12, true) === 2 };
      pageTextTables[pages.length - 1][index] = style;
      if (pages.length === 1) textTable[index] = style;
    }
    else if (r.tag === 2401 && page && r.data.length >= 2) {
      counters[pages.length - 1] = v.getUint16(0, true) + (r.data.length >= 4 ? 26 * v.getUint16(2, true) : 0);
    }
    else if (LABEL_FAMILIES[r.tag] && page && r.data.length >= 4) {
      const family = LABEL_FAMILIES[r.tag]!;
      const count = family === 'straight' ? v.getUint16(0, true) + 26 * v.getUint16(2, true) : v.getUint16(2, true) - 1;
      if (count > 0) (labelCounters[pages.length - 1] ??= {})[family] = count;
    }
    else if (r.tag === 2000 && page && r.data.length >= 12) {
      const dashCode = r.data[10] >> 4;
      cur = { method: v.getUint16(0, true), hidden: v.getUint16(2, true) !== 0, trace: v.getUint16(4, true) !== 0, cat: v.getUint16(6, true), kind: v.getUint16(8, true), color: r.data.length >= 15 ? rgb(r.data[12], r.data[13], r.data[14]) : '#000000', dash: dashCode === 1 ? 'dash' : dashCode === 0 ? 'dot' : 'solid', width: Math.min(3, r.data[10] & 0xf), pointSize: Math.min(3, r.data[11]), alpha: r.data.length >= 18 ? r.data[17] / 255 : 1, parents: [], labelShown: false, has: new Set([2000]), imgIndex: r.data.length >= 24 ? v.getUint32(20, true) : undefined };
      // 旧版式工具的对象头：第 10 字节 0 虚线、1 细实线、2 粗实线；没有点大小和透明度（原版应用后点大小 1、不透明度 191/255，逐工具实测）。
      cur.headIndex = cur.imgIndex;
      if (legacyTool) { const line = r.data[10]; cur.dash = line === 0 ? 'dash' : 'solid'; cur.width = line === 0 ? 1 : Math.min(3, line); cur.pointSize = 1; cur.alpha = 191 / 255; }
      cur.pageFonts = pageFonts;
      page.push(cur);
    } else if (r.tag === 2007) cur = undefined;
    else if (cur) {
      cur.has.add(r.tag);
      if (r.tag === 2002 && r.data.length >= 4) { const n = v.getUint32(0, true); for (let i = 0; i < n && 8 + i * 4 <= r.data.length; i++) cur.parents.push(v.getUint32(4 + i * 4, true)); }
      else if (r.tag === 2003) cur.p3 = v;
      else if (r.tag === 2008 && r.data.length >= 2) { const st = pageStyles[v.getUint16(0, true)]; if (st && st.size > 0) cur.styleFont = st; }
      else if (r.tag === 2314) cur.d2314 = r.data;
      else if (r.tag === 2309) cur.d2309 = r.data;
      else if (r.tag === 2311) cur.d2311 = r.data;
      else if (r.tag === 2310) cur.d2310 = r.data;
      else if (r.tag === 2300) { cur.d2300 = r.data; if (r.data.length >= 16) cur.rect2307 = [upx(v.getInt16(12, true)), upx(v.getInt16(14, true))]; }
      else if (r.tag === 2307 && r.data.length >= 16) { cur.d2307 = r.data; cur.rect2307 = [upx(v.getInt16(12, true)), upx(v.getInt16(14, true))]; }
      else if (r.tag === 2317) cur.d2317 = r.data;
      else if (r.tag === 2318) cur.d2318 = v;
      else if (r.tag === 2319) cur.d2319 = v;
      // 位置都是有符号 16 位：页面滚动后对象可以在负坐标处（原版 example-40.gsp 按钮纵坐标 −129、页面滚动 −260）
      else if (r.tag === 2210 && r.data.length >= 8) cur.rect2210 = [upx(v.getInt16(0, true)), upx(v.getInt16(2, true)), upx(v.getInt16(4, true)), upx(v.getInt16(6, true))];
      else if (r.tag === 2200 && r.data.length >= 8) cur.rect2200 = [upx(v.getInt16(0, true)), upx(v.getInt16(2, true)), upx(v.getInt16(4, true)), upx(v.getInt16(6, true))];
      else if (r.tag === 2308) cur.d2308 = r.data;
      else if (r.tag === 2306) cur.d2306 = r.data;
      else if (r.tag === 2316) cur.d2316 = r.data;
      else if (r.tag === 8004 && r.data.length >= 2) cur.imgIndex = v.getUint16(0, true);
      else if (r.tag === 8002) cur.bitmap = r.data;
      else if (r.tag === 2216) cur.d2216 = r.data;
      else if (r.tag === 2211 && r.data.length >= 8) cur.rect = [upx(v.getInt16(0, true)), upx(v.getInt16(2, true)), upx(v.getInt16(4, true)), upx(v.getInt16(6, true))];
      else if (r.tag === 2201 && r.data.length >= 16) cur.pos = [v.getFloat64(0, true), v.getFloat64(8, true)];
      else if (r.tag === 2005 && r.data.length >= 24) { const n = v.getUint16(22, true); if (24 + n <= r.data.length) { cur.label = legacyText(r.data.subarray(24, 24 + n), legacyTool); cur.labelShown = v.getUint16(2, true) !== 0; cur.labelCustom = v.getUint16(4, true) !== 0; cur.labelPos = [v.getInt16(6, true), v.getInt16(8, true)]; } }
    }
  }
  return { pages, counters, labelCounters, scrolls, snaps, textTable, pageTextTables, precisions, pagePrecisions, angleUnitCode, angleUnitCodes, backgrounds, names, resources, fonts, transforms, savedSelection, tools, mathItalicFlags };
}

function readTableText(bytes: Uint8Array): TableTextCell | undefined {
  if (bytes.includes(0) || !isTableTextMarkup(bytes)) return undefined;
  let markup: string;
  try { markup = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return undefined; }
  const text = readRichText(bytes, 0, 1);
  return text === undefined ? undefined : { text, markup };
}

/** 表格 2317 的文字：开头 (列数+2) 个“0”和各列表头，之后每行一个“0”再接每列一个单元。 */
function tableRows(bytes: Uint8Array, columns: ('number' | 'coords' | 'text')[]): Pick<Extract<Def, { k: 'table' }>, 'rows' | 'textHeaders'> {
  const nc = columns.length, cells: TableCell[] = [];
  let i = 0;
  const marks: number[] = [];
  const number = (text = '') => {
    const value = Number(text.replace(/[–−]/g, '-').replace(/,/g, ''));
    return text.trim() !== '' && Number.isFinite(value) ? value : undefined;
  };
  while (i < bytes.length) {
    if (bytes[i] === 48 && bytes[i + 1] !== 46) { marks.push(cells.length); i++; continue; }
    if (bytes[i] !== 60) { i++; continue; }
    // 一个顶层元素：按尖括号配对，跳过 <T…x…> 的文字载荷
    const start = i, parts: string[] = [];
    let depth = 0, symbolic = false;
    while (i < bytes.length) {
      if (bytes[i] === 60 && bytes[i + 1] === 84) {
        const prefix = dec.decode(bytes.subarray(i, i + 12));
        const m = /^<T([0-9A-Fa-f]+)x/.exec(prefix);
        if (m) {
          const start = i + m[0].length, end = start + parseInt(m[1], 16);
          if (end >= bytes.length || bytes[end] !== 62) return { rows: [] };
          parts.push(dec.decode(bytes.subarray(start, end)));
          i = end + 1;
          if (depth === 0) break;
          continue;
        }
        if (prefix.startsWith("<T''>")) { i += 5; if (depth === 0) break; continue; }
      }
      if (bytes[i] === 60) {
        if (bytes[i + 1] === 63 || (bytes[i + 1] === 33 && !/^<!B0>/i.test(dec.decode(bytes.subarray(i, i + 5))))) symbolic = true;
        depth++;
      } else if (bytes[i] === 62 && --depth === 0) { i++; break; }
      i++;
    }
    const column = cells.length < nc ? cells.length : cells.length - (marks.at(-1) ?? 0);
    if (columns[column] === 'text') {
      cells.push(readTableText(bytes.subarray(start, i)) ?? 'unrecognized');
      continue;
    }
    const text = parts.length === 1 ? parts[0].trim() : undefined;
    // 数值格式的第 2 个备选项才是无穷大。弧度及含 π 的有限值也带同一个字形。
    const markup = symbolic ? dec.decode(bytes.subarray(start, i)) : '';
    const infinity = /^(<H<!103>)?<H<H(<T''>|<T3x[–−]>)<\?2<\+<H<!D7><T2x10>><T''>><!A5>/u.exec(markup);
    if (infinity) cells.push(!infinity[1] && infinity[2] === "<T''>" ? 'positive-infinity' : 'negative-infinity');
    else if (markup === '<!A5>' || markup === '<H<!103><!A5>>') cells.push(markup === '<!A5>' ? 'positive-infinity' : 'negative-infinity');
    else if (!symbolic && (text === '∞' || text === '−∞' || text === '–∞')) cells.push(text === '∞' ? 'positive-infinity' : 'negative-infinity');
    else if (!symbolic && text === '未定义') cells.push('undefined');
    else if (symbolic) cells.push('unrecognized'); // 未识别的公式保留单元位置并在写回时提示。
    else if (cells.length >= nc && columns[column] === 'coords') {
      const [open, x, comma, y, close] = parts;
      const a = number(x), b = number(y);
      cells.push(open === '(' && comma?.trim() === ',' && close === ')' && parts.length === 5 && a !== undefined && b !== undefined ? [a, b] : 'unrecognized');
    } else cells.push(number(parts[0]) ?? 'unrecognized');
  }
  // 表头：第一批 nc 个单元前的标记都属于开头
  const rows: TableCell[][] = [];
  const start = marks.findIndex((m, k) => k > 0 && m >= nc);
  for (let k = Math.max(0, start); k < marks.length; k++) {
    const from = marks[k], row = cells.slice(from, from + nc);
    if (from < nc || row.length < nc) continue;
    rows.push(row);
  }
  const textHeaders = cells.slice(0, nc).map(cell => cell && typeof cell === 'object' && !Array.isArray(cell) ? cell : null);
  return { rows, ...(textHeaders.some(Boolean) ? { textHeaders } : {}) };
}

type Mk = (r: RawObj, p: (i: number) => Id) => Def | undefined;
/** 文本没有自己的 <S…> 样式时用文档“标题”类样式，出厂是 Times New Roman 16。 */
const DEFAULT_TEXT_FONT = 'Times New Roman';
const DEFAULT_FONT_SPECS = new WeakSet<object>();
function textFont(markup: string, fonts: string[], parent?: import('../core/model').FontSpec, color?: string): import('../core/model').FontSpec {
  const f = { ...(parent ?? { name: DEFAULT_TEXT_FONT, size: 16, bold: false, italic: false, underline: false, color: '#000000' }) };
  // 先用 2008 引用的样式表，缺少该样式时用对象头颜色。分段标记的 R/G/L 可覆盖继承的颜色。
  // 金华题在原版分别替换 1203 和 2000 的颜色后，题头只随 1203 变色。
  if (!parent && color) f.color = color;
  const m = /^<S([^<>]*)</.exec(markup); if (!m) { if (!parent) DEFAULT_FONT_SPECS.add(f); return f; }
  let rgb: [number, number, number] | undefined;
  for (const a of m[1].matchAll(/([#PWSURGL])([0-9A-F]*)/g)) {
    const v = a[2] === '' ? 0 : parseInt(a[2], 16);
    if (a[1] === '#') f.size = v;
    else if (a[1] === 'P') f.name = fonts[v] ?? f.name;
    else if (a[1] === 'W') f.bold = v === 2;
    else if (a[1] === 'S') f.italic = v === 2;
    else if (a[1] === 'U') f.underline = v === 2;
    else { rgb ??= [0, 0, 0]; rgb[a[1] === 'R' ? 0 : a[1] === 'G' ? 1 : 2] = Math.max(0, Math.min(255, v - 1)); }
  }
  if (rgb) f.color = `#${rgb.map(x => x.toString(16).padStart(2, '0')).join('')}`;
  return f;
}
const gridOf = (d?: Uint8Array): 'square' | 'polar' | 'rect' => (d && d.length >= 2 ? ({ 0: 'polar', 1: 'square', 2: 'rect' } as const)[d[0] as 0 | 1 | 2] ?? 'square' : 'square');
const MEASURE_BY_METHOD: Partial<Record<number, import('../core/model').MeasureKind>> = { 36: 'length', 37: 'distance', 38: 'distance', 44: 'arclength', 39: 'perimeter', 40: 'circumference', 46: 'radius', 41: 'angle', 43: 'arcangle', 42: 'area', 47: 'ratio', 65: 'abscissa', 66: 'ordinate', 86: 'coorddist', 87: 'slope', 94: 'pointvalue', 124: 'coordradius', 125: 'coordangle' };

/** 多边形上的点读出时还不知道各边长度，先记下（边序号，边上比例）。 */
const TEXT_PENDING = new WeakSet<object>();
const isPolygonPathType = (type: number) => type === 15 || (type >= 52 && type <= 60);
/** 坐标轴上的点：文件里 t=0.5 在原点，单位是 200 个页面像素（与单位长度无关，原版采集 pl5/pl6）；x 轴朝单位点方向增大，y 轴朝单位点的反方向（屏幕向下）增大。读完整页后换算成沿“原点→单位点”的比例。 */
const AXIS_PX = 200;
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
const DECODERS: Record<number, Mk> = {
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

export function decodeGsp(bytes: Uint8Array, opts: { tool?: boolean; legacyTool?: boolean; fullAnchorCheck?: boolean } = {}): DecodeResult {
  const rd = readRecords(bytes);
  if (!rd.complete) throw new Error(`文件结构不完整：${rd.warnings.join('；')}`);
  if (!rd.records.length) throw new Error('文件没有课件页或自定义工具');
  checkGspStructure(rd.records, opts.tool);
  const fileCompat = rd.records.find(r => r.tag === 902)?.data;
  const ownCompat = compat('file');
  const legacyDecimalRefs = fileCompat?.length === ownCompat.length && ownCompat.every((byte, i) => fileCompat[i] === byte);
  const { pages: rawPages, counters, labelCounters, scrolls, snaps, textTable, pageTextTables, precisions, pagePrecisions, angleUnitCode, angleUnitCodes, backgrounds, names, resources, fonts: fontTable, transforms: rawTransforms, savedSelection, tools: rawTools, mathItalicFlags } = parseRaw(rd.records, opts.tool, opts.legacyTool);
  if (!rawPages.length && !rawTools.length) throw new Error('文件没有课件页或自定义工具');
  const angleUnit = angleUnitCode === 0 ? 'rad' : angleUnitCode === 2 ? 'dir' : 'deg';
  const doc = newDoc('未命名');
  doc.pages = [];
  let unknown = 0;
  const notes: string[] = [];
  rawPages.forEach((raw, pi) => {
    const page = emptyPage(names[pi] || String(pi + 1));
    const pageAngleCode = angleUnitCodes[pi], pageAngleUnit = pageAngleCode === undefined ? angleUnit : pageAngleCode === 0 ? 'rad' : pageAngleCode === 2 ? 'dir' : 'deg';
    const pp = pagePrecisions[pi] ?? [];
    if (rawPages.length > 1 && (pageAngleCode !== undefined || pp.some(v => v !== undefined))) page.display = {
      ...(pageAngleCode !== undefined ? { angleUnit: pageAngleUnit } : {}),
      ...(pp[0] !== undefined ? { distPrec: pp[0] } : {}), ...(pp[1] !== undefined ? { anglePrec: pp[1] } : {}), ...(pp[2] !== undefined ? { otherPrec: pp[2] } : {}),
    };
    if (snaps[pi]) page.autoSnap = true;
    page.labelCounter = counters[pi] ?? 0;
    if (labelCounters[pi]) page.labelCounters = labelCounters[pi];
    page.scroll = scrolls[pi] ?? { x: 0, y: 0 };   // 页记录偏移 4、6 是视图滚动位置：屏幕坐标 = 文件坐标 - 滚动
    const ids = (i: number): Id => i; // 对象 ID 直接取文件中的 1 起始序号
    const sysCandidates = new Map<number, RawObj>();
    raw.forEach((r, i) => sysCandidates.set(i + 1, r));
    const verticalAxes = new Set(raw.filter(r => r.method === 61 && r.cat === 8).map(r => r.parents[1]));
    const hasClippedImage = raw.some(r => r.method === 108 && r.cat === 16 && r.kind === 78);
    const axisDirection = (id: number) => {
      const axis = sysCandidates.get(id);
      if (axis?.cat !== 9 || axis.kind !== 38) return undefined;
      if (axis.method === 58) {
        const vertical = axis.d2309?.length ? axis.d2309[0] === 0 : verticalAxes.has(id);
        return vertical ? -1 : 1;
      }
      if (axis.method === 59 || axis.method === 60) return axis.d2309?.[0] ? 1 : -1;
      return undefined;
    };
    raw.forEach((r, i) => {
      const id = i + 1;
      const base: Style = { color: r.color, pointSize: r.pointSize, width: r.width, dash: r.dash, ...(r.cat === 4 || r.cat === 5 || r.cat === 13 || r.cat === 18 || (r.cat === 15 || r.cat === 6) ? { fillAlpha: r.alpha } : {}) };   // 弓形/扇形（13）和区域的迭代象、轨迹（15、6）也用对象头的不透明度（example-36.gsp 迭代矩形 191/255）
      let def: Def | undefined;
      const mm = MEASURE_BY_METHOD[r.method];
      if (r.cat === 7 && r.kind === 49 && r.method === 120 && r.parents.length === 1) def = { k: 'measure', m: 'markedangle', refs: r.parents.map(ids) };
      else if (r.cat === 7 && mm) def = { k: 'measure', m: r.method === 38 && r.parents.length === 1 ? 'arclength' : mm, refs: r.parents.map(ids) }; // 旧新版曾将单父弧长写成38；原版弧长实测为44，38为点线距离。
      else if (r.cat === 18 && r.kind === 95 && r.method >= 113 && r.method <= 116 && r.parents.length === 3) {
        const [a, v, b] = r.parents.map(ids);
        const style = r.d2318;
        if (style?.byteLength === 12) {
          const count = style.getUint16(0, true);
          if (count >= 1 && count <= 32) def = { k: 'angle-mark', a, v, b, count, mode: (['minor', 'reflex', 'ccw', 'cw'] as const)[r.method - 113],
            appearance: { size: r.pointSize, flags: style.getUint16(2, true), reserved: style.getUint32(4, true), fill: style.getUint32(8, true) } };
        } else if (r.method === 113 && !style) def = { k: 'angle-mark', a, v, b, count: 1 };
      }
      else if (r.method === 122 && r.cat === 11 && r.kind === 97 && r.parents.length === 2 && r.p3?.byteLength === 16 && r.p3.getUint32(4, true) === 3 && r.d2311?.length === 92) {
        def = { k: 'picfunc', stroke: ids(r.parents[0]), sys: ids(r.parents[1]), height: true };
      }
      else if (r.cat === 11 && ([79, 80, 81, 33, 48, 49, 50, 51, 57, 75, 76].includes(r.kind) ||
        (opts.tool && r.method === 0 && r.kind === 60 && r.parents.length === 0)) && r.d2311 && r.d2311.length >= 74) {
        const dv = new DataView(r.d2311.buffer, r.d2311.byteOffset, r.d2311.byteLength);
        const n = dv.getUint16(22 + 22, true);
        try {
          const start = dv.byteLength - 2 * n;
          if (!n || start < 46) throw new Unsupported('令牌长度不合法');
          const toks = Array.from({ length: n }, (_, k) => dv.getUint16(start + 2 * k, true));
          if ([60, 79, 80, 81].includes(r.kind)) {
            const e = tokensToExpr(toks, () => 0);
            const v = evalExpr(e, { ref: () => undefined })?.v;
            if (v !== undefined && Number.isFinite(v)) def = { k: 'param', name: r.label ?? 't', value: v, unit: r.kind === 81 ? 'angle' : r.kind === 80 || r.kind === 60 ? 'distance' : 'none', showEdit: dv.byteLength >= 52 && dv.getUint16(50, true) === 3 };   // 偏移 50 为 3 时原版画数值框，为 1、0 时不画（example-40.gsp、example-39.gsp、单摆.gsp 截图）
          } else {
            const e = tokensToExpr(toks, i => r.parents[i]);
            def = r.kind === 51 || r.kind === 48 || r.kind === 49 || r.kind === 50 || r.kind === 33 ? { k: 'calc', expr: e, unit: r.kind === 48 ? 'distance' : r.kind === 49 ? 'angle' : 'none' } : { k: 'func', name: r.label ?? 'f', expr: e, param: 'x' };
          }
        } catch { /* 令牌不认识：保持 unknown */ }
      }
      else if (r.cat === 10 && r.kind === 23 && r.method === 62 && r.d2310 && r.d2310.length === 24 && r.parents.length > 0) {
        const dv = new DataView(r.d2310.buffer, r.d2310.byteOffset, r.d2310.byteLength);
        const A = dv.getUint16(12, true), B = dv.getUint16(14, true), at = { x: upx(dv.getInt16(20, true)), y: upx(dv.getInt16(22, true)) };
        const mk = (action: import('../core/model').ButtonAction, dflt: string) => { const text = r.label ?? dflt; return { k: 'button' as const, action, text, at, ...buttonSize(text, r.styleFont) }; };
        const ps = r.parents.map(ids);
        if ((A === 0 || A === 1) && B < 8) def = mk({ type: 'hideshow', targets: ps, mode: B & 4 ? 'toggle' : A === 0 ? 'hide' : 'show', first: A === 0 ? 'hide' : 'show', fade: !!(B & 2), select: !!(B & 1) }, A === 0 ? '隐藏' : '显示');
        else if (A === 2 && B === 0 && r.p3 && r.p3.byteLength >= 24) {
          const dir = (r.p3.getUint16(6, true) >> 12) & 3, speed = animationSpeedFromFile(r.p3.getFloat32(8, true));
          if (speed) {
            const action: AnimateButton = { type: 'animate', targets: ps, speed, direction: (['forward', 'backward', 'bounce', 'random'] as const)[dir], ...(r.p3.getUint16(6, true) & 0x8000 ? { once: true } : {}) };
            const raw = new Uint8Array(r.p3.buffer, r.p3.byteOffset, r.p3.byteLength);
            if (raw.length === 4 + 32 * ps.length && raw[0] === 62 && raw[1] === 0 && animationRecord(action).some((v, i) => v !== raw[i])) {
              const options = raw.slice(), view = new DataView(options.buffer);
              const flags0 = r.p3.getUint16(6, true) & 0xb000, speed0 = r.p3.getFloat32(8, true);
              for (let i = 0; i < ps.length; i++) {
                const base = 4 + 32 * i;
                if (i === 0 || ((view.getUint16(base + 2, true) & 0xb000) === flags0 && Object.is(view.getFloat32(base + 4, true), speed0))) {
                  view.setUint16(base + 2, view.getUint16(base + 2, true) & ~0xb000, true);
                  view.setFloat32(base + 4, 0, true);
                }
              }
              action.gspOptions = bytesToB64(options);
            }
            def = mk(action, '动画');
          }
        }
        else if (A === 3 && B <= 3 && ps.length >= 2 && ps.length % 2 === 0) {
          const mode = dv.getUint32(16, true);
          if (mode === 0 || mode === 1 || mode === 0x10000) def = mk({
            type: 'move', from: ps[0], to: ps[1],
            ...(ps.length > 2 ? { pairs: Array.from({ length: ps.length / 2 - 1 }, (_, i) => [ps[2 * i + 2], ps[2 * i + 3]] as [Id, Id]) } : {}),
            speed: (['slow', 'medium', 'fast', 'high'] as const)[B],
            ...(mode === 1 ? { toInitial: true } : mode === 0x10000 ? { legacyFinal: true } : {}),
          }, '移动');
        }
        else if (A === 7 && B < 64 && ps.length >= 1) { const u = dv.getUint32(16, true) / 10; def = mk({ type: 'series', buttons: ps, mode: B & 1 ? 'seq' : 'together', ...(B & 2 ? { deselect: true } : {}), ...(B & 4 ? { stopAnim: true } : {}), ...(B & 8 ? { clearTraces: true } : {}), ...(B & 16 ? { after: 'first' as const } : B & 32 ? { after: 'duration' as const } : {}), ...((B & 1 || B & 32) && u > 0 ? { seconds: u } : {}) }, '系列'); }
        else if (B === 0 && ((A === 8 && ps.length >= 1 && ps.length <= 2) || (A === 9 && ps.length === 2))) def = mk({ type: 'sound', funcs: ps }, '听到函数');
        else if (A === 4 && B <= 1 && ps.length === 1) def = mk({ type: 'scroll', point: ps[0], where: B === 1 ? 'center' : 'topleft' }, '滚动');
      }
      else if (r.cat === 10 && r.kind === 23 && r.method === 0 && r.d2310 && r.d2310.length >= 24 && r.parents.length === 0) {
        const dv = new DataView(r.d2310.buffer, r.d2310.byteOffset, r.d2310.byteLength);
        if (dv.getUint16(12, true) === 5 && r.d2310.length === 24) {
          const text = r.label ?? '链接', rc = r.rect2210 ?? [upx(dv.getInt16(20, true)), upx(dv.getInt16(22, true)), 0, 0];
          def = { k: 'button', action: { type: 'link', page: dv.getUint32(16, true) + 1 }, text, at: { x: rc[0], y: rc[1] }, w: rc[2] - rc[0] > 0 ? rc[2] - rc[0] : buttonSize(text, r.styleFont).w, h: rc[3] - rc[1] > 0 ? rc[3] - rc[1] : buttonSize(text, r.styleFont).h };
        } else if (dv.getUint16(12, true) === 6 && r.d2310.length >= 26) {
          const n = dv.getUint16(24, true);
          if (n <= r.d2310.length - 26) {
            const url = dec.decode(r.d2310.subarray(26, 26 + n)), text = r.label ?? url, rc = r.rect2210 ?? [upx(dv.getInt16(20, true)), upx(dv.getInt16(22, true)), 0, 0];
            if (isExternalActionUrl(url) || legacyHelpTopic(url)) def = { k: 'button', action: { type: 'link', page: 0, url }, text, at: { x: rc[0], y: rc[1] }, w: rc[2] - rc[0] > 0 ? rc[2] - rc[0] : buttonSize(text, r.styleFont).w, h: rc[3] - rc[1] > 0 ? rc[3] - rc[1] : buttonSize(text, r.styleFont).h };
          }
        }
      }
      else if (r.cat === 0 && r.kind === 59 && (r.method === 73 || r.method === 90) && r.d2300 && r.rect2307 && (r.method !== 90 || r.parents.length >= 1)) {
        const dv = new DataView(r.d2300.buffer, r.d2300.byteOffset, r.d2300.byteLength);
        const n = dv.getUint16(16, true), payload = r.d2300.subarray(18, 18 + n), markup = legacyText(payload, opts.legacyTool), lead = r.method === 90 ? 1 : 0, refs = r.parents.slice(lead).map(ids);
        const text = readRichText(payload, refs.length, lead + 1, opts.legacyTool, legacyDecimalRefs);
        if (text !== undefined) {
          const w = Math.max(40, Math.max(...text.split('\n').map(s => s.length)) * 8 + 10), h = Math.max(24, text.split('\n').length * 24);
          def = { k: 'text', text, at: { x: r.rect2307[0], y: r.rect2307[1] }, w, h, ...(lead ? { anchor: ids(r.parents[0]), off: { x: -w / 2, y: -h / 2 } } : {}), refs, font: textFont(markup, r.pageFonts?.length ? r.pageFonts : fontTable, r.styleFont, r.color) };
          if (lead && !opts.tool) TEXT_PENDING.add(def);
        }
      }
      else if (r.cat === 0 && r.kind === 19 && r.method === 0 && r.d2300 && r.d2300.length >= 18 && r.rect2200) {
        const dv = new DataView(r.d2300.buffer, r.d2300.byteOffset, r.d2300.byteLength);
        const n = dv.getUint16(16, true), payload = r.d2300.subarray(18, 18 + n), markup = legacyText(payload, opts.legacyTool);
        const rich = n <= r.d2300.length - 18 ? readRichText(payload, 0, 1, opts.legacyTool) : undefined;
        const lines = rich === undefined ? [...markup.matchAll(/<T[0-9A-Fa-f]+x([^<>]*)>/g)].map(m => m[1]) : undefined;
        const text = rich ?? (lines?.length ? lines.join('\n') : undefined);
        const [l, t, rr, bb] = r.rect2200;
        if (text !== undefined) def = { k: 'text', text, at: { x: l, y: t }, w: Math.max(20, rr - l), h: Math.max(20, bb - t), font: textFont(markup, r.pageFonts?.length ? r.pageFonts : fontTable, r.styleFont, r.color) };
      }
      else if (r.cat === 0 && (r.kind === 36 || r.kind === 37) && (r.method === 50 || r.method === 51) && r.parents.length === 2) def = { k: 'measure', m: 'equation', refs: r.parents.map(ids) };
      else if (r.cat === 0 && r.kind === 34 && r.method === 49 && r.parents.length === 2) def = { k: 'measure', m: 'coords', refs: r.parents.map(ids) };
      else if (r.cat === 17 && r.kind === 83 && r.method === 91 && r.d2317 && r.d2317.length >= 28 && r.parents.length >= 1) {
        const dv = new DataView(r.d2317.buffer, r.d2317.byteOffset, r.d2317.byteLength);
        const columns = r.parents.map(id => {
          const source = sysCandidates.get(id);
          if (source?.cat === 0 && ((source.method === 0 && source.kind === 19) || ([73, 90].includes(source.method) && source.kind === 59))) return 'text';
          return source?.method === 49 && source.cat === 0 && source.kind === 34 ? 'coords' : 'number';
        });
        def = { k: 'table', cols: r.parents.map(x => ids(x)), ...tableRows(r.d2317.subarray(28), columns) };
        r.rect = [upx(dv.getInt16(12, true)), upx(dv.getInt16(14, true)), 0, 0];
      }
      else if (r.cat === 16 && r.method === 0 && r.parents.length === 0 && r.bitmap && r.d2216?.length === 8) {
        const bitmap = legacyBitmap(r.bitmap), rect = new DataView(r.d2216.buffer, r.d2216.byteOffset, r.d2216.byteLength);
        const x = rect.getInt16(0, true), y = rect.getInt16(2, true), w = rect.getInt16(4, true) - x, h = rect.getInt16(6, true) - y;
        if (bitmap && w > 0 && h > 0) def = { k: 'image', data: bytesToB64(bitmap.bytes), mime: 'image/bmp', at: { x, y }, w, h, ...(r.kind === 98 ? { drawing: true as const } : {}) };
      }
      else if (r.cat === 16 && r.kind === 78 && r.method === 108 && r.parents.length === 2 && r.d2316?.length === 16) {
        const size = new DataView(r.d2316.buffer, r.d2316.byteOffset, 16);
        def = { k: 'image-clip', src: ids(r.parents[0]), clip: ids(r.parents[1]), size: [size.getUint32(0, true), size.getUint32(4, true), size.getUint32(8, true), size.getUint32(12, true)] };
      }
      else if (r.cat === 16 && (r.kind === 78 || r.kind === 98) && [0, 85, 99, 100].includes(r.method) && r.d2316 && r.imgIndex !== undefined && resources[r.imgIndex]?.length > 8) {
        const res = resources[r.imgIndex], rv = new DataView(res.buffer, res.byteOffset, res.byteLength);
        const png = trimPng(res.subarray(8)), nw = rv.getUint32(0, true), nh = rv.getUint32(4, true);
        if (pngSize(png) && nw && nh) {
          const image = { k: 'image' as const, data: bytesToB64(png), mime: 'image/png', at: { x: 0, y: 0 }, w: nw, h: nh, ...(r.kind === 98 ? { drawing: true as const } : {}) };
          const [a, b, c] = r.parents;
          if (r.method === 0 && r.parents.length === 0 && r.d2216 && r.d2216.length >= 48) {
            const av = new DataView(r.d2216.buffer, r.d2216.byteOffset, r.d2216.byteLength);
            const affine: Affine = [nw * av.getFloat64(0, true), nh * av.getFloat64(8, true), av.getFloat64(16, true), nw * av.getFloat64(24, true), nh * av.getFloat64(32, true), av.getFloat64(40, true)];
            const box = imageBox(imageCorners({ ...image, affine }));
            const normal = affine[1] === 0 && affine[3] === 0 && affine[0] >= 0 && affine[4] >= 0;
            def = { ...image, ...box, ...(!normal ? { affine } : {}) };
          } else if (r.method === 99 && r.parents.length === 1 && r.p3?.byteLength === 28) {
            def = { ...image, placement: { kind: 'center', center: a, sx: r.p3.getFloat64(4, true), sy: r.p3.getFloat64(12, true), angle: r.p3.getFloat64(20, true) } };
          } else if (r.method === 85 && r.parents.length === 2) {
            def = { ...image, placement: { kind: 'corners', pts: [a, b] } };
          } else if (r.method === 100 && r.parents.length === 3) {
            def = { ...image, placement: { kind: 'corners', pts: [a, b, c] } };
          }
        }
      }
      else if (r.cat === 6 && (r.kind === 42 || r.kind === 43) && r.method === 97 && r.parents.length >= 3 && r.d2306?.length === 40) {
        const driver = sysCandidates.get(r.parents[1]);
        const dv = new DataView(r.d2306.buffer, r.d2306.byteOffset, 40);
        const lo = dv.getFloat64(0, true), hi = dv.getFloat64(8, true);
        if (driver?.cat === 11 && [79, 80, 81].includes(driver.kind) && Number.isFinite(lo) && Number.isFinite(hi)) {
          def = { k: 'locus', driver: ids(r.parents[1]), out: ids(r.parents[0]), samples: dv.getUint32(16, true), parameter: { range: [lo, hi], ...(r.kind === 43 ? { shapes: true } : {}) } };
        }
      }
      else if (r.cat === 6 && (r.kind === 42 || r.kind === 43) && r.method === 35 && r.parents.length >= 4 && r.d2306 && r.d2306.length >= 24) {
        const dv = new DataView(r.d2306.buffer, r.d2306.byteOffset, r.d2306.byteLength);
        const out = sysCandidates.get(r.parents[0]);
        const image = r.kind === 43 && out?.cat === 16 && (out.kind === 78 || out.kind === 98);
        const samples = dv.getUint32(16, true);
        def = { k: 'locus', driver: ids(r.parents[2]), out: ids(r.parents[0]), samples: image ? samples : Math.max(40, samples) };
      }
      else if (r.cat === 6 && r.kind === 99 && (r.method === 126 || r.method === 127) && r.parents.length === 3 && r.d2306 && r.d2306.length >= 20) {
        const dv = new DataView(r.d2306.buffer, r.d2306.byteOffset, r.d2306.byteLength);
        def = { k: 'pcurve', fx: ids(r.parents[0]), fy: ids(r.parents[1]), sys: ids(r.parents[2]), lo: dv.getFloat64(0, true), hi: dv.getFloat64(8, true), polar: r.method === 127, samples: dv.getUint32(16, true) };
      }
      else if (r.cat === 6 && r.kind === 58 && r.method === 72 && r.parents.length === 2 && r.d2306 && r.d2306.length >= 20) {
        const dv = new DataView(r.d2306.buffer, r.d2306.byteOffset, r.d2306.byteLength);
        const flags = dv.byteLength >= 24 ? dv.getUint16(22, true) : 3;
        const endpointMark = dv.byteLength >= 36 ? dv.getUint32(32, true) : 1;
        def = { k: 'plot', func: ids(r.parents[0]), sys: ids(r.parents[1]), lo: dv.getFloat64(0, true), hi: dv.getFloat64(8, true), samples: dv.getUint32(16, true), ...(flags === 3 ? {} : { flags }), ...(endpointMark === 1 ? {} : { endpointMark }) };
      }
      else if (r.method === 88 && r.cat === 1 && r.kind === 4 && r.parents.length === 1 && sysCandidates.get(r.parents[0])?.kind === 65) def = { k: 'iterpt', img: ids(r.parents[0]) };
      else if (r.method === 0 && r.kind === 41 && r.pos) def = { k: 'free', x: r.pos[0], y: r.pos[1] };
      else if (r.method === 52 && r.parents.length === 1 && r.cat === 1) def = { k: 'translate', src: ids(r.parents[0]), by: { mode: 'rect', dx: (r.p3?.getFloat64(4, true) ?? CM) / CM, dy: 0, ...exactPixels('dxPx', r.p3?.getFloat64(4, true) ?? CM) } };
      else if ((r.method === 54 || r.method === 55) && r.parents.length === 1 && r.cat === 1) {
        const ux = sysCandidates.get(r.parents[0]);
        // 方法 54（方形/极坐标网格）的纵向单位跟随横轴单位点，自身记录的距离可能是旧值，原版不用它：
        // 复变换.gsp 横轴单位 123.79 像素、54 记 37.8，原版绘图区纵轴 1 在原点上方约 125 像素。方法 55（矩形网格）用自己的距离。
        const same = r.method === 54 && ux?.method === 52 && ux.p3 && ux.p3.byteLength >= 12 ? ux.p3.getFloat64(4, true) : undefined;
        if (ux?.parents[0] !== undefined) def = { k: 'translate', src: ids(ux.parents[0]), by: { mode: 'rect', dx: 0, dy: (same ?? r.p3?.getFloat64(4, true) ?? CM) / CM, ...exactPixels('dyPx', same ?? r.p3?.getFloat64(4, true) ?? CM) } };
        else def = { k: 'axis-unit', axis: ids(r.parents[0]), direction: 'y', ...(r.method === 55 ? { distance: r.p3?.getFloat64(4, true) ?? CM } : {}) };
      }
      else if (r.method === 56 && r.cat === 1 && r.kind === 40 && r.parents.length === 1 && r.p3 && r.p3.byteLength >= 12 && sysCandidates.get(r.parents[0])?.method === 59) {
        // 横轴由标记距离定义时，纵向单位跟随横轴实时长度，记录里的 37.8 只是旧值。
        def = { k: 'axis-unit', axis: ids(r.parents[0]), direction: 'y' };
      }
      else if (r.method === 15 && r.cat === 1 && r.kind === 10 && r.parents.length === 1 && r.p3 && r.p3.byteLength >= 16 && isPolygonPathType(r.p3.getUint16(2, true)) && sysCandidates.get(r.parents[0])?.cat === 4) {
        def = { k: 'onpath', path: ids(r.parents[0]), t: r.p3.getFloat64(4, true), edge: r.p3.getUint16(12, true) };
      }
      else if (r.method === 15 && r.cat === 1 && r.kind === 10 && r.parents.length === 1 && r.p3 && r.p3.byteLength >= 12 && (r.p3.getUint16(2, true) === 46 || r.p3.getUint16(2, true) === 47)
        && axisDirection(sysCandidates.get(r.parents[0])?.parents[1] ?? 0) !== undefined) {
        // 单位是 200 页面像素。原版纵轴的路径方向朝下，沿纵轴作的平行线和垂线继承这个方向。
        const direction = axisDirection(sysCandidates.get(r.parents[0])!.parents[1])!;
        def = { k: 'onpath', path: ids(r.parents[0]), t: (r.p3.getFloat64(4, true) - 0.5) * AXIS_PX * direction, abs: true };
      }
      else if (r.method === 15 && r.cat === 1 && r.kind === 10 && r.parents.length === 1 && r.p3 && r.p3.byteLength >= 12 && r.p3.getUint16(2, true) === 38) {
        const direction = axisDirection(r.parents[0]);
        if (direction !== undefined) def = { k: 'onpath', path: ids(r.parents[0]), t: (r.p3.getFloat64(4, true) - 0.5) * AXIS_PX * direction, abs: true };
      }
      else if (r.method === 58 && r.cat === 9 && r.parents.length === 2) def = { k: 'line', a: ids(r.parents[0]), b: ids(r.parents[1]) };
      else if ((r.method === 59 || r.method === 60) && r.cat === 9 && r.kind === 38 && r.parents.length === (r.method === 59 ? 2 : 1)) def = { k: 'axis-line', axis: r.d2309?.[0] ? 'x' : 'y', ...(r.method === 59 ? { origin: ids(r.parents[0]) } : {}), unit: ids(r.parents[r.method === 59 ? 1 : 0]), mode: r.method === 59 ? 'distance' : 'circle', ...(r.d2309?.[2] === 1 ? { pi: true } : {}) };
      else if (opts.tool && r.method === 15 && r.cat === 1 && r.kind === 10 && r.parents.length === 1 && !r.p3) def = { k: 'onpath', path: ids(r.parents[0]), t: 0 }; // 应用时按路径类型随机初始化；不是固定放在端点
      else if (r.method === 61 && r.cat === 8 && r.parents.length === 2) {
        const ax = sysCandidates.get(r.parents[0]), ay = sysCandidates.get(r.parents[1]);
        if (ax && ay) {
          const baseGrid = gridOf(r.d2308), piX = ax.d2309?.[2] === 1, piY = ay.d2309?.[2] === 1;
          const grid = baseGrid === 'rect' && piX ? 'tri' : baseGrid;
          def = { k: 'sys', origin: ids(ax.parents[0] ?? r.parents[0]), unitX: ids(ax.parents[1] ?? r.parents[0]), unitY: ids(ay.parents[1] ?? r.parents[1]), axisX: ids(r.parents[0]), axisY: ids(r.parents[1]), grid, showGrid: !r.hidden, snap: false, ...(r.d2308?.[2] ? { gridPoints: true } : {}), ...(piX && grid !== 'tri' ? { piX: true } : {}), ...(piY ? { piY: true } : {}) };
        }
        if (def) r.hidden = false;
      } else {
        const dc = DECODERS[r.method]?.(r, pos => r.parents[pos]);
        if (dc) def = dc;
      }
      if (def?.k === 'text' && r.d2300 && r.d2300.length >= 18) {
        const tv = new DataView(r.d2300.buffer, r.d2300.byteOffset, r.d2300.byteLength), n = tv.getUint16(16, true);
        const runs = readRichTextRuns(r.d2300.subarray(18, 18 + n), def.refs?.length ?? 0, def.anchor !== undefined ? 2 : 1, def.font, (head, parent) => textFont(`<S${head}<VL>`, r.pageFonts?.length ? r.pageFonts : fontTable, parent), opts.legacyTool, legacyDecimalRefs);
        if (runs?.map(run => run.text).join('') === def.text && runs.some(run => JSON.stringify(run.font) !== JSON.stringify((def as Extract<Def, { k: 'text' }>).font))) def.runs = runs;
        const tree = readRichTextTree(r.d2300.subarray(18, 18 + n), def.refs?.length ?? 0, def.anchor !== undefined ? 2 : 1, def.font, (head, parent) => textFont(`<S${head}<VL>`, r.pageFonts?.length ? r.pageFonts : fontTable, parent), opts.legacyTool, legacyDecimalRefs);
        if (tree && hasStructure(tree)) { def.math = tree; def.mathText = def.text; }
      }
      if (!def) { unknown++; def = { k: 'unknown', note: `方法 ${r.method} / 大类 ${r.cat} / 类型 ${r.kind}` }; }
      if (def.k === 'locus' && !def.parameter) {
        const driver = sysCandidates.get(r.parents[2]);
        const path = sysCandidates.get(r.parents[1]);
        if (path?.cat === 2 && [12, 13, 46, 47].includes(path.kind) && r.d2306 && r.d2306.length >= 16) {
          const v = new DataView(r.d2306.buffer, r.d2306.byteOffset, r.d2306.byteLength);
          const lo = v.getFloat64(0, true), hi = v.getFloat64(8, true);
          if (Number.isFinite(lo) && Number.isFinite(hi) && lo < hi && (lo !== 0 || hi !== 1)) def.pathRange = [lo, hi];
        }
        if (driver?.method !== 15 || driver.parents[0] !== r.parents[1]) def.path = ids(r.parents[1]);
      }
      const style = def.k === 'unknown' ? base : { ...defaultStyle(def), ...base };
      // 方法 11–14 的交点在首选分支无定义时取另一支。实测：任意正多边形工具在原版画出结果，只有另一支有定义。
      if (def.k === 'inter' && r.method >= 11 && r.method <= 14) def.alternate = true;
      const o: Obj = { id, def, style, hidden: r.hidden, trace: r.trace || undefined, label: r.label, labelShown: r.labelShown && r.label !== undefined };
      if (def.k === 'measure' && r.d2307 && r.d2307.length >= 30) {
        const head = new DataView(r.d2307.buffer, r.d2307.byteOffset, r.d2307.byteLength);
        o.decimals = head.getUint16(28, true);
        o.valueDisplay = VALUE_DISPLAYS[head.getUint16(26, true)];
      }
      if (r.labelCustom && r.label !== undefined) o.toolLabel = true;
      // 点的标签位置：2005 偏移 6、8 的两个 i16 是标签框左上角相对点的位移，出厂默认 (8, 5)（画板里对应 labelDx/Dy 的 6、6，故各差 2 和 −1）；读到别的值是作者拖动过标签（0496 的 A′）。
      if (r.labelPos && r.label !== undefined && isPointDef(def) && (r.labelPos[0] !== 8 || r.labelPos[1] !== 5)) { o.labelDx = r.labelPos[0] - 2; o.labelDy = r.labelPos[1] + 1; }
      if (r.styleFont && def.k !== 'text' && def.k !== 'unknown') o.font = { ...r.styleFont };   // 2005 偏移 4：“在自定义工具中使用标签”
      if (opts.tool) o.src = { m: r.method, c: r.cat, k: r.kind, withParams: r.p3 !== undefined };   // 工具里要靠原始类型判断“前提条件要求点选什么”
      if (def.k === 'measure' && def.m === 'coords' && r.d2300) o.src = { ...(o.src as object | undefined), coordinateCache: readCoordinateCache(r.d2300) };
      if (def.k === 'image' && def.mime === 'image/bmp') o.src = { ...(o.src as object | undefined), whiteBitmapKey: true };
      if (def.k === 'line' && r.method === 58 && r.cat === 9 && r.kind === 38) {
        o.src = { ...(o.src as object | undefined), axisRole: axisDirection(id) === -1 ? 'axisY' : 'axisX', axisPi: r.d2309?.[2] === 1 };
      }
      // 裁剪页的图片与多边形按这个槽位叠放；图片资源另由 8004 引用。
      if (hasClippedImage && (r.cat === 4 || r.cat === 16) && r.headIndex !== undefined) {
        o.src = { ...(o.src as object | undefined), pictureLayer: r.headIndex };
      }
      // 2311 与 2307 同头：偏移 12、14 是位置，偏移 28 是显示精度（实测：逐工具原版保存结果）
      const head2311 = r.d2311 && r.d2311.length >= 30 ? new DataView(r.d2311.buffer, r.d2311.byteOffset, r.d2311.byteLength) : undefined;
      if (head2311 && (def.k === 'param' || def.k === 'calc')) o.decimals = head2311.getUint16(28, true);
      if (head2311 && def.k === 'calc') o.valueDisplay = VALUE_DISPLAYS[head2311.getUint16(26, true)];
      // 函数形式：2311 偏移 46：0 y=f(x)、1 x=f(y)、2 r=f(θ)、3 θ=f(r)（函数图像 2306 偏移 20 同值；逐工具实测）
      if (head2311 && def.k === 'func' && r.d2311!.length >= 48) { const form = FUNC_FORMS[head2311.getUint16(46, true)]; if (form && form !== 'y=f(x)') def.form = form; }
      if (def.k === 'measure' || def.k === 'param' || def.k === 'calc' || def.k === 'func' || def.k === 'picfunc' || def.k === 'table' || def.k === 'itertable') o.at = r.rect ? { x: r.rect[0], y: r.rect[1] } : def.k === 'measure' && r.rect2307 ? { x: r.rect2307[0], y: r.rect2307[1] } : head2311 ? { x: head2311.getInt16(12, true), y: head2311.getInt16(14, true) } : { x: 24, y: 24 + 24 * page.objects.filter(x => x.at).length };
      if (def.k === 'param') { o.label = def.name; o.labelShown = false; }
      if (def.k === 'func') o.label = def.name;
      if (def.k === 'button') { o.label = undefined; o.at = def.at; }
      if (def.k === 'text') { o.label = undefined; o.at = undefined; }
      if (def.k === 'image') o.label = undefined;
      page.objects.push(o);
    });
    page.nextId = raw.length + 1;
    // 多边形上的点：把“边序号 + 比例”换算成周长比例
    const needText = page.objects.filter(o => TEXT_PENDING.has(o.def));
    if (needText.length) {   // 附着文本：文件里存的是当前位置，换算成相对点的偏移
      const anchors = needText.flatMap(o => o.def.k === 'text' && o.def.anchor !== undefined ? [o.def.anchor] : []);
      // fullAnchorCheck 仅供全库核验：与旧的全页求值结果逐文档对照。
      const res = opts.fullAnchorCheck ? evaluatePage(page, undefined, undefined, { angleUnit: pageAngleUnit }) : evaluateTargets(page, anchors, { angleUnit: pageAngleUnit });
      for (const o of needText) {
        if (o.def.k !== 'text' || o.def.anchor === undefined) continue;
        const ap = res.get(o.def.anchor)?.shape;
        if (ap?.k === 'pt') o.def = { ...o.def, off: { x: o.def.at.x - ap.p.x, y: o.def.at.y - ap.p.y } };
        // 父点当前无定义不改变文本的构造类型；它恢复后仍能显示。
      }
    }
    const tfs = (rawTransforms[pi] ?? []).filter(t => t.src >= 1 && t.src <= raw.length && t.img >= 1 && t.img <= raw.length);
    if (tfs.length) page.transforms = tfs.map(t => ({ name: t.name, src: t.src, img: t.img }));   // 对象 ID 就是 1 起的序号
    const selected = savedSelection[pi]?.filter(id => id >= 1 && id <= raw.length);
    if (selected?.length) page.savedSelection = selected;
    for (const o of page.objects) if (o.def.k === 'sys') {
      // 方形和极坐标网格省略纵轴单位点，轴线或长度度量自身的隐藏状态仍按各自的对象头读取。
      const uy = o.def.unitY;
      if (raw[uy - 1]?.cat === 1) page.objects[uy - 1].hidden = o.def.grid === 'square' || o.def.grid === 'polar';
    }
    doc.pages.push(page);
  });
  if (!doc.pages.length) doc.pages.push(emptyPage());
  if (rawTools.length) doc.tools = rawTools;
  doc.pages.forEach((pg, pi) => {
    const own = pageTextTables[pi]?.length === 6 ? pageTextTables[pi] : undefined;
    const table = own ?? (textTable.length === 6 ? textTable : undefined);
    if (!table) return;
    // 每页的文本样式独立；没有该表的页面回退到文档样式。
    const styles: NonNullable<DisplayPrefs['textStyles']> = {};
    TEXT_CATS.forEach(([cat], i) => {
      const t = table[i], d = TEXT_DEFAULTS[cat].style; if (!t) return;
      const diff: Partial<TextStyle> = {};
      for (const key of ['name', 'size', 'bold', 'italic', 'underline'] as const) if ((cat === 'label' && key === 'italic') || t[key] !== d[key]) (diff as Record<string, unknown>)[key] = t[key];
      if (Object.keys(diff).length) styles[cat] = diff;
    });
    // 没有自己样式的文本跟随本页“标题”样式。
    const title = table[1];
    if (title) for (const o of pg.objects) if (o.def.k === 'text' && DEFAULT_FONT_SPECS.has(o.def.font)) {
      const font = { ...o.def.font, name: title.name, size: title.size, bold: title.bold, italic: title.italic, underline: title.underline };
      o.def = { ...o.def, font, ...(o.def.runs ? { runs: o.def.runs.map(run => JSON.stringify(run.font) === JSON.stringify((o.def as { font: unknown }).font) ? { ...run, font } : run) } : {}) };
    }
    if (pi === 0) doc.settings.display = { ...DEFAULT_DISPLAY, ...doc.settings.display, fromFile: true, ...(Object.keys(styles).length ? { textStyles: styles } : {}) };
    if (rawPages.length > 1 && own) pg.display = { ...pg.display, textStyles: styles };
  });
  if (precisions.length || angleUnitCode !== undefined) {
    doc.settings.display = { ...DEFAULT_DISPLAY, ...doc.settings.display, fromFile: true, angleUnit, ...(precisions[0] !== undefined ? { distPrec: precisions[0] } : {}), ...(precisions[1] !== undefined ? { anglePrec: precisions[1] } : {}), ...(precisions[2] !== undefined ? { otherPrec: precisions[2] } : {}) };
  }
  // 数学标签用斜体（页设置 10005）：第 1 页的值是文档级，其余页只在与文档级不同时记在页上。
  if (mathItalicFlags[0] !== undefined) doc.settings.display = { ...DEFAULT_DISPLAY, ...doc.settings.display, fromFile: true, mathItalic: mathItalicFlags[0], mathItalicKnown: true };
  doc.pages.forEach((pg, i) => { if (i > 0 && mathItalicFlags[i] !== undefined && mathItalicFlags[i] !== (mathItalicFlags[0] ?? DEFAULT_DISPLAY.mathItalic)) pg.display = { ...pg.display, mathItalic: mathItalicFlags[i] }; });
  doc.pages.forEach((pg, i) => { if (backgrounds[i]) pg.background = backgrounds[i]; });
  // 900 偏移 16：保存时显示的页（0 起）；原版打开文件时停在这一页。
  doc.current = readCurrentPage(rd.records, doc.pages.length);
  const source: Source = { kind: 'gsp', bytes: Uint8Array.from(bytes), unmodifiedJson: sourceSnapshot(doc) };
  if (unknown) { source.protectedReason = `含有 ${unknown} 个新版暂不支持的对象`; notes.push(`文件里有 ${unknown} 个对象新版还不能处理，课件已按只读打开：可以查看和演示，不能编辑；不修改时可以原样另存。`); }
  return { doc, source, notes };
}


// ======================= 自定义工具 =======================
const cat = (parts: Uint8Array[]) => { const r = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { r.set(p, o); o += p.length; } return r; };
const recBytes = (tag: number, data: Uint8Array = new Uint8Array()) => { const b = new Uint8Array(8 + data.length), v = new DataView(b.buffer); v.setUint32(0, data.length, true); v.setUint32(4, tag, true); b.set(data, 8); return b; };

/** 只扫描文件里的工具段，取名称/前提条件/注释，不解析对象（载入 44 个工具文件时用，很快）。读不完整的文件返回空。 */
export function readTools(bytes: Uint8Array): EmbeddedTool[] {
  const rd = readRecords(bytes), out: EmbeddedTool[] = [];
  if (!rd.complete) return out;
  const legacy = isLegacyContainer(rd.records);
  let cur: RecordEntry[] | undefined;
  for (const r of rd.records) {
    if (r.tag === 1002) cur = [r];
    else if (cur) { cur.push(r); if (r.tag === 1003) { out.push(makeTool(cur, legacy)); cur = undefined; } }
  }
  return out;
}

/** 解析一个工具的对象：返回只有这个工具的“页”。对象 ID 就是工具内的 1 起序号；每个对象的 `src` 记着原始方法/大类/类型。 */
export function decodeToolBody(t: EmbeddedTool): { page: Page; unknown: string[] } {
  if (t.native) {
    const page = decodeDocumentJson(t.data).pages[0];
    for (const id of t.prereq) {
      const o = byId(page, id), slot = o && toolGivenSlot(o.def);
      if (!o || !slot) throw new Error('自定义工具缺少有效前提');
      o.src = { m: 0, c: slot.cat, k: slot.kind };
    }
    return { page, unknown: page.objects.flatMap(o => o.def.k === 'unknown' ? [o.def.note] : []) };
  }
  const rd = readRecords(cat([enc.encode('GSP4'), b64ToBytes(t.data)]));
  if (!rd.complete || rd.records[0]?.tag !== 1002 || rd.records.at(-1)?.tag !== 1003) throw new Error('自定义工具记录不完整');
  const body = rd.records.filter(r => r.tag !== 1002 && r.tag !== 1003 && r.tag !== 1100);
  const bytes = cat([enc.encode('GSP4'), recBytes(1000, new Uint8Array(36)), ...body.map(r => r.raw), recBytes(1001), recBytes(901)]);
  const page = decodeGsp(bytes, { tool: true, legacyTool: t.legacy }).doc.pages[0];
  return { page, unknown: page.objects.flatMap(o => (o.def.k === 'unknown' ? [o.def.note] : [])) };
}

function modernToolText(bytes: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let start = 0, cursor = 0;
  while (cursor < bytes.length) {
    if (bytes[cursor] !== 60 || bytes[cursor + 1] !== 84) { cursor++; continue; }
    const head = dec.decode(bytes.subarray(cursor, cursor + 12));
    if (head.startsWith("<T''>")) { cursor += 5; continue; }
    const prefix = /^<T([0-9A-Fa-f]+)x/.exec(head);
    if (!prefix) throw new Unsupported('旧版工具的富文本长度记录');
    const from = cursor + prefix[0].length, end = from + parseInt(prefix[1], 16);
    if (end >= bytes.length || bytes[end] !== 62) throw new Unsupported('旧版工具的富文本长度记录');
    const text = enc.encode(legacyText(bytes.subarray(from, end), true));
    parts.push(bytes.subarray(start, cursor), enc.encode(`<T${text.length.toString(16).toUpperCase()}x`), text, new Uint8Array([62]));
    start = cursor = end + 1;
  }
  return cat([...parts, bytes.subarray(start)]);
}

const legacyToolPassthrough = new Set([1002, 1003, 1203, 1204, 2002, 2003, 2007, 2008, 2201, 2211, 2306, 2307, 2308, 2309, 2310, 2311, 2314, 9006]);

function upgradeLegacyTool(tool: EmbeddedTool): EmbeddedTool {
  const rd = readRecords(cat([enc.encode('GSP4'), b64ToBytes(tool.data)]));
  if (!rd.complete || rd.records[0]?.tag !== 1002 || rd.records.at(-1)?.tag !== 1003) throw new Unsupported('旧版工具记录不完整');
  const bytes = cat(rd.records.map(({ tag, data, raw }) => {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (tag === 2000) {
      if (data.length !== 16 || data[10] > 2) throw new Unsupported('旧版工具的对象头');
      const head = new Uint8Array(28);
      head.set(data.subarray(0, 15));
      head[10] = data[10] === 0 ? 0x11 : 0x20 | data[10];
      head[11] = 1;
      head[17] = 191;
      head[18] = head[19] = 0xff;
      return recBytes(tag, head);
    }
    if (tag === 1201) {
      const end = data.indexOf(0, 2);
      if (end < 3) throw new Unsupported('旧版工具的字体记录');
      return recBytes(tag, fontRecord(requireOriginalFont(legacyText(data.subarray(2, end), true))));
    }
    if ((tag === 2308 || tag === 2309) && data.length === 2) {
      // 旧网格和轴线记录只有类型字段，新容器还读取后续标志。
      const expanded = new Uint8Array(tag === 2308 ? 8 : 4);
      expanded.set(data);
      return recBytes(tag, expanded);
    }
    if (tag === 2306 && data.length === 32) {
      const expanded = new Uint8Array(40);
      expanded.set(data);
      expanded[32] = 1;
      return recBytes(tag, expanded);
    }
    if (tag === 1100 || tag === 9007) {
      const end = data.indexOf(0);
      if (end < 0) throw new Unsupported('旧版工具的名称或注释缺少结束符');
      const text = enc.encode(legacyText(data.subarray(0, end), true));
      const padded = new Uint8Array((text.length + 2) & ~1);
      padded.set(text);
      return recBytes(tag, padded);
    }
    if (tag === 2005 || tag === 2300) {
      const isLabel = tag === 2005, header = isLabel ? 24 : 18;
      if (data.length <= header) throw new Unsupported('旧版工具的标签或文本记录');
      const end = header + view.getUint16(header - 2, true);
      const size = isLabel ? (end + 2) & ~1 : (end + 4) & ~3;
      if (data.length !== size || data[end] !== 0) throw new Unsupported('旧版工具的标签或文本记录');
      const body = data.subarray(header, end);
      const text = isLabel ? enc.encode(legacyText(body, true)) : modernToolText(body);
      if (text.length > 0xffff) throw new Unsupported('旧版工具的标签或文本过长');
      const markedEnd = header + text.length;
      const converted = new Uint8Array(isLabel ? (markedEnd + 2) & ~1 : (markedEnd + 4) & ~3);
      converted.set(data.subarray(0, header));
      converted.set(text, header);
      const out = new DataView(converted.buffer);
      out.setUint16(header - 2, text.length, true);
      if (!isLabel) out.setUint32(4, (markedEnd + 2) & ~1, true);
      return recBytes(tag, converted);
    }
    if (!legacyToolPassthrough.has(tag)) throw new Unsupported(`旧版工具记录 ${tag}`);
    return raw;
  }));
  const modern = makeTool(readRecords(cat([enc.encode('GSP4'), bytes])).records);
  const a = decodeToolBody(tool), b = decodeToolBody(modern);
  const wrap = (page: Page): Doc => ({ ...newDoc(''), pages: [page] });
  const differences = compareContent(wrap(a.page), wrap(b.page));
  const detail = a.unknown[0] ?? b.unknown[0] ?? (differences[0] && describeDifference(differences[0].path));
  if (detail) throw new Unsupported(`旧版工具“${tool.name}”含不能完整转换的内容（${detail}）`);
  if (tool.name !== modern.name || tool.comment !== modern.comment || String(tool.prereq) !== String(modern.prereq)) {
    throw new Unsupported(`旧版工具“${tool.name}”的名称、注释或前提不能完整转换`);
  }
  return modern;
}

/** 旧工具转换已逐对象检查；原样保留旧容器时仍按原始工具记录比较。 */
export function compareGspContent(before: Doc, after: Doc) {
  const tools = before.tools?.map((t, i) => t.legacy && after.tools?.[i] && !after.tools[i].legacy ? upgradeLegacyTool(t) : t);
  const differences = compareContent({ ...bitmapImagesForGsp(before, after), tools }, after);
  for (const [pi, page] of before.pages.entries()) {
    if (!page.objects.some(o => o.def.k === 'image-clip')) continue;
    for (const [i, object] of page.objects.entries()) {
      const layer = pictureLayerOf(object);
      if (layer === undefined) continue;
      const written = pictureLayerOf(after.pages[pi]?.objects[i]);
      if (layer !== written) differences.push({ path: `pages.${pi}.objects.${i}.style.pictureLayer`, before: layer, after: written });
    }
  }
  return differences;
}

function encodeToolGiven(out: Out, o: Obj, cx: Ctx) {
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

/** 写入工具对象，前提在 1204 中按点选顺序引用。 */
export function encodeToolBody(objects: Obj[], name: string, prereq: number[], comment?: string, allowNative = false): EmbeddedTool {
  const page: Page = { ...emptyPage(), objects: objects.map(o => JSON.parse(JSON.stringify(o)) as Obj), nextId: objects.length + 1 };
  const doc = { ...newDoc('工具'), pages: [page] };
  let bytes: Uint8Array;
  try { bytes = encodeGspBytes(doc, new Set(), false, new Set(prereq)); }
  catch (e) {
    if (!allowNative || !(e instanceof Unsupported) || !prereq.every(id => {
      const o = byId(page, id);
      return o && toolGivenSlot(o.def);
    })) throw e;
    return { name, comment, prereq: [...prereq], data: JSON.stringify(doc), native: true };
  }
  const recs = readRecords(bytes).records;
  const from = recs.findIndex(r => r.tag === 1000), to = recs.findIndex(r => r.tag === 1001);
  const body = recs.slice(from + 1, to).filter(r => r.tag === 1201 || r.tag === 1203 || (r.tag >= 2000 && r.tag < 2399));
  const head = new Uint8Array(36), hv = new DataView(head.buffer);
  hv.setUint16(16, 1, true); hv.setUint16(18, 1, true); hv.setUint32(24, objects.length, true);
  const nameBytes = enc.encode(name), nb = new Uint8Array((nameBytes.length + 2) & ~1); nb.set(nameBytes);
  const q = new Uint8Array(4 + 4 * prereq.length), qv = new DataView(q.buffer);
  qv.setUint32(0, prereq.length, true); prereq.forEach((p, i) => qv.setUint32(4 + 4 * i, p, true));
  const parts = [recBytes(1002, head), recBytes(1100, nb), ...body.map(r => r.raw), recBytes(1204, q)];
  if (comment) { const cb = enc.encode(comment), c2 = new Uint8Array((cb.length + 2) & ~1); c2.set(cb); parts.push(recBytes(9007, c2)); }
  parts.push(recBytes(1003));
  const all = readRecords(cat([enc.encode('GSP4'), ...parts]));
  return makeTool(all.records);
}

// ======================= 统一入口 =======================
/** 新版课件及恢复快照共用文档结构检查。恢复快照默认采用当前迭代序列。 */
export function decodeDocumentJson(json: string, fromNgsp = false): Doc {
  const data = JSON.parse(json) as (Doc & { randomIterationVersion?: number }) | null;
  const invalid = () => new Error('不是有效的新版课件');
  if (!data || typeof data.name !== 'string' || !data.settings || typeof data.settings !== 'object' ||
      !data.paper || typeof data.paper !== 'object' || !Array.isArray(data.pages) ||
      !Number.isInteger(data.current) || data.current < 0 || data.current >= data.pages.length) throw invalid();
  const { randomIterationVersion, ...doc } = data;
  for (const page of doc.pages as (Page & { startupButtons?: Id[] })[]) {
    if (!page || typeof page.name !== 'string' || !Number.isFinite(page.scroll?.x) || !Number.isFinite(page.scroll?.y) || !Array.isArray(page.objects) ||
        !Number.isSafeInteger(page.nextId) || page.nextId < 1 || !Number.isSafeInteger(page.labelCounter)) throw invalid();
    if (page.startupButtons) {
      if (!Array.isArray(page.startupButtons)) throw invalid();
      page.savedSelection ??= page.startupButtons;
      delete page.startupButtons;
    }
    if (page.savedSelection !== undefined && !Array.isArray(page.savedSelection)) throw invalid();
    const ids = new Set<Id>();
    for (const o of page.objects) {
      if (!o || !Number.isSafeInteger(o.id) || o.id < 1 || o.id >= Number.MAX_SAFE_INTEGER || ids.has(o.id) ||
          !o.style || typeof o.def?.k !== 'string') throw invalid();
      ids.add(o.id);
      page.nextId = Math.max(page.nextId, o.id + 1);
      if (o.def.k === 'table') {
        if (!Array.isArray(o.def.rows)) throw invalid();
        for (const row of o.def.rows) {
          if (!Array.isArray(row)) throw invalid();
          // 旧版 JSON 把无法识别的缓存数值 NaN 写成 null。
          for (let i = 0; i < row.length; i++) if (row[i] === null) row[i] = 'unrecognized';
        }
      }
      if (fromNgsp && randomIterationVersion !== 2 && o.def.k === 'iterate' && o.def.random) o.def.legacyRandom = true;
    }
  }
  return doc;
}

export function decodeFile(bytes: Uint8Array, name: string): DecodeResult {
  const head = dec.decode(bytes.subarray(0, NGSP_MAGIC.length));
  if (head === NGSP_MAGIC) return {
    doc: decodeDocumentJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(NGSP_MAGIC.length)), true),
    source: { kind: 'ngsp' }, notes: [],
  };
  void name;
  return decodeGsp(bytes);
}

/** 保留来源全部记录，只改已有依据的字段和可完整识别的简单文本；其它变化返回 undefined。
 * 依据：2201 自由点位置、2003 路径参数、方法 96 的失真度和采样数、2000 头的样式字段，以及原版互读的简单文本标记。
 * 候选模型先限制变化范围，再由正式入口重读校验，未解码字节不参与重建。
 */
function selectionRecord(ids: readonly Id[], index: ReadonlyMap<Id, number>): Uint8Array {
  const b = new Buf(ids.length * 4);
  for (const id of ids) b.u32(need(index.get(id), '保存时选中的对象'));
  return b.b;
}

/** 只改写已确认的参数槽，不重建对象或尾部数据。 */
function writeSourcePathParameter(view: DataView, a: Extract<Def, { k: 'onpath' }>, b: typeof a, page: Page): boolean {
  if (view.getUint16(0, true) !== 15 || a.path !== b.path || a.abs !== b.abs || !Number.isFinite(b.t)) return false;
  const type = view.getUint16(2, true);
  if (isPolygonPathType(type)) {
    if (b.abs || view.byteLength < 16 || a.edge === undefined || b.edge === undefined ||
        !Number.isInteger(b.edge) || b.edge < 0 || b.edge > 0xffff || b.t < 0 || b.t > 1) return false;
    view.setFloat64(4, b.t, true);
    view.setUint16(12, b.edge, true);
    return true;
  }
  if (a.edge !== undefined || b.edge !== undefined) return false;
  if (type === 28 && view.byteLength >= 20 && !b.abs) {
    const norm = Math.hypot(view.getFloat64(4, true), view.getFloat64(12, true));
    if (!Number.isFinite(norm) || norm === 0) return false;
    view.setFloat64(4, norm * Math.cos(b.t), true);
    view.setFloat64(12, norm * Math.sin(b.t), true);
    return true;
  }
  let t = b.t;
  if (b.abs && (type === 38 || type === 46 || type === 47)) {
    const path = byId(page, b.path);
    const axis = type === 38 ? path : path?.def.k === 'perp' || path?.def.k === 'parallel' ? byId(page, path.def.line) : undefined;
    const role = axis?.def.k === 'axis-line' ? axis.def.axis : (axis?.src as AxisSource | undefined)?.axisRole;
    if (role === 'axisX' || role === 'x') t = 0.5 + t / AXIS_PX;
    else if (role === 'axisY' || role === 'y') t = 0.5 - t / AXIS_PX;
    else return false;
  } else if (!b.abs && (type === 46 || type === 47)) t += 0.5;
  else if (!b.abs && type === 44 && view.byteLength === 12) t /= BISECTOR_PARAMETER_SCALE;
  else if (b.abs || (![12, 13, 14, 67].includes(type) &&
      !(view.byteLength === 12 && [42, 58, 90, 99].includes(type)))) return false;
  view.setFloat64(4, t, true);
  return true;
}

function patchSource(doc: Doc, src: Source, records: readonly RecordEntry[]): Uint8Array | undefined {
  if (!src.bytes || !src.unmodifiedJson) return;
  const before = JSON.parse(src.unmodifiedJson) as Doc;
  if (before.pages.length !== doc.pages.length) return;
  const patches = new Map<RecordEntry, Uint8Array>();
  const changedSelections = new Map<number, Uint8Array>();
  let changedLabelCounts = new Set<number>();
  let nextStyle = 0, defaultStyleIndex: number | undefined;
  let pi = -1, oi = -1, tool = false, active = false;
  let pair: { a: Obj; b: Obj } | undefined;
  let pointPosition: RecordEntry | undefined;
  const raw = parseRaw(records);
  const signature = records.find(r => r.tag === 900)?.data;
  const utf8TextSource = signature?.[0] === 5 && signature[1] === 0;
  const movedText = new Set<string>(), textPositionReady = new Set<string>();
  for (const r of records) {
    if (r.tag === 1002) { tool = true; pair = undefined; }
    if (tool) { if (r.tag === 1003) tool = false; continue; }
    if (r.tag === 1000) {
      pi++; oi = -1; active = true; pair = undefined;
      const a = before.pages[pi], b = doc.pages[pi];
      if (!a || !b) return;
      changedLabelCounts = new Set(LABEL_COUNT_TAGS.filter(tag => labelCount(a, tag) !== labelCount(b, tag)));
      nextStyle = 0; defaultStyleIndex = undefined;
      if (pageAutoSnap(a) !== pageAutoSnap(b)) {
        if (r.data.length < 12) return;
        const bytes = Uint8Array.from(r.raw), v = new DataView(bytes.buffer);
        if (v.getUint16(18, true) > 1) return;
        v.setUint16(18, pageAutoSnap(b) ? 1 : 0, true);
        patches.set(r, bytes);
      }
      a.autoSnap = b.autoSnap;
      if (JSON.stringify(a.savedSelection) !== JSON.stringify(b.savedSelection)) {
        const index = new Map(a.objects.map((o, i) => [o.id, i + 1]));
        // 选中了来源里没有的新对象：不能走定长补丁，交给后面的重建路径判断（第四十轮：否则打开课件后放一个点再保存会被误拒）
        if (b.savedSelection?.some(id => !index.has(id))) return;
        const out = new Out();
        if (b.savedSelection?.length) out.rec(9000, selectionRecord(b.savedSelection, index));
        changedSelections.set(pi, out.bytes());
        a.savedSelection = b.savedSelection;
      }
    }
    if (r.tag === 1001) {
      if (active && changedLabelCounts.size) return;
      if (active) {
        before.pages[pi].labelCounter = doc.pages[pi].labelCounter;
        if (doc.pages[pi].labelCounters) before.pages[pi].labelCounters = doc.pages[pi].labelCounters;
        else delete before.pages[pi].labelCounters;
      }
      const record = changedSelections.get(pi);
      if (active && record?.length) patches.set(r, cat([record, r.raw]));
      active = false; pair = undefined;
    }
    if (!active) continue;
    if (r.tag === 10020 && r.data.length >= 5 && r.data[0] === 7 && r.data[1] === 0) {
      const a = before.pages[pi], bg = doc.pages[pi].background;
      if (bg && bg !== a.background && /^#[0-9a-f]{6}$/i.test(bg)) {
        const bytes = Uint8Array.from(r.raw);
        bytes.set(hex(bg), 10);
        patches.set(r, bytes);
        a.background = bg;
      }
    }
    if (!pair && r.tag === 1203) {
      if (defaultStyleIndex === undefined && r.data.length >= 4 && r.data[2] === 0 && r.data[3] === 0) defaultStyleIndex = nextStyle;
      nextStyle++;
    }
    if (changedLabelCounts.has(r.tag)) {
      const count = labelCount(doc.pages[pi], r.tag);
      const max = r.tag === 2401 || r.tag === 2402 ? (0x10000 * 26) - 1 : 0xfffe;
      if (r.data.length !== 6 || !Number.isInteger(count) || count < 0 || count > max) return;
      const bytes = Uint8Array.from(r.raw);
      writeLabelCount(new DataView(bytes.buffer), 8, r.tag, count);
      patches.set(r, bytes);
      changedLabelCounts.delete(r.tag);
    }
    if (r.tag === 9000 && changedSelections.has(pi)) {
      if (r.data.length % 4 !== 0) return;
      patches.set(r, new Uint8Array());
    }
    if (r.tag === 2000) {
      oi++;
      pointPosition = undefined;
      const a = before.pages[pi]?.objects[oi], b = doc.pages[pi]?.objects[oi];
      if (!a || !b || a.id !== b.id || r.data.length < 18) return;
      pair = { a, b };
      const bytes = Uint8Array.from(r.raw), v = new DataView(bytes.buffer), off = 8;
      const category = v.getUint16(off + 6, true);
      if (a.hidden !== b.hidden) {
        // 单位点等特殊隐藏标志未核验，不覆盖其余位。
        if (v.getUint16(off + 2, true) > 1) return;
        v.setUint16(off + 2, b.hidden ? 1 : 0, true); a.hidden = b.hidden;
      }
      if (!!a.trace !== !!b.trace) v.setUint16(off + 4, b.trace ? 1 : 0, true);
      a.trace = b.trace;
      if (a.style.color !== b.style.color) {
        if (!/^#[0-9a-f]{6}$/i.test(b.style.color)) return;
        bytes.set(hex(b.style.color), off + 12); a.style.color = b.style.color;
      }
      if (category === 1 && a.style.pointSize !== b.style.pointSize) {
        bytes[off + 11] = b.style.pointSize; a.style.pointSize = b.style.pointSize;
      }
      if ([2, 3, 6, 9, 12].includes(category)) {
        if (a.style.width !== b.style.width) { bytes[off + 10] = (bytes[off + 10] & 0xf0) | b.style.width; a.style.width = b.style.width; }
        if (a.style.dash !== b.style.dash) { bytes[off + 10] = (bytes[off + 10] & 0x0f) | ({ solid: 2, dash: 1, dot: 0 }[b.style.dash] << 4); a.style.dash = b.style.dash; }
      }
      patches.set(r, bytes);
    } else if (r.tag === 2005 && r.data.length >= 24 && pair && pair.a.label !== undefined && pair.a.label === pair.b.label) {
      const { a, b } = pair;
      const visibilityChanged = !!a.labelShown !== !!b.labelShown;
      const positionChanged = raw.pages[pi]?.[oi]?.cat === 1 && isPointDef(a.def) && isPointDef(b.def) &&
        (a.labelDx !== b.labelDx || a.labelDy !== b.labelDy);
      if (!visibilityChanged && !positionChanged) continue;
      const bytes = Uint8Array.from(r.raw), view = new DataView(bytes.buffer);
      if (visibilityChanged && view.getUint16(10, true) === (a.labelShown ? 1 : 0)) {
        view.setUint16(10, b.labelShown ? 1 : 0, true);
        a.labelShown = b.labelShown;
      }
      if (positionChanged && view.getInt16(14, true) === (a.labelDx ?? 6) + 2 && view.getInt16(16, true) === (a.labelDy ?? 6) - 1) {
        const dx = (b.labelDx ?? 6) + 2, dy = (b.labelDy ?? 6) - 1;
        if (dx === fpx(dx) && dy === fpx(dy)) {
          view.setInt16(14, dx, true);
          view.setInt16(16, dy, true);
          a.labelDx = b.labelDx;
          a.labelDy = b.labelDy;
        }
      }
      patches.set(r, bytes);
    } else if (r.tag === 2300 && pair && pair.a.def.k === 'text' && pair.b.def.k === 'text') {
      const a = pair.a.def, b = pair.b.def, obj = raw.pages[pi]?.[oi];
      if (!utf8TextSource || !obj || obj.method !== 0 || obj.kind !== 19 || a.anchor !== undefined || b.anchor !== undefined || a.refs?.length || b.refs?.length || a.math || b.math || r.data.length < 20) continue;
      const old = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength), n = old.getUint16(16, true);
      const position = `${pi}:${oi}`;
      if (old.getInt16(12, true) === fpx(b.at.x) && old.getInt16(14, true) === fpx(b.at.y)) textPositionReady.add(position);
      const changed = a.text !== b.text || JSON.stringify(a.runs) !== JSON.stringify(b.runs) || JSON.stringify(a.font) !== JSON.stringify(b.font) || old.getInt16(12, true) !== fpx(b.at.x) || old.getInt16(14, true) !== fpx(b.at.y);
      if (!changed) continue;
      if (old.getUint32(0, true) !== 2300 || old.getUint32(8, true) !== 4 || old.getUint32(4, true) !== ((18 + n + 2) & ~1) || r.data.length !== ((18 + n + 4) & ~3) || r.data[18 + n] !== 0 || !isPlainTextMarkup(r.data.subarray(18, 18 + n))) continue;
      try { new TextDecoder('utf-8', { fatal: true }).decode(r.data.subarray(18, 18 + n)); }
      catch { continue; }
      const fonts = obj.pageFonts?.length ? obj.pageFonts : raw.fonts;
      if (!fonts.length) continue;
      const markup = richTextMarkup(b.runs?.length ? b : { ...b, runs: [{ text: b.text, font: b.font }] }, fonts);
      if (!markup) continue;
      const text = enc.encode(markup), size = (18 + text.length + 4) & ~3, suffix = r.data.subarray(18 + n);
      const room = size - 18 - text.length;
      // 对齐长度变化时只能删去零填充；任何非零尾字节都必须原样保留。
      if (text.length > 0xffff || suffix.subarray(room).some(byte => byte !== 0)) continue;
      const data = new Uint8Array(size), v = new DataView(data.buffer);
      data.set(r.data.subarray(0, 18)); v.setUint32(4, (18 + text.length + 2) & ~1, true);
      v.setInt16(12, fpx(b.at.x), true); v.setInt16(14, fpx(b.at.y), true); v.setUint16(16, text.length, true);
      data.set(text, 18); data.set(suffix.subarray(0, room), 18 + text.length);
      patches.set(r, recBytes(2300, data));
      textPositionReady.add(position);
      a.text = b.text; a.runs = b.runs; a.font = b.font; a.math = b.math; a.mathText = b.mathText;
    } else if (r.tag === 2200 && pair && pair.a.def.k === 'text' && pair.b.def.k === 'text' && r.data.length >= 8) {
      const a = pair.a.def, b = pair.b.def, obj = raw.pages[pi]?.[oi];
      if (!utf8TextSource || !obj || obj.method !== 0 || obj.kind !== 19 || a.anchor !== undefined || b.anchor !== undefined) continue;
      if (JSON.stringify(a.at) === JSON.stringify(b.at) && a.w === b.w && a.h === b.h) continue;
      if (JSON.stringify(a.at) !== JSON.stringify(b.at)) movedText.add(`${pi}:${oi}`);
      const bytes = Uint8Array.from(r.raw), v = new DataView(bytes.buffer);
      v.setInt16(8, fpx(b.at.x), true); v.setInt16(10, fpx(b.at.y), true);
      v.setInt16(12, fpx(b.at.x + b.w), true); v.setInt16(14, fpx(b.at.y + b.h), true);
      patches.set(r, bytes); a.at = b.at; a.w = b.w; a.h = b.h;
    } else if (r.tag === 2201 && pair && pair.a.def.k === 'free' && pair.b.def.k === 'free' && r.data.length >= 16) {
      pointPosition = r;
      const bytes = Uint8Array.from(r.raw), v = new DataView(bytes.buffer);
      v.setFloat64(8, pair.b.def.x, true); v.setFloat64(16, pair.b.def.y, true);
      pair.a.def.x = pair.b.def.x; pair.a.def.y = pair.b.def.y;
      patches.set(r, bytes);
    } else if (r.tag === 2216 && r.data.length === 48 && pair && pair.a.def.k === 'image' && pair.b.def.k === 'image') {
      const a = pair.a.def, b = pair.b.def, obj = raw.pages[pi]?.[oi];
      if (obj?.method !== 0 || obj.parents.length !== 0 || a.mime !== 'image/png' || b.mime !== 'image/png' || a.data !== b.data || a.placement || b.placement || a.clip !== b.clip || !!a.drawing !== !!b.drawing) continue;
      if (JSON.stringify(a.at) === JSON.stringify(b.at) && a.w === b.w && a.h === b.h && JSON.stringify(a.affine) === JSON.stringify(b.affine)) continue;
      const res = obj.imgIndex !== undefined ? raw.resources[obj.imgIndex] : undefined;
      if (!res || res.length <= 8) continue;
      const rv = new DataView(res.buffer, res.byteOffset, res.byteLength);
      const nw = rv.getUint32(0, true), nh = rv.getUint32(4, true);
      if (!nw || !nh) continue;
      const [aa, ab, tx, ac, ad, ty] = b.affine ?? [b.w, 0, b.at.x, 0, b.h, b.at.y];
      const bytes = Uint8Array.from(r.raw), v = new DataView(bytes.buffer);
      v.setFloat64(8, aa / nw, true); v.setFloat64(16, ab / nh, true); v.setFloat64(24, tx, true);
      v.setFloat64(32, ac / nw, true); v.setFloat64(40, ad / nh, true); v.setFloat64(48, ty, true);
      a.at = b.at; a.w = b.w; a.h = b.h; a.affine = b.affine;
      patches.set(r, bytes);
    } else if (r.tag === 2003 && r.data.length >= 12 && pair) {
      const { def: a } = pair.a, { def: b } = pair.b;
      if (a.k === 'custom-image' && b.k === 'custom-image') {
        if (a.distortion === b.distortion) continue;
        const bytes = Uint8Array.from(r.raw), v = new DataView(bytes.buffer);
        if (v.getUint16(8, true) !== 96 || !Number.isFinite(b.distortion)) continue;
        v.setFloat64(12, b.distortion, true);
        a.distortion = b.distortion;
        patches.set(r, bytes);
        continue;
      }
      if (a.k !== 'onpath' || b.k !== 'onpath' || (a.t === b.t && a.edge === b.edge)) continue;
      const bytes = Uint8Array.from(r.raw), v = new DataView(bytes.buffer, 8, r.data.length);
      if (!writeSourcePathParameter(v, a, b, before.pages[pi])) continue;
      a.t = b.t; a.edge = b.edge;
      patches.set(r, bytes);
    } else if (r.tag === 2308 && r.data.length >= 4 && pair && pair.a.def.k === 'sys' && pair.b.def.k === 'sys') {
      const a = pair.a.def, b = pair.b.def;
      if (!!a.gridPoints !== !!b.gridPoints) {
        const bytes = Uint8Array.from(r.raw), v = new DataView(bytes.buffer);
        if (v.getUint16(10, true) > 1) continue;
        v.setUint16(10, b.gridPoints ? 1 : 0, true);
        patches.set(r, bytes);
      }
      a.gridPoints = b.gridPoints;
    } else if (r.tag === 2306 && r.data.length >= 20 && pair && pair.a.def.k === 'custom-image' && pair.b.def.k === 'custom-image') {
      const a = pair.a.def, b = pair.b.def;
      if (a.samples === b.samples) continue;
      if (!Number.isInteger(b.samples) || b.samples < 1 || b.samples > 0xffffffff) continue;
      const bytes = Uint8Array.from(r.raw), v = new DataView(bytes.buffer);
      v.setUint32(24, b.samples, true);
      a.samples = b.samples;
      patches.set(r, bytes);
    } else if (r.tag === 2007) {
      if (utf8TextSource && pair) {
        const { a, b } = pair, obj = raw.pages[pi]?.[oi];
        if (obj && !obj.has.has(2005) && !obj.has.has(2008) && defaultStyleIndex !== undefined &&
            a.label === undefined && b.labelShown && b.label && /^[A-Za-z](?:\[\d+\])?$/.test(b.label) &&
            (isPointDef(b.def) || isStraightDef(b.def) || isCircleDef(b.def) || isArcDef(b.def) || b.def.k === 'circle-int' || b.def.k === 'arc-int' || b.def.k === 'locus')) {
          const label = recBytes(2005, geometryLabelRecord(b));
          const style = recBytes(2008, new Buf(2).u16(defaultStyleIndex).b);
          const anchor = pointPosition ?? r;
          patches.set(anchor, cat([label, style, patches.get(anchor) ?? anchor.raw]));
          a.label = b.label;
          a.labelShown = b.labelShown;
          // 原快照省略未命名对象的 label，补上后按现有对象的字段顺序比较。
          const fields = new Set([...Object.keys(b), ...Object.keys(a)] as (keyof Obj)[]);
          before.pages[pi].objects[oi] = Object.fromEntries([...fields].map(key => [key, a[key]])) as unknown as Obj;
        }
      }
      pair = undefined;
    }
  }
  if ([...movedText].some(key => !textPositionReady.has(key))) return;
  // 对象数、依赖、标签、设置、工具等任何其它变化都不能走定长补丁路径。
  if (sourceSnapshot(before) !== sourceSnapshot(doc)) return;
  return cat([src.bytes.subarray(0, 4), ...records.map(r => patches.get(r) ?? r.raw)]);
}

export function encodeFile(doc: Doc, source: unknown): EncodeResult {
  const src = source as Source | undefined;
  const snapshot = sourceSnapshot(doc);
  if (src?.kind === 'gsp' && src.bytes && src.unmodifiedJson === snapshot) return { ok: true, bytes: src.bytes, source: src, ext: 'gsp', notes: [] };
  if (src?.kind === 'gsp' && src.protectedReason) return { ok: false, reason: '只读课件的内容发生变化，不能用原文件覆盖修改', unsupported: [src.protectedReason] };
  try {
    const raw = src?.kind === 'gsp' && src.bytes ? readRecords(src.bytes) : undefined;
    const patched = raw?.complete && src ? patchSource(doc, src, raw.records) : undefined;
    const notes = new Set<string>();
    // 模型审计看不到尚未解码的记录/字段。只有源文件可被当前写入器逐字节重建，
    // 才允许以重建方式改写它；否则保留原文件，改存当前模型为 .ngsp。
    if (!patched && src?.kind === 'gsp' && src.bytes) {
      if (!src.unmodifiedJson || !raw?.complete) throw new Unsupported('来源课件缺少完整性快照，请重新打开后保存');
      const before = JSON.parse(src.unmodifiedJson) as Doc;
      // 内容快照排除会话视图。逐字节重建仍须使用磁盘里原有的当前页及滚动位置。
      before.current = readCurrentPage(raw.records, before.pages.length);
      let index = 0;
      for (const record of raw.records) if (record.tag === 1000 && before.pages[index]) {
        before.pages[index++].scroll = readPageScroll(record.data);
      }
      const matches = (baseline: Uint8Array) => baseline.length === src.bytes!.length && baseline.every((v, i) => v === src.bytes![i]);
      if (!matches(encodeGsp(before)) && !matches(encodeGspBytes(before, new Set(), true))) {
        throw new Unsupported('来源课件含有尚不能确认完整保留的格式信息');
      }
    }
    const bytes = patched ?? encodeGsp(doc, notes);
    const check = decodeGsp(bytes);
    const differences = compareGspContent(doc, check.doc);
    if (differences.length) {
      const fields = differences.slice(0, 8).map(d => d.path);
      const descriptions = [...new Set(fields.map(describeDifference))];
      return { ok: false, reason: `原版格式暂不能完整保存这些内容：${descriptions.join('、')}`, unsupported: fields };
    }
    return { ok: true, bytes, source: { kind: 'gsp', bytes, unmodifiedJson: snapshot }, ext: 'gsp', notes: [...notes] };
  } catch (e) {
    if (e instanceof Unsupported) return { ok: false, reason: `课件里有暂时不能写成原版格式的内容：${e.message}`, unsupported: [e.message] };
    throw e;
  }
}

/** 新版课件 .ngsp：完整保存全部内容。 */
export function encodeNgsp(doc: Doc): Uint8Array { return enc.encode(NGSP_MAGIC + JSON.stringify({ ...doc, randomIterationVersion: 2 })); }
export { parentsOf };
