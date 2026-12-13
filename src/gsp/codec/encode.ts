/** 按文档、页和工具组织原版文件的写出。 */
import { evaluatePage } from '../../core/engine';
import {
  byId,
  emptyPage,
  newDoc,
  pageAutoSnap,
  pageDisplay,
  TEXT_CATS,
  TEXT_DEFAULTS,
  type Doc,
  type EmbeddedTool,
  type Id,
  type Obj,
  type Page,
} from '../../core/model';
import { toolGivenSlot } from '../../core/tooling';
import { fontRecord } from '../fonts';
import { readRecords } from '../records';
import { Buf, cat, compat, enc, Out, recBytes } from './binary';
import { encodeObject } from './encode-object';
import { labelCount, Unsupported, writeLabelCount, type AxisSource } from './format';
import { b64ToBytes, bitmapImagesForGsp, imageResource, rec1300 } from './images';
import { encodeToolGiven, ownFont, selectionRecord, styleKey, type Ctx, type SysRole } from './object-records';
import { makeTool } from './parse';
import { requireOriginalFont, richFonts } from './text';
import { upgradeLegacyTool } from './tool-body';

/** 编码为原版 .gsp。遇到没有样本依据的对象抛 Unsupported，绝不丢弃后继续保存。 */
export function encodeGsp(doc: Doc, notes: Set<string> = new Set()): Uint8Array {
  return encodeGspBytes(doc, notes);
}

export function encodeGspBytes(doc: Doc, notes: Set<string>, legacyFontRecords = false, toolGivens?: ReadonlySet<Id>): Uint8Array {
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
