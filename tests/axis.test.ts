import { describe, expect, it } from 'vitest';
import { Store } from '../src/core/store';
import { constructPointOnPath, createSystem, dragSysUnit, ptOf, setGridStyle } from '../src/core/construct';
import { decodeGsp, encodeFile, encodeGsp } from '../src/gsp/codec';
import { readRecords } from '../src/gsp/records';

describe('坐标轴上的点：拖动单位点后保持页面位置（原版行为，进度 第六轮 ③）', () => {
  it('点在原点右侧 100 像素；把单位点拖远，点的页面位置不变', () => {
    const st = new Store();
    let pt = 0, sysId = 0;
    st.run('场景', () => {
      const sys = createSystem(st, { x: 200, y: 300 }); sysId = sys.id;
      const axisX = (sys.def as { axisX: number }).axisX;
      pt = constructPointOnPath(st, axisX, { x: 300, y: 300 })!.id;
    });
    expect(st.get(pt)!.def).toMatchObject({ k: 'onpath', abs: true });
    const before = ptOf(st, pt)!;
    expect(before.x).toBeCloseTo(300, 6); expect(before.y).toBeCloseTo(300, 6);
    st.run('拖单位点', () => { const sys = st.get(sysId)!; dragSysUnit(st, sys, (sys.def as { unitX: number }).unitX, { x: 600, y: 300 }); st.recompute(); });
    const after = ptOf(st, pt)!;
    expect(after.x).toBeCloseTo(300, 6); expect(after.y).toBeCloseTo(300, 6);
  });
  it('写成 .gsp 再读回：位置不变', () => {
    const st = new Store();
    st.run('场景', () => { const sys = createSystem(st, { x: 200, y: 300 }); constructPointOnPath(st, (sys.def as { axisX: number }).axisX, { x: 340, y: 300 }); });
    const back = decodeGsp(encodeGsp(st.doc)).doc, st2 = new Store(back);
    const o = back.pages[0].objects.find(x => x.def.k === 'onpath')!;
    expect(ptOf(st2, o.id)!.x).toBeCloseTo(340, 3);
  });
});

describe('路径点在原版格式中的参数单位', () => {
  it('独立纵轴生成的平行线保留纵轴方向和绝对像素距离', () => {
    const st = new Store();
    const a = st.add({ k: 'free', x: 100, y: 100 }).id;
    const b = st.add({ k: 'free', x: 100, y: 50 }).id;
    const p = st.add({ k: 'free', x: 200, y: 100 }).id;
    const axis = st.add({ k: 'line', a, b }, { src: { axisRole: 'axisY' } }).id;
    const path = st.add({ k: 'parallel', pt: p, line: axis }).id;
    const on = st.add({ k: 'onpath', path, t: -60, abs: true });
    const bytes = encodeGsp(st.doc);
    const recs = readRecords(bytes).records;
    expect([...recs.find(r => r.tag === 2309)!.data]).toEqual([0, 0, 0, 0]);
    const back = new Store(decodeGsp(bytes).doc);
    expect(back.get(on.id)?.def).toMatchObject({ k: 'onpath', path, abs: true });
    expect(ptOf(back, on.id)?.y).toBeCloseTo(160, 7);
    back.moveFree(b, 100, 25);
    expect(ptOf(back, on.id)?.y).toBeCloseTo(160, 7);
  });

  it('缩放后的垂线使用普通直线的比例参数', () => {
    const st = new Store();
    const a = st.add({ k: 'free', x: 100, y: 100 }).id;
    const b = st.add({ k: 'free', x: 150, y: 100 }).id;
    const p = st.add({ k: 'free', x: 200, y: 100 }).id;
    const line = st.add({ k: 'line', a, b }).id;
    const perp = st.add({ k: 'perp', pt: p, line }).id;
    const path = st.add({ k: 'dilate', src: perp, center: p, ratio: { mode: 'fixed', num: 2, den: 1 } }).id;
    const on = st.add({ k: 'onpath', path, t: 1.5 });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw Error(saved.reason);
    const last = readRecords(saved.bytes).records.filter(r => r.tag === 2003).at(-1)!;
    expect([...last.data.subarray(0, 4)]).toEqual([15, 0, 12, 0]);
    const back = new Store(decodeGsp(saved.bytes).doc);
    expect(back.get(on.id)?.def).toEqual(on.def);
    expect(ptOf(back, on.id)).toEqual(ptOf(st, on.id));
  });
});

describe('共享对象的坐标系写回', () => {
  it('圆定义的两条轴在重编码后仍随圆半径变化', () => {
    const st = new Store();
    const center = st.add({ k: 'free', x: 100, y: 100 }).id;
    const edge = st.add({ k: 'free', x: 130, y: 100 }).id;
    const circle = st.add({ k: 'circle', c: center, p: edge }).id;
    const axisX = st.add({ k: 'axis-line', axis: 'x', unit: circle, mode: 'circle' }).id;
    const axisY = st.add({ k: 'axis-line', axis: 'y', unit: circle, mode: 'circle' }).id;
    const sys = st.add({ k: 'sys', origin: circle, unitX: axisX, unitY: axisY, axisX, axisY, grid: 'square', showGrid: true, snap: false });
    const point = st.add({ k: 'plotfix', sys: sys.id, x: 2, y: 1 });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    const back = new Store(decodeGsp(saved.bytes).doc);
    expect(back.get(sys.id)?.def).toEqual(sys.def);
    expect(back.get(axisY)?.hidden).toBe(false);
    back.run('切换网格', () => setGridStyle(back, back.get(sys.id)!, 'polar'));
    expect(back.get(axisY)?.hidden).toBe(false);
    expect(ptOf(back, point.id)).toEqual({ x: 160, y: 70 });
    back.run('改变圆的半径', () => back.update(edge, { k: 'free', x: 140, y: 100 }));
    expect(ptOf(back, point.id)).toEqual({ x: 180, y: 60 });
  });

  it('第一套坐标系的单位点仍是第二套坐标系的原点', () => {
    const st = new Store();
    const first = createSystem(st, { x: 200, y: 300 });
    if (first.def.k !== 'sys') throw new Error('缺坐标系');
    const origin = first.def.unitX;
    const unitX = st.add({ k: 'translate', src: origin, by: { mode: 'rect', dx: 1, dy: 0 } }).id;
    const unitY = st.add({ k: 'translate', src: origin, by: { mode: 'rect', dx: 0, dy: 1 } }, { hidden: true }).id;
    const axisX = st.add({ k: 'line', a: origin, b: unitX }).id;
    const axisY = st.add({ k: 'line', a: origin, b: unitY }).id;
    const second = st.add({ k: 'sys', origin, unitX, unitY, axisX, axisY, grid: 'square', showGrid: true, snap: false });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    const back = new Store(decodeGsp(saved.bytes).doc);
    expect(back.get(second.id)?.def).toEqual(second.def);
    back.run('移动第一套坐标系的单位点', () => dragSysUnit(back, back.get(first.id)!, origin, { x: 360, y: 300 }));
    const shape = back.results.get(second.id)?.shape;
    expect(shape?.k === 'sys' ? shape.origin.x : undefined).toBeCloseTo(360, 7);
  });
});
