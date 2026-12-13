/** 内嵌工具的读取和旧版记录转换。 */
import { byId, newDoc, type Doc, type EmbeddedTool, type Page } from '../../core/model';
import { toolGivenSlot } from '../../core/tooling';
import { fontRecord } from '../fonts';
import { readRecords, type RecordEntry } from '../records';
import { compareContent, describeDifference } from '../semantic';
import { cat, dec, enc, legacyText, recBytes } from './binary';
import { decodeGsp } from './decode';
import { Unsupported } from './format';
import { b64ToBytes } from './images';
import { decodeDocumentJson } from './native';
import { isLegacyContainer, makeTool } from './parse';
import { requireOriginalFont } from './text';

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

export function upgradeLegacyTool(tool: EmbeddedTool): EmbeddedTool {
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
