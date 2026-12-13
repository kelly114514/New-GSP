import { describe, expect, it } from 'vitest';
import { analyseSelection, applySplitMerge, canSplitMerge } from '../src/application/selection';
import { prepareSave, SaveTargets } from '../src/application/save';
import { TEXT_DEFAULTS, newDoc } from '../src/core/model';
import { Store } from '../src/core/store';
import { decodeFile } from '../src/gsp/codec';
import { measureName } from '../src/core/object-names';

describe('界面与 Agent 共用的保存规则', () => {
  it('同一文件身份只能有一个写入者，过期的释放动作不能解除新占用', async () => {
    const a = {}, b = {}, targets = new SaveTargets(() => [a, b]);
    const first = targets.reserve(a, 'file');
    const waiting = targets.writing('file');
    expect(waiting).toBeInstanceOf(Promise);
    expect(() => targets.reserve(b, 'file')).toThrow('正在保存');
    expect(() => targets.reserve(a, 'file')).toThrow('正在保存');
    first.release();
    await waiting;
    const second = targets.reserve(b, 'file');
    first.release();
    expect(() => targets.reserve(a, 'file')).toThrow('正在保存');
    second.release();
    expect(targets.writing('file')).toBeUndefined();
  });

  it('同文件走版本检查，另存不继承源文件版本，原路径换目标时拒绝覆盖', () => {
    const a = {}, b = {}, targets = new SaveTargets(() => [a, b]);
    targets.record(a, { identity: 'file', path: 'a.gsp', revision: 'v1' });
    expect(targets.owner('file')).toBe(a);
    expect(targets.recordedPath(a)).toBe('a.gsp');
    expect(targets.recordedPath(b)).toBeUndefined();
    expect(() => targets.reserve(b, 'file')).toThrow('另一个窗口');
    expect(() => targets.reserve(a, 'other', 'a.gsp')).toThrow('原路径');
    expect(() => targets.reserve(b, 'other', 'b.gsp')).toThrow('原路径');
    const saved = targets.reserve(a, 'file', 'a.gsp');
    expect(saved.revision).toBe('v1');
    saved.release();
    const override = targets.reserve(a, 'file', undefined, 'explicit');
    expect(override.revision).toBe('explicit');
    override.release();
    const another = targets.reserve(a, 'other');
    expect(another.revision).toBeUndefined();
    another.release();
    targets.record(a);
    expect(targets.owner('file')).toBeUndefined();
  });

  it('原格式无法保真时拒绝静默转换，显式选择新版格式后可读回', () => {
    const doc = newDoc('保真');
    const source = { kind: 'gsp', protectedReason: '含有未知记录' };
    expect(prepareSave(doc, source, 'gsp').ok).toBe(false);
    const native = prepareSave(doc, source, 'ngsp');
    if (!native.ok) throw Error(native.reason);
    expect(native.source.kind).toBe('ngsp');
    expect(decodeFile(native.bytes, '保真.ngsp').doc).toEqual(doc);
  });
});

it('无画布时可分析选区、合并、撤消和重新计算度量名称', () => {
  const st = new Store();
  const [a, b, distance] = st.run('准备', () => {
    const a = st.add({ k: 'free', x: 0, y: 0 }, { label: 'A' });
    const b = st.add({ k: 'free', x: 20, y: 0 }, { label: 'B' });
    return [a, b, st.add({ k: 'measure', m: 'distance', refs: [a.id, b.id] })];
  });
  const sel = analyseSelection(st, [b.id, a.id]);
  expect(sel.pts).toEqual([b, a]);
  expect(canSplitMerge(st, sel, false)).toBe(true);
  applySplitMerge(st, sel, false, TEXT_DEFAULTS.value.style);
  expect(st.get(b.id)).toBeUndefined();
  st.doUndo();
  expect(measureName(st.page, st.results, st.get(distance.id)!)).toBe('AB');
  st.doRedo();
  expect(st.get(b.id)).toBeUndefined();
});
