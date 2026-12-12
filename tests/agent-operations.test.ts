import { describe, expect, it } from 'vitest';
import { tools } from '../src/agent/operations';
import { copyObjects, pasteObjects } from '../src/core/copy-objects';
import type { Obj } from '../src/core/model';
import { Store } from '../src/core/store';

function geometry() {
  const store = new Store(), objects = new Map<string, Obj>();
  function run(tool: string, args: Record<string, unknown>, name?: string) {
    const command = tools.get(tool);
    if (!command) throw Error(`未知工具 ${tool}`);
    const result = store.run(tool, () => command.run(store, args, ref => {
      const obj = objects.get(String(ref));
      if (!obj) throw Error(`未找到 ${String(ref)}`);
      return obj;
    }));
    if (name) objects.set(name, result.objects[0]);
    return result.objects[0];
  }
  run('point', { x: 100, y: 100 }, 'A');
  run('point', { x: 200, y: 100 }, 'B');
  run('point', { x: 100, y: 180 }, 'C');
  run('seg', { a: 'A', b: 'B' }, 'AB');
  return { store, run, objects };
}

describe('Agent 几何命令', () => {
  it('将路径点投影回路径，保留动态依赖', () => {
    const { run, store } = geometry();
    const p = run('point_on_path', { path: 'AB', x: 130, y: 111 }, 'P');
    run('move_point', { point: 'P', x: 150, y: 70 });
    expect(store.results.get(p.id)?.shape).toEqual({ k: 'pt', p: { x: 150, y: 100 } });
    run('move_point', { point: 'B', x: 240, y: 120 });
    expect(store.results.get(p.id)?.shape).toEqual({ k: 'pt', p: { x: 170, y: 110 } });
  });

  it('移动已有路径点时保留原有的像素距离及周长比例表示', () => {
    const { run, store } = geometry();
    const line = run('line', { a: 'A', b: 'B' }, 'line');
    const linePoint = run('point_on_path', { path: 'line', x: 130, y: 111 }, 'P');
    store.update(linePoint.id, { k: 'onpath', path: line.id, abs: true, t: 30 });
    run('move_point', { point: 'P', x: 150, y: 70 });
    run('move_point', { point: 'B', x: 300, y: 100 });
    expect(linePoint.def).toEqual({ k: 'onpath', path: line.id, abs: true, t: 50 });
    expect(store.results.get(linePoint.id)?.shape).toEqual({ k: 'pt', p: { x: 150, y: 100 } });

    const polygon = run('interior', { objects: ['A', 'B', 'C'] }, 'poly');
    const boundaryPoint = run('point_on_path', { path: 'poly', x: 150, y: 99 }, 'Q');
    store.update(boundaryPoint.id, { k: 'onpath', path: polygon.id, t: 0 });
    run('move_point', { point: 'Q', x: 180, y: 100 });
    expect(boundaryPoint.def).not.toHaveProperty('edge');
    expect(store.results.get(boundaryPoint.id)?.shape).toEqual({ k: 'pt', p: { x: 180, y: 100 } });
  });

  it('按原象类别移动读入的线段变换象', () => {
    const { run, store } = geometry();
    const segment = run('seg', { a: 'A', b: 'B' });
    const image = run('point', { x: 0, y: 0 }, 'image');
    store.update(image.id, { k: 'translate', src: segment.id, by: { mode: 'rect', dx: 0, dy: 0, dxPx: 20, dyPx: 0 } });
    run('move_geometry', { mode: 'move', objects: ['image'], dx: 15, dy: 20 });
    expect(store.results.get(image.id)?.shape).toEqual({ k: 'line', s: { a: { x: 135, y: 120 }, b: { x: 235, y: 120 }, ext: 'segment' } });
  });

  it('不从线段变换象的迭代生成末层点', () => {
    const { run, store, objects } = geometry();
    const segment = run('seg', { a: 'A', b: 'B' });
    const image = run('point', { x: 0, y: 0 });
    store.update(image.id, { k: 'translate', src: segment.id, by: { mode: 'rect', dx: 0, dy: 0, dxPx: 20, dyPx: 0 } });
    run('translate', { objects: ['A'], dx: 10, dy: 0 }, 'next');
    run('iterate', { pre: ['A'], maps: [['next']], depth: 3 });
    const iterationImage = store.page.objects.find(o => o.def.k === 'iterimg' && o.def.src === image.id)!;
    expect(iterationImage).toBeDefined();
    objects.set('iteratedLine', iterationImage);

    expect(() => run('last_iteration_point', { image: 'iteratedLine' })).toThrow('应引用点型迭代象');
  });

  it('引用角度参数旋转并在参数改变后重算', () => {
    const { run, store } = geometry();
    const angle = run('parameter', { name: '角度', value: 90, unit: 'angle' }, 'theta');
    const rotated = run('rotate', { center: 'A', objects: ['B'], angle: 'theta' });
    expect(rotated.def).toMatchObject({ k: 'rotate', angle: { mode: 'value', m: angle.id } });
    run('set_parameter', { parameter: 'theta', value: 180 });
    const point = store.results.get(rotated.id)?.shape;
    expect(point?.k).toBe('pt');
    if (point?.k === 'pt') {
      expect(point.p.x).toBeCloseTo(0);
      expect(point.p.y).toBeCloseTo(100);
    }
  });

  it('创建动态度量、表达式和表格，拒绝定义循环', () => {
    const { run, store } = geometry();
    run('measure', { kind: 'distance', objects: ['A', 'B'] }, 'distance');
    run('parameter', { name: 'n', value: 2 }, 'n');
    const calc = run('calculate', { expression: 'n+3', bindings: { n: 'n' } }, 'sum');
    expect(store.results.get(calc.id)?.shape).toMatchObject({ k: 'num', q: { v: 5 } });
    const table = run('table', { columns: ['distance', 'sum'] }, 'table');
    run('table_rows', { table: 'table', append: 2 });
    expect(table.def).toMatchObject({ k: 'table', rows: [expect.any(Array), expect.any(Array), expect.any(Array)] });
    expect(() => run('edit_definition', { object: 'sum', expression: 'n', bindings: { n: 'sum' } })).toThrow('不能依赖');
  });

  it('复制时携带构造前提，粘贴后的几何在目标课件独立', () => {
    const { run, store } = geometry();
    const m = run('midpoint', { segment: 'AB' });
    const clip = copyObjects(store, '源课件', [m.id]);
    const target = new Store();
    const [copy] = target.run('粘贴', () => pasteObjects(target, '目标课件', clip));
    expect(clip.objs).toHaveLength(4);
    expect(target.page.objects).toHaveLength(4);
    expect(target.results.get(copy.id)?.shape).toEqual({ k: 'pt', p: { x: 170, y: 120 } });
  });

  it('半径接受线段和长度计算，移动端点后随引用更新', () => {
    const { run, store } = geometry();
    run('measure', { kind: 'distance', objects: ['A', 'B'] }, 'd');
    run('calculate', { expression: 'v+v', bindings: { v: 'd' } }, 'double');
    const circle = run('circle_by_radius', { center: 'C', radius: 'double' });
    expect(store.results.get(circle.id)?.shape).toMatchObject({ k: 'circle', c: { r: 200 } });
    run('move_point', { point: 'B', x: 150, y: 100 });
    expect(store.results.get(circle.id)?.shape).toMatchObject({ k: 'circle', c: { r: 100 } });
    for (const segment of ['AB', 'd']) {
      const legacy = run('circle_by_radius', { center: 'C', segment });
      expect(store.results.get(legacy.id)?.shape).toMatchObject({ k: 'circle', c: { r: 50 } });
    }
  });

  it('零长度可作半径，负长度和错误单位被拒绝', () => {
    const { run, store } = geometry();
    run('parameter', { name: '零', value: 0, unit: 'distance' }, 'zero');
    const zero = run('circle_by_radius', { center: 'A', radius: 'zero' });
    expect(store.results.get(zero.id)?.shape).toMatchObject({ k: 'circle', c: { r: 0 } });
    for (const [unit, value] of [['distance', -1], ['angle', 90], ['none', 3]] as const) {
      run('parameter', { name: unit, value, unit }, unit);
      expect(() => run('circle_by_radius', { center: 'A', radius: unit })).toThrow('长度值');
    }
    expect(() => run('circle_by_radius', { center: 'A', radius: 'AB', segment: 'AB' })).toThrow('一个半径');
  });
});

it('Agent 函数分析与动态数据共用画板求值器', () => {
  const { store, run } = geometry();
  run('function', { name: 'f', variable: 'x', expression: 'x^2' }, 'f');
  const result = run('math_analyze', { method: 'integral', function: 'f', lo: 0, hi: 2 });
  expect(store.results.get(result.id)?.shape).toMatchObject({ k: 'num', q: { v: expect.closeTo(8 / 3, 10) } });
  run('math_sample', { function: 'f', lo: -1, hi: 1, count: 5 }, 'values');
  const scatter = run('math_scatter', { table: 'values', xColumn: 0, yColumn: 1 });
  const shape = store.results.get(scatter.id)?.shape;
  expect(shape?.k === 'multi' && shape.items.length).toBe(5);
});
