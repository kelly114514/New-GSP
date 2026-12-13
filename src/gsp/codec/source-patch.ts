/** 只修改有实测依据的原始字段，未覆盖的变化由保存入口判定。 */
import { BISECTOR_PARAMETER_SCALE } from '../../core/engine';
import {
  byId,
  isArcDef,
  isCircleDef,
  isPointDef,
  isStraightDef,
  pageAutoSnap,
  type Def,
  type Doc,
  type Obj,
  type Page,
} from '../../core/model';
import type { RecordEntry } from '../records';
import { isPlainTextMarkup } from '../richtext';
import { sourceSnapshot } from '../semantic';
import { Buf, cat, enc, fpx, hex, Out, recBytes } from './binary';
import { AXIS_PX, isPolygonPathType, LABEL_COUNT_TAGS, labelCount, writeLabelCount, type AxisSource, type Source } from './format';
import { geometryLabelRecord, selectionRecord } from './object-records';
import { parseRaw } from './parse';
import { richTextMarkup } from './text';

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

/** 保留来源全部记录，只改已有依据的字段和可完整识别的简单文本；其它变化返回 undefined。
 * 依据：2201 自由点位置、2003 路径参数、方法 96 的失真度和采样数、2000 头的样式字段，以及原版互读的简单文本标记。
 * 候选模型先限制变化范围，再由正式入口重读校验，未解码字节不参与重建。
 */
export function patchSource(doc: Doc, src: Source, records: readonly RecordEntry[]): Uint8Array | undefined {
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
