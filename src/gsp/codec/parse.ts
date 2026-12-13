/** 读取容器和对象记录，保留原始内容供解码及来源补丁使用。 */
import type { EmbeddedTool, Page } from '../../core/model';
import type { RecordEntry } from '../records';
import { dec, legacyText, rgb, upx } from './binary';
import { LABEL_FAMILIES } from './format';
import { bytesToB64 } from './images';

// ======================= 解码 =======================
export interface RawObj { styleFont?: import('../../core/model').FontSpec; pageFonts?: string[]; labelCustom?: boolean; bitmap?: Uint8Array; d2309?: Uint8Array; d2314?: Uint8Array; fonts?: string[]; d2308?: Uint8Array; imgIndex?: number; headIndex?: number; d2316?: Uint8Array; d2216?: Uint8Array; d2307?: Uint8Array; rect2307?: [number, number]; rect2210?: [number, number, number, number]; d2317?: Uint8Array; d2318?: DataView; d2319?: DataView; d2300?: Uint8Array; rect2200?: [number, number, number, number]; d2310?: Uint8Array; d2311?: Uint8Array; d2306?: Uint8Array; rect?: [number, number, number, number]; method: number; cat: number; kind: number; hidden: boolean; trace: boolean; color: string; dash: 'solid' | 'dash' | 'dot'; width: number; pointSize: number; alpha: number; parents: number[]; p3?: DataView; pos?: [number, number]; label?: string; labelShown: boolean; labelPos?: [number, number]; has: Set<number> }

/** 把 1002…1003 的记录打包成内嵌工具：取名称（1100）、前提条件（1204）、注释（9007），其余原样保存。 */
export function isLegacyContainer(recs: readonly RecordEntry[]): boolean {
  const signature = recs.find(r => r.tag === 900)?.data;
  return signature?.[0] === 4 && signature[1] === 0;
}

export function makeTool(recs: RecordEntry[], legacy = false): EmbeddedTool {
  const text = (d: Uint8Array) => { const z = d.indexOf(0); return legacyText(d.subarray(0, z < 0 ? d.length : z), legacy); };
  const n = recs.find(r => r.tag === 1100), q = recs.find(r => r.tag === 1204), c = recs.find(r => r.tag === 9007);
  const prereq: number[] = [];
  if (q && q.data.length >= 4) { const v = new DataView(q.data.buffer, q.data.byteOffset, q.data.byteLength); for (let i = 0, k = v.getUint32(0, true); i < k && 4 + 4 * i + 4 <= q.data.length; i++) prereq.push(v.getUint32(4 + 4 * i, true)); }
  const total = recs.reduce((s, r) => s + r.raw.length, 0), all = new Uint8Array(total); let o = 0;
  for (const r of recs) { all.set(r.raw, o); o += r.raw.length; }
  return { name: n ? text(n.data) : '', prereq, ...(c ? { comment: text(c.data) } : {}), data: bytesToB64(all), ...(legacy ? { legacy: true } : {}) };
}

type RawTextStyle = { name: string; size: number; bold: boolean; italic: boolean; underline: boolean };
export function readPageScroll(data: Uint8Array): Page['scroll'] {
  if (data.length < 8) return { x: 0, y: 0 };
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { x: view.getInt16(4, true), y: view.getInt16(6, true) };
}

export function readCurrentPage(records: readonly RecordEntry[], pages: number): number {
  const data = records.find(r => r.tag === 900)?.data;
  if (!data || data.length < 18) return 0;
  const current = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint16(16, true);
  return current < pages ? current : 0;
}

export function parseRaw(recs: readonly RecordEntry[], _toolMode = false, legacyTool = false) {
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
  let pageFonts: string[] = [], pageStyles: import('../../core/model').FontSpec[] = [];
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
