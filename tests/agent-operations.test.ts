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
  return { store, run };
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
