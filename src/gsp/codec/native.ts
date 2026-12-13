/** 新版课件与恢复快照的结构校验、版本兼容和写入。 */
import type { Doc, Id, Page } from '../../core/model';
import { enc } from './binary';

export const NGSP_MAGIC = 'NGSP1\n';
// 历史仓库在 Windows 自动转换换行后留下的课件也要能打开。写出始终用 LF。
export const NGSP_CRLF = 'NGSP1\r\n';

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

/** 新版课件 .ngsp：完整保存全部内容。 */
export function encodeNgsp(doc: Doc): Uint8Array { return enc.encode(NGSP_MAGIC + JSON.stringify({ ...doc, randomIterationVersion: 2 })); }
