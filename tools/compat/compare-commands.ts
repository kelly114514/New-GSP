/** 生成选中状态夹具并汇总原版、新版的命令结果。文件均写在系统临时目录。 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import type { App } from '../../src/app';
import { createSystem } from '../../src/core/construct';
import { evaluatePage, type Shape } from '../../src/core/engine';
import { pageAutoSnap, parentsOf, type Obj, type Page } from '../../src/core/model';
import { Store } from '../../src/core/store';
import { decodeFile, encodeGsp } from '../../src/gsp/codec';

declare global { interface Window { __app: App } }

const [dir, mode] = process.argv.slice(2);
if (!dir) throw new Error('请指定系统临时目录');
const out = resolve(dir);
const rel = relative(tmpdir(), out);
if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('夹具须放在系统临时目录的子目录');

const POINTS = new Set(['free', 'onpath', 'mid', 'inter', 'translate', 'rotate', 'dilate', 'reflect', 'plotxy', 'plotfix', 'axispt', 'pointval', 'combine', 'iterpt']);

const LINES = new Set(['seg', 'ray', 'line', 'parallel', 'perp', 'bisect', 'circle', 'circle-seg', 'arc3', 'arc-circle', 'arc-center', 'axis-line', 'locus', 'plot', 'pcurve']);

interface Case {
  cmd: number;
  name: string;
  filename: string;
  selectionCount: number;
  before: number;
  edit?: true;
  prepare?: number[];
  /** 命令弹出是/否询问框时的回答 */
  dialog?: 'Y' | 'N';
}

function makeHistoryFixtures() {
  mkdirSync(out, { recursive: true });
  const base = new Store();
  const a = base.add({ k: 'free', x: 120, y: 140 }).id;
  const b = base.add({ k: 'free', x: 300, y: 140 }).id;
  const c = base.add({ k: 'free', x: 220, y: 220 }).id;
  const edge = base.add({ k: 'seg', a, b }).id;
  const circle = base.add({ k: 'circle', c: b, p: a }).id;
  const text = base.add({ k: 'text', text: '说明', at: { x: 380, y: 160 }, w: 100, h: 30,
    font: { name: 'Arial', size: 18, bold: false, italic: false, underline: false, color: '#000000' } }).id;
  const undo = 36876, redo = 36877;
  const rows: Case[] = [];
  const add = (cmd: number, name: string, selection: number[], prepare: number[], hidden: number[] = [], setup?: (st: Store) => void) => {
    const st = new Store(structuredClone(base.doc));
    setup?.(st);
    st.setHidden(hidden, true);
    st.page.savedSelection = selection;
    const filename = `${cmd}-${rows.length + 1}.gsp`;
    writeFileSync(join(out, filename), encodeGsp(st.doc));
    rows.push({ cmd, name, filename, selectionCount: selection.length, before: st.page.objects.length, edit: true, prepare });
  };
  add(undo, '刚打开时撤消', [b], []);
  add(redo, '刚打开时重做', [b], []);
  add(undo, '撤消清除独立说明', [text], [36881]);
  add(redo, '重做清除独立说明', [text], [36881, undo]);
  add(undo, '撤消清除点与可见、隐藏的后代', [a], [36881], [edge]);
  add(redo, '重做清除点与可见、隐藏的后代', [a], [36881, undo], [edge]);
  add(undo, '撤消隐藏点和线段', [edge, a], [36911]);
  add(redo, '重做隐藏点和线段', [edge, a], [36911, undo]);
  add(undo, '撤消显示两个隐藏对象', [edge], [36912], [a, circle]);
  add(redo, '重做显示两个隐藏对象', [edge], [36912, undo], [a, circle]);
  add(undo, '撤消点型变更', [b, a], [36900]);
  add(redo, '点型变更后重做', [b, a], [36900]);
  add(undo, '撤消线型变更', [circle, edge], [36906]);
  add(redo, '线型变更后重做', [circle, edge], [36906]);
  add(undo, '撤消第一次分配标签', [b, a], [36913]);
  add(redo, '分配标签后重做', [b, a], [36913]);
  add(undo, '撤消追踪变更', [a, edge], [36915]);
  add(redo, '追踪变更后重做', [a, edge], [36915]);
  add(undo, '撤消构造中点', [edge], [36925]);
  add(redo, '重做构造中点', [edge], [36925, undo]);
  add(undo, '全选之后撤消构造闭合线段', [a, b, c], [36927, 36889]);
  add(redo, '全选之后重做构造闭合线段', [a, b, c], [36927, 36889, undo]);
  add(undo, '全选之后撤消清除点', [a], [36881, 36889]);
  add(redo, '撤消后执行新的编辑清空重做', [a], [36881, undo, 36912], [c]);
  add(undo, '顺序选择两点后撤消隐藏', [a, c], [36911]);
  add(undo, '反序选择两点后撤消隐藏', [c, a], [36911]);
  add(undo, '不改变选择，直接撤消构造闭合线段', [a, b, c], [36927]);
  add(undo, '反序选择两点后撤消构造新线段', [c, a], [36927]);
  add(undo, '在已有线段上重复构造后撤消', [a, b], [36927]);
  add(undo, '撤消标签后的实际构造', [edge], [36925, 36913]);
  add(redo, '重做已显示标签的中点', [edge], [36925, 36913, undo]);
  add(redo, '重做已改变点型的中点', [edge], [36925, 36900, undo]);
  add(redo, '重做已追踪的中点', [edge], [36925, 36915, undo]);
  add(redo, '撤消删除后修改点型，再重做删除', [a], [36881, undo, 36900]);
  add(undo, '清除点后撤消，恢复多层依赖与同层对象', [a], [36881], [], st => {
    const mid = st.add({ k: 'mid', seg: edge }).id;
    st.add({ k: 'circle', c, p: mid });
    st.add({ k: 'seg', a: mid, b: c });
  });
  add(undo, '逆序清除两个互相独立的点，再撤消', [c, a], [36881]);
  // 第四十轮补充：撤消命令的名称、可撤消范围和撤消后的选择
  add(undo, '粗体后撤消', [text], [32882]);
  add(undo, '增大字号后撤消', [text], [32892]);
  add(undo, '构造线段后选说明增大字号再撤消', [text], [32892]);
  add(undo, '仅隐藏一个点再撤消', [a], [36911]);
  add(undo, '仅隐藏线段再撤消', [edge], [36911]);
  add(undo, '仅隐藏圆再撤消', [circle], [36911]);
  add(undo, '隐藏说明再撤消', [text], [36911]);
  add(undo, '隐藏两个点再撤消', [b, a], [36911]);
  add(undo, '显示一个隐藏点后撤消', [], [36912], [a]);
  add(undo, '显示一条隐藏线段后撤消', [], [36912], [edge]);
  add(undo, '显示两个隐藏点后撤消', [], [36912], [a, b]);
  add(undo, '显示隐藏说明后撤消', [], [36912], [text]);
  add(undo, '清除线段后撤消', [edge], [36881]);
  add(undo, '清除圆后撤消', [circle], [36881]);
  add(undo, '清除两个点后撤消', [a, b], [36881]);
  add(undo, '清除点和线段后撤消', [edge, c], [36881]);
  add(undo, '清除点和线段混选且线段先选后撤消', [c, edge], [36881]);
  add(redo, '清除线段后撤消再重做', [edge], [36881, undo]);
  add(redo, '清除两个点后撤消再重做', [a, b], [36881, undo]);
  add(redo, '隐藏点和线段后撤消再重做', [edge, a], [36911, undo]);
  add(redo, '显示隐藏对象后撤消再重做', [], [36912, undo], [a, circle]);
  add(undo, '三点依选择序构造线段后撤消', [a, b, c], [36927]);
  add(undo, '三点反序构造线段后撤消', [c, b, a], [36927]);
  add(undo, '三点乱序构造线段后撤消', [b, c, a], [36927]);
  add(undo, '三点构造射线后撤消', [a, b, c], [36928]);
  add(undo, '三点构造直线后撤消', [a, b, c], [36929]);
  add(undo, '四个对象全选后隐藏再撤消', [], [36889, 36911]);
  add(redo, '构造线段后撤消再重做', [a, c], [36927, undo]);
  writeFileSync(join(out, 'commands.json'), JSON.stringify(rows, null, 2));
}

function makeHistoryNameFixtures() {
  mkdirSync(out, { recursive: true });
  const { st, cases } = baseScene();
  const rows: Case[] = [];
  const emit = (doc: Store, cmd: number, name: string, ids: number[]) => {
    const filename = `36876-${rows.length + 1}.gsp`;
    doc.page.savedSelection = ids;
    const bytes = encodeGsp(doc.doc);
    writeFileSync(join(out, filename), bytes);
    rows.push({ cmd: 36876, name: `${name}后撤消`, filename, selectionCount: ids.length, before: decodeFile(bytes, filename).doc.pages[0].objects.length, edit: true, prepare: [cmd] });
  };
  for (const [cmd, name, ids] of cases) emit(st, cmd, name, ids);
  // 补充：四、五边形内部，相交线段的交点，线上点的值
  const more = new Store();
  const [a, b, c, d, e] = [[100, 100], [300, 100], [320, 260], [120, 280], [60, 190]].map(([x, y]) => more.add({ k: 'free', x, y }).id);
  const s1 = more.add({ k: 'seg', a, b: c }).id, s2 = more.add({ k: 'seg', a: b, b: d }).id;
  const circle = more.add({ k: 'circle', c: a, p: b }).id;
  const onSeg = more.add({ k: 'onpath', path: s1, t: 0.3 }).id;
  emit(more, 36937, '四个点的内部', [a, b, c, d]);
  emit(more, 36937, '五个点的内部', [a, b, c, d, e]);
  emit(more, 36926, '两条相交线段的交点', [s1, s2]);
  emit(more, 36926, '线段与圆的交点', [s1, circle]);
  emit(more, 36963, '线段上点的值', [onSeg]);
  emit(more, 36956, '圆周长', [circle]);
  emit(more, 36927, '三点连线段', [a, b, c]);
  emit(more, 36935, '圆上构造弧', [circle, b, d]);
  emit(more, 36953, '线段长度', [s1]);
  writeFileSync(join(out, 'commands.json'), JSON.stringify(rows, null, 2));
}

function makeDrawFixtures() {
  mkdirSync(out, { recursive: true });
  const st = new Store();
  const a = st.add({ k: 'free', x: 120, y: 140 }).id;
  const b = st.add({ k: 'free', x: 300, y: 140 }).id;
  const c = st.add({ k: 'free', x: 220, y: 220 }).id;
  const s = st.add({ k: 'seg', a, b }).id;
  const driver = st.add({ k: 'onpath', path: s, t: 0.4 }).id;
  const product = st.add({ k: 'translate', src: driver, by: { mode: 'rect', dx: 0, dy: 60 } }).id;
  const circleDriver = st.add({ k: 'onpath', path: st.add({ k: 'circle', c, p: a }).id, t: 1 }).id;
  const rows: Case[] = [];
  const add = (cmd: number, name: string, selection: number[], prepare: number[] = [], dialog?: 'Y' | 'N') => {
    const draft = new Store(structuredClone(st.doc));
    draft.page.savedSelection = selection;
    const filename = `${cmd}-${rows.length + 1}.gsp`;
    writeFileSync(join(out, filename), encodeGsp(draft.doc));
    rows.push({ cmd, name, filename, selectionCount: selection.length, before: draft.page.objects.length, edit: true, prepare, ...(dialog ? { dialog } : {}) });
  };
  const sys = 36978, grids = [36980, 36981, 36982, 36983];
  add(sys, '无选择定义坐标系', []);
  add(sys, '选一点定义坐标系', [a]);
  add(sys, '选两点定义坐标系', [a, b]);
  add(sys, '选线段定义坐标系', [s]);
  add(36979, '无坐标系时标记坐标系', []);
  add(36979, '有坐标系时标记坐标系', [], [sys]);
  for (const g of grids) {
    add(g, `无坐标系时网格样式 ${g}`, []);
    add(g, `有坐标系时网格样式 ${g}`, [], [sys]);
  }
  add(36981, '方形后切换矩形再切回', [], [sys, 36982]);
  add(36984, '无坐标系时显示网格', []);
  add(36984, '有坐标系时隐藏网格', [], [sys]);
  add(36984, '隐藏后再显示网格', [], [sys, 36984]);
  add(36985, '无坐标系时格点', []);
  add(36985, '有坐标系时格点', [], [sys]);
  add(36985, '方形网格格点', [], [sys, 36981]);
  add(36985, '开启后关闭格点', [], [sys, 36985]);
  add(36986, '无坐标系时自动吸附', []);
  add(36986, '有坐标系时自动吸附', [], [sys]);
  add(36986, '开启后关闭自动吸附', [], [sys, 36986]);
  add(36983, '三角坐标轴选是', [], [], 'Y');
  add(36983, '三角坐标轴选否', [], [], 'N');
  add(36983, '已有坐标系时三角坐标轴选是', [], [sys], 'Y');
  add(36983, '已有坐标系时三角坐标轴选否', [], [sys], 'N');
  {
    const radians = new Store(structuredClone(st.doc));
    radians.doc.settings.display = { ...(radians.doc.settings.display ?? { angleUnit: 'deg' }), angleUnit: 'rad' } as never;
    const filename = `36983-${rows.length + 1}.gsp`;
    writeFileSync(join(out, filename), encodeGsp(radians.doc));
    rows.push({ cmd: 36983, name: '弧度制文档中的三角坐标轴', filename, selectionCount: 0, before: radians.page.objects.length, edit: true, prepare: [], dialog: 'Y' });
  }
  add(36938, '点驱动平移点轨迹', [product, driver]);
  add(36938, '反序选择驱动与被驱动点', [driver, product]);
  add(36938, '只选一个点的轨迹', [product]);
  add(36938, '被驱动点是线段上的点', [driver, s]);
  add(36938, '圆上驱动点与平移点', [circleDriver, product]);
  writeFileSync(join(out, 'commands.json'), JSON.stringify(rows, null, 2));
}

function makeDirectFixtures() {
  mkdirSync(out, { recursive: true });
  const { st, cases } = baseScene();
  const rows: Case[] = [];
  const emit = (doc: Store, cmd: number, name: string, ids: number[]) => {
    const filename = `${cmd}-${rows.length + 1}.gsp`;
    doc.page.savedSelection = ids;
    const bytes = encodeGsp(doc.doc);
    writeFileSync(join(out, filename), bytes);
    rows.push({ cmd, name, filename, selectionCount: ids.length, before: decodeFile(bytes, filename).doc.pages[0].objects.length, edit: true });
  };
  for (const [cmd, name, ids] of cases) emit(st, cmd, name, ids);
  const more = new Store();
  const [a, b, c, d, e] = [[100, 100], [300, 100], [320, 260], [120, 280], [60, 190]].map(([x, y]) => more.add({ k: 'free', x, y }).id);
  const s1 = more.add({ k: 'seg', a, b: c }).id, s2 = more.add({ k: 'seg', a: b, b: d }).id;
  const circle = more.add({ k: 'circle', c: a, p: b }).id;
  more.add({ k: 'onpath', path: s1, t: 0.3 });
  emit(more, 36937, '四个点的内部', [a, b, c, d]);
  emit(more, 36937, '五个点的内部', [a, b, c, d, e]);
  emit(more, 36926, '两条相交线段的交点', [s1, s2]);
  emit(more, 36926, '线段与圆的交点', [s1, circle]);
  emit(more, 36935, '圆上构造弧', [circle, b, d]);
  emit(more, 36938, '轨迹', [s1, s2]);
  writeFileSync(join(out, 'commands.json'), JSON.stringify(rows, null, 2));
}

function makeOverlapFixtures() {
  mkdirSync(out, { recursive: true });
  const rows: Case[] = [];
  const kinds = ['line', 'ray', 'rayBack', 'seg'] as const;
  const cmds = [[36927, '线段'], [36928, '射线'], [36929, '直线']] as const;
  for (const existing of kinds) for (const [cmd, name] of cmds) {
    const st = new Store();
    const p = st.add({ k: 'free', x: 150, y: 200 }).id, q = st.add({ k: 'free', x: 350, y: 200 }).id;
    st.add(existing === 'rayBack' ? { k: 'ray', a: q, b: p } : { k: existing, a: p, b: q });
    const filename = `${cmd}-${rows.length + 1}.gsp`;
    st.page.savedSelection = [p, q];
    writeFileSync(join(out, filename), encodeGsp(st.doc));
    rows.push({ cmd, name: `已有${existing}上建${name}`, filename, selectionCount: 2, before: 3, edit: true });
  }
  // 反序选择：先选终点
  for (const existing of kinds) {
    const st = new Store();
    const p = st.add({ k: 'free', x: 150, y: 200 }).id, q = st.add({ k: 'free', x: 350, y: 200 }).id;
    st.add(existing === 'rayBack' ? { k: 'ray', a: q, b: p } : { k: existing, a: p, b: q });
    const filename = `36928-${rows.length + 1}.gsp`;
    st.page.savedSelection = [q, p];
    writeFileSync(join(out, filename), encodeGsp(st.doc));
    rows.push({ cmd: 36928, name: `反序选点，已有${existing}上建射线`, filename, selectionCount: 2, before: 3, edit: true });
  }
  writeFileSync(join(out, 'commands.json'), JSON.stringify(rows, null, 2));
}

function makeArcProbeFixtures() {
  mkdirSync(out, { recursive: true });
  const rows: Case[] = [];
  const offsets: [string, number][] = [['恰在圆上', 0], ['偏离 0.01', 0.01], ['偏离 0.5', 0.5], ['偏离 1', 1], ['偏离 2', 2], ['偏离 4', 4], ['偏离 8', 8], ['圆内偏离 3', -3]];
  for (const [name, off] of offsets) {
    const st = new Store();
    const a = st.add({ k: 'free', x: 200, y: 200 }).id, b = st.add({ k: 'free', x: 300, y: 200 }).id;
    const circle = st.add({ k: 'circle', c: a, p: b }).id;
    const free = st.add({ k: 'free', x: 200, y: 100 - off }).id;   // 半径 100，正上方
    const filename = `36935-${rows.length + 1}.gsp`;
    st.page.savedSelection = [circle, b, free];
    writeFileSync(join(out, filename), encodeGsp(st.doc));
    rows.push({ cmd: 36935, name: `自由点${name}`, filename, selectionCount: 3, before: 4, edit: true });
  }
  {
    const st = new Store();
    const a = st.add({ k: 'free', x: 200, y: 200 }).id, b = st.add({ k: 'free', x: 300, y: 200 }).id;
    const circle = st.add({ k: 'circle', c: a, p: b }).id;
    const filename = `36935-${rows.length + 1}.gsp`;
    st.page.savedSelection = [circle, a, b];
    writeFileSync(join(out, filename), encodeGsp(st.doc));
    rows.push({ cmd: 36935, name: '圆心与圆周点', filename, selectionCount: 3, before: 3, edit: true });
  }
  writeFileSync(join(out, 'commands.json'), JSON.stringify(rows, null, 2));
}

function makeEditFixtures() {
  mkdirSync(out, { recursive: true });
  const st = new Store();
  const a = st.add({ k: 'free', x: 120, y: 140 }).id;
  const b = st.add({ k: 'free', x: 300, y: 140 }).id;
  const c = st.add({ k: 'free', x: 220, y: 220 }).id;
  const s = st.add({ k: 'seg', a, b }).id;
  const t = st.add({ k: 'seg', a: b, b: c }).id;
  const m = st.add({ k: 'mid', seg: s }).id;
  const circle = st.add({ k: 'circle', c, p: m }).id;
  const text = st.add({ k: 'text', text: '说明', at: { x: 380, y: 160 }, w: 100, h: 30,
    font: { name: 'Arial', size: 18, bold: false, italic: false, underline: false, color: '#000000' } }).id;
  const rows: Case[] = [];
  const add = (cmd: number, name: string, ids: number[], setup?: (draft: Store) => number[] | void) => {
    const draft = new Store(structuredClone(st.doc));
    const selection = setup?.(draft) ?? ids;
    draft.page.savedSelection = selection;
    const filename = `${cmd}-${rows.length + 1}.gsp`;
    const bytes = encodeGsp(draft.doc);
    writeFileSync(join(out, filename), bytes);
    rows.push({ cmd, name, filename, selectionCount: selection.length, before: draft.page.objects.length, edit: true });
  };
  add(36881, '清除独立说明', [text]);
  add(36881, '清除点及可见和隐藏后代', [a], st => st.setHidden([m], true));
  add(36889, '已有选择时全选可见对象', [b], st => st.setHidden([c, m], true));
  add(36890, '反序选择共用父点的两线段', [t, s]);
  add(36890, '选择父对象时父点已隐藏', [s], st => st.setHidden([a], true));
  add(36891, '反序选择有共同子对象的两点', [b, a]);
  add(36891, '选择子对象时线段已隐藏', [a], st => st.setHidden([s], true));
  for (let i = 0; i < 4; i++) add(36897 + i, `设置点型 ${i}`, [a, m]);
  for (let i = 0; i < 4; i++) add(36901 + i, `设置线宽 ${i}`, [s, circle]);
  for (let i = 0; i < 3; i++) add(36905 + i, `设置线型 ${i}`, [s, circle], st => st.setStyle([s, circle], { dash: 'dash' }));
  add(36904, '线宽选择混有自由点', [a, s]);
  add(36911, '隐藏点，同时保留其派生对象可见', [a]);
  add(36911, '隐藏说明与线段', [text, s]);
  add(36911, '空选择隐藏', []);
  add(36912, '已有选择时显示所有隐藏', [a], st => st.setHidden([b, m, text], true));
  add(36912, '显示所有隐藏与独立坐标系', [], st => {
    const system = createSystem(st, { x: 540, y: 360 }).def;
    if (system.k !== 'sys') throw new Error('未建立坐标系');
    st.get(system.axisX)!.label = 'x';
    st.get(system.axisY)!.label = 'y';
    st.setHidden([a], true);
  });
  add(36912, '无隐藏对象时显示所有隐藏', []);
  add(36913, '按反序选择三个未命名的点', [m, b, a]);
  add(36913, '同时选择标签已显示和已隐藏的点', [a, b], st => { st.showLabel(a, true); st.showLabel(b, true); st.showLabel(b, false); });
  add(36913, '隐藏已有标签', [a, b], st => { st.showLabel(a, true); st.showLabel(b, true); });
  add(36913, '标签选择混有说明', [text, c]);
  add(36915, '在点和线段上开启追踪', [a, s]);
  add(36915, '混合开启和关闭的追踪', [a, s], st => { st.get(a)!.trace = true; });
  add(36915, '取消已开启的追踪', [a, s], st => { st.get(a)!.trace = true; st.get(s)!.trace = true; });
  add(36913, '线段和圆首次显示标签', [circle, s]);
  add(36913, '同类标签及射线、直线、弧的分组', [], st => {
    const ray = st.add({ k: 'ray', a, b: c }).id;
    const line = st.add({ k: 'line', a: b, b: c }).id;
    const second = st.add({ k: 'circle', c: a, p: c }).id;
    const arc = st.add({ k: 'arc3', a, b: c, c: b }).id;
    const otherArc = st.add({ k: 'arc3', a: b, b: a, c }).id;
    const edge = st.add({ k: 'seg', a, b: c }).id;
    return [edge, otherArc, arc, second, line, ray, circle, t, s, a];
  });
  add(36913, '原版以计数为准，可与手工标签重名', [circle, s], st => {
    st.get(t)!.label = 'j';
    const existing = st.add({ k: 'circle', c: a, p: c });
    existing.label = 'c[1]';
  });
  add(36913, '超过一轮的线段标签', [], st => Array.from({ length: 31 }, () => st.add({ k: 'seg', a, b }).id));
  add(36913, '多边形标签显示顶点', [], st => [st.add({ k: 'poly', pts: [c, a, b] }).id]);
  add(36913, '圆内区域首个标签', [], st => [st.add({ k: 'circle-int', circle }).id]);
  add(36913, '弧内区域首个标签', [], st => {
    const arc = st.add({ k: 'arc3', a, b: c, c: b }).id;
    return [st.add({ k: 'arc-int', arc, mode: 'sector' }).id];
  });
  add(36913, '轨迹首个标签', [], st => {
    const driver = st.add({ k: 'onpath', path: s, t: 0.5 }).id;
    const product = st.add({ k: 'translate', src: driver, by: { mode: 'rect', dx: 0, dy: 40 } }).id;
    const locus = st.add({ k: 'locus', driver, out: product, samples: 50 }).id;
    return [locus];
  });
  add(36913, '点标签跨过 Z', [], st => Array.from({ length: 27 }, (_, i) => st.add({ k: 'free', x: 100 + 16 * i, y: 300 }).id));
  add(36913, '读回计数后继续编号', [c, circle, s], st => {
    st.page.labelCounter = 27;
    st.page.labelCounters = { straight: 31, circle: 4 };
  });
  add(36913, '隐藏多边形的已有顶点标签', [], st => {
    const poly = st.add({ k: 'poly', pts: [c, a, b] }).id;
    for (const id of [a, b, c]) st.showLabel(id, true);
    return [poly];
  });
  writeFileSync(join(out, 'commands.json'), JSON.stringify(rows, null, 2));
}

function baseScene() {
  const st = new Store();
  const a = st.add({ k: 'free', x: 200, y: 150 }).id;
  const b = st.add({ k: 'free', x: 350, y: 150 }).id;
  const c = st.add({ k: 'free', x: 280, y: 240 }).id;
  const s = st.add({ k: 'seg', a, b }).id;
  const t = st.add({ k: 'seg', a, b: c }).id;
  const l = st.add({ k: 'line', a, b: c }).id;
  const m = st.add({ k: 'line', a: b, b: c }).id;
  const circle = st.add({ k: 'circle', c: a, p: b }).id;
  const arc = st.add({ k: 'arc3', a, b, c }).id;
  const poly = st.add({ k: 'poly', pts: [a, b, c] }).id;
  const p = st.add({ k: 'onpath', path: s, t: 0.3 }).id;
  const q = st.add({ k: 'onpath', path: circle, t: Math.PI / 2 }).id;
  const system = createSystem(st, { x: 480, y: 325 }).def;
  if (system.k === 'sys') { st.get(system.axisX)!.label = 'x'; st.get(system.axisY)!.label = 'y'; }
  const cases: [number, string, number[]][] = [
    [36924, '路径上取点', [s]], [36925, '线段中点', [s]], [36926, '两直线交点', [l, m]],
    [36927, '三点连线段', [a, c, b]], [36928, '三点连射线', [a, c, b]], [36929, '三点连直线', [a, c, b]],
    [36930, '过点作平行线', [b, l]], [36931, '过点作垂线', [b, l]], [36932, '角平分线', [a, c, b]],
    [36933, '圆心及圆周点绘圆', [a, b]], [36934, '以线段为半径绘圆', [c, s]],
    [36935, '圆上构造弧', [circle, b, q]], [36936, '三点构造弧', [a, b, c]],
    [36937, '三角形内部', [a, c, b]], [36937, '圆的内部', [circle]], [36937, '弧的内部', [arc]],
    [36953, '线段长度', [s]], [36954, '两点距离', [a, b]], [36954, '点到直线距离', [b, l]],
    [36955, '三角形周长', [poly]], [36956, '圆周长', [circle]], [36957, '角度', [a, c, b]],
    [36958, '三角形面积', [poly]], [36958, '圆面积', [circle]], [36959, '弧度角', [arc]],
    [36960, '弧长', [arc]], [36961, '弧半径', [arc]], [36961, '圆半径', [circle]],
    [36962, '两线段比', [t, s]], [36963, '线段上点的值', [p]], [36964, '点的坐标', [c]],
    [36965, '点的横坐标', [c]], [36966, '点的纵坐标', [c]], [36967, '坐标距离', [a, c]],
    [36968, '直线斜率', [l]], [36969, '直线方程', [l]], [36969, '圆方程', [circle]],
  ];
  return { st, cases, ids: { a, b, c, s, t, l, m, circle, arc, poly, p, q } };
}

function makeFixtures(probes = false) {
  mkdirSync(out, { recursive: true });
  const { st, cases, ids: { a, b, c, s, t, l, circle, arc, q } } = baseScene();
  const probeCases: [number, string, number[]][] = [];
  if (probes) {
    const d = st.add({ k: 'free', x: 240, y: 280 }).id;
    const closeB = st.add({ k: 'free', x: 350, y: 150 }).id;
    const crossing = st.add({ k: 'line', a: b, b: d }).id;
    st.add({ k: 'inter', a: l, b: crossing, branch: 0 });
    st.add({ k: 'mid', seg: s });
    st.add({ k: 'circle-seg', c, seg: s });
    st.add({ k: 'arc-circle', circle, a: b, b: q });
    st.add({ k: 'parallel', pt: b, line: l });
    st.add({ k: 'perp', pt: b, line: l });
    st.add({ k: 'bisect', a, v: c, b });
    probeCases.push(
      [36924, '同一线段取点甲', [s]], [36924, '同一线段取点乙', [s]], [36924, '另一线段取点', [t]],
      [36924, '直线上取点', [l]], [36924, '圆上取点', [circle]], [36924, '弧上取点', [arc]],
      [36925, '重复求线段中点', [s]], [36926, '反序重复求同一交点', [crossing, l]],
      [36926, '选择圆与经过圆上已知点的直线', [circle, crossing]],
      [36930, '重复作平行线', [b, l]], [36931, '重复作垂线', [b, l]],
      [36932, '反序重复作角平分线', [b, c, a]], [36933, '选取重合但独立的圆周点', [a, closeB]],
      [36933, '圆心圆周对换', [b, a]], [36934, '重复以线段为半径绘圆', [c, s]], [36935, '重复作圆上的弧', [circle, b, q]],
      [36935, '圆上起终点对换', [circle, q, b]], [36936, '三点弧端点对换', [c, b, a]],
      [36936, '三点弧中间点改变', [a, c, b]],
    );
  }
  const rows: Case[] = (probes ? probeCases : cases).map(([cmd, name, ids], i) => {
    const filename = `${cmd}-${i + 1}.gsp`;
    st.page.savedSelection = ids;
    const bytes = encodeGsp(st.doc);
    writeFileSync(join(out, filename), bytes);
    return { cmd, name, filename, selectionCount: ids.length, before: decodeFile(bytes, filename).doc.pages[0].objects.length };
  });
  writeFileSync(join(out, 'commands.json'), JSON.stringify(rows, null, 2));
}

interface Product { k: string; shape: Shape | undefined; path?: number }
interface CommandResult {
  cmd: number;
  filename: string;
  enabled: boolean;
  products: Product[];
  selected: number[];
  objects?: Obj[];
  labelCounter?: number;
  labelCounters?: Page['labelCounters'];
  autoSnap?: boolean;
  angleUnit?: string;
  historyName?: string;
  error?: string;
}

async function runNew(rows: Case[], saveLabels: boolean) {
  const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const saved = join(out, 'new-saved');
    if (saveLabels) mkdirSync(saved, { recursive: true });
    const results: CommandResult[] = [];
    for (const row of rows) {
      const page = await browser.newPage();
      if (saveLabels) await page.addInitScript(() => { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined }); });
      await page.goto('http://127.0.0.1:5173/');
      await page.waitForFunction(() => !!window.__app?.active);
      const chooser = page.waitForEvent('filechooser');
      await page.evaluate(() => { void window.__app.openFile(); });
      await (await chooser).setFiles(join(out, row.filename));
      await page.waitForFunction(name => window.__app.active?.store.doc.name === name, row.filename.slice(0, -4));
      const result = await page.evaluate(async ({ cmd, filename, before, selectionCount, edit, prepare, dialog }) => {
        const app = window.__app;
        const view = app.active!;
        const store = view.store;
        if (store.page.objects.length !== before || view.sel.length !== selectionCount) throw Error('新版读入的对象或选择数量不符');
        for (const step of prepare ?? []) {
          if (!app.queryMenu(step).enabled) return { cmd, filename, enabled: false, products: [], selected: [], error: `新版准备命令 ${step} 不可用` };
          await app.exec(step);
        }
        const { enabled, name } = app.queryMenu(cmd);
        if (enabled) {
          const run = app.exec(cmd);
          if (dialog) {   // 命令会弹出是/否询问框：等它出现后按夹具的回答点击
            await new Promise(resolve => setTimeout(resolve, 300));
            const buttons = [...document.querySelectorAll<HTMLButtonElement>('.dlg-btns button')];
            buttons[dialog === 'Y' ? 0 : 1]?.click();
          }
          await run;
        }
        const objects = store.page.objects;
        const products = objects.slice(before).map(obj => ({
          k: obj.def.k, shape: store.results.get(obj.id)?.shape,
          path: obj.def.k === 'onpath' ? objects.indexOf(store.get(obj.def.path)!) : undefined,
        }));
        const selected = view.sel.map(id => store.page.objects.findIndex(obj => obj.id === id) - (edit ? 0 : before));
        const snapshot = edit ? structuredClone(objects) : undefined;
        const { labelCounter, labelCounters } = store.page;
        return { cmd, filename, enabled, products, selected, objects: snapshot, labelCounter, labelCounters, autoSnap: store.page.autoSnap ?? store.page.objects.some(o => o.def.k === 'sys' && o.def.snap), angleUnit: store.page.display?.angleUnit ?? store.doc.settings.display?.angleUnit ?? 'deg', historyName: prepare ? name : undefined };
      }, row);
      if (saveLabels && row.edit && row.cmd === 36913) {
        const download = page.waitForEvent('download', { timeout: 6000 });
        const ok = page.evaluate(() => window.__app.save(window.__app.active!, true));
        const [file, success] = await Promise.all([download, ok]).catch(async cause => {
          throw new Error(`未能写出 ${row.filename}：${await page.locator('.dlg').allTextContents()}`, { cause });
        });
        if (!success || !file.suggestedFilename().endsWith('.gsp')) throw new Error(`未能写出 ${row.filename}`);
        await file.saveAs(join(saved, row.filename));
      }
      await page.close();
      results.push(result);
    }
    writeFileSync(join(out, 'new-results.json'), JSON.stringify(results, null, 2));
  } finally {
    await browser.close();
  }
}

function comparable(value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value * 1e8) / 1e8;
  if (Array.isArray(value)) return value.map(comparable);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, comparable(v)]));
  }
  return value;
}

function compare(rows: Case[]) {
  const newResults: CommandResult[] = JSON.parse(readFileSync(join(out, 'new-results.json'), 'utf8'));
  const nativeResults = JSON.parse(readFileSync(join(out, 'original', 'native-open-report.json'), 'utf8')) as
    { input: string; output?: string; opened: boolean; enabled?: boolean; historyName?: string; error?: string }[];
  const report = rows.map(row => {
    const native = nativeResults.find(r => r.input.endsWith(row.filename));
    const actual = newResults.find(r => r.filename === row.filename);
    if (row.edit) {
      if (!native?.opened || !native.output || !actual?.objects) return { ...row, error: native?.error ?? actual?.error ?? '缺少一端的操作结果' };
      const page = decodeFile(readFileSync(native.output), row.filename).doc.pages[0];
      const snapshot = (objects: Obj[]) => objects.map(o => ({
        kind: o.def.k, parents: parentsOf(o.def).map(id => objects.findIndex(x => x.id === id)),
        at: o.def.k === 'free' ? (row.cmd >= 36978 && row.cmd <= 36986 ? [Math.round(o.def.x / 40) * 40, Math.round(o.def.y / 40) * 40] : [o.def.x, o.def.y]) : undefined,
        hidden: !!o.hidden, label: (o.def.k === 'line' || o.def.k === 'axis-line') && (o.label === 'x' || o.label === 'y') ? undefined : o.label, labelShown: !!o.labelShown, trace: !!o.trace,
        pointSize: POINTS.has(o.def.k) ? o.style.pointSize : undefined, width: LINES.has(o.def.k) ? o.style.width : undefined, dash: LINES.has(o.def.k) ? o.style.dash : undefined,
        sys: o.def.k === 'sys' ? { grid: o.def.grid, showGrid: o.def.showGrid, snap: o.def.snap, gridPoints: !!o.def.gridPoints } : undefined,
        locus: o.def.k === 'locus' ? { samples: o.def.samples } : undefined,
      }));
      const expected = snapshot(page.objects), observed = snapshot(actual.objects);
      const selected = (page.savedSelection ?? []).map(id => page.objects.findIndex(o => o.id === id));
      const nativeDoc = decodeFile(readFileSync(native.output), row.filename).doc;
      const autoSnapEqual = pageAutoSnap(page) === actual.autoSnap && (page.display?.angleUnit ?? nativeDoc.settings.display?.angleUnit ?? 'deg') === actual.angleUnit;
      const labelCountersEqual = page.labelCounter === actual.labelCounter &&
        JSON.stringify(comparable(page.labelCounters ?? {})) === JSON.stringify(comparable(actual.labelCounters ?? {}));
      return { ...row, expected, observed, selected, actualSelected: actual.selected,
        nativeEnabled: native.enabled, newEnabled: actual.enabled, enabledEqual: native.enabled === actual.enabled,
        nativeHistoryName: row.cmd === 36876 || row.cmd === 36877 ? native.historyName : undefined, newHistoryName: row.cmd === 36876 || row.cmd === 36877 ? actual.historyName : undefined,
        labelCountersEqual, shapeEqual: JSON.stringify(expected) === JSON.stringify(observed) && autoSnapEqual, autoSnapEqual, selectionEqual: JSON.stringify(selected) === JSON.stringify(actual.selected), randomPlacement: false };
    }
    if (!native?.opened || !native.output || !actual?.enabled) return { ...row, actual, error: native?.error ?? '两端之一未运行' };
    const doc = decodeFile(readFileSync(native.output), row.filename).doc;
    const page = doc.pages[0];
    const evaluated = evaluatePage(page, undefined, undefined, { angleUnit: doc.settings.display?.angleUnit });
    const expected: Product[] = page.objects.slice(row.before).map(obj => {
      const def = obj.def;
      return { k: def.k, shape: evaluated.get(obj.id)?.shape,
        path: def.k === 'onpath' ? page.objects.findIndex(parent => parent.id === def.path) : undefined };
    });
    const selected = (page.savedSelection ?? []).map(id => page.objects.findIndex(obj => obj.id === id) - row.before);
    const shapeEqual = JSON.stringify(comparable(expected)) === JSON.stringify(comparable(actual.products)) && selected.length > 0;
    const selectionEqual = JSON.stringify(selected) === JSON.stringify(actual.selected);
    const randomPlacement = row.cmd === 36924 && expected.length === 1 && actual.products.length === 1 &&
      expected[0].shape?.k === 'pt' && actual.products[0].shape?.k === 'pt' &&
      expected[0].path !== undefined && expected[0].path >= 0 && actual.products[0].path === expected[0].path;
    return { ...row, shapeEqual, selectionEqual, randomPlacement, expected, selected, actual };
  });
  writeFileSync(join(out, 'comparison.json'), JSON.stringify(report, null, 2));
  for (const row of report) {
    if ('error' in row) console.log(row.cmd, row.name, row.error);
    else console.log(row.cmd, row.name, row.randomPlacement ? '随机点依附一致' : row.shapeEqual ? '结果一致' : '结果待查', row.selectionEqual ? '选择一致' : '选择待查', 'enabledEqual' in row && !row.enabledEqual ? '可用性待查' : '', 'labelCountersEqual' in row && !row.labelCountersEqual ? '标签计数待查' : '');
  }
  if (report.some(row => 'error' in row || !row.selectionEqual || ('enabledEqual' in row && !row.enabledEqual) || ('labelCountersEqual' in row && !row.labelCountersEqual) || !(row.shapeEqual || row.randomPlacement))) process.exitCode = 1;
}

if (mode === 'make' || mode === 'make-probes') makeFixtures(mode === 'make-probes');
else if (mode === 'make-edits') makeEditFixtures();
else if (mode === 'make-history') makeHistoryFixtures();
else if (mode === 'make-history-names') makeHistoryNameFixtures();
else if (mode === 'make-draw') makeDrawFixtures();
else if (mode === 'make-direct') makeDirectFixtures();
else if (mode === 'make-overlap') makeOverlapFixtures();
else if (mode === 'make-arcprobe') makeArcProbeFixtures();
else {
  const rows: Case[] = JSON.parse(readFileSync(join(out, 'commands.json'), 'utf8'));
  if (mode === 'new' || mode === 'new-save-labels') await runNew(rows, mode === 'new-save-labels');
  else if (mode === 'compare') compare(rows);
  else throw new Error('使用 make、make-probes、make-edits、make-history、new、new-save-labels 或 compare');
}
