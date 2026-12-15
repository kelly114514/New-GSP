import { expect, test, vi } from 'vitest';
import { constructLines, constructMidpoints } from '../src/core/construct';
import { packFrame, unpackFrame } from '../src/core/drag-transfer';
import { evaluatePage, intersectionProbe, type Results, type Shape } from '../src/core/engine';
import { inPolygon, pt } from '../src/core/geom';
import { inCells, visitNearby } from '../src/core/spatial';
import { Store } from '../src/core/store';

test('动画同帧结束仍逐点撤消，选择、页标识、未保存状态与逐个提交一致', () => {
  const batch = new Store();
  for (let i = 0; i < 12; i++) batch.add({ k: 'free', x: i, y: -i });
  batch.add({ k: 'seg', a: 1, b: 2 });
  batch.markSaved();
  const single = new Store(structuredClone(batch.doc));
  single.markSaved();
  batch.selection = single.selection = () => [2, 3];
  const moves = Array.from({ length: 12 }, (_, i) => ({ id: i+1, x: -i, y: 10*i }));
  const calls = vi.spyOn(batch, 'recompute');
  batch.finishFreeMoves(moves, moves.map(m => m.id));
  expect(calls).toHaveBeenCalledTimes(1);
  for (const m of moves) single.run('移动点', () => single.moveFree(m.id, m.x, m.y));
  const check = () => {
    expect(batch.doc).toEqual(single.doc);
    expect(batch.results).toEqual(single.results);
    expect(batch.dirty).toBe(single.dirty);
    expect(batch.revision).toBe(single.revision);
    expect(batch.pageKey(batch.page)).toBe(single.pageKey(single.page));
  };
  check();
  while (single.canUndo) { expect(batch.doUndo()).toEqual(single.doUndo()); check(); }
  expect(batch.dirty).toBe(false);
  while (single.canRedo) { expect(batch.doRedo()).toEqual(single.doRedo()); check(); }
});

test('批量构造保留反向复用、重合外观和标签，每组只重算一次', () => {
  const st = new Store();
  st.doc.settings.autoLabelPoints = true;
  for (let i = 0; i < 4; i++) st.add({ k: 'free', x: i * 50, y: i % 2 });
  const line = st.add({ k: 'line', a: 3, b: 2 });
  const existing = st.add({ k: 'seg', a: 2, b: 1 });
  const calls = vi.spyOn(st, 'recompute');
  const segs = constructLines(st, 'seg', [1, 2, 3, 4]);
  expect(segs[0]).toBe(existing);
  expect(line.style.dash).toBe('dash');
  const mids = constructMidpoints(st, [...segs, existing].map(o => o.id));
  expect(mids[0]).toBe(mids[4]);
  expect(mids.every(o => o.labelShown)).toBe(true);
  expect(calls).toHaveBeenCalledTimes(2);
  expect(st.results).toEqual(evaluatePage(st.page));
});

test('射线与圆只命中前向分支，试探不动文档和历史', () => {
  const st = new Store();
  st.add({ k: 'free', x: 10, y: 10 });
  st.add({ k: 'free', x: 30, y: 10 });
  const a = st.add({ k: 'ray', a: 1, b: 2 }).id, b = st.add({ k: 'circle', c: 1, p: 2 }).id;
  const probe = intersectionProbe(st.page, st.results);
  expect(probe({ k: 'inter', a, b, branch: 0 })).toBeUndefined();
  expect(probe({ k: 'inter', a, b, branch: 1 })).toEqual({ k: 'pt', p: pt(30, 10) });
  expect(st.page.objects).toHaveLength(4);
  expect(st.canUndo).toBe(false);
});

test('传输保持精度、图层和缺值，混合对象和随机采样保持原结构', () => {
  const items: Shape[] = Array.from({ length: 2050 }, (_, i) => ({ k: 'pt', p: pt(i/7, -i) }));
  const states = items.map(shape => [{ shape, status: 'ok' as const }]);
  const random = structuredClone(states);
  Object.assign(random[1], { randomPoints: new Map([[1, 0.25]]) });
  const results: Results = new Map([
    [1, { status: 'ok', shape: { k: 'iter', states, layers: { first: 2 } } }],
    [2, { status: 'ok', shape: { k: 'multi', items, colors: ['#abc', undefined], stateIndices: [1, 3] } }],
    [3, { status: 'ok', shape: { k: 'multi', items: [...items, { k: 'poly', pts: [] }] } }],
    [4, { status: 'undefined' }],
    [5, { status: 'ok', shape: { k: 'iter', states: random } }],
  ]);
  const { frame, transfer } = packFrame(results);
  expect(transfer).toHaveLength(2);
  const copy = structuredClone(frame, { transfer });
  expect(transfer[0].byteLength).toBe(0);
  expect(items).toHaveLength(2050);
  expect(unpackFrame(copy)).toEqual(results);
});

test('区域与命中筛选保留负坐标、网格边缘、跨格长线和大坐标', () => {
  const cells = Array.from({ length: 160 }, (_, i) => {
    const x = (i-80)*8;
    return [pt(x, -8), pt(x+8, 0), pt(x, 8)];
  });
  cells.push([pt(-1e9, 20), pt(1e9, 20), pt(0, 30)]);
  for (const p of [pt(-8, 0), pt(-7, -8), pt(2, 2), pt(0, 24), pt(2e8, 21), pt(4e8, 50)]) {
    expect(inCells(cells, p)).toBe(cells.some(cell => inPolygon(p, cell)));
  }
  const items: Shape[] = Array.from({ length: 1500 }, (_, i) => ({ k: 'pt', p: pt(-i*24, 0) }));
  const long: Shape = { k: 'line', s: { a: pt(-1e9, 0), b: pt(1e9, 0), ext: 'segment' } };
  items.push(long);
  const group: Shape = { k: 'multi', items }, near = new Set<Shape>();
  const query = () => visitNearby(group, pt(-23, 0), 1, x => near.add(x));
  expect(query()).toBe(false);
  expect(query()).toBe(true);
  expect(near.has(items[1])).toBe(true);
  expect(near.has(long)).toBe(true);
  expect(near.has(items[100])).toBe(false);
});
