/** 课件读写入口。统一分派格式，校验来源、模型差异和重建结果。 */
import type { Doc } from '../core/model';
import { dec } from './codec/binary';
import { decodeGsp } from './codec/decode';
import { encodeGsp, encodeGspBytes } from './codec/encode';
import { Unsupported, type DecodeResult, type EncodeResult, type Source } from './codec/format';
import { bitmapImagesForGsp } from './codec/images';
import { decodeDocumentJson, NGSP_CRLF, NGSP_MAGIC } from './codec/native';
import { pictureLayerOf } from './codec/object-records';
import { readCurrentPage, readPageScroll } from './codec/parse';
import { patchSource } from './codec/source-patch';
import { upgradeLegacyTool } from './codec/tool-body';
import { readRecords } from './records';
import { compareContent, describeDifference, sourceSnapshot } from './semantic';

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

export function decodeFile(bytes: Uint8Array, name: string): DecodeResult {
  const head = dec.decode(bytes.subarray(0, NGSP_CRLF.length));
  const offset = head.startsWith(NGSP_MAGIC) ? NGSP_MAGIC.length : head === NGSP_CRLF ? NGSP_CRLF.length : 0;
  if (offset) return {
    doc: decodeDocumentJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset)), true),
    source: { kind: 'ngsp' }, notes: [],
  };
  void name;
  return decodeGsp(bytes);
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

export { Unsupported, type DecodeResult, type Source, type EncodeResult } from './codec/format';
export { encodeGsp, encodeToolBody } from './codec/encode';
export { decodeGsp } from './codec/decode';
export { readTools, decodeToolBody } from './codec/tool-body';
export { decodeDocumentJson, encodeNgsp } from './codec/native';
export { parentsOf } from '../core/model';
