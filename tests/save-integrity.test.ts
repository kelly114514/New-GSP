import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { localFixture } from './local-fixture';
import { resolve } from 'node:path';
import { decodeDocumentJson, decodeGsp, decodeFile, encodeGsp, encodeFile, encodeNgsp } from '../src/gsp/codec';
import { compareContent, sourceSnapshot } from '../src/gsp/semantic';
import { DEFAULT_DISPLAY, defaultStyle, emptyPage, formatTableCell, newDoc, pageDisplay, type Doc, type Def } from '../src/core/model';
import { readRecords } from '../src/gsp/records';
import { Store } from '../src/core/store';
import { evaluatePage, tableCellOf } from '../src/core/engine';
import { createSystem } from '../src/core/construct';
import { applyDisplay, valueText } from '../src/ui/render';

function pointDoc() {
  const doc = newDoc('保存回归');
  const def: Def = { k: 'free', x: 100, y: 120 };
  doc.pages[0].objects.push({ id: 10, def, style: defaultStyle(def), hidden: false, labelShown: true, label: 'A' });
  doc.pages[0].nextId = 11;
  return doc;
}
function rejectWithoutLoss(doc: Doc, path: string) {
  const saved = encodeFile(doc, undefined);
  expect(saved.ok).toBe(false);
  if (!saved.ok) expect(saved.unsupported).toContain(path);
  expect(decodeFile(encodeNgsp(doc), '完整.ngsp').doc).toEqual(doc);
}

describe('保存完整性与失败保护', () => {
  it('识别失败的表格缓存经过撤消、恢复和新版课件时保留状态', () => {
    const st = new Store();
    const n = st.add({ k: 'param', name: 'n', value: 2, unit: 'none', showEdit: true });
    st.add({ k: 'table', cols: [n.id], rows: [[1], [2]] }, { hidden: true });
    const bytes = encodeGsp(st.doc);
    const table = readRecords(bytes).records.find(r => r.tag === 2317)!;
    const payload = new TextDecoder().decode(table.data.subarray(28));
    const field = payload.indexOf('1.00');
    expect(field).toBeGreaterThanOrEqual(0);
    bytes[table.offset + 8 + 28 + new TextEncoder().encode(payload.slice(0, field)).length] = 88;

    const imported = decodeGsp(bytes), reopened = new Store(imported.doc);
    const rows = (doc: Doc) => {
      const def = doc.pages[0].objects[1].def;
      if (def.k !== 'table') throw new Error('没有读回表格');
      return def.rows;
    };
    expect(rows(reopened.doc)).toEqual([['unrecognized'], [2]]);
    expect(formatTableCell(rows(reopened.doc)[0][0], String)).toBe('无法解析');
    expect(encodeFile(reopened.doc, imported.source)).toMatchObject({ ok: true, bytes });
    expect(encodeFile(reopened.doc, undefined)).toMatchObject({ ok: false, unsupported: ['表格包含无法写入的单元格'] });
    reopened.run('改名', () => { reopened.page.name = '改名后的页面'; });
    reopened.doUndo();
    expect(rows(reopened.doc)).toEqual([['unrecognized'], [2]]);
    expect(decodeFile(encodeNgsp(reopened.doc), '表格.ngsp').doc).toEqual(reopened.doc);
    const old = JSON.stringify(reopened.doc).replace('"unrecognized"', 'null');
    expect(rows(decodeDocumentJson(old))).toEqual([['unrecognized'], [2]]);
    expect(rows(decodeFile(new TextEncoder().encode(`NGSP1\n${old}`), '旧表格.ngsp').doc)).toEqual([['unrecognized'], [2]]);
  });

  it('拒绝没有课件页的损坏文件和当前页越界的新版课件', () => {
    const doc = newDoc();
    const bytes = (value: unknown) => new TextEncoder().encode(`NGSP1\n${JSON.stringify(value)}`);
    expect(() => decodeGsp(new TextEncoder().encode('GSP4'))).toThrow('文件没有课件页或自定义工具');
    for (const malformed of [{ ...doc, pages: [] }, { ...doc, current: 1 }, { ...doc, pages: [null] }]) {
      expect(() => decodeFile(bytes(malformed), '损坏.ngsp')).toThrow('不是有效的新版课件');
    }
  });

  it('原版课件在记录边界截断或缺对象时报告结构不完整', () => {
    const doc = pointDoc();
    doc.pages.push(emptyPage('第二页'));
    const bytes = encodeGsp(doc);
    const records = readRecords(bytes).records;
    const object = records.find(r => r.tag === 2000)!;
    const objectEnd = records.find(r => r.tag === 2007)!;
    const [firstPageEnd, secondPageEnd] = records.filter(r => r.tag === 1001);
    const end = records.at(-1)!;
    const omit = (first: number, last: number) =>
      Uint8Array.from(Buffer.concat([bytes.subarray(0, first), bytes.subarray(last)]));
    for (const bad of [
      bytes.subarray(0, end.offset),
      bytes.subarray(0, firstPageEnd.offset),
      omit(object.offset, objectEnd.offset + objectEnd.raw.length),
      omit(firstPageEnd.offset + firstPageEnd.raw.length, secondPageEnd.offset + secondPageEnd.raw.length),
    ]) {
      expect(readRecords(bad).complete).toBe(true);
      expect(() => decodeGsp(bad)).toThrow('文件结构不完整');
    }
  });

  it('新版课件拒绝重复对象编号并修复过期的分配游标', () => {
    const doc = pointDoc();
    doc.pages.push(emptyPage('第二页'));
    const second = doc.pages[1];
    second.objects.push(structuredClone(doc.pages[0].objects[0]));
    const decoded = decodeFile(encodeNgsp(doc), '编号.ngsp').doc;
    decoded.current = 1;
    const store = new Store(decoded);
    expect(store.add({ k: 'free', x: 3, y: 4 }).id).toBe(11);
    second.objects.push(structuredClone(second.objects[0]));
    expect(() => decodeFile(encodeNgsp(doc), '重复编号.ngsp')).toThrow('不是有效的新版课件');
    expect(() => decodeDocumentJson(JSON.stringify(doc))).toThrow('不是有效的新版课件');
  });

  it('移动多种来源路径点时只改参数记录并保留其它字节', () => {
    const st = new Store();
    const a = st.add({ k: 'free', x: 120, y: 140 }).id;
    const b = st.add({ k: 'free', x: 300, y: 140 }).id;
    const c = st.add({ k: 'free', x: 170, y: 30 }).id;
    const paths = (['seg', 'line', 'ray'] as const).map(k => st.add({ k, a, b }).id);
    const circle = st.add({ k: 'circle', c: a, p: b }).id;
    const arc = st.add({ k: 'arc3', a, b, c }).id;
    const perpendicular = st.add({ k: 'perp', pt: c, line: paths[1] }).id;
    const sys = createSystem(st, { x: 330, y: 300 });
    if (sys.def.k !== 'sys') throw new Error('坐标系');
    const axis = sys.def.axisY;
    const parallel = st.add({ k: 'parallel', pt: c, line: axis }).id;
    const points = [
      ...[...paths, circle, arc, perpendicular].map(path => st.add({ k: 'onpath', path, t: 0.25 })),
      ...[axis, parallel].map(path => st.add({ k: 'onpath', path, t: 50, abs: true })),
    ];
    const base = encodeGsp(st.doc);
    const bytes = new Uint8Array(base.length + 12);
    bytes.set(base.subarray(0, -8));
    bytes.set([4, 0, 0, 0, 48, 35, 0, 0, 42, 0, 0, 0], base.length - 8); // 9008，已知边界，内容未解码
    bytes.set(base.subarray(-8), base.length + 4);
    const input = decodeGsp(bytes);
    const changed = points.map((point, i) => {
      const object = input.doc.pages[0].objects[point.id - 1];
      if (object.def.k !== 'onpath') throw new Error('路径点');
      object.def.t = object.def.abs ? -25 : i === 3 ? -1.2 : 0.75;
      return object.def.t;
    });

    const saved = encodeFile(input.doc, input.source);
    if (!saved.ok) throw new Error(saved.reason);
    const output = decodeGsp(saved.bytes).doc.pages[0];
    points.forEach(({ id }, i) => {
      const def = output.objects[id - 1].def;
      if (def.k !== 'onpath') throw new Error('路径点');
      expect(def.t).toBeCloseTo(changed[i], 10);
    });
    const unchanged = (file: Uint8Array) => readRecords(file).records.map(record =>
      record.tag === 2003 && record.data[0] === 15 ? { tag: record.tag, type: record.data[2] } : record.raw);
    expect(unchanged(saved.bytes)).toEqual(unchanged(bytes));
  });

  it('逐页保存有效背景颜色，并且能只改来源颜色表的背景项', () => {
    const doc = pointDoc();
    doc.settings.display = { ...DEFAULT_DISPLAY, background: '#F0F1F2' };
    doc.pages.push({ ...emptyPage('第二页'), background: '#123456' }, { ...emptyPage('第三页'), background: '#ffffff' });
    const saved = encodeFile(doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    const opened = decodeGsp(saved.bytes);
    expect(opened.doc.pages.map(page => pageDisplay(opened.doc, page).background)).toEqual(['#f0f1f2', '#123456', '#ffffff']);
    expect(compareContent(doc, opened.doc)).toEqual([]);
    opened.doc.pages[1].background = '#ffffff';
    const changed = encodeFile(opened.doc, opened.source);
    if (!changed.ok) throw new Error(changed.reason);
    const reread = decodeGsp(changed.bytes).doc;
    expect(reread.pages.map(page => pageDisplay(reread, page).background)).toEqual(['#f0f1f2', '#ffffff', '#ffffff']);
    const originalRecords = readRecords(saved.bytes).records;
    const differences = readRecords(changed.bytes).records.flatMap((r, i) => {
      const old = originalRecords[i];
      return r.raw.every((value, offset) => value === old.raw[offset]) ? [] : [r.tag, [...r.data]];
    });
    expect(differences).toEqual([10020, [7, 0, 255, 255, 255, 0]]);
    doc.pages[1].background = '无法表示的颜色';
    rejectWithoutLoss(doc, 'pages.1.background');
  });

  it('重编码保留数字页名、参数精度及参数和函数的工具标签', () => {
    const st = new Store();
    st.page.name = '141';
    st.add({ k: 'param', name: 'n', value: 259182.0076495277, unit: 'none', showEdit: true }, { at: { x: 40, y: 40 }, toolLabel: true });
    st.add({ k: 'func', name: 'f', expr: { t: 'x' }, param: 'x' }, { at: { x: 40, y: 80 }, toolLabel: true });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    const back = decodeGsp(saved.bytes).doc;
    expect(compareContent(st.doc, back)).toEqual([]);
    expect(back.pages[0].objects[0].def).toMatchObject({ value: 259182.0076495277 });
  });

  it('旧版课件的 GBK 页名能够读出并以 UTF-8 重编码', () => {
    const doc = pointDoc();
    doc.pages[0].name = 'Page1';
    const bytes = encodeGsp(doc);
    const records = readRecords(bytes).records;
    bytes[records.find(r => r.tag === 900)!.offset + 8] = 4;
    bytes.set([0xc7, 0xf2, 0xcc, 0xe5, 0, 0], records.find(r => r.tag === 1100)!.offset + 8);
    const input = decodeGsp(bytes);
    expect(input.doc.pages[0].name).toBe('球体');
    expect(encodeFile(input.doc, input.source)).toMatchObject({ ok: true, bytes });
    expect(decodeGsp(encodeGsp(input.doc)).doc.pages[0].name).toBe('球体');
  });

  it('十进制小常量重编码后仍是表达式中的单个常量', () => {
    const st = new Store();
    const expr = { t: 'bin', op: '*', a: { t: 'num', v: 1e-11 }, b: { t: 'x' } } as const;
    st.add({ k: 'func', name: 'f', expr, param: 'x' }, { at: { x: 40, y: 80 } });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    expect(decodeGsp(saved.bytes).doc.pages[0].objects[0].def).toMatchObject({ expr });
  });

  it('引用对象的计算和函数使用各自的方法号，计算保留单位类型', () => {
    const st = new Store();
    const angle = st.add({ k: 'param', name: 'a', value: 60, unit: 'angle', showEdit: true }, { at: { x: 30, y: 30 } });
    const length = st.add({ k: 'param', name: 'd', value: 8, unit: 'distance', showEdit: true }, { at: { x: 30, y: 60 } });
    const a = st.add({ k: 'calc', expr: { t: 'ref', id: angle.id }, unit: 'none' }, { at: { x: 30, y: 90 } });
    const b = st.add({ k: 'calc', expr: { t: 'ref', id: length.id }, unit: 'angle' }, { at: { x: 30, y: 120 } });
    st.add({ k: 'func', name: 'f', param: 'x', expr: { t: 'bin', op: '+', a: { t: 'x' }, b: { t: 'ref', id: length.id } } }, { at: { x: 30, y: 150 } });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    const headers = readRecords(saved.bytes).records.filter(r => r.tag === 2000).slice(-3);
    expect(headers.map(r => {
      const header = new DataView(r.data.buffer, r.data.byteOffset, r.data.byteLength);
      return [header.getUint16(0, true), header.getUint16(8, true)];
    })).toEqual([[48, 51], [48, 49], [71, 57]]);
    const back = new Store(decodeGsp(saved.bytes).doc);
    expect(back.results.get(a.id)?.shape).toEqual({ k: 'num', q: { v: 60, u: 'angle' } });
    expect(back.results.get(b.id)?.shape).toEqual({ k: 'num', q: { v: 8, u: 'distance' } });
  });

  it('重编码保留普通表格的标签', () => {
    const st = new Store();
    const n = st.add({ k: 'param', name: 'n', value: 2, unit: 'none', showEdit: true }, { at: { x: 30, y: 30 } });
    st.add({ k: 'table', cols: [n.id], rows: [[1], [2]] }, { at: { x: 30, y: 60 }, label: 'T[1]' });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    expect(decodeGsp(saved.bytes).doc.pages[0].objects[1].label).toBe('T[1]');
  });

  it('给来源轨迹显示标签时保留原采样记录，隐藏后保留已分配编号', () => {
    const st = new Store();
    const a = st.add({ k: 'free', x: 120, y: 140 }).id;
    const b = st.add({ k: 'free', x: 300, y: 140 }).id;
    const segment = st.add({ k: 'seg', a, b }).id;
    const driver = st.add({ k: 'onpath', path: segment, t: 0.5 }).id;
    const product = st.add({ k: 'translate', src: driver, by: { mode: 'rect', dx: 0, dy: 40 } }).id;
    const locus = st.add({ k: 'locus', driver, out: product, samples: 50 }).id;
    const bytes = encodeGsp(st.doc);
    const inputSampling = readRecords(bytes).records.find(r => r.tag === 2306)!;
    bytes[inputSampling.offset + 8 + 24] = 0x5c;

    const input = decodeGsp(bytes);
    const loaded = new Store(input.doc);
    loaded.showLabel(a, true);
    loaded.showLabel(locus, true);
    const saved = encodeFile(loaded.doc, input.source);
    if (!saved.ok) throw new Error(saved.reason);
    const sampling = (file: Uint8Array) => readRecords(file).records.find(r => r.tag === 2306)?.data;
    expect(sampling(saved.bytes)).toEqual(sampling(bytes));
    const firstObject = readRecords(saved.bytes).records.map(r => r.tag);
    expect(firstObject.slice(firstObject.indexOf(2000), firstObject.indexOf(2007) + 1)).toEqual([2000, 2005, 2008, 2201, 2007]);

    const reopened = decodeGsp(saved.bytes);
    const hidden = new Store(reopened.doc);
    expect(hidden.get(locus)).toMatchObject({ label: 'L[1]', labelShown: true });
    hidden.showLabel(locus, false);
    const savedHidden = encodeFile(hidden.doc, reopened.source);
    if (!savedHidden.ok) throw new Error(savedHidden.reason);
    const page = decodeGsp(savedHidden.bytes).doc.pages[0];
    expect(page.objects.at(-1)).toMatchObject({ label: 'L[1]', labelShown: false });
    expect(page.labelCounters).toEqual({ locus: 1 });
    expect(sampling(savedHidden.bytes)).toEqual(sampling(bytes));
  });

  it('坐标对与数值能存入同一表格，历史行和末行都保留', () => {
    const st = new Store();
    const sys = createSystem(st, { x: 100, y: 100 });
    const point = st.add({ k: 'free', x: 48, y: 135 }, { label: 'P' });
    const coords = st.add({ k: 'measure', m: 'coords', refs: [point.id, sys.id] }, { at: { x: 20, y: 40 } });
    const n = st.add({ k: 'param', name: 'n', value: 2, unit: 'none', showEdit: true }, { at: { x: 20, y: 65 } });
    const last = tableCellOf(st.results.get(coords.id)?.shape, 2);
    expect(Array.isArray(last)).toBe(true);
    const table = st.add({ k: 'table', cols: [coords.id, n.id], rows: [[[-1.23, 4.56], 7], [last, 2]] }, { at: { x: 200, y: 40 } });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    expect(decodeGsp(saved.bytes).doc.pages[0].objects.at(-1)?.def).toEqual(table.def);
  });

  it('无定义的坐标度量保留来源缓存，交点恢复后写入新坐标', () => {
    const st = new Store();
    const [a, b, c, d] = [[80, 100], [220, 100], [150, 40], [150, 180]].map(([x, y]) => st.add({ k: 'free', x, y }));
    const line1 = st.add({ k: 'line', a: a.id, b: b.id });
    const line2 = st.add({ k: 'line', a: c.id, b: d.id });
    const point = st.add({ k: 'inter', a: line1.id, b: line2.id, branch: 0 }, { label: 'P' });
    const sys = createSystem(st, { x: 120, y: 170 });
    const measure = st.add({ k: 'measure', m: 'coords', refs: [point.id, sys.id] }, { at: { x: 225, y: 80 }, hidden: true });
    const write = (doc: Doc) => {
      const saved = encodeFile(doc, undefined);
      if (!saved.ok) throw new Error(saved.reason);
      return saved.bytes;
    };
    const markup = (bytes: Uint8Array) => {
      const record = readRecords(bytes).records.find(r => r.tag === 2300)!;
      const size = new DataView(record.data.buffer, record.data.byteOffset, record.data.byteLength).getUint16(16, true);
      return new TextDecoder().decode(record.data.subarray(18, 18 + size));
    };

    const initial = write(st.doc);
    const reopened = new Store(decodeGsp(initial).doc);
    reopened.moveFree(d.id, 220, 40);
    expect(reopened.results.get(measure.id)?.status).toBe('undefined');
    const cached = decodeFile(encodeNgsp(reopened.doc), '缓存.ngsp').doc;
    expect(markup(write(cached))).toBe(markup(initial));
    const withFontReference = structuredClone(cached);
    withFontReference.pages[0].objects.find(o => o.id === measure.id)!.src = { coordinateCache: '<SP1<T1xP>>' };
    expect(encodeFile(withFontReference, undefined)).toMatchObject({ ok: false, unsupported: ['坐标度量的来源缓存尚不能完整写回'] });

    st.moveFree(d.id, 220, 40);
    expect(markup(write(st.doc))).toBe("<T''>");
    const restored = new Store(cached);
    restored.moveFree(d.id, 260, 180);
    expect(restored.results.get(measure.id)?.shape).toMatchObject({ k: 'coords' });
    const updated = markup(write(restored.doc));
    expect(updated).toContain('<T4x2.04>');
    expect(updated).not.toBe(markup(initial));
  });

  it('表格保留有向角及特殊数值，只有可见表格要求末行与当前值一致', () => {
    const st = new Store();
    st.page.display = { angleUnit: 'dir' };
    const den = st.add({ k: 'param', name: 'd', value: 0, unit: 'none', showEdit: true }, { at: { x: 10, y: 10 } });
    const values = [1, -1, 0].map((v, i) => {
      const magnitude = { t: 'num', v: Math.abs(v) } as const;
      const a = v < 0 ? { t: 'neg', a: magnitude } as const : magnitude;
      return st.add({ k: 'calc', unit: 'none', expr: { t: 'bin', op: '/', a, b: { t: 'ref', id: den.id } } }, { at: { x: 10, y: 40 + 24 * i } });
    });
    const angle = st.add({ k: 'param', name: 'a', value: 270, unit: 'angle', showEdit: true }, { at: { x: 10, y: 120 } });
    const cols = [...values, angle].map(o => o.id);
    const results = evaluatePage(st.page, undefined, undefined, { angleUnit: 'dir' });
    const last = cols.map(id => tableCellOf(results.get(id)?.shape, 2));
    expect(last).toEqual(['positive-infinity', 'negative-infinity', 'undefined', 270]);
    const table = st.add({ k: 'table', cols, rows: [[7, 'undefined', 'positive-infinity', 15], last] }, { at: { x: 40, y: 160 } });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    expect(decodeGsp(saved.bytes).doc.pages[0].objects.at(-1)?.def).toEqual(table.def);
    expect(decodeFile(encodeNgsp(st.doc), '表格.ngsp').doc.pages[0].objects.at(-1)?.def).toEqual(table.def);
    st.update(table.id, { ...table.def, k: 'table', cols, rows: [[0, 'negative-infinity', 'undefined', 270]] });
    expect(encodeFile(st.doc, undefined)).toMatchObject({ ok: false, unsupported: ['原版会重算与当前列值不同的表格最后一行'] });
    st.get(table.id)!.hidden = true;
    const hidden = encodeFile(st.doc, undefined);
    if (!hidden.ok) throw new Error(hidden.reason);
    expect(decodeGsp(hidden.bytes).doc.pages[0].objects.at(-1)).toMatchObject({
      hidden: true, def: { k: 'table', cols, rows: [[0, 'negative-infinity', 'undefined', 270]] },
    });
  });

  it('隐藏表格保留说明文字快照和带下标的表头，拒绝含对象引用的快照', () => {
    const st = new Store();
    const number = st.add({ k: 'param', name: 'n', value: 5, unit: 'none', showEdit: true }, { at: { x: 50, y: 30 } });
    const text = st.add({ k: 'text', text: '当前值', at: { x: 50, y: 55 }, w: 80, h: 24,
      font: { name: 'Arial', size: 18, bold: false, italic: false, underline: false, color: '#000000' } });
    const snapshot = { text: '²旧值', markup: '<VL<H<+<0><T1x2>><T6x旧值>>>' };
    const def = { k: 'table' as const, cols: [number.id, text.id], rows: [[2, snapshot]],
      textHeaders: [null, { text: 't₁', markup: '<-<T1xt><T1x1>>' }] };
    const table = st.add(def, { hidden: true, at: { x: 50, y: 90 } });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    expect(decodeGsp(saved.bytes).doc.pages[0].objects.at(-1)).toMatchObject({ hidden: true, def });
    st.update(table.id, { ...def, rows: [[2, { ...snapshot, markup: '<?x1>' }]] });
    expect(encodeFile(st.doc, undefined)).toMatchObject({ ok: false, unsupported: ['表格包含无法写入的说明文字'] });
  });

  it('较长的轨迹依赖链不会写入采样标志位', () => {
    const st = new Store();
    const a = st.add({ k: 'free', x: 30, y: 30 }).id, b = st.add({ k: 'free', x: 130, y: 30 }).id;
    const seg = st.add({ k: 'seg', a, b }).id;
    const driver = st.add({ k: 'onpath', path: seg, t: 0.5 }).id;
    let out = driver;
    for (let i = 0; i < 14; i++) {
      const chord = st.add({ k: 'seg', a: out, b }).id;
      out = st.add({ k: 'mid', seg: chord }).id;
    }
    st.add({ k: 'locus', driver, out, samples: 40 });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    const record = readRecords(saved.bytes).records.find(r => r.tag === 2306);
    expect(record).toBeDefined();
    if (!record) throw new Error('缺轨迹采样记录');
    expect(new DataView(record.data.buffer, record.data.byteOffset, record.data.byteLength).getUint16(20, true)).toBe(4);
  });

  it('圆心弧和弧内区域的变换保留几何类型与填充透明度', () => {
    const st = new Store();
    const c = st.add({ k: 'free', x: 160, y: 160 }).id;
    const a = st.add({ k: 'free', x: 230, y: 160 }).id;
    const b = st.add({ k: 'free', x: 160, y: 90 }).id;
    const arc = st.add({ k: 'arc-center', c, a, b }).id;
    const sector = st.add({ k: 'arc-int', arc, mode: 'sector' }).id;
    const segment = st.add({ k: 'arc-int', arc, mode: 'segment' }).id;
    const bisector = st.add({ k: 'bisect', a, v: c, b }).id;
    const alpha = 191 / 255;
    const images = [arc, sector, segment, bisector].map(src => st.add({
      k: 'rotate', src, center: c, angle: { mode: 'fixed', deg: 90 },
    }, { style: { color: '#447722', width: 3, dash: 'dash', pointSize: 1, fillAlpha: alpha } }).id);

    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw Error(saved.reason);
    const headers = readRecords(saved.bytes).records.filter(r => r.tag === 2000).slice(-images.length);
    expect(headers.map(r => [r.data[6], r.data[8]])).toEqual([[12, 67], [13, 68], [13, 69], [2, 13]]);
    const reopened = new Store(decodeGsp(saved.bytes).doc);
    expect(reopened.get(images[1])?.style.fillAlpha).toBe(alpha);
    expect(reopened.get(images[2])?.style.fillAlpha).toBe(alpha);
    reopened.moveFree(a, 250, 160);
    expect(reopened.results.get(images[1])?.shape).toMatchObject({ k: 'sector', segment: false, r: 90 });
    expect(reopened.results.get(images[2])?.shape).toMatchObject({ k: 'sector', segment: true, r: 90 });
  });

  it('圆心弧按角度参数和角标平移、按角标旋转（方法 23/26/119）可无损写出并读回', () => {
    const st = new Store();
    const c = st.add({ k: 'free', x: 200, y: 200 }).id;
    const a = st.add({ k: 'free', x: 280, y: 200 }).id;
    const b = st.add({ k: 'free', x: 200, y: 120 }).id;
    const arc = st.add({ k: 'arc-center', c, a, b }).id;
    const seg = st.add({ k: 'seg', a: c, b: a }).id;
    const dist = st.add({ k: 'measure', m: 'length', refs: [seg] }, { at: { x: 20, y: 20 } }).id;
    const theta = st.add({ k: 'param', name: 'theta', value: 45, unit: 'angle', showEdit: true }, { at: { x: 20, y: 50 } }).id;
    const mark = st.add({ k: 'angle-mark', a, v: c, b, count: 1, mode: 'minor',
      appearance: { size: 2, flags: 0, reserved: 0, fill: 0xfefefe } }).id;
    const t23 = st.add({ k: 'translate', src: arc, by: { mode: 'polar', dist: { fixed: 2 }, angle: { m: theta } } }).id;
    const t26 = st.add({ k: 'translate', src: arc, by: { mode: 'polar', dist: { m: dist }, angle: { m: theta } } }).id;
    const r119 = st.add({ k: 'rotate', src: arc, center: c, angle: { mode: 'mark', m: mark } }).id;
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw Error(saved.reason);
    const headers = readRecords(saved.bytes).records.filter(r => r.tag === 2000).slice(-3);
    expect(headers.map(r => [r.data[0], r.data[6], r.data[8]])).toEqual([[23, 12, 67], [26, 12, 67], [119, 12, 67]]);
    const reopened = new Store(decodeGsp(saved.bytes).doc);
    expect(reopened.get(t23)?.def).toMatchObject({ k: 'translate', by: { mode: 'polar', dist: { fixed: 2 }, angle: { m: theta } } });
    expect(reopened.get(t26)?.def).toMatchObject({ k: 'translate', by: { mode: 'polar', dist: { m: dist }, angle: { m: theta } } });
    expect(reopened.get(r119)?.def).toMatchObject({ k: 'rotate', center: c, angle: { mode: 'mark', m: mark } });
    expect(reopened.results.get(t23)?.shape?.k).toBe('arc');
    expect(reopened.results.get(t26)?.shape?.k).toBe('arc');
    expect(reopened.results.get(r119)?.shape?.k).toBe('arc');
  });

  it('9000 记录保存普通对象的选中顺序，清空选择时删除记录', () => {
    const doc = pointDoc();
    doc.pages[0].savedSelection = [10];
    const bytes = encodeGsp(doc);
    const opened = decodeGsp(bytes);
    expect(encodeFile(opened.doc, opened.source)).toMatchObject({ ok: true, bytes });
    expect(opened.doc.pages[0].savedSelection).toEqual([1]);
    delete opened.doc.pages[0].savedSelection;
    const saved = encodeFile(opened.doc, opened.source);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(readRecords(saved.bytes).records.some(r => r.tag === 9000)).toBe(false);
    expect(decodeGsp(saved.bytes).doc.pages[0].savedSelection).toBeUndefined();
  });
  it('旋转图片的完整仿射矩阵往返，导函数来源不能静默降级', () => {
    const doc = newDoc('图片');
    const image: Def = { k: 'image', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSxkAAAAASUVORK5CYII=', mime: 'image/png', at: { x: 70, y: 30 }, w: 30, h: 40, affine: [0, -30, 100, 40, 0, 30] };
    doc.pages[0].objects.push({ id: 1, def: image, style: defaultStyle(image), hidden: false, labelShown: false });
    expect(decodeGsp(encodeGsp(doc)).doc.pages[0].objects[0].def).toEqual(image);
    const f: Def = { k: 'func', name: 'f', param: 'x', expr: { t: 'x' }, derivativeOf: 1 };
    doc.pages[0].objects.push({ id: 2, def: f, style: defaultStyle(f), hidden: false, labelShown: false });
    expect(() => encodeGsp(doc)).toThrow('保留来源关系的导函数');
  });
  it('可编辑导入文件未修改时原样另存，改名及切换视图也不重编码', () => {
    const bytes = encodeGsp(pointDoc()), imported = decodeGsp(bytes);
    imported.doc.name = '另一个文件名';
    imported.doc.pages[0].scroll = { x: 200, y: 100 };
    const saved = encodeFile(imported.doc, imported.source);
    expect(saved.ok).toBe(true);
    if (saved.ok) expect(saved.bytes).toEqual(bytes);
  });
  it('新版来源保存时所在页和滚动位置不会阻止结构修改', () => {
    const doc = pointDoc();
    doc.pages.push({ ...emptyPage('第二页'), scroll: { x: 150, y: -75 } });
    doc.current = 1;
    const first = encodeFile(doc, undefined);
    if (!first.ok) throw new Error(first.reason);
    const opened = decodeGsp(first.bytes);
    expect(opened.doc.current).toBe(1);
    expect(opened.doc.pages[1].scroll).toEqual({ x: 150, y: -75 });
    for (const [original, source] of [[doc, first.source], [opened.doc, opened.source]] as const) {
      const store = new Store(original);
      store.add({ k: 'free', x: 500, y: 200 });
      const saved = encodeFile(store.doc, source);
      if (!saved.ok) throw new Error(saved.reason);
      const again = decodeGsp(saved.bytes);
      expect(again.doc.current).toBe(1);
      expect(again.doc.pages[1].scroll).toEqual({ x: 150, y: -75 });
      expect(again.doc.pages[1].objects.map(o => o.def)).toEqual([{ k: 'free', x: 500, y: 200 }]);
    }
  });
  it('修改不复用旧字节，撤销至导入内容后恢复原样输出', () => {
    const bytes = encodeGsp(pointDoc()), imported = decodeGsp(bytes);
    const def = imported.doc.pages[0].objects[0].def;
    if (def.k !== 'free') throw new Error('点');
    def.x += 20;
    const saved = encodeFile(imported.doc, imported.source);
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.bytes).not.toEqual(bytes);
      expect(decodeGsp(saved.bytes).doc.pages[0].objects[0].def).toEqual(def);
      expect(encodeFile(imported.doc, saved.source)).toMatchObject({ ok: true, bytes: saved.bytes });
    }
    def.x -= 20;
    expect(encodeFile(imported.doc, imported.source)).toMatchObject({ ok: true, bytes });
  });
  it('只读来源也校验快照，意外修改不能用旧字节冒充已保存', () => {
    const imported = decodeGsp(encodeGsp(pointDoc()));
    imported.source.protectedReason = '测试只读保护';
    expect(encodeFile(imported.doc, imported.source).ok).toBe(true);
    imported.doc.pages[0].objects[0].label = '修改';
    expect(encodeFile(imported.doc, imported.source).ok).toBe(false);
  });
  it('模型外记录保留：已知定长字段可编辑，其它变化转存新版格式', () => {
    const plain = encodeGsp(pointDoc());
    const extra = new Uint8Array(12), v = new DataView(extra.buffer);
    v.setUint32(0, 4, true); v.setUint32(4, 9008, true); v.setUint32(8, 42, true);
    const bytes = new Uint8Array(plain.length + extra.length);
    bytes.set(plain.subarray(0, plain.length - 8));
    bytes.set(extra, plain.length - 8); bytes.set(plain.subarray(plain.length - 8), plain.length - 8 + extra.length);
    const imported = decodeGsp(bytes);
    expect(encodeFile(imported.doc, imported.source)).toMatchObject({ ok: true, bytes });
    const point = imported.doc.pages[0].objects[0];
    if (point.def.k !== 'free') throw new Error('点');
    point.def.x += 10; point.style.color = '#123456';
    point.labelDx = 47; point.labelDy = -19;
    const moved = encodeFile(imported.doc, imported.source);
    expect(moved.ok).toBe(true);
    if (!moved.ok) throw new Error(moved.reason);
    expect(decodeGsp(moved.bytes).doc.pages[0].objects[0]).toMatchObject({ def: { x: 110 }, style: { color: '#123456' }, labelDx: 47, labelDy: -19 });
    expect(moved.bytes.slice(-20, -8)).toEqual(extra); // 未理解的记录逐字节保留
    const record = readRecords(bytes).records.find(r => r.tag === 2005)!;
    const oldLabel = Uint8Array.from(record.data), labelView = new DataView(oldLabel.buffer);
    labelView.setInt16(6, 49, true); labelView.setInt16(8, -20, true);
    expect(readRecords(moved.bytes).records.find(r => r.tag === 2005)?.data).toEqual(oldLabel);
    point.labelDx = 6; point.labelDy = 6;
    const restored = encodeFile(imported.doc, moved.source);
    if (!restored.ok) throw new Error(restored.reason);
    expect(readRecords(restored.bytes).records.find(r => r.tag === 2005)?.data).toEqual(record.data);
    imported.doc.pages[0].objects[0].label = '新标签';
    expect(encodeFile(imported.doc, imported.source)).toMatchObject({ ok: false, unsupported: ['来源课件含有尚不能确认完整保留的格式信息'] });
    expect(decodeFile(encodeNgsp(imported.doc), '修改.ngsp').doc).toEqual(imported.doc);
  });
  it('编辑可完整识别的来源文本时保留其它原版记录', () => {
    const doc = newDoc('文字'), font = { name: 'Times New Roman', size: 16, bold: false, italic: false, underline: false, color: '#000000' };
    const def: Def = { k: 'text', text: 'old', at: { x: 100, y: 120 }, w: 100, h: 30, font };
    doc.pages[0].objects.push({ id: 1, def, style: defaultStyle(def), hidden: false, labelShown: false });
    const plain = encodeGsp(doc), extra = new Uint8Array(12), v = new DataView(extra.buffer);
    v.setUint32(0, 4, true); v.setUint32(4, 9008, true); v.setUint32(8, 42, true);
    const bytes = new Uint8Array(plain.length + extra.length);
    bytes.set(plain.subarray(0, plain.length - 8)); bytes.set(extra, plain.length - 8); bytes.set(plain.subarray(plain.length - 8), plain.length - 8 + extra.length);
    const imported = decodeGsp(bytes), text = imported.doc.pages[0].objects[0].def;
    if (text.k !== 'text') throw Error('文字');
    text.text = '蓝红'; text.runs = [{ text: '蓝', font: { ...font, color: '#0000ff' } }, { text: '红', font: { ...font, bold: true, color: '#ff0000' } }];
    text.at = { x: 130, y: 140 }; text.w = 120; text.h = 40;
    const result = encodeFile(imported.doc, imported.source);
    if (!result.ok) throw Error(result.reason);
    expect(decodeGsp(result.bytes).doc.pages[0].objects[0].def).toEqual(text);
    const untouched = (data: Uint8Array) => readRecords(data).records.filter(r => r.tag !== 2300 && r.tag !== 2200).map(r => r.raw);
    expect(untouched(result.bytes)).toEqual(untouched(bytes));
  });
  it('来源文本含未知标记、旧容器、非 UTF-8 或无法保留的非零尾字节时拒绝覆盖', () => {
    const doc = newDoc('文字'), font = { name: 'Times New Roman', size: 16, bold: false, italic: false, underline: false, color: '#000000' };
    const def: Def = { k: 'text', text: 'old', at: { x: 100, y: 120 }, w: 100, h: 30, font };
    doc.pages[0].objects.push({ id: 1, def, style: defaultStyle(def), hidden: false, labelShown: false });
    for (const kind of ['markup', 'tail', 'legacy', 'encoding'] as const) {
      const bytes = Uint8Array.from(encodeGsp(doc)), record = readRecords(bytes).records.find(r => r.tag === 2300)!;
      const view = new DataView(record.data.buffer, record.data.byteOffset, record.data.byteLength), n = view.getUint16(16, true);
      if (kind === 'markup') {
        const payload = new TextDecoder().decode(record.data.subarray(18, 18 + n)), at = payload.indexOf('<VL');
        if (at < 0) throw Error('缺少文本容器');
        bytes[record.offset + 8 + 18 + at + 2] = 81; // VL → VQ：读取器可展开，但该标记的含义未经验证。
      } else if (kind === 'tail') bytes[record.offset + 8 + record.data.length - 1] = 7;
      else if (kind === 'legacy') {
        const sig = readRecords(bytes).records.find(r => r.tag === 900)!; bytes[sig.offset + 8] = 4;
      } else {
        const payload = record.data.subarray(18, 18 + n), start = new TextDecoder().decode(payload).indexOf('old');
        if (start < 0) throw Error('缺少文字');
        bytes[record.offset + 8 + 18 + start] = 0xff;
      }
      const imported = decodeGsp(bytes), text = imported.doc.pages[0].objects[0].def;
      if (text.k !== 'text') throw Error('文字');
      text.text = '蓝红'; text.runs = [{ text: '蓝', font: { ...font, color: '#0000ff' } }, { text: '红', font: { ...font, bold: true, color: '#ff0000' } }];
      expect(encodeFile(imported.doc, imported.source).ok).toBe(false);
      expect(decodeFile(encodeNgsp(imported.doc), '完整.ngsp').doc).toEqual(imported.doc);
      const moved = decodeGsp(bytes), movedText = moved.doc.pages[0].objects[0].def;
      if (movedText.k !== 'text') throw Error('文字');
      movedText.at.x += 10;
      expect(encodeFile(moved.doc, moved.source).ok).toBe(false);
    }
  });
  it('点的标签偏移写入 2005 偏移 6、8 的两个 i16（原版记录的位置），读回一致', () => {
    const doc = pointDoc();
    doc.pages[0].objects[0].labelDx = 78;
    doc.pages[0].objects[0].labelDy = 59;
    const encoded = encodeFile(doc, undefined);
    if (!encoded.ok) throw new Error(encoded.reason);
    expect(compareContent(doc, decodeGsp(encoded.bytes).doc)).toEqual([]);
  });
  it('显示设置和纸型不能写成原版格式时拒绝', () => {
    const doc = pointDoc();
    doc.settings.display = { angleUnit: 'deg', anglePrec: 4, distUnit: 'cm', distPrec: 3, otherPrec: 5, background: '#ffff00', selected: '#112233', mathItalic: true };
    rejectWithoutLoss(doc, 'settings.display');
    delete doc.settings.display;
    doc.paper.landscape = true;
    rejectWithoutLoss(doc, 'paper.landscape');
  });
  it('来源标记不能掩盖显示设置差异，支持的精度和文本样式应写回', () => {
    const doc = pointDoc();
    doc.settings.display = { ...DEFAULT_DISPLAY, fromFile: true, anglePrec: 4, distPrec: 3, otherPrec: 1,
      textStyles: { title: { name: 'Arial', size: 20, bold: true }, value: { size: 23, italic: true } } };
    const encoded = encodeFile(doc, undefined);
    if (!encoded.ok) throw new Error(encoded.reason);
    expect(compareContent(doc, decodeGsp(encoded.bytes).doc)).toEqual([]);
    doc.settings.display.textStyles!.title!.color = '#ff0000';
    rejectWithoutLoss(doc, 'settings.display');
    doc.settings.display.textStyles!.title!.color = '#000000';
    doc.settings.display.textStyles!.title!.name = '宋体';
    const chinese = encodeFile(doc, undefined);
    if (!chinese.ok) throw new Error(chinese.reason);
    expect(decodeGsp(chinese.bytes).doc.settings.display?.textStyles?.title?.name).toBe('宋体');
  });
  it('标签字体斜体与数学标签选项分别比较并保存', () => {
    const doc = pointDoc();
    doc.settings.display = { ...DEFAULT_DISPLAY, textStyles: { title: { size: 20 } } };
    const encoded = encodeFile(doc, undefined);
    if (!encoded.ok) throw new Error(encoded.reason);
    expect(compareContent(doc, decodeGsp(encoded.bytes).doc)).toEqual([]);
    doc.settings.display.textStyles!.label = { italic: false };
    const nonItalicLabel = encodeFile(doc, undefined);
    if (!nonItalicLabel.ok) throw new Error(nonItalicLabel.reason);
    expect(compareContent(doc, decodeGsp(nonItalicLabel.bytes).doc)).toEqual([]);
    // 页设置 10005 就是“数学标签用斜体”（第十七轮原版改写实验），关闭后可以无损写回并读回。
    doc.settings.display.mathItalic = false;
    const noMathItalic = encodeFile(doc, undefined);
    if (!noMathItalic.ok) throw new Error(noMathItalic.reason);
    const reread = decodeGsp(noMathItalic.bytes).doc;
    expect(compareContent(doc, reread)).toEqual([]);
    expect(pageDisplay(reread, reread.pages[0]).mathItalic).toBe(false);
    expect(readRecords(noMathItalic.bytes).records.filter(r => r.tag === 10005).map(r => r.data[0])).toEqual([0]);
  });
  it('旧版新版课件缺省的显示选项沿用默认值', () => {
    const doc = pointDoc();
    doc.settings.display = { angleUnit: 'rad', distPrec: 4 } as typeof DEFAULT_DISPLAY;
    const encoded = encodeFile(doc, undefined);
    if (!encoded.ok) throw new Error(encoded.reason);
    expect(compareContent(doc, decodeGsp(encoded.bytes).doc)).toEqual([]);
  });
  it('对象未单独指定精度时只接受与单位对应的文档默认精度', () => {
    const before = pointDoc();
    before.settings.display = { ...DEFAULT_DISPLAY, distPrec: 3 };
    before.pages[0].objects.push({ id: 11, def: { k: 'free', x: 200, y: 120 }, style: defaultStyle({ k: 'free', x: 200, y: 120 }), hidden: false, labelShown: false });
    const def: Def = { k: 'measure', m: 'distance', refs: [10, 11] };
    before.pages[0].objects.push({ id: 12, def, style: defaultStyle(def), hidden: false, labelShown: false });
    const after = structuredClone(before);
    after.pages[0].objects[2].decimals = 3;
    expect(compareContent(before, after)).toEqual([]);
    after.pages[0].objects[2].decimals = 2;
    expect(compareContent(before, after).map(d => d.path)).toContain('pages.0.objects.2.decimals');
  });
  it('属性顺序和页内ID重编号无差异，扫描所有对象和字段', () => {
    const doc = pointDoc(), back = decodeGsp(encodeGsp(doc)).doc;
    expect(compareContent(doc, back)).toEqual([]);
    back.pages[0].objects[0].def = { y: 120, x: 100, k: 'free' };
    expect(compareContent(doc, back)).toEqual([]);
    back.pages[0].objects[0].style.color = '#000000';
    back.pages[0].objects[0].hidden = true;
    back.settings.autoLabelPoints = true;
    expect(compareContent(doc, back).map(d => d.path)).toEqual(expect.arrayContaining(['pages.0.objects.0.style.color', 'pages.0.objects.0.hidden', 'settings.autoLabelPoints']));
  });
  it('稀疏ID的依赖引用重编号，不误报为构造损坏', () => {
    const doc = pointDoc(), p = doc.pages[0];
    const d: Def = { k: 'free', x: 300, y: 120 }, seg: Def = { k: 'seg', a: 10, b: 30 };
    p.objects.push({ id: 30, def: d, style: defaultStyle(d), hidden: false, labelShown: false }, { id: 90, def: seg, style: defaultStyle(seg), hidden: false, labelShown: false });
    expect(encodeFile(doc, undefined).ok).toBe(true);
  });
  it('工具元数据、页名及自定义变换引用也纳入比较', () => {
    const a = pointDoc(), b = structuredClone(a);
    b.tools = [{ name: '测试工具', prereq: [1], data: 'AA==' }];
    b.pages[0].name = '第二名称';
    b.pages[0].transforms = [{ name: '变换', src: 10, img: 10 }];
    const paths = compareContent(a, b).map(d => d.path);
    expect(paths).toContain('tools.0');
    expect(paths).toContain('pages.0.name');
    expect(paths).toContain('pages.0.transforms.0');
    expect(sourceSnapshot(a)).not.toEqual(sourceSnapshot(b));
  });
  it('方法 122 图片函数与绘图函数支持含断点的 .gsp 写入、源记录拖动补丁及超出范围转存保护', async () => {
    const { encode: encodePng } = await import('fast-png');
    const { createSystem, dragSysUnit } = await import('../src/core/construct');
    const w = 40, h = 20, rgba = new Uint8Array(w * h * 4);
    for (let x = 0; x < w; x++) {
      if (x >= 16 && x < 24) continue; // 中间透明断列
      const y0 = x < 16 ? 4 : 12;
      for (let y = y0; y < y0 + 3; y++) { const i = (y * w + x) * 4; rgba[i] = 200; rgba[i + 3] = 255; }
    }
    const pngB64 = Buffer.from(encodePng({ width: w, height: h, data: rgba, channels: 4, depth: 8 })).toString('base64');
    for (const drawing of [false, true]) {
      const st = new Store();
      const sys = createSystem(st, { x: 100, y: 200 });
      if (sys.def.k !== 'sys') throw new Error('缺坐标系');
      dragSysUnit(st, sys, sys.def.unitX, { x: 120, y: 200 }); // 1 单位 = 20 px
      const img = st.add({ k: 'image', data: pngB64, mime: 'image/png', at: { x: 100, y: 160 }, w, h, ...(drawing ? { drawing: true as const } : {}) });
      const pf = st.add({ k: 'picfunc', stroke: img.id, sys: sys.id, height: true }, { at: { x: 10, y: 10 }, label: 'f' });
      const plot = st.add({ k: 'plot', sys: sys.id, func: pf.id, lo: -0.2, hi: 2.2, samples: 121 });
      const cLeft = st.add({ k: 'calc', expr: { t: 'call', func: pf.id, a: { t: 'num', v: 0.4 } }, unit: 'none' }, { at: { x: 10, y: 40 } });
      const cGap = st.add({ k: 'calc', expr: { t: 'call', func: pf.id, a: { t: 'num', v: 1.0 } }, unit: 'none' }, { at: { x: 10, y: 70 } });
      const cRight = st.add({ k: 'calc', expr: { t: 'call', func: pf.id, a: { t: 'num', v: 1.6 } }, unit: 'none' }, { at: { x: 10, y: 100 } });
      const first = encodeFile(st.doc, undefined);
      if (!first.ok) throw new Error(first.reason);
      expect(first.ext).toBe('gsp');

      // 读回并检验两段断点与拖动依赖、2216 定长补丁保存
      const back = decodeGsp(first.bytes);
      const st2 = new Store(back.doc);
      const ps = st2.results.get(plot.id)?.shape;
      expect(ps?.k === 'paths' && ps.paths.length).toBe(2);
      expect(st2.results.get(cGap.id)?.status).toBe('undefined');
      expect(st2.results.get(cRight.id)?.shape?.k).toBe('num');
      const v0 = (st2.results.get(cLeft.id)?.shape as { q?: { v: number } })?.q?.v ?? 0;
      const img2 = st2.page.objects.find(o => o.def.k === 'image')!;
      st2.run('拖动位图', () => st2.update(img2.id, { ...(img2.def as Extract<Def, { k: 'image' }>), at: { x: 100, y: 140 } }));
      const v1 = (st2.results.get(cLeft.id)?.shape as { q?: { v: number } })?.q?.v ?? 0;
      expect(v1 - v0).toBeCloseTo(1, 5);
      // 检查来源记录补丁保留了拖动坐标。
      const patchedSave = encodeFile(st2.doc, back.source);
      if (!patchedSave.ok) throw new Error(patchedSave.reason);
      expect(patchedSave.ext).toBe('gsp');
      const moved = decodeGsp(patchedSave.bytes).doc.pages[0].objects.find(o => o.def.k === 'image');
      expect(moved?.def).toMatchObject({ at: { x: 100, y: 140 } });
    }
    // 超出已验证范围（heightRaster 或折线笔迹）拒绝 .gsp，提示转存 .ngsp
    const bad = new Store();
    const sysB = createSystem(bad, { x: 100, y: 200 });
    const stroke = bad.add({ k: 'stroke', pts: [{ x: 100, y: 180 }, { x: 160, y: 170 }] });
    bad.add({ k: 'picfunc', stroke: stroke.id, sys: sysB.id });
    expect(encodeFile(bad.doc, undefined).ok).toBe(false);
  });
});

const root = resolve(import.meta.dirname, '../..');
const displayFixture = resolve(root, 'reference/raw/runtime/interop-evidence/display-settings.gsp');
const displayOriginal = resolve(root, 'reference/raw/runtime/interop-evidence/display-settings-resaved.gsp');
it.skipIf(!localFixture(displayFixture) || !localFixture(displayOriginal))('显示精度和文档文本样式经原版打开另存后保留', () => {
  const before = decodeGsp(readFileSync(displayFixture)).doc;
  const after = decodeGsp(readFileSync(displayOriginal)).doc;
  // 该旧夹具的记录为 [4,0][3,1][1,2]；原版实测 0 是距离、1 是角度。
  expect(before.settings.display).toMatchObject({ anglePrec: 3, distPrec: 4, otherPrec: 1, textStyles: { label: { italic: false } } });
  expect(compareContent(before, after)).toEqual([]);
});
const precisionFixture = resolve(root, 'reference/raw/runtime/interop-evidence/display-precision.gsp');
const precisionOriginal = resolve(root, 'reference/raw/runtime/interop-evidence/display-precision-resaved.gsp');
it.skipIf(!localFixture(precisionFixture) || !localFixture(precisionOriginal))('原版度量和计算的对象精度按各自记录显示并另存', () => {
  const before = decodeGsp(readFileSync(precisionFixture)).doc;
  const after = decodeGsp(readFileSync(precisionOriginal)).doc;
  expect(before.pages[0].objects.filter(o => o.decimals !== undefined).map(o => o.decimals)).toEqual([3, 4, 1]);
  expect(after.pages[0].objects.filter(o => o.decimals !== undefined).map(o => o.decimals)).toEqual([3, 4, 1]);
  applyDisplay(before.settings.display!);
  const page = before.pages[0], values = evaluatePage(page);
  expect(valueText(page, values, page.objects[4])).toContain('2.646厘米');
  expect(valueText(page, values, page.objects[5])).toContain('90.0000°');
  expect(valueText(page, values, page.objects[6])).toContain('0.3');
});
const sampleRoot = resolve(root, 'sketchpad5', 'Samples', '5.x实例');
describe.skipIf(!localFixture(sampleRoot))('审查文档的原课件最小复现（只读样例）', () => {
  const samples = ['方小庆作品/运动方向(inRm).gsp', '方小庆作品/(inRm)太极图.gsp', '群师作品/技巧型案例/七星彩选号.gsp', '群师作品/技巧型案例/平移正弦线作正弦函数图像.gsp'];
  for (const file of samples) it(file, () => {
    const bytes = new Uint8Array(readFileSync(resolve(sampleRoot, file)));
    const imported = decodeGsp(bytes);
    expect(encodeFile(imported.doc, imported.source)).toMatchObject({ ok: true, bytes });
    // 强制重编码，避免原样输出掩盖定义错误。
    const model = structuredClone(imported.doc);
    const back = decodeGsp(encodeGsp(model)).doc;
    expect(compareContent(model, back).filter(d => d.path.includes('.def.'))).toEqual([]);
    const guarded = encodeFile(model, undefined);
    if (compareContent(model, back).length) expect(guarded.ok).toBe(false);
  });
});
