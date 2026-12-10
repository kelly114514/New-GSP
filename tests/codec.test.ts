import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeFile, encodeFile, encodeGsp, decodeGsp, encodeNgsp } from '../src/gsp/codec';
import { readRecords } from '../src/gsp/records';
import { Store } from '../src/core/store';
import { constructPointOnPath, createSystem } from '../src/core/construct';
import { evaluatePage, projectOnPath } from '../src/core/engine';
import { DEFAULT_DISPLAY } from '../src/core/model';
import { CM, parseExpr } from '../src/core/expr';

const FIX = join(__dirname, '../../reference/raw/runtime/fixtures-v2');
const have = existsSync(FIX);

it.each(['deg', 'rad', 'dir'] as const)('原版格式保存角度单位 %s 和对应的度量值', angleUnit => {
  const st = new Store();
  st.doc.settings.display = { ...DEFAULT_DISPLAY, angleUnit };
  st.run('画角', () => {
    const a = st.add({ k: 'free', x: 100, y: 0 }).id;
    const v = st.add({ k: 'free', x: 0, y: 0 }).id;
    const b = st.add({ k: 'free', x: 0, y: 100 }).id;
    st.add({ k: 'measure', m: 'angle', refs: [a, v, b] }, { at: { x: 20, y: 40 } });
  });
  const encoded = encodeFile(st.doc, undefined);
  if (!encoded.ok) throw new Error(encoded.reason);
  const reopened = new Store(decodeGsp(encoded.bytes).doc);
  expect(reopened.doc.settings.display?.angleUnit).toBe(angleUnit);
  expect(reopened.results.get(4)?.shape).toMatchObject({ k: 'num', q: { v: angleUnit === 'deg' ? 90 : -90, u: 'angle' } });
});

it('角平分线上的点按原版类型 44 写出，拖动和换角后保留路径参数', () => {
  const st = new Store();
  const scale = 15 * Math.sqrt(10);
  const path = st.run('画角平分线', () => {
    const a = st.add({ k: 'free', x: 434, y: 134 }).id;
    const v = st.add({ k: 'free', x: 234, y: 134 }).id;
    const b = st.add({ k: 'free', x: 234, y: 367 }).id;
    return st.add({ k: 'bisect', a, v, b }).id;
  });
  const pt = st.run('点在线上', () => constructPointOnPath(st, path, { x: 300, y: 200 })!);
  const encoded = encodeFile(st.doc, undefined);
  if (!encoded.ok) throw new Error(`${encoded.reason}：${encoded.unsupported.join('、')}`);
  const rec = readRecords(encoded.bytes).records.find(r => r.tag === 2003)!;
  const data = new DataView(rec.data.buffer, rec.data.byteOffset, rec.data.byteLength);
  expect(data.getUint16(2, true)).toBe(44);
  expect(data.getFloat64(4, true)).toBeCloseTo(66 / scale, 10);
  const decoded = decodeGsp(encoded.bytes);
  const restored = new Store(decoded.doc);
  const drag = projectOnPath(restored.page, restored.results, path, { x: 366, y: 266 })!;
  expect(drag.abs).toBeUndefined();
  restored.run('拖动', () => restored.update(pt.id, { k: 'onpath', path, t: drag.t }));
  const shape = restored.results.get(pt.id)?.shape;
  expect(shape?.k).toBe('pt');
  if (shape?.k !== 'pt') throw new Error('附着点无定义');
  expect(shape.p.x).toBeCloseTo(366);
  expect(shape.p.y).toBeCloseTo(266);
  const saved = encodeFile(restored.doc, decoded.source);
  if (!saved.ok) throw new Error(saved.reason);
  const records = readRecords(saved.bytes).records;
  expect(records.filter(r => r.tag !== 2003)).toEqual(readRecords(encoded.bytes).records.filter(r => r.tag !== 2003));
  const savedPoint = decodeGsp(saved.bytes).doc.pages[0].objects.at(-1)?.def;
  expect(savedPoint).toMatchObject({ k: 'onpath', path, t: drag.t });
  expect(savedPoint).not.toHaveProperty('abs');

  const measured = restored.add({ k: 'measure', m: 'pointvalue', refs: [pt.id, path] });
  const plotted = restored.add({ k: 'pointval', path, value: measured.id });
  const value = restored.results.get(measured.id)?.shape;
  expect(value?.k === 'num' && value.q.v).toBeCloseTo(132 / scale, 10);
  expect(restored.results.get(plotted.id)?.shape).toEqual(shape);

  restored.run('改变夹角', () => restored.moveFree(3, 434, 334));
  const moved = restored.results.get(pt.id)?.shape;
  if (moved?.k !== 'pt') throw new Error('改变夹角后附着点无定义');
  expect(moved.p.x).toBeCloseTo(234 + 132 * (1 + Math.SQRT1_2), 10);
  expect(moved.p.y).toBeCloseTo(134 + 132 * Math.SQRT1_2, 10);
  restored.run('改变为平角', () => restored.moveFree(3, 34, 134));
  expect(restored.results.get(path)?.status).toBe('undefined');
  expect(restored.results.get(pt.id)?.status).toBe('undefined');
});

it('多边形附着点保留原版边参数，父多边形恢复后继续求值', () => {
  const st = new Store();
  const { attached, endpoint, vertex, poly } = st.run('建立暂时无解的多边形', () => {
    const point = (x: number, y: number) => st.add({ k: 'free', x, y }).id;
    const a = point(0, 0), vertex = point(100, 0);
    const h = st.add({ k: 'line', a: point(0, 100), b: point(100, 100) }).id;
    const c = point(25, 200), endpoint = point(60, 200);
    const l = st.add({ k: 'line', a: c, b: endpoint }).id;
    const intersection = st.add({ k: 'inter', a: h, b: l, branch: 0 }).id;
    const poly = st.add({ k: 'poly', pts: [a, vertex, intersection] }).id;
    return { attached: st.add({ k: 'onpath', path: poly, edge: 1, t: 0.25 }).id, endpoint, vertex, poly };
  });
  const bytes = encodeGsp(st.doc);
  const rec = readRecords(bytes).records.find(r => r.tag === 2003 && r.data.length === 20)!;
  const data = new DataView(bytes.buffer, bytes.byteOffset + rec.offset + 8, rec.data.length);
  data.setUint16(2, 15, true); // 4.x 多边形路径类型
  data.setUint16(14, 0xff, true); // 原版边号之后还有其它数据
  const decoded = decodeGsp(bytes);
  expect(decoded.source.protectedReason).toBeUndefined();
  const opened = new Store(decoded.doc);
  expect(opened.results.get(attached)?.status).toBe('undefined');
  opened.run('恢复多边形', () => opened.moveFree(endpoint, 25, 0));
  expect(opened.results.get(attached)?.shape).toEqual({ k: 'pt', p: { x: 81.25, y: 25 } });
  opened.run('改变边长', () => opened.moveFree(vertex, 200, 0));
  expect(opened.results.get(attached)?.shape).toEqual({ k: 'pt', p: { x: 156.25, y: 25 } });
  const drag = projectOnPath(opened.page, opened.results, poly, { x: 100, y: 0 })!;
  expect(drag.side).toEqual({ edge: 0, t: 0.5 });
  opened.run('换一条边', () => opened.update(attached, { k: 'onpath', path: poly, t: drag.side!.t, edge: drag.side!.edge }));
  const saved = encodeFile(opened.doc, decoded.source);
  if (!saved.ok) throw new Error(saved.reason);
  const savedRec = readRecords(saved.bytes).records.find(r => r.offset === rec.offset)!;
  expect([...savedRec.data.slice(12, 16)]).toEqual([0, 0, 0xff, 0]);
});

it('图片资源优先使用 8004 序号，即使对象头中的序号不存在', () => {
  const st = new Store();
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC3sAAAAASUVORK5CYII=';
  st.run('插入图片', () => st.add({ k: 'image', data, mime: 'image/png', at: { x: 20, y: 30 }, w: 32, h: 32 }));
  const bytes = encodeGsp(st.doc);
  const header = readRecords(bytes).records.find(r => r.tag === 2000)!;
  new DataView(bytes.buffer, bytes.byteOffset).setUint32(header.offset + 8 + 20, 0xffffffff, true);
  const decoded = decodeGsp(bytes);
  expect(decoded.source.protectedReason).toBeUndefined();
  expect(decoded.doc.pages[0].objects[0].def).toMatchObject({ k: 'image', data, w: 32, h: 32 });
});

it('动态图片按原版两点、中心和三点定位，改动锚点后重新求值', () => {
  const st = new Store();
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC3sAAAAASUVORK5CYII=';
  const ids = st.run('建立动态图片', () => {
    const image = { k: 'image' as const, data, mime: 'image/png', at: { x: 0, y: 0 }, w: 1, h: 1 };
    const a = st.add({ k: 'free', x: 180, y: 180 }).id;
    const b = st.add({ k: 'free', x: 300, y: 220 }).id;
    const c = st.add({ k: 'free', x: 160, y: 300 }).id;
    const rect = st.add({ ...image, placement: { kind: 'corners', pts: [a, b] } }).id;
    const center = st.add({ ...image, placement: { kind: 'center', center: a, sx: 48, sy: 56, angle: 0 } }).id;
    const affine = st.add({ ...image, placement: { kind: 'corners', pts: [a, b, c] } }).id;
    const mask = st.add({ k: 'poly', pts: [a, b, c] }).id;
    const clipped = st.add({ k: 'image-clip', src: affine, clip: mask, size: [1, 1, 1, 1] }).id;
    return { rect, center, affine, clipped, a };
  });
  const encoded = encodeFile(st.doc, undefined);
  if (!encoded.ok) throw new Error(encoded.reason);
  const reopened = new Store(decodeGsp(encoded.bytes).doc);
  const corners = (id: number) => {
    const shape = reopened.results.get(id)?.shape;
    return shape?.k === 'box' ? shape.image?.corners.map(({ x, y }) => [x, y]) : undefined;
  };
  expect(corners(ids.rect)).toEqual([[180, 180], [300, 180], [300, 220], [180, 220]]);
  expect(corners(ids.center)).toEqual([[156, 152], [204, 152], [204, 208], [156, 208]]);
  expect(corners(ids.affine)).toEqual([[180, 180], [320, 100], [300, 220], [160, 300]]);
  reopened.run('移动锚点', () => reopened.moveFree(ids.a, 200, 200));
  expect(corners(ids.affine)).toEqual([[200, 200], [340, 120], [300, 220], [160, 300]]);
  const clipShape = reopened.results.get(ids.clipped)?.shape;
  expect(clipShape).toMatchObject({ k: 'box', image: { clips: [[{ x: 200, y: 200 }, { x: 300, y: 220 }, { x: 160, y: 300 }]] } });
  expect(corners(ids.clipped)).toEqual(corners(ids.affine));
});

it('极坐标平移的方法 23、26 读回后仍跟随标记的角度', () => {
  const st = new Store();
  const ids = st.run('标记角度和距离', () => {
    const src = st.add({ k: 'free', x: 450, y: 300 }).id;
    const ang = st.add({ k: 'param', name: 'a', value: 90, unit: 'angle', showEdit: true }, { at: { x: 10, y: 5 } }).id;
    const dist = st.add({ k: 'param', name: 'd', value: 1.27, unit: 'distance', showEdit: true }, { at: { x: 10, y: 40 } }).id;
    const fixed = st.add({ k: 'translate', src, by: { mode: 'polar', angle: { m: ang }, dist: { fixed: 2.54 } } }).id;
    const dynamic = st.add({ k: 'translate', src, by: { mode: 'polar', angle: { m: ang }, dist: { m: dist } } }).id;
    return { ang, fixed, dynamic };
  });
  const encoded = encodeFile(st.doc, undefined);
  if (!encoded.ok) throw new Error(encoded.reason);
  const reopened = new Store(decodeGsp(encoded.bytes).doc);
  expect(reopened.results.get(ids.fixed)?.shape).toEqual({ k: 'pt', p: { x: 450, y: 204 } });
  expect(reopened.results.get(ids.dynamic)?.shape).toEqual({ k: 'pt', p: { x: 450, y: 252 } });
  reopened.run('改变角度', () => reopened.update(ids.ang, { k: 'param', name: 'a', value: 0, unit: 'angle', showEdit: true }));
  expect(reopened.results.get(ids.dynamic)?.shape).toEqual({ k: 'pt', p: { x: 498, y: 300 } });
});

it.each([['none', -1e-7], ['distance', 1.2e-8], ['angle', 4.46583259e-7]] as const)('科学计数法参数保留 %s 数值及单位', (unit, value) => {
  const st = new Store();
  st.run('参数', () => st.add({ k: 'param', name: 'a', value, unit, showEdit: true }, { at: { x: 10, y: 5 } }));
  const encoded = encodeFile(st.doc, undefined);
  if (!encoded.ok) throw new Error(encoded.reason);
  const decoded = decodeGsp(encoded.bytes);
  const def = decoded.doc.pages[0].objects[0].def;
  expect(def.k).toBe('param');
  if (def.k !== 'param') throw new Error('参数未读回');
  expect(def.unit).toBe(unit);
  expect(def.value / value).toBeCloseTo(1, 11);
});

it('原版线段标记保存后仍附着在原线段，并能从退化中恢复', () => {
  const st = new Store();
  const { b, mark } = st.run('线段标记', () => {
    const a = st.add({ k: 'free', x: 110, y: 105 }).id;
    const b = st.add({ k: 'free', x: 255, y: 105 }).id;
    const seg = st.add({ k: 'seg', a, b }).id;
    return { b, mark: st.add({ k: 'segment-mark', seg, t: 0.35, count: 2, mode: 'tick' }).id };
  });
  const enc = encodeFile(st.doc, undefined);
  if (!enc.ok) throw new Error(enc.reason);
  const opened = new Store(decodeGsp(enc.bytes).doc);
  expect(opened.results.get(mark)?.shape).toEqual({ k: 'paths', paths: [[{ x: 156.75, y: 99 }, { x: 156.75, y: 111 }], [{ x: 160.75, y: 99 }, { x: 160.75, y: 111 }]] });
  opened.run('端点合拢', () => opened.moveFree(b, 110, 105));
  expect(opened.results.get(mark)?.status).toBe('undefined');
  opened.run('恢复线段', () => opened.moveFree(b, 255, 105));
  expect(opened.results.get(mark)?.status).toBe('ok');
});

it('原版角标的度量在普通度、有向度下保留所标的角', () => {
  const st = new Store();
  const ids = st.run('四种角标', () => {
    const a = st.add({ k: 'free', x: 170, y: 100 }).id;
    const v = st.add({ k: 'free', x: 100, y: 100 }).id;
    const b = st.add({ k: 'free', x: 135, y: 100 + 35 * Math.sqrt(3) }).id;
    return (['minor', 'reflex', 'ccw', 'cw'] as const).map((mode, index) => {
      const mark = st.add({ k: 'angle-mark', a, v, b, count: 2, mode, appearance: { size: 2, flags: 0, reserved: 0, fill: 0xfefefe } }).id;
      return st.add({ k: 'measure', m: 'markedangle', refs: [mark] }, { at: { x: 10, y: 15 + 30 * index } }).id;
    });
  });
  const enc = encodeFile(st.doc, undefined);
  if (!enc.ok) throw new Error(enc.reason);
  const doc = decodeGsp(enc.bytes).doc, page = doc.pages[0];
  const expectValues = (angleUnit: 'deg' | 'dir' | 'rad', values: number[]) => {
    const results = evaluatePage(page, undefined, undefined, { angleUnit });
    ids.forEach((id, i) => {
      const value = results.get(id)?.shape;
      if (value?.k !== 'num') throw new Error('角标度量未求值');
      expect(value.q.v).toBeCloseTo(values[i], 9);
    });
  };
  expectValues('deg', [60, 300, 300, 60]);
  expectValues('dir', [-60, 300, 300, -60]);
  expectValues('rad', [-60, 300, 300, -60]);
});

it('参数轨迹保存采样区间，同一角度参数的两段轨迹分别计算', () => {
  const st = new Store();
  const ids = st.run('角参数轨迹', () => {
    const p = st.add({ k: 'free', x: 370, y: 195 }).id;
    const center = st.add({ k: 'free', x: 285, y: 195 }).id;
    const driver = st.add({ k: 'param', name: 'a', value: 0, unit: 'angle', showEdit: true }, { at: { x: 10, y: 5 } }).id;
    const out = st.add({ k: 'rotate', src: p, center, angle: { mode: 'value', m: driver } }).id;
    return [0, Math.PI / 2].map(lo => st.add({ k: 'locus', driver, out, samples: 20, parameter: { range: [lo, lo + Math.PI / 2] } }).id);
  });
  const enc = encodeFile(st.doc, undefined);
  if (!enc.ok) throw new Error(enc.reason);
  const opened = new Store(decodeGsp(enc.bytes).doc);
  ids.forEach((id, i) => {
    const path = opened.results.get(id)?.shape;
    if (path?.k !== 'paths') throw new Error('参数轨迹未求值');
    expect(path.paths[0]).toHaveLength(21);
    expect(path.paths[0][0]).toMatchObject(i === 0 ? { x: 370, y: 195 } : { x: 285, y: 110 });
    expect(path.paths[0].at(-1)?.x).toBeCloseTo(i === 0 ? 285 : 200, 9);
  });
});

it('参数曲线附着点在采样之间按参数求值，函数恢复后仍落在原参数', () => {
  const st = new Store();
  const { driver, curve, point } = st.run('曲线上放点', () => {
    const system = createSystem(st, { x: 130, y: 185 });
    const driver = st.add({ k: 'param', name: 'a', value: 1, unit: 'none', showEdit: true }).id;
    const fx = st.add({ k: 'func', name: 'f', param: 'x', expr: { t: 'x' } }).id;
    const fy = st.add({ k: 'func', name: 'g', param: 'x', expr: parseExpr('2 + 4 * (x - 4)^2 / a', { names: ['a'], resolve: () => driver }) }).id;
    const curve = st.add({ k: 'pcurve', sys: system.id, fx, fy, lo: 2, hi: 10, polar: false, samples: 20 }).id;
    const point = st.add({ k: 'onpath', path: curve, t: 0.271 }).id;
    return { driver, curve, point };
  });
  const opened = new Store(decodeGsp(encodeGsp(st.doc)).doc);
  expect(opened.get(point)?.def).toEqual({ k: 'onpath', path: curve, t: 0.271 });
  const x = 4.168, y = 2 + 4 * (x - 4) ** 2;
  const center = opened.results.get(curve)?.shape;
  expect(center?.k).toBe('paths');
  const p = opened.results.get(point)?.shape;
  expect(p?.k).toBe('pt');
  if (p?.k !== 'pt') throw new Error('附着点未求值');
  expect(p.p.x).toBeCloseTo(130 + CM * x);
  expect(p.p.y).toBeCloseTo(185 - CM * y);
  const withoutCurve = evaluatePage(opened.page, undefined, undefined, { valOverride: new Map([[driver, 0]]) });
  expect(withoutCurve.get(point)?.status).toBe('undefined');
  expect(evaluatePage(opened.page).get(point)?.shape).toEqual(p);
});

it('独立距离轴上的附着点保持有向页面距离，退化时可保留源参数', () => {
  const st = new Store();
  const { unit, points } = st.run('两条距离轴', () => {
    const origin = st.add({ k: 'free', x: 215, y: 250 }).id;
    const unit = st.add({ k: 'param', name: 'd', value: 1.27, unit: 'distance', showEdit: true }).id;
    const points = (['x', 'y'] as const).map(axis => {
      const path = st.add({ k: 'axis-line', axis, origin, unit, mode: 'distance' }).id;
      return st.add({ k: 'onpath', path, t: axis === 'x' ? 50 : -50, abs: true }).id;
    });
    return { unit, points };
  });
  const opened = new Store(decodeGsp(encodeGsp(st.doc)).doc);
  const positions = [{ x: 265, y: 250 }, { x: 215, y: 300 }];
  for (const value of [0, 2.54]) {
    const results = evaluatePage(opened.page, undefined, undefined, { valOverride: new Map([[unit, value]]) });
    points.forEach((id, i) => {
      if (value === 0) expect(results.get(id)?.status).toBe('undefined');
      else expect(results.get(id)?.shape).toEqual({ k: 'pt', p: positions[i] });
    });
  }
});

/** 取每个对象的语义摘要：方法/大类/类型/父对象/2003 的方法号与长度。 */
function summary(bytes: Uint8Array) {
  const recs = readRecords(bytes).records, out: string[] = [];
  let cur: string[] | undefined;
  for (const r of recs) {
    const v = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    if (r.tag === 2000) { cur = [`m${v.getUint16(0, true)}/c${v.getUint16(6, true)}/k${v.getUint16(8, true)}`]; }
    else if (r.tag === 2002 && cur) { const n = v.getUint32(0, true); cur.push(`p[${Array.from({ length: n }, (_, i) => v.getUint32(4 + 4 * i, true)).join(',')}]`); }
    else if (r.tag === 2003 && cur) cur.push(`d${v.getUint16(0, true)}:${r.data.length}`);
    else if (r.tag === 2007 && cur) { out.push(cur.join(' ')); cur = undefined; }
  }
  return out;
}

describe('GSP 读写：与原版生成的样本逐对象对照', () => {
  it.skipIf(!have)('原版生成的样本读入后再写出，对象的方法/类型/父对象一致', () => {
    const skip = /^(c15|e14|f06|f07|g13|m0[1-3]|p04|m06|m09|n02|l08|k-|o01|g3-)/;     // 坐标/方程文字、按钮、表格等尚无写入器
    const files = readdirSync(FIX).filter(f => f.endsWith('.gsp') && !skip.test(f));
    let checked = 0;
    const problems: string[] = [];
    for (const f of files) {
      const bytes = new Uint8Array(readFileSync(join(FIX, f)));
      const r = decodeGsp(bytes);
      const unk = r.doc.pages[0].objects.filter(o => o.def.k === 'unknown');
      if (unk.length) { problems.push(`${f}: 读不懂 ${unk.map(o => (o.def as { note: string }).note).join('; ')}`); continue; }
      let again: Uint8Array;
      try { again = encodeGsp(r.doc); } catch (e) { problems.push(`${f}: 写出失败 ${(e as Error).message}`); continue; }
      const a = summary(bytes), b = summary(again);
      // 原版在度量/坐标系对象前会自行插入坐标系；这里只比较我们能完整往返的对象
      if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`${f}:\n  原版 ${a.join(' | ')}\n  新版 ${b.join(' | ')}`);
      checked++;
    }
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(40);
  }, 15_000);
});

describe('GSP 写入', () => {
  it('新建文档保存再读回，对象与引用保持一致', () => {
    const st = new Store();
    st.run('x', () => {
      const a = st.add({ k: 'free', x: 100, y: 100 }), b = st.add({ k: 'free', x: 300, y: 100 }), c = st.add({ k: 'free', x: 200, y: 300 });
      const s = st.add({ k: 'seg', a: a.id, b: b.id });
      st.add({ k: 'mid', seg: s.id });
      st.add({ k: 'circle', c: a.id, p: b.id });
      st.add({ k: 'poly', pts: [a.id, b.id, c.id] });
      st.add({ k: 'measure', m: 'length', refs: [s.id] }, { at: { x: 20, y: 20 } });
    });
    const enc = encodeFile(st.doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    const back = decodeFile(enc.bytes, 'x.gsp');
    expect(back.doc.pages[0].objects.map(o => o.def.k)).toEqual(st.page.objects.map(o => o.def.k));
    const a1 = JSON.parse(JSON.stringify(st.page.objects.map(o => o.def))), a2 = JSON.parse(JSON.stringify(back.doc.pages[0].objects.map(o => o.def)));
    expect(a2).toEqual(a1);
  });

  it('坐标系与基于坐标系的度量可以保存并读回', () => {
    const st = new Store();
    st.run('x', () => { const a = st.add({ k: 'free', x: 100, y: 100 }); const s = createSystem(st); st.add({ k: 'measure', m: 'abscissa', refs: [a.id, s.id] }, { at: { x: 10, y: 10 } }); });
    const enc = encodeFile(st.doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    const back = decodeFile(enc.bytes, 'x.gsp').doc.pages[0].objects.map(o => o.def.k);
    expect(back).toEqual(st.page.objects.map(o => o.def.k));
  });

  it('度量值在画板上的位置往返（原版拖动后样本：2307 头里的 x、y）', () => {
    if (have && existsSync(join(FIX, 'x01-moved.gsp'))) {
      const d = decodeFile(new Uint8Array(readFileSync(join(FIX, 'x01-moved.gsp'))), 'x01.gsp').doc.pages[0].objects.find(o => o.def.k === 'measure');
      expect(d?.at).toEqual({ x: 437, y: 312 });
    }
    const st = new Store();
    st.run('x', () => { const a = st.add({ k: 'free', x: 100, y: 100 }); const b = st.add({ k: 'free', x: 200, y: 100 }); st.add({ k: 'measure', m: 'distance', refs: [a.id, b.id] }, { at: { x: 321, y: 123 } }); });
    const enc = encodeFile(st.doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    expect(decodeFile(enc.bytes, 'x.gsp').doc.pages[0].objects.find(o => o.def.k === 'measure')?.at).toEqual({ x: 321, y: 123 });
  });
  it('页名往返（原版样本：1100 记录，UTF-8，0 结尾补齐偶数）', () => {
    if (have && existsSync(join(FIX, 'y01-pages.gsp'))) {
      const d = decodeFile(new Uint8Array(readFileSync(join(FIX, 'y01-pages.gsp'))), 'y01.gsp').doc;
      expect(d.pages.map(p => p.name)).toEqual(['FirstPg', 'PageTwo']);
    }
    const st = new Store();
    st.run('x', () => { st.add({ k: 'free', x: 10, y: 10 }); });
    st.doc.pages[0].name = '首页';
    st.doc.pages.push({ ...st.doc.pages[0], name: '第二页', objects: [] });
    const enc = encodeFile(st.doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    expect(decodeFile(enc.bytes, 'x.gsp').doc.pages.map(p => p.name)).toEqual(['首页', '第二页']);
  });
  it('两列表格：原版样本（制表 + 添加条目）逐字节往返', () => {
    if (!have || !existsSync(join(FIX, 't01-table2-add.gsp'))) return;
    const bytes = new Uint8Array(readFileSync(join(FIX, 't01-table2-add.gsp')));
    const doc = decodeFile(bytes, 't01.gsp').doc;
    const tb = doc.pages[0].objects.find(o => o.def.k === 'table');
    expect(tb && tb.def.k === 'table' ? [tb.def.cols.length, tb.def.rows] : undefined).toEqual([2, [[5.29, 3.55], [5.29, 3.55]]]);
    const enc = encodeFile(doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    const rec = (b: Uint8Array) => Array.from(readRecords(b).records.filter(r => r.tag === 2317)[0].data);
    expect(rec(enc.bytes)).toEqual(rec(bytes));
  });
  it('方程度量：直线三种形式、圆的一般形式，标记文本与原版样本一致', () => {
    if (!have) return;
    const text = (b: Uint8Array) => new TextDecoder().decode(readRecords(b).records.filter(r => r.tag === 2300)[0].data.subarray(18)).replace(/ +$/, '');
    for (const f of ['c15-equation', 'r01-eq-sloped', 'r02-eq-vertical', 'r03-eq-neg', 'r04-eq-circle']) {
      if (!existsSync(join(FIX, f + '.gsp'))) continue;
      const bytes = new Uint8Array(readFileSync(join(FIX, f + '.gsp')));
      const doc = decodeFile(bytes, f + '.gsp').doc;
      expect(doc.pages[0].objects.some(o => o.def.k === 'measure' && o.def.m === 'equation'), f).toBe(true);
      const enc = encodeFile(doc, undefined);
      expect(enc.ok, f).toBe(true);
      if (!enc.ok) continue;
      expect(text(enc.bytes), f).toBe(text(bytes));
    }
  });
  it('计算里调用自定义函数（原版样本 u01：令牌 0x7000+序号）', () => {
    if (!have || !existsSync(join(FIX, 'u01-calc-userfn.gsp'))) return;
    const doc = decodeFile(new Uint8Array(readFileSync(join(FIX, 'u01-calc-userfn.gsp'))), 'u01.gsp').doc;
    const calc = doc.pages[0].objects.find(o => o.def.k === 'calc');
    expect(calc && calc.def.k === 'calc' ? JSON.stringify(calc.def.expr) : '').toContain('"t":"call"');
    const enc = encodeFile(doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    const back = decodeFile(enc.bytes, 'x.gsp').doc.pages[0].objects.find(o => o.def.k === 'calc');
    expect(JSON.stringify(back?.def)).toBe(JSON.stringify(calc?.def));
  });
  it('旋转/缩放取自参数或度量值（原版样本 s01–s04：方法 29、33）', () => {
    if (!have) return;
    for (const [f, k] of [['s01-rotate-paramangle', 'rotate'], ['s02-rotate-anglemeasure', 'rotate'], ['s03-dilate-ratiomeasure', 'dilate'], ['s04-dilate-markedparam', 'dilate']] as const) {
      if (!existsSync(join(FIX, f + '.gsp'))) continue;
      const bytes = new Uint8Array(readFileSync(join(FIX, f + '.gsp')));
      const doc = decodeFile(bytes, f).doc;
      const o = doc.pages[0].objects.find(x => x.def.k === k);
      expect(o && (o.def.k === 'rotate' ? o.def.angle.mode : o.def.k === 'dilate' ? o.def.ratio.mode : ''), f).toBe('value');
      const enc = encodeFile(doc, undefined);
      expect(enc.ok, f).toBe(true);
      if (!enc.ok) continue;
      expect(summary(enc.bytes), f).toEqual(summary(bytes));
    }
  });
  it('图片：原版粘贴样本（i02 默认位置、i03 拖动后）逐记录往返', () => {
    if (!have) return;
    for (const f of ['i02-pasted', 'i03-moved']) {
      if (!existsSync(join(FIX, f + '.gsp'))) continue;
      const bytes = new Uint8Array(readFileSync(join(FIX, f + '.gsp')));
      const doc = decodeFile(bytes, f).doc;
      const im = doc.pages[0].objects.find(o => o.def.k === 'image');
      expect(im && im.def.k === 'image' ? [im.def.w, im.def.h] : undefined, f).toEqual([40, 20]);
      const enc = encodeFile(doc, undefined);
      expect(enc.ok, f).toBe(true);
      if (!enc.ok) continue;
      const pick = (b: Uint8Array) => readRecords(b).records.filter(r => [1300, 2316, 2216, 8004].includes(r.tag)).map(r => `${r.tag}:${Buffer.from(r.data).toString('hex')}`);
      expect(pick(enc.bytes), f).toEqual(pick(bytes));
    }
  });
  it('隐藏/显示按钮的 12 种选项组合（原版样本 hb01：A=动作，B=位标志 选定1 淡入淡出2 切换4）', () => {
    if (!have || !existsSync(join(FIX, 'hb01-options.gsp'))) return;
    const bytes = new Uint8Array(readFileSync(join(FIX, 'hb01-options.gsp')));
    const doc = decodeFile(bytes, 'hb01').doc;
    const btns = doc.pages[0].objects.filter(o => o.def.k === 'button');
    expect(btns.length).toBe(12);
    const enc = encodeFile(doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    const rec = (b: Uint8Array) => readRecords(b).records.filter(r => r.tag === 2310).map(r => Buffer.from(r.data.subarray(12, 16)).toString('hex'));
    expect(rec(enc.bytes)).toEqual(rec(bytes));
  });
  it('移动按钮 4 档速度 × 最终/初始位置（原版样本 mv01：B=速度序号，u32@16=初始）', () => {
    if (!have || !existsSync(join(FIX, 'mv01-speeds.gsp'))) return;
    const bytes = new Uint8Array(readFileSync(join(FIX, 'mv01-speeds.gsp')));
    const doc = decodeFile(bytes, 'mv01').doc;
    const mv = doc.pages[0].objects.filter(o => o.def.k === 'button' && o.def.action.type === 'move');
    expect(mv.length).toBe(8);
    const enc = encodeFile(doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    const rec = (b: Uint8Array) => readRecords(b).records.filter(r => r.tag === 2310).map(r => Buffer.from(r.data.subarray(12, 20)).toString('hex'));
    expect(rec(enc.bytes)).toEqual(rec(bytes));
  });
  it('滚动到窗口中央、链接到页面的按钮（原版样本 lb01）逐字节往返', () => {
    if (!have || !existsSync(join(FIX, 'lb01-scroll-link.gsp'))) return;
    const bytes = new Uint8Array(readFileSync(join(FIX, 'lb01-scroll-link.gsp')));
    const doc = decodeFile(bytes, 'lb01').doc;
    const acts = doc.pages.flatMap(p => p.objects).flatMap(o => (o.def.k === 'button' ? [o.def.action] : []));
    expect(acts.map(a => a.type + (a.type === 'scroll' ? ':' + a.where : a.type === 'link' ? ':' + a.page : ''))).toEqual(['scroll:center', 'scroll:topleft', 'link:1']);
    const enc = encodeFile(doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    const rec = (b: Uint8Array) => readRecords(b).records.filter(r => r.tag === 2310).map(r => Buffer.from(r.data).toString('hex'));
    expect(rec(enc.bytes)).toEqual(rec(bytes));
  });
  it('动画按钮“只播放一次”（原版样本 on01：2003 偏移 6 的 u16 的 0x8000 位）', () => {
    if (!have || !existsSync(join(FIX, 'on01.gsp'))) return;
    const bytes = new Uint8Array(readFileSync(join(FIX, 'on01.gsp')));
    const doc = decodeFile(bytes, 'on01').doc;
    const acts = doc.pages[0].objects.flatMap(o => (o.def.k === 'button' && o.def.action.type === 'animate' ? [o.def.action] : []));
    expect(acts.map(a => !!a.once)).toEqual([false, true]);
    const enc = encodeFile(doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    const rec = (b: Uint8Array) => readRecords(b).records.filter(r => r.tag === 2003 && r.data.length === 36).map(r => Buffer.from(r.data).toString('hex'));
    expect(rec(enc.bytes)).toEqual(rec(bytes));
  });
  it('文本样式：粗体/斜体/下划线/字号/字体名/16 种颜色（原版样本 ts01、tc01）', () => {
    if (!have || !existsSync(join(FIX, 'ts01-styles.gsp')) || !existsSync(join(FIX, 'tc01-colors.gsp'))) return;
    const fonts = (f: string) => decodeFile(new Uint8Array(readFileSync(join(FIX, f + '.gsp'))), f).doc.pages[0].objects.flatMap(o => (o.def.k === 'text' ? [o.def.font] : []));
    const ts = fonts('ts01-styles');
    // 采集脚本 real_textstyle.py 依次切换粗体、斜体、下划线、字号、字体，新文本沿用上一次的样式：本页样式表（2008 指向的 1203 项）
    // 是对象的基础样式，<S…> 只记录这次切换的属性，所以样式逐个累加。
    expect(ts.map(f => [f.bold, f.italic, f.underline, f.size, f.name])).toEqual([[true, false, false, 16, 'Times New Roman'], [true, true, false, 16, 'Times New Roman'], [true, true, true, 16, 'Times New Roman'], [true, true, true, 24, 'Times New Roman'], [true, true, true, 24, 'Arial']]);
    const tc = fonts('tc01-colors').map(f => f.color);
    expect(tc.slice(0, 9)).toEqual(['#000000', '#ff0000', '#ff8000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#8a66d9']);
    expect(tc.slice(9)).toEqual(['#800080', '#008000', '#000080', '#800000', '#c0854a', '#c0c0c0', '#808080']);
    // 再写出、再读回，字体不变
    for (const f of ['ts01-styles', 'tc01-colors']) {
      const doc = decodeFile(new Uint8Array(readFileSync(join(FIX, f + '.gsp'))), f).doc;
      const enc = encodeFile(doc, undefined);
      expect(enc.ok, f).toBe(true);
      if (enc.ok) expect(decodeFile(enc.bytes, f).doc.pages[0].objects.flatMap(o => (o.def.k === 'text' ? [o.def.font] : []))).toEqual(fonts(f));
    }
  });
  it('系列按钮：同时/依序、开始前执行、执行后停止、持续时间、暂停（原版样本 se01）逐字节往返', () => {
    if (!have || !existsSync(join(FIX, 'se01-series.gsp'))) return;
    const bytes = new Uint8Array(readFileSync(join(FIX, 'se01-series.gsp')));
    const doc = decodeFile(bytes, 'se01').doc;
    const ser = doc.pages[0].objects.flatMap(o => (o.def.k === 'button' && o.def.action.type === 'series' ? [o.def.action] : []));
    expect(ser.length).toBe(6);
    expect(ser.map(a => [a.mode, !!a.deselect, !!a.stopAnim, !!a.clearTraces, a.after ?? 'last', a.seconds ?? 0])).toEqual([['together', false, false, false, 'last', 0], ['seq', false, false, false, 'last', 0], ['together', true, true, true, 'last', 0], ['together', false, false, false, 'first', 0], ['together', false, false, false, 'duration', 3], ['seq', false, false, false, 'last', 2]]);
    const enc = encodeFile(doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    const rec = (b: Uint8Array) => readRecords(b).records.filter(r => r.tag === 2310).map(r => Buffer.from(r.data).toString('hex'));
    expect(rec(enc.bytes)).toEqual(rec(bytes));
  });
  it('轨迹上的点、函数图像上的点（原版样本 pp01：真实鼠标点在曲线上）', () => {
    if (!have || !existsSync(join(FIX, 'pp01-pathpoints.gsp'))) return;
    const doc = decodeFile(new Uint8Array(readFileSync(join(FIX, 'pp01-pathpoints.gsp'))), 'pp01').doc, pg = doc.pages[0], res = evaluatePage(pg);
    const onloc = pg.objects.filter(o => o.def.k === 'onpath' && pg.objects.find(x => x.id === (o.def as { path: number }).path)?.def.k === 'locus');
    const onplot = pg.objects.filter(o => o.def.k === 'onpath' && pg.objects.find(x => x.id === (o.def as { path: number }).path)?.def.k === 'plot');
    expect([onloc.length, onplot.length]).toEqual([3, 2]);
    // 轨迹是圆心 (675,500)、半径 75 的圆（物理像素，页面坐标 ÷1.5），点在 -60°、120°、30°
    onloc.forEach((o, i) => { const s = res.get(o.id)?.shape as { p: { x: number; y: number } }, a = (([-60, 120, 30][i]) * Math.PI) / 180; expect(Math.hypot(s.p.x - (450 + 50 * Math.cos(a)), s.p.y - (333.33 - 50 * Math.sin(a)))).toBeLessThan(2); });
    onplot.forEach((o, i) => { const s = res.get(o.id)?.shape as { p: { x: number; y: number } }; expect(Number.isFinite(s.p.x)).toBe(true); void i; });
    const enc = encodeFile(doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (!enc.ok) return;
    const rec = (b: Uint8Array) => readRecords(b).records.filter(r => r.tag === 2003 && r.data.length === 12 && r.data[2] !== 0 && (r.data[2] === 42 || r.data[2] === 58)).map(r => Buffer.from(r.data).toString('hex'));
    expect(rec(enc.bytes)).toEqual(rec(new Uint8Array(readFileSync(join(FIX, 'pp01-pathpoints.gsp')))));
  });
  it('绘制点 (x, y)：固定坐标（方法 67）与取自数值（方法 69）（原版样本 px01、px02）', () => {
    if (!have || !existsSync(join(FIX, 'px01-plotxy.gsp')) || !existsSync(join(FIX, 'px02-plotxy-vals.gsp'))) return;
    const kinds = (f: string) => decodeFile(new Uint8Array(readFileSync(join(FIX, f + '.gsp'))), f).doc.pages[0].objects.map(o => o.def.k);
    expect(kinds('px01-plotxy')).toContain('plotfix');
    expect(kinds('px02-plotxy-vals')).toContain('plotxy');
    const d1 = decodeFile(new Uint8Array(readFileSync(join(FIX, 'px01-plotxy.gsp'))), 'px01').doc.pages[0], r1 = evaluatePage(d1);
    const pf = d1.objects.find(o => o.def.k === 'plotfix')!;
    expect(Number.isFinite((r1.get(pf.id)?.shape as { p: { x: number } }).p.x)).toBe(true);
    for (const f of ['px01-plotxy', 'px02-plotxy-vals', 'pv01-pointval']) {
      const bytes = new Uint8Array(readFileSync(join(FIX, f + '.gsp')));
      const enc = encodeFile(decodeFile(bytes, f).doc, undefined);
      expect(enc.ok, f).toBe(true);
      if (enc.ok) expect(summary(enc.bytes), f).toEqual(summary(bytes));
    }
  });
  it('缩放：比值由三个点标记（方法 32，|AC|/|AB|，原版样本 r3）', () => {
    if (!have || !existsSync(join(FIX, 'r3-dilate3b.gsp'))) return;
    const bytes = new Uint8Array(readFileSync(join(FIX, 'r3-dilate3b.gsp')));
    const doc = decodeFile(bytes, 'r3').doc, pg = doc.pages[0], res = evaluatePage(pg);
    const dl = pg.objects.find(o => o.def.k === 'dilate')!;
    expect(dl.def.k === 'dilate' && dl.def.ratio.mode === 'marked' && dl.def.ratio.c !== undefined).toBe(true);
    const p = (res.get(dl.id)?.shape as { p: { x: number; y: number } }).p;
    expect(Math.hypot(p.x - 75, p.y - 225)).toBeLessThan(1.5);    // 原版屏幕截图里该点在 (74.8, 225.3)
    const enc = encodeFile(doc, undefined);
    expect(enc.ok, enc.ok ? '' : enc.reason).toBe(true);
    if (enc.ok) expect(summary(enc.bytes)).toEqual(summary(bytes));
  });
  it('附着在点上、含数值的文本（方法 90）往返：偏移、数值引用、文字', () => {
    const S0 = String.fromCharCode(0xe000), S1 = String.fromCharCode(0xe001);
    const st = new Store();
    st.run('x', () => {
      const a = st.add({ k: 'free', x: 100, y: 120 }), pr = st.add({ k: 'param', name: 't', value: 2.5, unit: 'none', showEdit: true }, { at: { x: 10, y: 10 }, label: 't' });
      st.add({ k: 'text', text: `值 = ${S0}0${S1} 米`, at: { x: 0, y: 0 }, off: { x: 15, y: -20 }, anchor: a.id, refs: [pr.id], w: 100, h: 24, font: { name: 'Arial', size: 16, bold: true, italic: false, underline: false, color: '#ff0000' } });
    });
    const enc = encodeFile(st.doc, undefined);
    expect(enc.ok).toBe(false); // 旧测试漏查了文本宽度：当前原版编码不能保留任意宽度。
    if (!enc.ok) expect(enc.unsupported).toContain('pages.0.objects.2.def.w');
    expect(decodeFile(encodeNgsp(st.doc), 'x.ngsp').doc).toEqual(st.doc);
    const back = decodeFile(encodeGsp(st.doc), 'x.gsp').doc.pages[0].objects.find(o => o.def.k === 'text')!.def;
    expect(back.k === 'text' ? [back.text, back.off, back.refs?.length, back.font.name, back.font.bold, back.font.color] : undefined).toEqual([`值 = ${S0}0${S1} 米`, { x: 15, y: -20 }, 1, 'Arial', true, '#ff0000']);
  });
  it('样式、隐藏、追踪、标签往返', () => {
    const st = new Store();
    st.run('x', () => { const a = st.add({ k: 'free', x: 1, y: 2 }, { hidden: true, trace: true, label: 'P', labelShown: true }); a.style.color = '#336699'; a.style.pointSize = 3; });
    const enc = encodeFile(st.doc, undefined); if (!enc.ok) throw new Error(enc.reason);
    const o = decodeFile(enc.bytes, 'x.gsp').doc.pages[0].objects[0];
    expect(o.hidden).toBe(true); expect(o.trace).toBe(true); expect(o.label).toBe('P'); expect(o.labelShown).toBe(true);
    expect(o.style.color).toBe('#336699'); expect(o.style.pointSize).toBe(3);
  });

  it('没有写入依据的对象明确拒绝，不丢弃后继续保存', () => {
    const st = new Store();
    st.run('x', () => { st.add({ k: 'image', data: 'AAAA', mime: 'image/png', at: { x: 0, y: 0 }, w: 50, h: 20 }); });
    const enc = encodeFile(st.doc, undefined);
    expect(enc.ok).toBe(false);
  });

  it('新版课件 .ngsp 完整往返', () => {
    const st = new Store();
    st.run('x', () => { st.add({ k: 'param', name: 't', value: 2, unit: 'none', showEdit: true }, { at: { x: 1, y: 1 } }); });
    const back = decodeFile(encodeNgsp(st.doc), 'a.ngsp');
    expect(back.doc.pages[0].objects[0].def).toEqual(st.page.objects[0].def);
  });

  it('截断或损坏的文件给出错误而不是崩溃', () => {
    const st = new Store();
    st.run('x', () => { st.add({ k: 'free', x: 1, y: 2 }); });
    const enc = encodeFile(st.doc, undefined); if (!enc.ok) throw new Error('x');
    expect(() => decodeFile(enc.bytes.slice(0, enc.bytes.length - 3), 'x.gsp')).toThrow();
    expect(() => decodeFile(new Uint8Array([1, 2, 3, 4, 5]), 'x.gsp')).toThrow();
  });
});

describe('参数、计算、函数（与原版样本逐令牌对照）', () => {
  const get = (f: string) => decodeGsp(new Uint8Array(readFileSync(join(FIX, f)))).doc.pages[0].objects;
  it.skipIf(!have)('参数的数值、单位从令牌读回', () => {
    expect(get('h01-param-7.gsp')[0].def).toMatchObject({ k: 'param', name: 'p', value: 7, unit: 'none' });
    expect(get('h02-param-2p5.gsp')[0].def).toMatchObject({ k: 'param', name: 'q', value: 2.5 });
    expect(get('h03-param-m4.gsp')[0].def).toMatchObject({ k: 'param', name: 'r', value: -4 });
    expect(get('h04-param-12.gsp')[0].def).toMatchObject({ k: 'param', name: 's', value: 12 });
    expect(get('g03-param-angle.gsp')[0].def).toMatchObject({ k: 'param', unit: 'angle' });
    expect(get('g04-param-dist.gsp')[0].def).toMatchObject({ k: 'param', unit: 'distance' });
  });
  it.skipIf(!have)('计算与函数的表达式从令牌读回，写出后令牌一致', () => {
    const calc = get('i01-calc-ops.gsp')[0].def;
    expect(calc.k).toBe('calc');
    const fn = get('i04-func-xx.gsp')[0].def;
    expect(fn.k).toBe('func');
    for (const f of ['i01-calc-ops.gsp', 'i04-func-xx.gsp', 'g06-calc-3x4.gsp', 'g05-func-x1.gsp']) {
      const bytes = new Uint8Array(readFileSync(join(FIX, f)));
      const again = encodeGsp(decodeGsp(bytes).doc);
      const tok = (b: Uint8Array) => { const r = readRecords(b).records.find(x => x.tag === 2311)!; const v = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength); const n = v.getUint16(44, true); return Array.from({ length: n }, (_, k) => v.getUint16(r.data.length - 2 * n + 2 * k, true)); };
      expect(tok(again)).toEqual(tok(bytes));
    }
  });
  it.skipIf(!have)('13 个内置函数（原版真实鼠标采集）：令牌读成函数调用，写回逐令牌一致', () => {
    const bytes = new Uint8Array(readFileSync(join(FIX, 'k-allfuncs.gsp')));
    const doc = decodeGsp(bytes).doc.pages[0].objects;
    expect(doc.map(o => (o.def as { expr: { name: string } }).expr.name)).toEqual(['sin', 'cos', 'tan', 'arcsin', 'arccos', 'arctan', 'abs', 'sqrt', 'ln', 'log', 'sgn', 'round', 'trunc']);
    const again = encodeGsp(decodeGsp(bytes).doc);
    const toks = (b: Uint8Array) => readRecords(b).records.filter(x => x.tag === 2311).map(r => { const v = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength); const n = v.getUint16(44, true); return Array.from({ length: n }, (_, k) => v.getUint16(r.data.length - 2 * n + 2 * k, true)); });
    expect(toks(again)).toEqual(toks(bytes));
  });
  it('带引用的计算和函数往返', () => {
    const st = new Store();
    st.run('x', () => {
      const t = st.add({ k: 'param', name: 't', value: 2.5, unit: 'none', showEdit: true }, { at: { x: 10, y: 10 } });
      const e = { t: 'bin', op: '+', a: { t: 'bin', op: '*', a: { t: 'ref', id: t.id }, b: { t: 'num', v: 3 } }, b: { t: 'neg', a: { t: 'num', v: 1 } } } as const;
      st.add({ k: 'calc', expr: e, unit: 'none' }, { at: { x: 10, y: 40 } });
      st.add({ k: 'func', name: 'f', param: 'x', expr: { t: 'bin', op: '^', a: { t: 'x' }, b: { t: 'num', v: 2 } } }, { label: 'f', at: { x: 10, y: 70 } });
    });
    const enc = encodeFile(st.doc, undefined);
    expect(enc.ok).toBe(true); // 位置写在 2311 头（偏移 12、14），带引用的计算也能保留。
    expect(decodeFile(encodeNgsp(st.doc), 'x.ngsp').doc).toEqual(st.doc);
    const back = decodeFile(encodeGsp(st.doc), 'x.gsp').doc.pages[0].objects;
    expect(JSON.parse(JSON.stringify(back.map(o => o.def)))).toEqual(JSON.parse(JSON.stringify(st.page.objects.map(o => o.def))));
    expect(back[1].at).toEqual({ x: 10, y: 40 });
  });
});
