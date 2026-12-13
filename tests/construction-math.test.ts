import { expect, it } from 'vitest';
import { createSystem, dragSysUnit, setGridStyle } from '../src/core/construct';
import { copyObjects, pasteObjects } from '../src/core/copy-objects';
import { toSys } from '../src/core/engine';
import { CM, parseExpr } from '../src/core/expr';
import type { Analysis, MathDef, Range } from '../src/core/math';
import { ancestors } from '../src/core/model';
import { Store } from '../src/core/store';

const math = (st: Store, math: MathDef) => {
  const { id } = st.add({ k: 'math', math });
  return st.results.get(id)?.shape;
};
const fn = (st: Store, text: string) => st.add({ k: 'func', name: 'f', param: 'x',
  expr: parseExpr(text, { variable: 'x', resolve: () => undefined }) }).id;

it('遍历构造前提不改写文本引用或图像角点', () => {
  const st = new Store();
  const ids: [number, number] = [st.add({ k: 'free', x: 1, y: 2 }).id, st.add({ k: 'free', x: 5, y: 6 }).id];
  const box = { at: { x: 0, y: 0 }, w: 4, h: 4 };
  const text = st.add({ k: 'text', text: '', refs: [...ids], ...box,
    font: { name: '宋体', size: 12, bold: false, italic: false, underline: false, color: '#000000' } });
  const image = st.add({ k: 'image', data: '', mime: 'image/png', ...box, placement: { kind: 'corners', pts: [...ids] } });
  const before = structuredClone(st.page);
  for (const o of [text, image]) expect([...ancestors(st.page, [o.id])]).toEqual(ids);
  expect(st.page).toEqual(before);
});

it('粘贴坐标点后可删除用来定义原坐标系的单位线段', () => {
  const st = new Store();
  const unit = st.add({ k: 'seg', a: st.add({ k: 'free', x: 0, y: 0 }).id, b: st.add({ k: 'free', x: 50, y: 0 }).id }).id;
  const sys = createSystem(st, undefined, { unit }).id;
  const p = st.add({ k: 'plotfix', x: 0, y: 1, sys });
  const [copy] = pasteObjects(st, 'doc', copyObjects(st, 'doc', [p.id]));
  st.remove([unit]);
  expect(st.get(p.id)).toBeUndefined();
  expect(st.results.get(copy.id)?.shape?.k).toBe('pt');
});

function analyze(text: string, method: Analysis, range: Range) {
  const st = new Store();
  return math(st, { op: 'analysis', sources: [fn(st, text)], method, range, tolerance: 1e-8 });
}

it('初始等距样本全相等时仍核对定积分', () => {
  for (const [text, end, expected] of [['cos(4*x)', 360, 0], ['(x*(x-1)*(x-2)*(x-3)*(x-4))^2', 4, 10240 / 693]] as const) {
    const shape = analyze(text, 'integral', [0, end]);
    expect(shape?.k === 'num' && shape.q.v).toBeCloseTo(expected, 8);
  }
});

it('绝对值的尖点分隔单调区间并计入极值', () => {
  const extrema = analyze('abs(x-1)', 'extrema', [-2, 2]);
  expect(extrema?.k === 'table' && extrema.rows[1]).toMatchObject([1, 0, { text: '极小' }]);
  const trends = analyze('abs(x)', 'monotonic', [-2, 1]);
  expect(trends?.k === 'table' && trends.rows.map(row => row.slice(0, 3)))
    .toMatchObject([[-2, 0, { text: '递减' }], [0, 1, { text: '递增' }]]);
});

it('过动点的圆切线随位置合并、消失和恢复', () => {
  const st = new Store();
  const c = st.add({ k: 'free', x: 0, y: 0 }).id, p = st.add({ k: 'free', x: 5, y: 0 }).id;
  const circle = st.add({ k: 'circle', c, p: st.add({ k: 'free', x: 0, y: 5 }).id }).id;
  const ids = [0, 1].map(branch => st.add({ k: 'math', math: { op: 'circle-tangent', sources: [p, circle], branch } }).id);
  const lines = () => ids.flatMap(id => {
    const shape = st.results.get(id)?.shape;
    return shape?.k === 'line' ? [shape.s] : [];
  });
  expect(lines()).toMatchObject([{ a: { x: 5, y: 0 }, b: { x: 5, y: 5 } }]);
  // 旧版保存的两条直线在切点重合时也只显示一条。
  const legacy = [0, 1].map(branch => {
    const b = st.add({ k: 'math', math: { op: 'point', method: 'tangent-circle', sources: [p, circle], branch } }, { hidden: true }).id;
    return st.add({ k: 'line', a: p, b }).id;
  });
  expect(legacy.map(id => st.results.get(id)?.status)).toEqual(['ok', 'undefined']);
  expect(st.results.get(legacy[0])?.shape).toMatchObject({ s: lines()[0] });
  st.update(p, { k: 'free', x: 1, y: 0 });
  expect(lines()).toHaveLength(0);
  st.update(p, { k: 'free', x: 13, y: 0 });
  expect(lines()).toHaveLength(2);
  expect(lines().map(s => s.b.y)).toEqual([5, 5]);
  expect(lines().map(s => Math.abs(s.b.x - s.a.x))).toEqual([12, 12]);
  expect(lines()[0].b.x).not.toBe(lines()[1].b.x);
});

it('按值绘点只接受图像定义域内的值，包含闭端点', () => {
  const st = new Store(), sys = createSystem(st).id, func = fn(st, 'x^2');
  for (const ends of [{ openLo: true }, { openHi: true }] as const) {
    const path = st.add({ k: 'plot', sys, func, samples: 100, lo: 0, hi: 1, ...ends }).id;
    const valid = [-1, 0, 0.5, 1, 2].map(fixed => {
      const { id } = st.add({ k: 'pointval', path, fixed });
      return st.results.get(id)?.status === 'ok';
    });
    expect(valid).toEqual([false, !('openLo' in ends), true, !('openHi' in ends), false]);
  }
});

it('矩形网格按数学坐标计算正交投影和法线', () => {
  const st = new Store(), sys = createSystem(st, { x: 200, y: 200 });
  if (sys.def.k !== 'sys') throw Error();
  const a = sys.def.origin;
  setGridStyle(st, sys, 'rect');
  dragSysUnit(st, sys, sys.def.unitY, { x: 200, y: 200 - 2 * CM });
  const axes = st.results.get(sys.id)?.shape;
  const segment = (y: number) => st.add({ k: 'seg', a, b: st.add({ k: 'plotfix', sys: sys.id, x: 1, y }).id }).id;
  const end = (d: MathDef) => {
    const line = math(st, d);
    if (axes?.k !== 'sys' || line?.k !== 'line') throw Error();
    return toSys(axes, line.s.b)!;
  };
  const projected = end({ op: 'vector', method: 'project', sources: [segment(1), segment(-1)], sys: sys.id });
  expect(projected.x).toBeCloseTo(0);
  expect(projected.y).toBeCloseTo(0);
  const n = end({ op: 'normal', source: fn(st, 'x'), atX: { t: 'num', v: 0 }, sys: sys.id });
  expect(n.y / n.x).toBeCloseTo(-1);
});
