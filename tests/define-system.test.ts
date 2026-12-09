/** 第四十轮：原版“定义坐标系”的三种入口（原版实测见 docs/兼容性报告.md 第四十轮）。 */
import { describe, expect, it } from 'vitest';
import { createSystem } from '../src/core/construct';
import { Store } from '../src/core/store';
import { decodeFile, encodeFile } from '../src/gsp/codec';

describe('定义坐标系', () => {
  it('默认建系的对象顺序：原点、横轴单位点、横轴、隐藏的纵轴单位点、纵轴、坐标系', () => {
    const st = new Store();
    createSystem(st, { x: 200, y: 200 });
    expect(st.page.objects.map(o => o.def.k)).toEqual(['free', 'translate', 'line', 'translate', 'line', 'sys']);
    expect(st.page.objects[3].hidden).toBe(true);
  });

  it('选一个点时以它为原点，不再另建原点', () => {
    const st = new Store();
    const a = st.add({ k: 'free', x: 120, y: 140 }).id;
    createSystem(st, undefined, { originId: a });
    expect(st.page.objects.filter(o => o.def.k === 'free')).toHaveLength(1);
    const sys = st.page.objects.at(-1)!.def;
    expect(sys.k === 'sys' && sys.origin).toBe(a);
  });

  it('选线段时单位长度等于线段长度，并能写成原版格式后读回', () => {
    const st = new Store();
    const a = st.add({ k: 'free', x: 100, y: 100 }).id, b = st.add({ k: 'free', x: 400, y: 100 }).id;
    const seg = st.add({ k: 'seg', a, b }).id;
    const sys = createSystem(st, { x: 300, y: 300 }, { unit: seg });
    expect(st.page.objects.slice(-5).map(o => o.def.k)).toEqual(['free', 'axis-line', 'axis-unit', 'line', 'sys']);
    const shape = st.results.get(sys.id)?.shape;
    expect(shape?.k === 'sys' && Math.hypot(shape.ux.x, shape.ux.y)).toBeCloseTo(300);
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    const back = decodeFile(saved.bytes, '单位.gsp').doc.pages[0].objects;
    expect(back.map(o => o.def.k)).toEqual(st.page.objects.map(o => o.def.k));
  });

  it('两个长度度量定义独立的横纵比例，保存读回后仍随定义长度变化', () => {
    const st = new Store();
    const a = st.add({ k: 'free', x: 100, y: 100 }).id;
    const b = st.add({ k: 'free', x: 300, y: 100 }).id;
    const c = st.add({ k: 'free', x: 100, y: 180 }).id;
    const x = st.add({ k: 'measure', m: 'distance', refs: [a, b] }, { at: { x: 30, y: 30 } }).id;
    const y = st.add({ k: 'measure', m: 'distance', refs: [a, c] }, { at: { x: 30, y: 60 } }).id;
    const sys = createSystem(st, { x: 340, y: 240 }, { unit: x, unitY: y });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    const back = new Store(decodeFile(saved.bytes, '横纵单位.gsp').doc);
    const units = () => back.results.get(sys.id)?.shape;
    expect(units()).toMatchObject({ k: 'sys', ux: { x: 200, y: 0 }, uy: { x: 0, y: -80 } });
    back.moveFree(c, 100, 250);
    expect(units()).toMatchObject({ k: 'sys', ux: { x: 200, y: 0 }, uy: { x: 0, y: -150 } });
  });
});
