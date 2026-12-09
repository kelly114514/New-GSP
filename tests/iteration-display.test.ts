import { describe, expect, it, vi } from 'vitest';
import { evaluatePage, type Shape } from '../src/core/engine';
import { hitAll, hitRect } from '../src/core/hit';
import { iterationDisplay } from '../src/core/iteration-display';
import { changeDepths, constructIteration } from '../src/core/iterate';
import { Store } from '../src/core/store';
import { decodeGsp, decodeFile, encodeGsp, encodeNgsp } from '../src/gsp/codec';
import { drawPage } from '../src/ui/render';

function triangle() {
  const st = new Store();
  st.add({ k: 'free', x: 60, y: 300 });
  st.add({ k: 'free', x: 440, y: 360 });
  st.add({ k: 'free', x: 290, y: 50 });
  const pre = [3, 1, 2];
  const edges = (points: number[]) => points.map((a, i) => st.add({ k: 'seg', a, b: points[(i + 1) % points.length] }).id);
  const outer = edges(pre);
  const step = pre.map((src, i) => st.add({ k: 'dilate', src, center: pre[(i + 1) % pre.length], ratio: { mode: 'fixed', num: 0.64, den: 1 } }).id);
  const inner = edges([step[0], step[2], step[1]]); // 反向接点的实线也和迭代出来的边重合。
  return { st, pre, step, outer, inner };
}

const displayShape = (st: Store, id: number) => iterationDisplay(st.page, st.results).get(id)?.shape ?? st.results.get(id)?.shape;
const length = (s?: Shape) => s?.k === 'multi' ? s.items.length : 0;

describe('迭代象的重复几何', () => {
  it('三角形只描 15 条不同的边，同位置只命中一个对象，保存保留完整的迭代定义', () => {
    const { st, pre, step, outer, inner } = triangle();
    const recompute = vi.spyOn(st, 'recompute');
    const { iter, images } = st.run('迭代', () => constructIteration(st, { pre, maps: [step], depth: { fixed: 3 } }));
    expect(recompute).toHaveBeenCalledTimes(1);
    const outerImage = images.find(o => o.def.k === 'iterimg' && o.def.src === outer[0])!;
    expect(length(st.results.get(outerImage.id)?.shape)).toBe(3);
    const side = st.results.get(inner[2])?.shape;
    if (side?.k !== 'line') throw new Error('内三角形的边没有定义');
    const { a, b } = side.s, p = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    expect(hitAll(st.page, st.results, p, 'low')).toEqual([inner[2]]);
    expect(hitRect(st.page, st.results, { x0: p.x - 0.1, y0: p.y - 0.1, x1: p.x + 0.1, y1: p.y + 0.1 })).toEqual([inner[2]]);

    const lineTo = vi.fn();
    const ctx = { lineTo, save() {}, restore() {}, beginPath() {}, moveTo() {}, setLineDash() {}, stroke() {}, arc() {}, fill() {}, fillRect() {}, rect() {} };
    drawPage(ctx as unknown as CanvasRenderingContext2D, st.page, st.results, { selection: new Set(), hideHidden: true, view: { x0: 0, y0: 0, x1: 600, y1: 440 } });
    expect(lineTo).toHaveBeenCalledTimes(15);

    for (const doc of [decodeGsp(encodeGsp(st.doc)).doc, decodeFile(encodeNgsp(st.doc), '迭代.ngsp').doc]) {
      const reopened = new Store(doc);
      expect(reopened.get(iter.id)?.def).toMatchObject({ k: 'iterate', maps: [step], depth: { fixed: 3 } });
      expect(length(reopened.results.get(outerImage.id)?.shape)).toBe(3);
      const dropped = [...iterationDisplay(reopened.page, reopened.results)].reduce((sum, [id, { shape }]) =>
        sum + length(reopened.results.get(id)?.shape) - shape.items.length, 0);
      expect(dropped).toBe(9);
    }

    // 隐藏这一条手工边后，原来被它覆盖的迭代象重新能画、能选。
    st.setHidden([inner[2]], true);
    expect(hitAll(st.page, st.results, p, 'low')).toEqual([outerImage.id]);
    st.setHidden([inner[2]], false);
    st.setStyle([outerImage.id], { color: '#008000' });
    expect(hitAll(st.page, st.results, p, 'low')).toEqual([outerImage.id, inner[2]]);
  });

  it('同位置的点、线、圆、弧、区域和嵌套轨迹，保留顺序、方向及着色差异', () => {
    const st = new Store();
    const image = st.add({ k: 'iterimg', src: 99, iter: 98 });
    const a = { x: 10, y: 10 }, b = { x: 30, y: 10 }, c = { x: 30, y: 30 };
    const near = { x: a.x + 1e-10, y: a.y };
    const line = (x: typeof a, y: typeof b, ext: 'segment' | 'line' | 'ray'): Shape => ({ k: 'line', s: { a: x, b: y, ext } });
    const disk: Shape = { k: 'disk', c: a, r: 3 };
    const circle: Shape = { k: 'circle', c: { c: a, r: 3 } };
    const arc: Shape = { k: 'arc', c: a, r: 3, a0: 0, sweep: 1, from: b, to: c };
    const sector: Shape = { k: 'sector', c: a, r: 3, a0: 0, sweep: 1, segment: false };
    const path: Shape = { k: 'paths', paths: [[a, b, c]] };
    const first: Shape[] = [{ k: 'pt', p: a }, line(a, b, 'segment'), line(a, b, 'line'), line(a, b, 'ray'), circle, arc,
      { k: 'poly', pts: [a, b, c] }, disk, sector, path];
    const second: Shape[] = [{ k: 'pt', p: a }, line(b, a, 'segment'), line(b, { x: 90, y: 10 }, 'line'), line(a, { x: 90, y: 10 }, 'ray'),
      { ...circle }, { ...arc, a0: 1, sweep: -1, from: c, to: b }, { k: 'poly', pts: [b, a, c] }, { ...disk }, { ...sector }, { ...path }];
    const others: Shape[] = [{ k: 'pt', p: near }, line(a, { x: 0, y: 10 }, 'ray'), line(a, c, 'segment')];
    st.results.set(image.id, { status: 'ok', shape: { k: 'multi', items: [...first, { k: 'multi', items: second }, ...others] } });
    expect(iterationDisplay(st.page, st.results).get(image.id)).toEqual({
      shape: { k: 'multi', items: [...second, ...others] }, indices: Array.from({ length: 13 }, (_, i) => i + 10),
    });
    st.setStyle([image.id], { dash: 'dash' });
    expect(displayShape(st, image.id)).toMatchObject({ items: expect.arrayContaining([first[1], second[1], first[5], second[5]]) });

    const samePointDifferentColor: Shape = { k: 'multi', items: [first[0], first[0], first[0]], colors: ['#ff0000', '#0000ff', '#ff0000'] };
    const colored = new Map(st.results).set(image.id, { status: 'ok', shape: samePointDifferentColor });
    expect(iterationDisplay(st.page, colored).size).toBe(0);
  });

  it('确定性不动点复用求值，但末点和数据表仍有正确的层数', () => {
    const st = new Store();
    const point = st.add({ k: 'free', x: 10, y: 15 });
    const target = st.add({ k: 'translate', src: point.id, by: { mode: 'rect', dx: 0, dy: 0 } });
    const count = st.add({ k: 'param', name: 'n', value: 3, unit: 'none', showEdit: false });
    const p = st.add({ k: 'param', name: 't', value: 2, unit: 'none', showEdit: false });
    const { iter, images } = constructIteration(st, { pre: [point.id, p.id], maps: [[target.id, p.id]], depth: { param: count.id }, table: true });
    const other = constructIteration(st, { pre: [point.id], maps: [[target.id]], depth: { param: count.id } });
    const img = images.find(o => o.def.k === 'iterimg')!;
    const table = images.find(o => o.def.k === 'itertable')!;
    const last = st.add({ k: 'iterpt', img: img.id });
    const recompute = vi.spyOn(st, 'recompute');
    st.run('增加迭代', () => changeDepths(st, [iter.id, other.iter.id, iter.id], 1));
    expect(recompute).toHaveBeenCalledTimes(1);
    expect(st.get(count.id)?.def).toMatchObject({ value: 4 });
    const states = st.results.get(iter.id)?.shape;
    if (states?.k !== 'iter') throw new Error('迭代没有定义');
    expect(states.states).toHaveLength(4);
    expect(states.states[0]).toBe(states.states[3]);
    expect(st.results.get(last.id)?.shape).toEqual({ k: 'pt', p: { x: 10, y: 15 } });
    expect(st.results.get(table.id)?.shape).toMatchObject({ rows: [[0, 2], [1, 2], [2, 2], [3, 2], [4, 2]] });
    expect(length(displayShape(st, img.id)) + length(displayShape(st, other.images[0].id))).toBe(1);
    expect(st.results).toEqual(evaluatePage(st.page));
  });

  it('多映射重合时只画一次，初象移动后各分支重新出现', () => {
    const st = new Store();
    const a = st.add({ k: 'free', x: 30, y: 100 });
    const b = st.add({ k: 'free', x: 190, y: 100 });
    const first = st.add({ k: 'free', x: 30, y: 160 });
    const second = st.add({ k: 'free', x: 30, y: 160 });
    const seg = st.add({ k: 'seg', a: a.id, b: b.id });
    const { iter, images: [img] } = constructIteration(st, { pre: [a.id], maps: [[first.id], [second.id]], depth: { fixed: 3 }, finalOnly: true });
    expect(img.def).toMatchObject({ src: seg.id });
    expect(length(st.results.get(img.id)?.shape)).toBe(8);
    expect(length(displayShape(st, img.id))).toBe(1);
    st.moveFree(second.id, 30, 220);
    expect(length(displayShape(st, img.id))).toBe(2);
    st.run('减少迭代', () => changeDepths(st, [iter.id], -3));
    expect(length(displayShape(st, img.id))).toBe(0);
  });
});
