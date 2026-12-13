/** 读取文件与页面，恢复依赖关系、对象和显示设置。 */
import { buttonSize } from '../../core/button';
import { evaluatePage, evaluateTargets } from '../../core/engine';
import { CM, evalExpr } from '../../core/expr';
import { imageBox, imageCorners, type Affine } from '../../core/image';
import { isExternalActionUrl, legacyHelpTopic } from '../../core/link';
import {
  DEFAULT_DISPLAY,
  defaultStyle,
  emptyPage,
  isPointDef,
  newDoc,
  TEXT_CATS,
  TEXT_DEFAULTS,
  VALUE_DISPLAYS,
  type Def,
  type DisplayPrefs,
  type Id,
  type Obj,
  type Style,
  type TextStyle,
} from '../../core/model';
import { animationSpeedFromFile } from '../animation';
import { legacyBitmap } from '../bitmap';
import { checkGspStructure, readRecords } from '../records';
import { hasStructure, isCoordinateCacheMarkup, readRichText, readRichTextRuns, readRichTextTree } from '../richtext';
import { sourceSnapshot } from '../semantic';
import { compat, dec, exactPixels, legacyText, upx } from './binary';
import { DECODERS } from './decode-object';
import { tokensToExpr } from './expressions';
import { AXIS_PX, FUNC_FORMS, isPolygonPathType, Unsupported, type DecodeResult, type Source } from './format';
import { bytesToB64, pngSize, trimPng } from './images';
import { animationRecord, type AnimateButton } from './object-records';
import { parseRaw, readCurrentPage, type RawObj } from './parse';
import { tableRows } from './tables';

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
/** 文本没有自己的 <S…> 样式时用文档“标题”类样式，出厂是 Times New Roman 16。 */
const DEFAULT_TEXT_FONT = 'Times New Roman';
const DEFAULT_FONT_SPECS = new WeakSet<object>();
function textFont(markup: string, fonts: string[], parent?: import('../../core/model').FontSpec, color?: string): import('../../core/model').FontSpec {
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
const MEASURE_BY_METHOD: Partial<Record<number, import('../../core/model').MeasureKind>> = { 36: 'length', 37: 'distance', 38: 'distance', 44: 'arclength', 39: 'perimeter', 40: 'circumference', 46: 'radius', 41: 'angle', 43: 'arcangle', 42: 'area', 47: 'ratio', 65: 'abscissa', 66: 'ordinate', 86: 'coorddist', 87: 'slope', 94: 'pointvalue', 124: 'coordradius', 125: 'coordangle' };

/** 多边形上的点读出时还不知道各边长度，先记下（边序号，边上比例）。 */
const TEXT_PENDING = new WeakSet<object>();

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
        const mk = (action: import('../../core/model').ButtonAction, dflt: string) => { const text = r.label ?? dflt; return { k: 'button' as const, action, text, at, ...buttonSize(text, r.styleFont) }; };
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
