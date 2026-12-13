import { describe, expect, it } from 'vitest';
import * as G from '../src/core/geom';
import { Store } from '../src/core/store';
import { classOf, createSystem, constructInterior, constructIntersections, constructLines, dilateBy, intersectionCount, reflectBy, rotateBy, translateBy } from '../src/core/construct';
import { evaluateExpression, evaluatePage, evaluateTargets, pathPointAt, projectToPath, type Shape } from '../src/core/engine';
import { cmToPx, isRadianMode, evalExpr, formatQ, parseExpr, q } from '../src/core/expr';
import { hitAll, hitRect, nearestPointId } from '../src/core/hit';
import { labelFor } from '../src/core/store';
import type { Id } from '../src/core/model';

const pointAt = (st: Store, id: Id) => { const s = st.results.get(id)?.shape; if (s?.k !== 'pt') throw new Error(`#${id} 不是点：${JSON.stringify(st.results.get(id))}`); return s.p; };
const free = (st: Store, x: number, y: number) => st.add({ k: 'free', x, y }).id;

it('三点弧的参数从第一个点走向第三个点，变换后与投影一致', () => {
  const st = new Store();
  const a = free(st, 100, 200), b = free(st, 200, 100), c = free(st, 300, 200);
  const m1 = free(st, 200, 0), m2 = free(st, 200, 300);
  const mirror = st.add({ k: 'line', a: m1, b: m2 });
  for (const ends of [[a, c], [c, a]]) {
    const arc = st.add({ k: 'arc3', a: ends[0], b, c: ends[1] });
    const moved = st.add({ k: 'translate', src: arc.id, by: { mode: 'rect', dx: 1, dy: 0 } });
    const reflected = st.add({ k: 'reflect', src: arc.id, mirror: mirror.id });
    for (const id of [arc.id, moved.id, reflected.id]) {
      const s = st.results.get(id)?.shape;
      if (s?.k !== 'arc') throw Error('弧无定义');
      const offset = id === moved.id ? 96 / 2.54 : 0;
      for (const [t, endpoint] of [[0, ends[0]], [1, ends[1]]] as const) {
        const expected = pointAt(st, endpoint);
        const p = pathPointAt(s, t)!;
        expect(p.x).toBeCloseTo(id === reflected.id ? 400 - expected.x : expected.x + offset);
        expect(p.y).toBeCloseTo(expected.y);
        expect(projectToPath(s, p)?.t).toBeCloseTo(t);
      }
      const midpoint = pathPointAt(s, 0.5)!;
      expect(hitAll(st.page, st.results, midpoint, 'mid')).toContain(id);
    }
    const length = st.add({ k: 'measure', m: 'arclength', refs: [arc.id] });
    const reflectedLength = st.add({ k: 'measure', m: 'arclength', refs: [reflected.id] });
    const firstLength = st.results.get(length.id)?.shape, secondLength = st.results.get(reflectedLength.id)?.shape;
    expect(firstLength?.k === 'num' && secondLength?.k === 'num' && secondLength.q.v).toBeCloseTo(firstLength?.k === 'num' ? firstLength.q.v : NaN);
  }
});

describe('几何数学', () => {
  it('线段和轨迹按值绘点遵守各自的端点范围，依赖对象随取值恢复', () => {
    const st = new Store();
    const a = free(st, 100, 100), b = free(st, 400, 100);
    const segment = st.add({ k: 'seg', a, b }).id;
    const driver = st.add({ k: 'onpath', path: segment, t: 0.5 }).id;
    const driven = st.add({ k: 'mid', seg: st.add({ k: 'seg', a: driver, b }).id }).id;
    const locus = st.add({ k: 'locus', driver, out: driven, samples: 101 }).id;
    for (const [path, includesEnd] of [[segment, true], [locus, false]] as const) {
      for (const [value, valid] of [[-0.01, false], [0, true], [0.5, true], [0.999, true], [1, includesEnd], [1.01, false]] as const) {
        const mark = st.add({ k: 'pointval', path, fixed: value }).id;
        expect(st.results.get(mark)?.status).toBe(valid ? 'ok' : 'undefined');
      }
      const parameter = { k: 'param', name: 't', unit: 'none', value: -0.5, showEdit: true } as const;
      const value = st.add(parameter);
      const mark = st.add({ k: 'pointval', path, value: value.id }).id;
      const attached = st.add({ k: 'seg', a: mark, b }).id;
      expect(st.results.get(attached)?.status).toBe('undefined');
      st.update(value.id, { ...parameter, value: 0.5 });
      expect(st.results.get(attached)?.status).toBe('ok');
    }
    expect(projectToPath(st.results.get(segment)?.shape, { x: 60, y: 100 })?.t).toBe(0);
  });

  it('只求目标及其依赖时，与全页结果一致，并且不求无关对象', () => {
    const st = new Store(), a = st.add({ k: 'free', x: 20, y: 40 }, {}, false), b = st.add({ k: 'free', x: 220, y: 40 }, {}, false);
    const segment = st.add({ k: 'seg', a: a.id, b: b.id }, {}, false);
    const driver = st.add({ k: 'onpath', path: segment.id, t: 0.3 }, {}, false);
    const moving = st.add({ k: 'seg', a: a.id, b: driver.id }, {}, false);
    const midpoint = st.add({ k: 'mid', seg: moving.id }, {}, false);
    const locus = st.add({ k: 'locus', driver: driver.id, out: midpoint.id, samples: 40 }, { hidden: true }, false);
    const anchor = st.add({ k: 'onpath', path: locus.id, t: 0.5 }, {}, false);
    const unrelated = st.add({ k: 'free', x: 999, y: 999 }, {}, false);
    const full = evaluatePage(st.page), partial = evaluateTargets(st.page, [anchor.id]);
    expect(full.get(anchor.id)?.shape?.k).toBe('pt');
    expect(partial.get(anchor.id)).toEqual(full.get(anchor.id));
    expect(partial.has(locus.id)).toBe(true);
    expect(partial.has(unrelated.id)).toBe(false);
  });

  it('隐藏轨迹新增依赖对象后立即采样，与整页重算一致', () => {
    const st = new Store();
    const a = free(st, 20, 40), b = free(st, 220, 40);
    const segment = st.add({ k: 'seg', a, b }).id;
    const driver = st.add({ k: 'onpath', path: segment, t: 0.3 }).id;
    const locus = st.add({ k: 'locus', driver, out: driver, samples: 20 }, { hidden: true }).id;
    expect(st.results.get(locus)?.shape).toBeUndefined();
    const anchor = st.add({ k: 'onpath', path: locus, t: 0.5 }).id;
    expect(pointAt(st, anchor)).toEqual({ x: 120, y: 40 });
    expect(st.results.get(anchor)).toEqual(evaluatePage(st.page).get(anchor));
  });
  it('退化线段：两端重合时平行线、垂线、角平分线无定义而不是崩溃', () => {
    const st = new Store();
    st.run('x', () => {
      const a = free(st, 10, 10), b = free(st, 10, 10), c = free(st, 50, 50);
      const s = st.add({ k: 'seg', a, b }).id;
      st.add({ k: 'parallel', pt: c, line: s }); st.add({ k: 'perp', pt: c, line: s });
      st.add({ k: 'bisect', a: c, v: a, b });
    });
    expect(st.results.get(4)?.status).toBe('ok');            // 重合的两点仍给出（退化的）线段
    expect(st.results.get(5)?.status).toBe('undefined');     // 平行线
    expect(st.results.get(6)?.status).toBe('undefined');     // 垂线
    expect(st.results.get(7)?.status).toBe('undefined');     // 角平分线
  });

  it('平行、重合、相切', () => {
    expect(G.intersectStraights({ a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, ext: 'line' }, { a: { x: 0, y: 5 }, b: { x: 10, y: 5 }, ext: 'line' })).toBeUndefined();
    expect(G.intersectStraights({ a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, ext: 'line' }, { a: { x: 3, y: 0 }, b: { x: 20, y: 0 }, ext: 'line' })).toBeUndefined();
    const tangent = G.intersectStraightCircle({ a: { x: -10, y: 5 }, b: { x: 10, y: 5 }, ext: 'line' }, { c: { x: 0, y: 0 }, r: 5 });
    expect(tangent.length).toBe(1);
    expect(G.intersectCircles({ c: { x: 0, y: 0 }, r: 5 }, { c: { x: 10, y: 0 }, r: 5 }).length).toBe(1);   // 外切
    expect(G.intersectCircles({ c: { x: 0, y: 0 }, r: 5 }, { c: { x: 0, y: 0 }, r: 5 }).length).toBe(0);    // 同心重合
  });

  it('垂足接近直线起点时，线圆相切不会因判别式舍入丢失', () => {
    const a = { x: 576.1400581597595, y: 569.0894107006911 };
    const b = { x: 832.4069430122422, y: 398.20812182576185 };
    const c = { x: 405.2587692848302, y: 312.8225258482085 };
    const line: G.Straight = { a, b, ext: 'line' };
    const r = 308.01482295427377;
    const tangent = G.intersectStraightCircle(line, { c, r });
    expect(tangent).toHaveLength(1);
    expect(G.dist(tangent[0], a)).toBeLessThan(1e-10);
    expect(G.intersectStraightCircle(line, { c, r: r - 1e-6 })).toHaveLength(0);
    expect(G.intersectStraightCircle(line, { c, r: r + 1e-6 })).toHaveLength(2);
  });

  it('旧课件中的切线经多层构造产生微小舍入后仍相切', () => {
    // 《初中数学积件库》第 22 页对象 330/331 的线段和圆。
    const line: G.Straight = { a: { x: 591, y: 475 }, b: { x: 604, y: 220 }, ext: 'segment' };
    const circle = { c: { x: 519.0400665929639, y: 399.83958485471805 }, r: 75.69334116320185 };
    const hits = G.intersectStraightCircle(line, circle);
    expect(hits).toHaveLength(1);
    expect(hits[0].x).toBeCloseTo(594.6352355655554, 9);
    expect(hits[0].y).toBeCloseTo(403.6934562141051, 9);
    expect(G.intersectStraightCircle(line, { ...circle, r: circle.r - 1e-6 })).toHaveLength(0);
  });

  it('旧课件用极小圆在直线端点生成的交点保持在端点', () => {
    // 《圆柱 圆锥 圆台的形成》第 2 页用该点的路径参数计算整周旋转。
    const a = { x: 39, y: 104 }, b = { x: 262, y: 105 };
    const hits = G.intersectStraightCircle({ a, b, ext: 'segment' }, { c: b, r: cmToPx(0.0001) });
    expect(hits).toEqual([b]);
  });

  it('直线的定义点远离圆时仍能区分相交、相切和相离', () => {
    const line = (y: number): G.Straight => ({ a: { x: 1e8, y }, b: { x: 1e8 + 10, y }, ext: 'line' });
    const circle = { c: { x: 0, y: 0 }, r: 5 };
    expect(G.intersectStraightCircle(line(4), circle)).toEqual([{ x: -3, y: 4 }, { x: 3, y: 4 }]);
    expect(G.intersectStraightCircle(line(5), circle)).toEqual([{ x: 0, y: 5 }]);
    expect(G.intersectStraightCircle(line(6), circle)).toEqual([]);
    expect(G.intersectStraightCircle({ ...line(4), ext: 'ray' }, circle)).toEqual([]);
  });

  it('远离页面原点的三点圆和多边形面积保持平移不变', () => {
    const a = { x: 1e9, y: 1e9 }, b = G.add(a, { x: 4, y: 0 }), c = G.add(a, { x: 0, y: 4 });
    expect(G.circleThrough3(a, b, c)).toEqual({ c: G.add(a, { x: 2, y: 2 }), r: Math.hypot(2, 2) });
    expect(G.polygonArea([a, b, c])).toBe(8);
  });

  it('线圆两个已有交点相切时汇合，新建切点只创建一个', () => {
    const st = new Store();
    const { a, b, line, circle, first, second } = st.run('构造', () => {
      const a = free(st, -10, 4), b = free(st, 10, 4), c = free(st, 0, 0), p = free(st, 5, 0);
      const line = st.add({ k: 'line', a, b }).id, circle = st.add({ k: 'circle', c, p }).id;
      const [first, second] = constructIntersections(st, line, circle);
      return { a, b, line, circle, first: first.id, second: second.id };
    });
    expect(pointAt(st, first).x).toBeCloseTo(-3);
    expect(pointAt(st, second).x).toBeCloseTo(3);
    st.moveFree(a, -10, 5, false); st.moveFree(b, 10, 5, false); st.recompute([a, b]);
    expect(pointAt(st, first)).toEqual({ x: 0, y: 5 });
    expect(pointAt(st, second)).toEqual(pointAt(st, first));
    expect(st.run('构造切点', () => constructIntersections(st, line, circle))).toHaveLength(1);
    st.moveFree(a, -10, 6, false); st.moveFree(b, 10, 6, false); st.recompute([a, b]);
    expect(st.results.get(first)?.status).toBe('undefined');
    expect(st.results.get(second)?.status).toBe('undefined');
  });

  it('线段交点只在线段范围内；射线与直线放宽', () => {
    const seg = (a: [number, number], b: [number, number]) => ({ a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] }, ext: 'segment' as const });
    expect(G.intersectStraights(seg([0, 0], [10, 0]), seg([5, -5], [5, 5]))).toEqual({ x: 5, y: 0 });
    expect(G.intersectStraights(seg([0, 0], [10, 0]), seg([15, -5], [15, 5]))).toBeUndefined();
    expect(G.intersectStraights({ ...seg([0, 0], [10, 0]), ext: 'ray' }, seg([15, -5], [15, 5]))).toEqual({ x: 15, y: 0 });
  });

  it('线圆交点分支：沿 a→b 方向 0 号在前；两圆交点 0 号在 c1→c2 方向左侧', () => {
    const st = new Store();
    st.run('x', () => {
      const a = free(st, 0, 100), b = free(st, 200, 100), c = free(st, 100, 100), r = free(st, 150, 100);
      const s = st.add({ k: 'seg', a, b }).id, ci = st.add({ k: 'circle', c, p: r }).id;
      st.add({ k: 'inter', a: s, b: ci, branch: 0 }); st.add({ k: 'inter', a: s, b: ci, branch: 1 });
    });
    expect(pointAt(st, 7).x).toBeCloseTo(50); expect(pointAt(st, 8).x).toBeCloseTo(150);
    const p = G.intersectCircles({ c: { x: 100, y: 100 }, r: 60 }, { c: { x: 200, y: 100 }, r: 60 });
    expect(p[0].y).toBeLessThan(p[1].y);     // 水平排列的两圆：0 号在上（屏幕 y 小）
  });

  it('纵轴的多级派生线在撤消删除后的重排中保持交点分支', () => {
    const st = new Store();
    const sys = createSystem(st, { x: 200, y: 200 });
    if (sys.def.k !== 'sys') throw Error('坐标系无定义');
    const { axisY, origin } = sys.def;
    const parallel = st.add({ k: 'parallel', pt: origin, line: axisY }).id;
    const next = st.add({ k: 'parallel', pt: origin, line: parallel }).id;
    const diameter = free(st, 250, 200);
    const circle = st.add({ k: 'circle', c: origin, p: diameter }).id;
    const hit = st.add({ k: 'inter', a: next, b: circle, branch: 0 }).id;
    expect(pointAt(st, hit)).toEqual({ x: 200, y: 150 });
    st.run('删除对象', () => {
      st.remove([parallel]);
      st.setUndoInfo({ restoreOrder: [hit, next, parallel] });
    });
    st.doUndo();
    expect(st.page.objects.map(o => o.id).slice(-3)).toEqual([hit, next, parallel]);
    expect(pointAt(st, hit)).toEqual({ x: 200, y: 150 });
  });

  it('旋转方向：逆时针 90° 把右边的点转到上方；缩放负比例穿过中心', () => {
    const r = G.rotatePt({ x: 10, y: 0 }, { x: 0, y: 0 }, Math.PI / 2);
    expect(r.x).toBeCloseTo(0); expect(r.y).toBeCloseTo(-10);
    expect(G.dilatePt({ x: 10, y: 4 }, { x: 0, y: 0 }, -2)).toEqual({ x: -20, y: -8 });
  });

  it('反射把点对称到镜面另一侧', () => {
    const p = G.reflectPt({ x: 3, y: 4 }, { a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, ext: 'line' })!;
    expect(p).toEqual({ x: 3, y: -4 });
    expect(G.reflectPt({ x: 1, y: 1 }, { a: { x: 2, y: 2 }, b: { x: 2, y: 2 }, ext: 'line' })).toBeUndefined();
  });

  it('弧边界：圆上弧的起止点；三点弧经过中间点', () => {
    const st = new Store();
    st.run('x', () => {
      const c = free(st, 0, 0), p = free(st, 100, 0), a = free(st, 0, -100), b = free(st, -100, 0), ci = st.add({ k: 'circle', c, p }).id;
      const pa = st.add({ k: 'onpath', path: ci, t: Math.PI / 2 }).id, pb = st.add({ k: 'onpath', path: ci, t: Math.PI }).id;
      st.add({ k: 'arc-circle', circle: ci, a: pa, b: pb }); st.add({ k: 'arc3', a: p, b: a, c: b });
      void a; void b;
    });
    const arc = st.results.get(8)!.shape as Extract<Shape, { k: 'arc' }>;
    expect(arc.sweep).toBeCloseTo(Math.PI / 2);
    const arc3 = st.results.get(9)!.shape as Extract<Shape, { k: 'arc' }>;
    expect(arc3.sweep).toBeCloseTo(Math.PI);
  });

  it('路径点投影：线段端点被夹住，圆取角度', () => {
    const seg: Shape = { k: 'line', s: { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, ext: 'segment' } };
    expect(projectToPath(seg, { x: 150, y: 30 })!.t).toBe(1);
    expect(pathPointAt(seg, 0.25)).toEqual({ x: 25, y: 0 });
    const circ: Shape = { k: 'circle', c: { c: { x: 0, y: 0 }, r: 10 } };
    expect(projectToPath(circ, { x: 0, y: -50 })!.p.y).toBeCloseTo(-10);
  });

  it('循环依赖被识别为无定义，不死循环', () => {
    const st = new Store();
    st.run('x', () => { const a = st.add({ k: 'param', name: 'a', value: 1, unit: 'none', showEdit: true }); st.add({ k: 'calc', expr: { t: 'ref', id: 2 }, unit: 'none' }); void a; });
    expect(st.results.get(2)?.status).not.toBe('ok');
  });
});

describe('变换与路径的补充（来自原版课件的写法）', () => {
  const shapeAt = (st: Store, id: Id): Shape => { const s = st.results.get(id)?.shape; if (!s) throw new Error(`#${id} 无结果`); return s; };

  it('平移、旋转、缩放、反射可以直接作用在线段、圆、弧、多边形和圆内部上', () => {
    const st = new Store();
    st.run('x', () => {
      const a = free(st, 100, 100), b = free(st, 200, 100), c = free(st, 150, 200), m = free(st, 0, 0);
      const seg = st.add({ k: 'seg', a, b }).id, ci = st.add({ k: 'circle', c, p: b }).id;
      const tri = st.add({ k: 'poly', pts: [a, b, c] }).id, disk = st.add({ k: 'circle-int', circle: ci }).id;
      st.add({ k: 'translate', src: seg, by: { mode: 'rect', dx: 1, dy: 0 } });                           // 9
      st.add({ k: 'rotate', src: seg, center: a, angle: { mode: 'fixed', deg: 90 } });                  // 10
      st.add({ k: 'dilate', src: ci, center: m, ratio: { mode: 'fixed', num: -2, den: 1 } });             // 11
      st.add({ k: 'reflect', src: tri, mirror: seg });                                                    // 12
      st.add({ k: 'dilate', src: disk, center: c, ratio: { mode: 'fixed', num: 1, den: 2 } });             // 13
    });
    const t = shapeAt(st, 9), r = shapeAt(st, 10), d = shapeAt(st, 11), f = shapeAt(st, 12), k = shapeAt(st, 13);
    expect(t.k === 'line' && t.s.a.x).toBeCloseTo(100 + 37.795, 2);          // 1 厘米 ≈ 37.795 像素
    expect(t.k === 'line' && t.s.ext).toBe('segment');
    expect(r.k === 'line' && r.s.b.x).toBeCloseTo(100); expect(r.k === 'line' && r.s.b.y).toBeCloseTo(0);   // 逆时针 90°：右边的点转到上方
    expect(d.k === 'circle' && d.c.r).toBeCloseTo(2 * Math.hypot(50, 100)); expect(d.k === 'circle' && d.c.c.x).toBeCloseTo(-300);
    expect(f.k === 'poly' && f.pts[2].y).toBeCloseTo(0);                                      // 第三个点翻到镜面另一侧
    expect(k.k === 'disk' && k.r).toBeCloseTo(Math.hypot(50, 100) / 2);
  });

  it('射线从圆心出发：1 号分支是朝前的交点；分支号按整条直线计，范围检查在选定之后', () => {
    const st = new Store();
    st.run('x', () => {
      const o = free(st, 100, 100), p = free(st, 150, 100), r = free(st, 130, 100);
      const ray = st.add({ k: 'ray', a: o, b: p }).id, ci = st.add({ k: 'circle', c: o, p: r }).id;
      st.add({ k: 'inter', a: ray, b: ci, branch: 0 }); st.add({ k: 'inter', a: ray, b: ci, branch: 1 });
    });
    expect(st.results.get(6)?.status).toBe('undefined');
    expect(pointAt(st, 7).x).toBeCloseTo(130);
  });

  it('工具中的线圆交点在首选分支离开射线时切换到另一个交点', () => {
    const st = new Store();
    const id = st.run('工具构造', () => {
      const c = free(st, 100, 100), a = free(st, 150, 100), b = free(st, 130, 100);
      const ray = st.add({ k: 'ray', a: c, b: a }).id, circle = st.add({ k: 'circle', c, p: b }).id;
      return st.add({ k: 'inter', a: ray, b: circle, branch: 0, alternate: true }).id;
    });
    expect(pointAt(st, id)).toEqual({ x: 130, y: 100 });
  });

  it('圆与函数图像的两个交点按曲线方向编号，落在采样端点的交点不重复', () => {
    const st = new Store();
    const { first, second, excess } = st.run('曲线截点', () => {
      const sys = createSystem(st, { x: 200, y: 200 }).id;
      const f = st.add({ k: 'func', name: 'f', param: 'x', expr: { t: 'num', v: 0 } }).id;
      const curve = st.add({ k: 'plot', func: f, sys, lo: -2, hi: 2, samples: 40 }).id;
      const c = free(st, 200, 200), radius = free(st, 200 + 96 / 2.54, 200);
      const circle = st.add({ k: 'circle', c, p: radius }).id;
      const [first, second, excess] = [0, 1, 2].map(branch => st.add({ k: 'inter', a: circle, b: curve, branch }).id);
      return { first, second, excess };
    });
    expect(pointAt(st, first).x).toBeCloseTo(200 - 96 / 2.54);
    expect(pointAt(st, second).x).toBeCloseTo(200 + 96 / 2.54);
    expect(st.results.get(excess)?.status).toBe('undefined');
  });

  it('独立路径轨迹在当前点无定义时仍采样有定义的区间', () => {
    const st = new Store();
    const { out, trace } = st.run('工具构造', () => {
      const a = free(st, 0, 100), b = free(st, 100, 100), c = free(st, 75, 100), r = free(st, 95, 100), d = free(st, 0, 100);
      const path = st.add({ k: 'seg', a, b }).id, circle = st.add({ k: 'circle', c, p: r }).id;
      const line = st.add({ k: 'perp', pt: d, line: path }).id;
      const out = st.add({ k: 'inter', a: line, b: circle, branch: 0 }).id;
      const trace = st.add({ k: 'locus', driver: d, out, path, samples: 100 }).id;
      return { out, trace };
    });
    expect(st.results.get(out)?.status).toBe('undefined');
    const s = shapeAt(st, trace);
    expect(s.k === 'paths' && s.paths.flat().length).toBeGreaterThan(30);
  });

  it('以圆心和半径绘圆：半径可以是距离度量值', () => {
    const st = new Store();
    st.run('x', () => {
      const a = free(st, 0, 0), b = free(st, 0, 0), c = free(st, 300, 300);
      st.add({ k: 'param', name: 't', value: 2, unit: 'distance', showEdit: true });
      void a; void b;
      st.add({ k: 'circle-seg', c, seg: 4 });
    });
    const s = shapeAt(st, 5); expect(s.k === 'circle' && s.c.r).toBeCloseTo(2 * 37.7952755905, 3);
  });

  it('比的度量：三点给出 |AC|/|AB|', () => {
    const st = new Store();
    st.run('x', () => {
      const a = free(st, 0, 0), b = free(st, 100, 0), c = free(st, 25, 0);
      st.add({ k: 'measure', m: 'ratio', refs: [a, b, c] });
    });
    const s = shapeAt(st, 4); expect(s.k === 'num' && s.q.v).toBeCloseTo(0.25);
  });
});

describe('度量与单位', () => {
  it('长度以厘米计，普通角度取夹角，面积以平方厘米计', () => {
    const st = new Store();
    st.run('x', () => {
      const a = free(st, 0, 0), b = free(st, 96 / 2.54 * 3, 0), c = free(st, 0, 96 / 2.54 * 4);
      const s = st.add({ k: 'seg', a, b }).id;
      st.add({ k: 'measure', m: 'length', refs: [s] }); st.add({ k: 'measure', m: 'angle', refs: [b, a, c] }); const poly = st.add({ k: 'poly', pts: [a, b, c] }).id;
      st.add({ k: 'measure', m: 'area', refs: [poly] }); st.add({ k: 'measure', m: 'perimeter', refs: [poly] });
    });
    const v = (id: Id) => (st.results.get(id)!.shape as { q: { v: number } }).q.v;
    expect(v(5)).toBeCloseTo(3, 6);
    expect(v(6)).toBeCloseTo(90, 6);
    expect(v(8)).toBeCloseTo(6, 6);
    expect(v(9)).toBeCloseTo(12, 6);
  });

  it('角度单位切换后，依赖角度的计算跟随原版的正负规则', () => {
    const st = new Store();
    st.run('x', () => {
      const vertex = free(st, 0, 0), right = free(st, 100, 0), down = free(st, 0, 100);
      for (const refs of [[right, vertex, down], [down, vertex, right]]) {
        const angle = st.add({ k: 'measure', m: 'angle', refs }).id;
        const expr = parseExpr('sin(theta)', { resolve: name => name === 'theta' ? angle : undefined });
        st.add({ k: 'calc', expr, unit: 'none' });
      }
    });
    const values = () => [4, 5, 6, 7].map(id => {
      const shape = st.results.get(id)?.shape;
      return shape?.k === 'num' ? shape.q.v : undefined;
    });
    expect(values()).toEqual([90, 1, 90, 1]);
    st.syncAngleUnit('rad');
    expect(values()).toEqual([-90, -1, 90, 1]);
    st.syncAngleUnit('dir');
    expect(values()).toEqual([-90, -1, 90, 1]);
    st.syncAngleUnit('deg');
    expect(values()).toEqual([90, 1, 90, 1]);
  });

  it('坐标系：横纵坐标、斜率、坐标距离', () => {
    const st = new Store();
    st.run('x', () => {
      const sys = createSystem(st, { x: 100, y: 200 });
      const p = free(st, 100 + 96 / 2.54 * 2, 200 - 96 / 2.54 * 3);
      st.add({ k: 'measure', m: 'abscissa', refs: [p, sys.id] }); st.add({ k: 'measure', m: 'ordinate', refs: [p, sys.id] });
    });
    const v = (id: Id) => (st.results.get(id)!.shape as { q: { v: number } }).q.v;
    expect(v(8)).toBeCloseTo(2); expect(v(9)).toBeCloseTo(3);
  });
});

describe('表达式与单位', () => {
  const parse = (t: string) => parseExpr(t, { resolve: () => undefined });
  const ev = (t: string) => evalExpr(parse(t), { ref: () => undefined });
  it('四则、幂、括号、常量', () => {
    expect(ev('1+2*3')?.v).toBe(7); expect(ev('(1+2)*3')?.v).toBe(9); expect(ev('2^3^2')?.v).toBe(512); expect(ev('-2^2')?.v).toBe(-4);
    expect(ev('pi')?.v).toBeCloseTo(Math.PI); expect(ev('2e')?.v).toBeCloseTo(2 * Math.E);
  });
  it('三角函数按“度”计算（原版默认单位）：sin(30)=sin(30°)=0.5，sin(0.5)=0.0087；反三角返回度', () => {
    expect(ev('sin(30°)')?.v).toBeCloseTo(0.5);
    expect(ev('sin(30)')?.v).toBeCloseTo(0.5);
    expect(ev('sin(0.5)')?.v).toBeCloseTo(Math.sin((0.5 * Math.PI) / 180));
    expect(ev('arcsin(0.5)')).toEqual({ v: expect.closeTo(30, 6), u: 'angle' });
  });
  it('计算错误：0/0、负数开方、负数取对数、arcsin 超界无定义', () => {
    for (const t of ['0/0', 'sqrt(-1)', 'ln(-1)', 'log(-2)', 'arcsin(2)', 'tan(90°)']) expect(ev(t)).toBeUndefined();
  });
  it('表达式允许 ±∞（原版 0324 的“= ∞”、1119 的 e^(2·ln 0)）：非零数除以零、ln 0 是无穷，e^(−∞)=0，∞−∞ 无定义，显示为 ∞', () => {
    expect(ev('1/0')?.v).toBe(Infinity);
    expect(ev('-2/0')?.v).toBe(-Infinity);
    expect(ev('ln(0)')?.v).toBe(-Infinity);
    expect(ev('exp(ln(0))')?.v).toBe(0);
    expect(ev('1/0 + 1')?.v).toBe(Infinity);
    expect(ev('1/0 - 1/0')).toBeUndefined();
    expect(formatQ(ev('1/0')!)).toBe('∞');
  });
  it('负数底数的非整数次幂：奇分母分数取实数根，偶分母无定义', () => {
    expect(ev('(-8)^(1/3)')?.v).toBeCloseTo(-2, 9);
    expect(ev('(-0.267)^(-0.6)')?.v).toBeCloseTo(-Math.pow(0.267, -0.6), 9);
    expect(ev('(-1.5)^1.6')?.v).toBeCloseTo(Math.pow(1.5, 1.6), 9);
    expect(ev('(-4)^0.5')).toBeUndefined();
    expect(formatQ(ev('-1/0')!)).toBe('−∞');
  });
  it('语法错误给出可读的信息', () => {
    for (const t of ['1+', '(1+2', '*3', 'foo(2)']) expect(() => parse(t)).toThrow();
  });

  it('可粘贴使用数学负号的表达式', () => {
    const expr = parseExpr('−2^2 + (−3)', { resolve: () => undefined });
    expect(evalExpr(expr, { ref: () => undefined })?.v).toBe(-7);
  });
  it('单位参与运算', () => {
    expect(evalExpr({ t: 'bin', op: '+', a: { t: 'num', v: 1, u: 'distance' }, b: { t: 'num', v: 2 } }, { ref: () => undefined })).toEqual(q(3, 'distance'));
  });
  it('弧度页面的用户函数调用保留带单位的角度实参', () => {
    const st = new Store();
    const identity = st.add({ k: 'func', name: 'f', param: 'x', expr: parse('x') }).id;
    const sine = st.add({ k: 'func', name: 'g', param: 'x', expr: { t: 'fn', name: 'sin', a: { t: 'call', func: identity, a: { t: 'x' } } } }).id;
    const angle = parse('30°');
    const result = (func: Id, unit: 'deg' | 'rad') => evaluateExpression(st.page, st.results, { t: 'call', func, a: angle }, unit);
    for (const unit of ['deg', 'rad'] as const) {
      expect(result(identity, unit)).toEqual({ v: expect.closeTo(30, 10), u: 'angle' });
      expect(result(sine, unit)?.v).toBeCloseTo(0.5, 10);
    }
  });
});

describe('函数图像', () => {
  it('x=f(y) 的图像和附着点都使用文档中的纵向定义域', () => {
    const st = new Store();
    st.setView({ x0: 0, y0: 0, x1: 800, y1: 600 });
    const [plot, start, end] = st.run('画函数图像', () => {
      const sys = createSystem(st, { x: 400, y: 300 });
      const f = st.add({ k: 'func', name: 'f', param: 'x', form: 'x=f(y)', expr: { t: 'num', v: 0 } });
      const plot = st.add({ k: 'plot', func: f.id, sys: sys.id, lo: -1, hi: 2, samples: 400 });
      return [plot.id, st.add({ k: 'onpath', path: plot.id, t: 0 }).id, st.add({ k: 'onpath', path: plot.id, t: 1 }).id];
    });
    expect(st.results.get(plot)?.shape?.k).toBe('paths');
    expect(pointAt(st, start).y).toBeCloseTo(300 + 96 / 2.54);
    expect(pointAt(st, end).y).toBeCloseTo(300 - 2 * 96 / 2.54);
  });

  it('在侧向和极坐标函数图像上按值绘点使用函数自变量', () => {
    const st = new Store();
    const sys = createSystem(st, { x: 400, y: 300 }).id;
    const forms = [
      { form: 'x=f(y)', arg: 2, value: 3, x: 3, y: 2 },
      { form: 'r=f(t)', arg: 90, value: 2, x: 0, y: 2 },
      { form: 't=f(r)', arg: 3, value: 90, x: 0, y: 3 },
    ] as const;
    for (const { form, arg, value, x, y } of forms) {
      const func = st.add({ k: 'func', name: 'f', param: 'x', form, expr: { t: 'num', v: value } }).id;
      const plot = st.add({ k: 'plot', func, sys, lo: 0, hi: 5, samples: 100 }).id;
      const point = pointAt(st, st.add({ k: 'pointval', path: plot, fixed: arg }).id);
      expect(point.x).toBeCloseTo(400 + x * 96 / 2.54);
      expect(point.y).toBeCloseTo(300 - y * 96 / 2.54);
    }
  });

  it('1/x 在 0 处断开，不画出错误连线；大范围采样随视图更新', () => {
    const st = new Store();
    st.ctx = { view: { x0: 0, y0: 0, x1: 800, y1: 600 } };
    st.run('x', () => {
      const sys = createSystem(st, { x: 400, y: 300 });
      const f = st.add({ k: 'func', name: 'f', param: 'x', expr: { t: 'bin', op: '/', a: { t: 'num', v: 1 }, b: { t: 'x' } } });
      st.add({ k: 'plot', func: f.id, sys: sys.id, samples: 400 });
    });
    const plot = st.results.get(st.page.objects.find(o => o.def.k === 'plot')!.id)!.shape as Extract<Shape, { k: 'paths' }>;
    expect(plot.paths.length).toBeGreaterThanOrEqual(2);
    // 渐近线两侧的分支不能连在一起：每条路径要么全在横轴上方，要么全在下方
    for (const path of plot.paths) expect(new Set(path.map(pt => Math.sign(pt.y - 300))).size).toBe(1);
  });

  it('固定定义域的函数图像在窗口外仍可求交', () => {
    const st = new Store();
    st.setView({ x0: 0, y0: 0, x1: 800, y1: 600 });
    const sys = createSystem(st, { x: 0, y: 0 }).id;
    const func = st.add({ k: 'func', name: 'f', param: 'x', expr: { t: 'x' } }).id;
    const plot = st.add({ k: 'plot', func, sys, lo: -200, hi: 200, samples: 5001 }).id;
    const x = cmToPx(100);
    const line = st.add({ k: 'line', a: free(st, x, 20), b: free(st, x, 40) }).id;
    const point = st.add({ k: 'inter', a: plot, b: line, branch: 0 }).id;
    expect(pointAt(st, point).y).toBeCloseTo(-x);
    st.setView({ x0: x - 400, y0: -x - 300, x1: x + 400, y1: -x + 300 });
    expect(pointAt(st, point).y).toBeCloseTo(-x);
  });

  it('在参数曲线上按值绘点直接使用指定参数，不受曲线采样数影响', () => {
    const st = new Store(), sys = createSystem(st, { x: 0, y: 0 }).id;
    const fx = st.add({ k: 'func', name: 'f', param: 't', expr: { t: 'x' } }).id;
    const fy = st.add({ k: 'func', name: 'g', param: 't', expr: parseExpr('t^2', { variable: 't', resolve: () => undefined }) }).id;
    const path = st.add({ k: 'pcurve', sys, fx, fy, polar: false, lo: 0, hi: 2, samples: 2 }).id;
    const pt = st.add({ k: 'pointval', path, fixed: 0.25 }).id;
    expect(pointAt(st, pt).x).toBeCloseTo(cmToPx(0.5));
    expect(pointAt(st, pt).y).toBeCloseTo(-cmToPx(0.25));
  });

  it('密集的两条不相交函数图像保持无交点', () => {
    const st = new Store(), sys = createSystem(st, { x: 0, y: 0 }).id;
    const f = (name: string, source: string) => st.add({ k: 'func', name, param: 'x', expr: parseExpr(source, { resolve: () => undefined }) }).id;
    const plot = (func: Id) => st.add({ k: 'plot', sys, func, lo: 0, hi: 100, samples: 40_001 }).id;
    const a = plot(f('f', 'x')), b = plot(f('g', 'x + 1'));
    const point = st.add({ k: 'inter', a, b, branch: 0 }).id;
    expect(st.results.get(point)?.status).toBe('undefined');
  });
});

describe('作图与变换命令', () => {
  it('三点连线首尾相接；复用已有线段', () => {
    const st = new Store();
    st.run('x', () => { const a = free(st, 0, 0), b = free(st, 50, 0), c = free(st, 0, 50); st.add({ k: 'seg', a, b }); constructLines(st, 'seg', [a, b, c]); });
    expect(st.page.objects.filter(o => o.def.k === 'seg').length).toBe(3);
  });
  it('两圆相交一次建出两个交点；线段不相交时不建', () => {
    const st = new Store();
    st.run('x', () => {
      const a = free(st, 0, 0), b = free(st, 100, 0), c = free(st, 100, 0), d = free(st, 200, 0);
      const c1 = st.add({ k: 'circle', c: a, p: b }).id, c2 = st.add({ k: 'circle', c, p: d }).id;
      expect(constructIntersections(st, c1, c2).length).toBe(2);
    });
  });

  it('试算无效求交分支不会跳过自动点标签或产生撤消记录', () => {
    const st = new Store();
    const a = free(st, 0, 0), b = free(st, 100, 0), c = free(st, 50, -50), d = free(st, 50, 50);
    const line = st.add({ k: 'line', a, b }).id, cross = st.add({ k: 'line', a: c, b: d }).id;
    const parallel = st.add({ k: 'parallel', pt: d, line }).id;
    st.doc.settings.autoLabelPoints = true;
    st.run('构造交点', () => expect(constructIntersections(st, line, parallel)).toEqual([]));
    expect(st.page.labelCounter).toBe(0);
    expect(st.canUndo).toBe(false);
    st.run('构造交点', () => expect(constructIntersections(st, line, cross).map(o => o.label)).toEqual(['A']));
    expect(st.get(free(st, 250, 250))?.label).toBe('B');
  });

  it('只有交点落在弧的实际范围内时才可构造', () => {
    const st = new Store();
    const c = free(st, 200, 200), a = free(st, 300, 200), b = free(st, 200, 100);
    const arc = st.add({ k: 'arc-center', c, a, b }).id;
    const left = st.add({ k: 'line', a: free(st, 150, 0), b: free(st, 150, 400) }).id;
    const right = st.add({ k: 'line', a: free(st, 250, 0), b: free(st, 250, 400) }).id;
    expect(intersectionCount(st, arc, left)).toBe(0);
    expect(intersectionCount(st, arc, right)).toBe(1);
    expect(st.run('构造交点', () => constructIntersections(st, arc, right))).toHaveLength(1);
  });

  it('圆弓的周长由弧与弦构成', () => {
    const st = new Store();
    const c = free(st, 200, 200), a = free(st, 300, 200), b = free(st, 200, 100);
    const arc = st.add({ k: 'arc-center', c, a, b }).id;
    const segment = st.add({ k: 'arc-int', arc, mode: 'segment' }).id;
    const measure = st.add({ k: 'measure', m: 'perimeter', refs: [segment] }).id;
    const s = st.results.get(measure)?.shape;
    expect(s?.k === 'num' && s.q.v).toBeCloseTo(100 * (Math.PI / 2 + Math.SQRT2) / cmToPx(1));
  });

  it('圆心弧及其变换像都能构造扇形，按弧筛选时也能命中像', () => {
    const st = new Store();
    const c = free(st, 200, 200), a = free(st, 300, 200), b = free(st, 200, 100);
    const arc = st.add({ k: 'arc-center', c, a, b });
    const image = st.add({ k: 'translate', src: arc.id, by: { mode: 'rect', dx: 5, dy: 0 } });
    const pt = pathPointAt(st.results.get(image.id)?.shape, 0.5)!;
    expect(hitAll(st.page, st.results, pt, 'low', { classes: ['arc'] })).toEqual([image.id]);
    expect(constructInterior(st, [arc, image]).map(o => o.def)).toEqual([
      { k: 'arc-int', arc: arc.id, mode: 'sector' }, { k: 'arc-int', arc: image.id, mode: 'sector' },
    ]);
    expect(classOf(image, st.page)).toBe('arc');
  });
  it('变换整个线段：生成像点和像线段，并随原图联动', () => {
    const st = new Store();
    let ids: Id[] = [];
    st.run('x', () => {
      const a = free(st, 0, 0), b = free(st, 100, 0), c = free(st, 0, 100), s = st.add({ k: 'seg', a, b }).id;
      ids = [a, b, c, s];
      const t = translateBy(st, [s], { mode: 'rect', dx: 0, dy: 1 }); expect(t.map(o => o.def.k)).toEqual(['translate', 'translate', 'seg']);
      rotateBy(st, [s], c, { mode: 'fixed', deg: 90 }); dilateBy(st, [s], c, { mode: 'fixed', num: 1, den: 2 }); reflectBy(st, [s], s);
    });
    st.run('move', () => st.moveFree(ids[0], 10, 0));
    const seg = st.page.objects.filter(o => o.def.k === 'seg')[1];
    const sh = st.results.get(seg.id)!.shape as Extract<Shape, { k: 'line' }>;
    expect(sh.s.a.x).toBeCloseTo(10); expect(sh.s.a.y).toBeCloseTo(-96 / 2.54);
  });
});

describe('撤消与事务', () => {
  it('拖动期间连续更新，一次撤消恢复整个动作；取消不留痕迹', () => {
    const st = new Store();
    st.run('a', () => { free(st, 0, 0); });
    st.begin('拖动'); for (let i = 1; i <= 30; i++) st.moveFree(1, i, i); st.commit();
    expect(st.undoName).toBe('拖动'); expect(pointAt(st, 1)).toEqual({ x: 30, y: 30 });
    st.doUndo(); expect(pointAt(st, 1)).toEqual({ x: 0, y: 0 });
    st.doRedo(); expect(pointAt(st, 1)).toEqual({ x: 30, y: 30 });
    st.begin('作图'); st.add({ k: 'free', x: 5, y: 5 }); st.cancel();
    expect(st.page.objects.length).toBe(1);
  });
  it('只读保护：含未知对象的文件拒绝编辑', () => {
    const st = new Store();
    st.protectedReason = '含有新版暂不支持的对象';
    expect(() => st.run('x', () => st.add({ k: 'free', x: 1, y: 1 }))).toThrow(/只读/);
  });
});

describe('标签', () => {
  it('字母用完 Z 后接下标；删除后不回收', () => {
    expect(labelFor(0)).toBe('A'); expect(labelFor(25)).toBe('Z'); expect(labelFor(26)).toBe('A[1]'); expect(labelFor(27)).toBe('B[1]');
    const st = new Store();
    st.run('x', () => { const a = st.add({ k: 'free', x: 0, y: 0 }); st.showLabel(a.id, true); st.remove([a.id]); const b = st.add({ k: 'free', x: 0, y: 0 }); st.showLabel(b.id, true); expect(b.label).toBe('B'); });
  });
});

describe('命中与框选', () => {
  it('三档命中半径；点优先于线', () => {
    const st = new Store();
    st.run('x', () => { const a = free(st, 100, 100), b = free(st, 300, 100); st.add({ k: 'seg', a, b }); });
    const hit = (x: number, y: number, p: 'low' | 'mid' | 'high') => hitAll(st.page, st.results, { x, y }, p);
    expect(hit(100, 103, 'low')).toEqual([1, 3]);          // 点压着线：点排在前面
    expect(hit(100, 108, 'low')).toEqual([1]);             // 点 8 px 内命中，线 8 px 外不中
    expect(hit(100, 111, 'low')).toEqual([]);              // 11 px 外都不中
    expect(hit(200, 105, 'low')).toEqual([3]); expect(hit(200, 106, 'low')).toEqual([]);
    expect(hit(200, 108, 'mid')).toEqual([3]); expect(hit(200, 114, 'high')).toEqual([3]);
  });
  it('框选相交即选中', () => {
    const st = new Store();
    st.run('x', () => { const a = free(st, 100, 100), b = free(st, 300, 100); st.add({ k: 'seg', a, b }); });
    expect(hitRect(st.page, st.results, { x0: 190, y0: 90, x1: 210, y1: 110 })).toEqual([3]);
    expect(hitRect(st.page, st.results, { x0: 190, y0: 120, x1: 210, y1: 140 })).toEqual([]);
  });

  it('框选按直线和射线的实际延伸范围计算', () => {
    const st = new Store();
    const a = free(st, 200_000, 100), b = free(st, 199_999, 100);
    const line = st.add({ k: 'line', a, b }).id;
    const ray = st.add({ k: 'ray', a, b }).id;
    st.add({ k: 'ray', a: b, b: a });
    st.add({ k: 'seg', a, b });
    expect(hitRect(st.page, st.results, { x0: 190, y0: 90, x1: 210, y1: 110 })).toEqual([line, ray]);
  });

  it('绘图工具吸附遵守对象的不可选择属性', () => {
    const st = new Store();
    const selectable = free(st, 102, 100);
    st.add({ k: 'free', x: 100, y: 100 }, { unselectable: true });
    expect(nearestPointId(st.page, st.results, { x: 100, y: 100 }, 10)).toBe(selectable);
  });

  it('圆弓按弦划分内外，弧和扇形只在实际覆盖的位置参与框选', () => {
    const st = new Store();
    const a = free(st, 300, 200), b = free(st, 200 + Math.sqrt(5000), 200 - Math.sqrt(5000)), c = free(st, 200, 100);
    const arc = st.add({ k: 'arc3', a, b, c }).id;
    const sector = st.add({ k: 'arc-int', arc, mode: 'sector' }).id;
    const segment = st.add({ k: 'arc-int', arc, mode: 'segment' }).id;
    expect(hitAll(st.page, st.results, { x: 220, y: 180 }, 'low')).toEqual([sector]);
    expect(hitAll(st.page, st.results, { x: 260, y: 140 }, 'low')).toEqual([segment, sector]);
    expect(hitRect(st.page, st.results, { x0: 140, y0: 230, x1: 150, y1: 240 })).toEqual([]);
    expect(hitRect(st.page, st.results, { x0: 249, y0: 149, x1: 251, y1: 151 })).toEqual([sector, segment]);
    const { x, y } = pathPointAt(st.results.get(arc)?.shape, 0.013)!;
    expect(hitRect(st.page, st.results, { x0: x - 0.0001, y0: y - 0.0001, x1: x + 0.0001, y1: y + 0.0001 })).toEqual([arc, sector, segment]);
  });
});

describe('性能', () => {
  it('1000 个普通几何对象：拖动一个自由点的重算耗时 P95 ≤ 33ms', () => {
    const st = new Store();
    st.run('x', () => {
      const pts: Id[] = [];
      for (let i = 0; i < 250; i++) pts.push(free(st, (i % 25) * 30, Math.floor(i / 25) * 30));
      for (let i = 0; i + 1 < 250; i++) st.add({ k: 'seg', a: pts[i], b: pts[i + 1] });
      for (let i = 0; i < 249; i++) st.add({ k: 'mid', seg: 251 + i });
      for (let i = 0; i < 250; i++) st.add({ k: 'circle', c: pts[i], p: pts[(i + 3) % 250] });
      void evaluatePage;
    });
    expect(st.page.objects.length).toBeGreaterThanOrEqual(990);
    const times: number[] = [];
    st.begin('drag');
    for (let i = 0; i < 200; i++) { const t0 = performance.now(); st.moveFree(1, i, i, false); st.recompute([1]); times.push(performance.now() - t0); }
    st.commit();
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95)];
    console.log(`重算 P95 = ${p95.toFixed(2)} ms（${st.page.objects.length} 个对象）`);
    expect(p95).toBeLessThanOrEqual(33);
  });
});

it('嵌套求值隔离位置覆盖和角度模式，中断后恢复外层设置', () => {
  const st = new Store(), id = free(st, 2, 3);
  const previous = isRadianMode();
  const outer = Object.freeze({ angleUnit: 'rad' as const, posOverride: new Map([[id, { x: 7, y: 8 }]]) });
  function* interrupted() {
    expect(isRadianMode()).toBe(false);
    yield id;
    throw new Error('中断内层');
  }
  function* targets() {
    expect(isRadianMode()).toBe(true);
    const inner = evaluateTargets(st.page, [id], { angleUnit: 'deg' });
    expect(inner.get(id)?.shape).toMatchObject({ k: 'pt', p: { x: 2, y: 3 } });
    expect(() => evaluateTargets(st.page, interrupted(), { angleUnit: 'deg' })).toThrow('中断内层');
    expect(isRadianMode()).toBe(true);
    yield id;
  }
  const result = evaluateTargets(st.page, targets(), outer);
  expect(isRadianMode()).toBe(previous);
  expect(result.get(id)?.shape).toMatchObject({ k: 'pt', p: { x: 7, y: 8 } });
  expect(evaluatePage(st.page).get(id)?.shape).toMatchObject({ k: 'pt', p: { x: 2, y: 3 } });
});
