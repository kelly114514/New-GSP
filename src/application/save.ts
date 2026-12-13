import type { Doc } from '../core/model';
import { encodeFile, encodeNgsp, type EncodeResult } from '../gsp/codec';

export interface FileVersion { identity: string; path: string; revision: string }

/** 两种入口均先尝试指定的格式。无法完整写回时，由调用者决定提示或返回错误。 */
export function prepareSave(doc: Doc, source: unknown, format: 'gsp' | 'ngsp'): EncodeResult {
  return format === 'gsp' ? encodeFile(doc, source)
    : { ok: true, bytes: encodeNgsp(doc), source: { kind: 'ngsp' }, ext: 'ngsp' };
}

class SaveConflict extends Error {
  readonly code = 'file_conflict';
}

/** 按文件实际身份互斥。读操作等写入提交后再检查归属，失败也要唤醒等待者。 */
export class SaveTargets<T extends object> {
  private readonly versions = new WeakMap<T, FileVersion>();
  private readonly pending = new Map<string, Promise<void>>();

  constructor(private readonly documents: () => readonly T[]) {}

  record(document: T, version?: FileVersion) {
    if (version) this.versions.set(document, version);
    else this.versions.delete(document);
  }

  recordedPath(document: T) { return this.versions.get(document)?.path; }

  owner(identity: string) {
    return this.documents().find(doc => this.versions.get(doc)?.identity === identity);
  }

  writing(identity: string) { return this.pending.get(identity); }

  reserve(document: T, identity: string, originalPath?: string, expected?: string) {
    const version = this.versions.get(document);
    if (originalPath && (version?.path !== originalPath || version.identity !== identity)) {
      throw new SaveConflict('原路径已指向其他文件，请另存为其他文件');
    }
    const existing = this.owner(identity);
    if ((existing && existing !== document) || this.pending.has(identity)) {
      throw new SaveConflict('目标课件已在另一个窗口打开或正在保存，请选择其他文件');
    }
    let complete!: () => void;
    const done = new Promise<void>(resolve => { complete = resolve; });
    this.pending.set(identity, done);
    return {
      revision: expected ?? (version?.identity === identity ? version.revision : undefined),
      release: () => {
        if (this.pending.get(identity) !== done) return;
        this.pending.delete(identity);
        complete();
      },
    };
  }
}
