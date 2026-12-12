import { describe, expect, it } from 'vitest';
import { createSystem, constructIntersections, dragSysUnit, setGridStyle } from '../src/core/construct';
import { CM, derive, parseExpr } from '../src/core/expr';
import { evalFunction, toSys } from '../src/core/engine';
import { applyTool, buildTool, createToolObjects } from '../src/core/tooling';
import { Store } from '../src/core/store';
import { decodeFile, decodeToolBody, encodeFile, encodeNgsp, encodeToolBody } from '../src/gsp/codec';

function fixture() {
  const store = new Store(), sys = createSystem(store, { x: 400, y: 300 });
  const fns = new Map<string, number>(), refs = new Map<string, number>();
  const parse = (text: string, secondary = false) => parseExpr(text, { secondary, resolve: name => refs.get(name), funcs: name => fns.get(name) });
  const func = (name: string, source: string) => {
    const f = store.add({ k: 'func', name, param: 'x', expr: parse(source) });
    fns.set(name, f.id);
    return f.id;
  };
  const plot = (func: number) => store.add({ k: 'plot', func, lo: -2, hi: 2, sys: sys.id, samples: 750 }).id;
  return { store, sys, fns, refs, func, plot, parse, shape: (id: number) => store.results.get(id)?.shape };
}

describe('二维数学', () => {
  it('建立所有三次函数交点并找到采样点之间的二重根', () => {
    const { store, sys, func, plot, shape } = fixture();
    const axis = plot(func('g', '0'));
    const result = (f: string) => constructIntersections(store, plot(func('f', f)), axis).map(o => {
      const p = shape(o.id), s = shape(sys.id);
      if (p?.k !== 'pt' || s?.k !== 'sys') throw Error('缺交点');
      return toSys(s, p.p)!.x;
    });
    expect(result('x^3-x')).toEqual([expect.closeTo(-1, 10), expect.closeTo(0, 10), expect.closeTo(1, 10)]);
    expect(result('(x-0.1234)^2')).toEqual([expect.closeTo(0.1234, 10)]);
  });

  it('在有理函数的空点两边分段，保留实际定义域', () => {
    const { func, plot, shape, store } = fixture();
    const f = func('f', '(x^2-1)/(x-1)'), s = shape(plot(f));
    expect(s?.k).toBe('paths');
    if (s?.k !== 'paths') throw Error('缺函数图像');
    expect(s.parameters).toHaveLength(2);
    expect(s.parameters?.some(part => part[0] < 1 && part.at(-1)! > 1)).toBe(false);
    expect(evalFunction(store.page, store.results, f, 1)).toBeUndefined();
  });

  it('用链式法则求命名复合函数的导数，并核对原定义域与不可导点', () => {
    const { store, func, parse } = fixture();
    const d = (name: string, expr: string) => {
      const source = func(name, expr);
      const derivative = store.add({ k: 'func', name: name + '′', param: 'x', expr: derive(parse(expr), true)!, derivativeOf: source });
      return (x: number) => evalFunction(store.page, store.results, derivative.id, x);
    };
    func('f', 'x^3');
    expect(d('g', 'f(x^2)')(2)).toBe(192);
    expect(d('h', 'abs(x)')(0)).toBeUndefined();
    expect(d('l', 'ln(x)')(-1)).toBeUndefined();
    expect(d('m', 'if(x<0,-x,x)')(0)).toBeUndefined();
    expect(d('n', 'min(x, 2)')(3)).toBe(0);
  });

  it('矩形坐标系的圆方程包含纵横尺度', () => {
    const { store, sys, shape } = fixture();
    if (sys.def.k !== 'sys') throw Error('缺坐标系');
    const rim = store.add({ k: 'free', x: 400, y: 300 - CM });
    const c = store.add({ k: 'circle', c: sys.def.origin, p: rim.id });
    setGridStyle(store, sys, 'rect');
    dragSysUnit(store, sys, sys.def.unitY, { x: 400, y: 300 - 2 * CM });
    const eq = store.add({ k: 'measure', m: 'equation', refs: [c.id, sys.id] });
    expect(shape(eq.id)).toMatchObject({ k: 'text', text: expect.stringContaining('4(y') });
    expect(encodeFile(store.doc, undefined).ok).toBe(false);
  });

  it('随参数重算解集、面积、值表和散点，保存后仍保留引用', () => {
    const { store, sys, refs, func, shape, parse } = fixture();
    const a = store.add({ k: 'param', name: 'a', unit: 'none', showEdit: true, value: -1 });
    refs.set('a', a.id);
    const f = func('f', 'x^2-a');
    const roots = store.add({ k: 'math', math: { op: 'analysis', method: 'roots', sources: [f], range: [-2, 2], tolerance: 1e-9 } });
    const area = store.add({ k: 'math', math: { op: 'analysis', method: 'between', sources: [f], range: [-1, 1], tolerance: 1e-9 } });
    const solutions = store.add({ k: 'math', math: { op: 'solutions', sources: [roots.id, f], sys: sys.id } });
    const data = store.add({ k: 'math', math: { op: 'sample', names: ['x', 'f(x)'], expressions: [parse('f(x)')], range: [-1, 1], count: 3 } });
    const point = store.add({ k: 'math', math: { op: 'scatter', source: data.id, sys: sys.id, xColumn: 0, yColumn: 1, row: 1 } });
    expect(shape(solutions.id)).toEqual({ k: 'multi', items: [] });
    store.run('改变参数', () => store.update(a.id, { ...a.def, k: 'param', name: 'a', unit: 'none', showEdit: true, value: 0 }));
    expect(shape(solutions.id)).toMatchObject({ k: 'multi', items: [expect.objectContaining({ k: 'pt' })] });
    store.run('改变参数', () => store.update(a.id, { ...a.def, k: 'param', name: 'a', unit: 'none', showEdit: true, value: 1 }));
    expect(shape(solutions.id)).toMatchObject({ k: 'multi', items: [expect.objectContaining({ k: 'pt' }), expect.objectContaining({ k: 'pt' })] });
    expect(shape(area.id)).toMatchObject({ k: 'num', q: { v: expect.closeTo(4 / 3, 10) } });
    const reopened = new Store(decodeFile(encodeNgsp(store.doc), '函数分析.ngsp').doc);
    expect(reopened.results.get(point.id)?.shape).toEqual(shape(point.id));
    expect(reopened.results.get(solutions.id)?.shape).toEqual(shape(solutions.id));
    reopened.update(a.id, { k: 'param', name: 'a', unit: 'none', showEdit: true, value: 2 });
    expect(reopened.results.get(point.id)?.shape).not.toEqual(shape(point.id));
  });

  it('从隐式方程和不等式生成可用对象，拟合系数来自表格', () => {
    const { store, sys, parse, shape } = fixture();
    const implicit = store.add({ k: 'math', math: { op: 'implicit', expression: parse('x^2+y^2-1', true), sys: sys.id, bounds: [-2, 2, -2, 2], resolution: 100 } });
    const s = shape(implicit.id);
    expect(s?.k === 'paths' && s.paths.length).toBeGreaterThan(25);
    const region = store.add({ k: 'math', math: { op: 'inequality', expression: parse('x^2+y^2<=1', true), sys: sys.id, bounds: [-2, 2, -2, 2], resolution: 100 } });
    expect(shape(region.id)).toMatchObject({ k: 'region', area: expect.closeTo(Math.PI, 1) });
    const data = store.add({ k: 'math', math: { op: 'dataset', rows: [[-1, 0], [0, 1], [1, 4], [2, 9]], names: ['x', 'y'] } });
    for (const [i, result] of [1, 2, 1].entries()) {
      const coefficient = store.add({ k: 'math', math: { op: 'coefficient', source: data.id, degree: 2, index: i, xColumn: 0, yColumn: 1 } });
      expect(shape(coefficient.id)).toMatchObject({ k: 'num', q: { v: expect.closeTo(result, 10) } });
    }
  });

  it('将扩展函数和曲线封装成原生自定义工具并重放', () => {
    const { store, sys, refs, func, plot } = fixture();
    const a = store.add({ k: 'param', name: 'a', unit: 'none', value: 2, showEdit: true });
    refs.set('a', a.id);
    const curve = plot(func('f', 'if(x<0, a*x, x^2)'));
    const result = createToolObjects(store.page, [a.id, sys.id, curve]);
    if ('error' in result) throw Error(result.error);
    const meta = encodeToolBody(result.objects, '分段函数', result.prereq, undefined, true);
    expect(meta.native).toBe(true);
    store.doc.tools = [meta];
    const reopened = new Store(decodeFile(encodeNgsp(store.doc), '工具.ngsp').doc);
    const saved = reopened.doc.tools![0];
    const parsed = buildTool(saved, decodeToolBody(saved).page);
    expect(parsed.blocked).toBeUndefined();
    const applied = reopened.run('重放扩展工具', () => applyTool(reopened, parsed, parsed.inputs.map(input =>
      input.kind === 'system' ? reopened.page.objects.find(o => o.def.k === 'sys')!.id : a.id), () => ({ x: 20, y: 20 })));
    expect(applied.some(o => reopened.results.get(o.id)?.shape?.k === 'paths')).toBe(true);
  });
});
