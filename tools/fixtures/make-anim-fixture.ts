/** 原版动画与移动夹具。输出目录应位于系统临时目录。 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../../src/core/store';
import { createSystem, dragSysUnit } from '../../src/core/construct';
import { CM } from '../../src/core/expr';
import { buttonSize } from '../../src/core/button';
import { decodeGsp, encodeFile, encodeGsp } from '../../src/gsp/codec';
import { defaultParameterAnimation, makeParameterAnimation, originalAnimationOptions } from '../../src/gsp/animation';
import { readRecords } from '../../src/gsp/records';

const out = process.argv[2];
if (!out) throw new Error('请提供临时输出目录');
mkdirSync(out, { recursive: true });
const presets = ['slow', 'medium', 'fast'] as const;
const custom = [0.001875, 0.3, 0.39, 0.45, 0.625, 0.75, 1.2, 2.4, 4.001, 10, 12, 72, 96, 288, 480, 1920, 7680, 307200].map(Math.fround);
for (const speed of [...presets, ...custom]) for (const kind of ['line', 'short-line', 'circle', 'small-circle', 'free', 'param'] as const) {
  const st = new Store();
  const point = (x: number, y: number) => st.add({ k: 'free', x, y }, { hidden: true }).id;
  const style = (color: string) => ({ color, width: 1, pointSize: 3 as const, dash: 'solid' as const });
  const leg = st.add({ k: 'seg', a: point(30, 100), b: point(kind === 'short-line' ? 385 : 740, 100) }, { hidden: true });
  const track = st.add({ k: 'circle', c: point(320, 260), p: point(kind === 'small-circle' ? 370 : 420, 260) }, { hidden: true });
  const line = st.add({ k: 'onpath', path: leg.id, t: 0.15 }, { style: style('#ff0000') });
  const round = st.add({ k: 'onpath', path: track.id, t: 0 }, { style: style('#0000ff') });
  if (kind === 'line' && speed === 'slow') {
    line.trace = true;
  }
  const free = st.add({ k: 'free', x: 540, y: 245 }, { style: style('#00b000') });
  const system = createSystem(st, { x: 80, y: 400 });
  const sys = system.id;
  st.page.objects.forEach(o => { if (o.id >= sys - 4 && o.id <= sys && o.id > free.id) o.hidden = true; });
  const parameter = st.add({ k: 'param', name: 'p', value: 1, unit: 'none', showEdit: true }, { hidden: kind !== 'param', at: { x: 20, y: 55 } });
  const zero = st.add({ k: 'param', name: 'q', value: 0, unit: 'none', showEdit: true }, { hidden: true });
  st.add({ k: 'plotxy', x: parameter.id, y: zero.id, sys }, { style: style('#c000c0') });
  const target = { line: line.id, 'short-line': line.id, circle: round.id, 'small-circle': round.id, free: free.id, param: parameter.id }[kind];
  const name = typeof speed === 'number' ? String(Number(speed.toPrecision(6))) : speed;
  const button = st.add({ k: 'button', text: name, at: { x: 12, y: 12 }, w: 80, h: 24,
    action: { type: 'animate', targets: [target], speed, direction: 'forward' } });
  st.page.savedSelection = [button.id];
  const bytes = encodeGsp(st.doc);
  writeFileSync(join(out, `${kind}-${name}${line.trace ? '-trace' : ''}.gsp`), bytes);
  if (line.trace) {
    line.trace = false;
    writeFileSync(join(out, `${kind}-${speed}.gsp`), encodeGsp(st.doc));
  }
  // 0912 的参数动画记录还含两个值为 4 的字段。复制这组字段可在原版驱动数值探针移动。
  if (kind === 'param' && speed === 'slow') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 4; offset + 8 <= bytes.length;) {
      const size = view.getUint32(offset, true), tag = view.getUint32(offset + 4, true);
      if (tag === 2003 && size === 36 && view.getUint16(offset + 8, true) === 62) {
        for (const rate of [0.025, 0.1, 0.25]) {
          const copy = bytes.slice(), record = new DataView(copy.buffer, copy.byteOffset + offset + 8, size);
          record.setUint16(6, 0x2000, true);
          record.setFloat32(8, rate, true);
          record.setFloat32(12, 4, true);
          record.setFloat32(20, 4, true);
          writeFileSync(join(out, `param-native-${rate}.gsp`), copy);
        }
        break;
      }
      offset += 8 + size;
    }
    if (system.def.k !== 'sys') throw new Error('夹具缺坐标系');
    dragSysUnit(st, system, system.def.unitX, { x: 280, y: 400 });
    st.page.savedSelection = [];
    const fields: [string, number, number, number, number, number][] = [
      ['base', 0, 4, 4, 0, 4], ['speed8', 0, 0.025, 4, 0, 4], ['speed12', 0, 4, 0.025, 0, 4],
      ['low', 0, 4, 4, 0.5, 4], ['high', 0, 4, 4, 0, 2], ['wide', 0, 4, 4, 0, 25600],
      ['discrete', 0x800, 4, 4, 0, 16], ['backward', 0x1000, 4, 4, 0, 4], ['bounce', 0x2000, 4, 4, 0, 4],
      ['once', 0x8000, 4, 4, 0, 16], ['random', 0x3000, 4, 4, 0, 16], ['signed', 0, 4, 4, -1, 16],
      ['once-bounce', 0xa000, 4, 4, 0, 16], ['once-discrete', 0x8800, 4, 4, 0, 16], ['once-random', 0xb000, 4, 4, 0, 16],
      ['angle', 0x400, Math.PI * 2, 4, 0, Math.PI * 8], ['distance', 0x200, CM * 128, 4, 0, CM * 512],
      ['angle-bounce', 0x2400, Math.PI / 6, 0.5, -Math.PI / 2, Math.PI / 2],
      ['distance-once', 0x8200, CM * 0.5, 0.5, 0, CM * 4],
      ['medium', 0, 24, 24, 0, 4], ['fast', 0, 80, 80, 0, 4],
      ['default', 0, 4, 0, 0, 25600],
      ...[0.1, 0.25, 1, 2, 6, 16, 24, 80, 320, 25600].map((value): [string, number, number, number, number, number] =>
        [`scale-${value}`, 0, value, 4, -value, Math.max(value, 16)]),
    ];
    for (const [test, flags, first, second, lower, upper] of fields) {
      const def = button.def;
      if (def.k !== 'button' || def.action.type !== 'animate') throw new Error('夹具缺动画按钮');
      const record = Buffer.alloc(36);
      record.writeUInt16LE(62, 0);
      record.writeUInt16LE(flags & 0xe00, 6);
      record.writeFloatLE(second, 12);
      record.writeFloatLE(lower, 16);
      record.writeFloatLE(upper, 20);
      const direction = (['forward', 'backward', 'bounce', 'random'] as const)[(flags >> 12) & 3];
      st.update(button.id, { ...def, action: { ...def.action, speed: first, direction, once: !!(flags & 0x8000), gspOptions: record.toString('base64') } });
      if (parameter.def.k !== 'param') throw new Error('夹具缺参数');
      const unit = flags & 0x400 ? 'angle' : flags & 0x200 ? 'distance' : 'none';
      st.update(parameter.id, { ...parameter.def, unit });
      dragSysUnit(st, system, system.def.unitX, { x: unit === 'angle' ? 83 : 280, y: 400 });
      writeFileSync(join(out, `param-fields-${test}.gsp`), encodeGsp(st.doc));
      st.page.savedSelection = [button.id];
      writeFileSync(join(out, `properties-${test}.gsp`), encodeGsp(st.doc));
      st.page.savedSelection = [];
    }
    if (parameter.def.k !== 'param') throw new Error('夹具缺参数');
    for (const unit of ['none', 'angle', 'distance'] as const) {
      st.update(parameter.id, { ...parameter.def, unit });
      dragSysUnit(st, system, system.def.unitX, { x: unit === 'angle' ? 83 : 280, y: 400 });
      st.page.savedSelection = [parameter.id];
      writeFileSync(join(out, `creation-${unit}.gsp`), encodeGsp(st.doc));
      const made = new Store();
      const input = made.add({ k: 'param', name: 'p', value: 1, unit, showEdit: true }, { at: { x: 20, y: 55 } });
      const action = makeParameterAnimation([input.id], unit, 'forward', defaultParameterAnimation(unit));
      const text = '动画 p';
      made.add({ k: 'button', text, at: { x: 12, y: 12 }, ...buttonSize(text), action });
      const saved = encodeFile(made.doc, undefined);
      if (!saved.ok) throw new Error(saved.reason);
      writeFileSync(join(out, `created-${unit}.gsp`), saved.bytes);
    }
  }
}

for (const speed of [...presets, 'high'] as const) for (const distance of [90, 270]) {
  const st = new Store();
  const a = st.add({ k: 'free', x: 80, y: 100 }, { style: { color: '#ff0000', width: 1, pointSize: 3, dash: 'solid' } });
  const b = st.add({ k: 'free', x: 80 + distance, y: 100 }, { hidden: true });
  st.add({ k: 'button', text: 'Move', at: { x: 12, y: 12 }, w: 80, h: 24,
    action: { type: 'move', from: a.id, to: b.id, speed } });
  writeFileSync(join(out, `move-${speed}-${distance}.gsp`), encodeGsp(st.doc));
}

// 自由点大空间夹具（开局即按 9000 自动运行）
for (const speed of [...presets, 0.001875, 0.3, 1.2, 288, 1920].map(s => typeof s === 'number' ? Math.fround(s) : s)) {
  const st = new Store();
  const free = st.add({ k: 'free', x: 420, y: 280 }, { style: { color: '#00b000', width: 1, pointSize: 3, dash: 'solid' } });
  const name = typeof speed === 'number' ? String(Number(speed.toPrecision(6))) : speed;
  const button = st.add({ k: 'button', text: name, at: { x: 12, y: 12 }, w: 80, h: 24,
    action: { type: 'animate', targets: [free.id], speed, direction: 'forward' } });
  st.page.savedSelection = [button.id];
  writeFileSync(join(out, `free-open-${name}.gsp`), encodeGsp(st.doc));
}

// 多组同时移动（pairs 含不同距离 90 与 270）
for (const speed of [...presets, 'high'] as const) {
  const st = new Store();
  const a1 = st.add({ k: 'free', x: 80, y: 140 }, { style: { color: '#ff0000', width: 1, pointSize: 3, dash: 'solid' } });
  const b1 = st.add({ k: 'free', x: 170, y: 140 }, { hidden: true });
  const a2 = st.add({ k: 'free', x: 80, y: 260 }, { style: { color: '#0000ff', width: 1, pointSize: 3, dash: 'solid' } });
  const b2 = st.add({ k: 'free', x: 350, y: 260 }, { hidden: true });
  st.add({ k: 'button', text: 'Pairs', at: { x: 12, y: 12 }, w: 80, h: 24,
    action: { type: 'move', from: a1.id, to: b1.id, pairs: [[a2.id, b2.id]], speed } });
  writeFileSync(join(out, `move-pairs-${speed}.gsp`), encodeGsp(st.doc));
}

// 线段和圆上的路径点移动
for (const speed of [...presets, 'high'] as const) {
  for (const distance of [90, 270]) {
    const st = new Store();
    const p1 = st.add({ k: 'free', x: 80, y: 160 }, { hidden: true }).id;
    const p2 = st.add({ k: 'free', x: 480, y: 160 }, { hidden: true }).id;
    const seg = st.add({ k: 'seg', a: p1, b: p2 }, { hidden: true }).id;
    const a = st.add({ k: 'onpath', path: seg, t: 0 }, { style: { color: '#ff0000', width: 1, pointSize: 3, dash: 'solid' } });
    const b = st.add({ k: 'onpath', path: seg, t: distance / 400 }, { hidden: true });
    st.add({ k: 'button', text: 'MoveSeg', at: { x: 12, y: 12 }, w: 80, h: 24,
      action: { type: 'move', from: a.id, to: b.id, speed } });
    writeFileSync(join(out, `move-seg-${speed}-${distance}.gsp`), encodeGsp(st.doc));
  }
  for (const deg of [60, 150]) {
    const st = new Store();
    const c = st.add({ k: 'free', x: 320, y: 260 }, { hidden: true }).id;
    const r = st.add({ k: 'free', x: 440, y: 260 }, { hidden: true }).id;
    const circle = st.add({ k: 'circle', c, p: r }, { hidden: true }).id;
    const a = st.add({ k: 'onpath', path: circle, t: 0 }, { style: { color: '#ff0000', width: 1, pointSize: 3, dash: 'solid' } });
    const b = st.add({ k: 'onpath', path: circle, t: (deg * Math.PI) / 180 }, { hidden: true });
    st.add({ k: 'button', text: 'MoveCir', at: { x: 12, y: 12 }, w: 80, h: 24,
      action: { type: 'move', from: a.id, to: b.id, speed } });
    writeFileSync(join(out, `move-circle-${speed}-${deg}.gsp`), encodeGsp(st.doc));
  }
}

// 目标同时移动时的初始/最终位置
for (const mode of ['initial', 'default', 'legacyFinal'] as const) {
  const st = new Store();
  const a = st.add({ k: 'free', x: 80, y: 140 }, { style: { color: '#ff0000', width: 1, pointSize: 3, dash: 'solid' } });
  const b = st.add({ k: 'free', x: 220, y: 140 }, { style: { color: '#0000ff', width: 1, pointSize: 3, dash: 'solid' } });
  const c = st.add({ k: 'free', x: 420, y: 140 }, { hidden: true });
  const action = {
    type: 'move' as const, from: a.id, to: b.id, pairs: [[b.id, c.id]] as [number, number][], speed: 'high' as const,
    ...(mode === 'initial' ? { toInitial: true } : mode === 'legacyFinal' ? { legacyFinal: true as const } : {}),
  };
  st.add({ k: 'button', text: 'TargetMode', at: { x: 12, y: 12 }, w: 80, h: 24, action });
  writeFileSync(join(out, `move-target-${mode}.gsp`), encodeGsp(st.doc));
}

// 路径点“只播放一次”夹具（线段与圆）
{
  const stSeg = new Store();
  const s1 = stSeg.add({ k: 'free', x: 80, y: 160 }, { hidden: true }).id;
  const s2 = stSeg.add({ k: 'free', x: 255, y: 160 }, { hidden: true }).id;
  const seg = stSeg.add({ k: 'seg', a: s1, b: s2 }, { hidden: true }).id;
  const ptSeg = stSeg.add({ k: 'onpath', path: seg, t: 0.2 }, { style: { color: '#ff0000', width: 1, pointSize: 3, dash: 'solid' } });
  stSeg.add({ k: 'button', text: 'OnceSeg', at: { x: 12, y: 12 }, w: 80, h: 24,
    action: { type: 'animate', targets: [ptSeg.id], speed: 'fast', direction: 'forward', once: true } });
  writeFileSync(join(out, 'click-seg-once-fast.gsp'), encodeGsp(stSeg.doc));

  const stCir = new Store();
  const cc = stCir.add({ k: 'free', x: 320, y: 260 }, { hidden: true }).id;
  const cp = stCir.add({ k: 'free', x: 370, y: 260 }, { hidden: true }).id;
  const cir = stCir.add({ k: 'circle', c: cc, p: cp }, { hidden: true }).id;
  const ptCir = stCir.add({ k: 'onpath', path: cir, t: 0 }, { style: { color: '#ff0000', width: 1, pointSize: 3, dash: 'solid' } });
  stCir.add({ k: 'button', text: 'OnceCir', at: { x: 12, y: 12 }, w: 80, h: 24,
    action: { type: 'animate', targets: [ptCir.id], speed: 'fast', direction: 'forward', once: true } });
  writeFileSync(join(out, 'click-circle-once-fast.gsp'), encodeGsp(stCir.doc));
}

// 真实课件未定标速度及参数动画副本（仅改标记点颜色与去掉无关自动启动，不动 2003 记录）
const reportPath = 'docs/截图对照数据.json';
if (existsSync(reportPath)) {
  const rows = JSON.parse(readFileSync(reportPath, 'utf8')).rows as Record<string, { file: string }>;
  const patchCopy = (key: string, outName: string, colorObjs: [number, [number, number, number]][], selObjs?: number[]) => {
    const file = '../' + rows[key].file.replace(/\\/g, '/');
    if (!existsSync(file)) return;
    const bytes = new Uint8Array(readFileSync(file));
    const rd = readRecords(bytes);
    if (!rd.complete) return;
    let objIdx = 0, inTool = false;
    const chunks: Uint8Array[] = [bytes.subarray(0, 4)];
    const colorMap = new Map(colorObjs);
    for (const r of rd.records) {
      if (r.tag === 1002) inTool = true;
      else if (r.tag === 1003) inTool = false;
      if (r.tag === 9000 && !inTool) continue;
      if (r.tag === 2000 && !inTool) {
        objIdx++;
        const rgb = colorMap.get(objIdx);
        if (rgb) {
          const copy = r.raw.slice();
          copy[8 + 8] = 0; // visible
          copy[8 + 11] = 3; // large point
          copy[8 + 12] = rgb[0]; copy[8 + 13] = rgb[1]; copy[8 + 14] = rgb[2];
          chunks.push(copy);
          continue;
        }
      }
      if (r.tag === 1001 && !inTool && selObjs && selObjs.length > 0) {
        const selBuf = new Uint8Array(8 + selObjs.length * 4);
        const dv = new DataView(selBuf.buffer);
        dv.setUint32(0, selObjs.length * 4, true);
        dv.setUint32(4, 9000, true);
        selObjs.forEach((id, i) => dv.setUint32(8 + i * 4, id, true));
        chunks.push(selBuf);
      }
      chunks.push(r.raw);
    }
    const total = chunks.reduce((s, c) => s + c.length, 0);
    const merged = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) { merged.set(c, pos); pos += c.length; }
    writeFileSync(join(out, outName), merged);
  };
  patchCopy('0265', 'real-0265.gsp', [[5, [0, 254, 12]]], [70]);
  patchCopy('0804', 'real-0804.gsp', [[25, [0, 254, 12]]], [39]);
  patchCopy('0928', 'real-0928-earth.gsp', [[6, [0, 254, 12]]], [56]);
  patchCopy('0928', 'real-0928-moon.gsp', [[42, [0, 254, 12]]], [57]);
  patchCopy('0912', 'real-0912-free.gsp', [[7, [0, 254, 12]], [3, [12, 200, 254]]], [60]);
  patchCopy('0954', 'real-0954-ink.gsp', [], [241]);
  patchCopy('0265', 'click-real-0265.gsp', [[5, [0, 254, 12]]]);
  patchCopy('0804', 'click-real-0804.gsp', [[25, [0, 254, 12]]]);
  patchCopy('0928', 'click-real-0928-earth.gsp', [[6, [0, 254, 12]]]);
  patchCopy('0928', 'click-real-0928-moon.gsp', [[42, [0, 254, 12]]]);

  // 复制 0912 与 0954 的真实参数与按钮记录构造坐标探针夹具
  for (const [key, btnId, scaleX, outName] of [['0912', 61, 280, 'param-real-0912.gsp'], ['0954', 241, 130, 'param-real-0954.gsp']] as const) {
    const file = '../' + rows[key].file.replace(/\\/g, '/');
    if (!existsSync(file)) continue;
    const srcDoc = decodeGsp(readFileSync(file)).doc;
    const srcBtn = srcDoc.pages[0].objects.find(o => o.id === btnId);
    if (!srcBtn || srcBtn.def.k !== 'button' || srcBtn.def.action.type !== 'animate') continue;
    const srcAction = srcBtn.def.action;
    const srcParam = srcDoc.pages[0].objects.find(o => o.id === srcAction.targets[0]);
    if (!srcParam || srcParam.def.k !== 'param') continue;
    const st = new Store();
    const system = createSystem(st, { x: 80, y: 400 });
    if (system.def.k !== 'sys') continue;
    dragSysUnit(st, system, system.def.unitX, { x: scaleX, y: 400 });
    st.page.objects.forEach(o => { o.hidden = true; });
    const p = st.add({ ...srcParam.def }, { at: { x: 20, y: 55 } });
    const z = st.add({ k: 'param', name: 'z', value: 0, unit: 'none', showEdit: true }, { hidden: true });
    st.add({ k: 'plotxy', x: p.id, y: z.id, sys: system.id }, { style: { color: '#c000c0', width: 1, pointSize: 3, dash: 'solid' } });
    const rawOpts = originalAnimationOptions(srcAction.gspOptions);
    const singleOpts = rawOpts ? Buffer.from(rawOpts.subarray(0, 36)).toString('base64') : srcAction.gspOptions;
    st.add({ k: 'button', text: 'Run', at: { x: 12, y: 12 }, w: 80, h: 24,
      action: { ...srcAction, targets: [p.id], gspOptions: singleOpts } });
    st.page.savedSelection = [];
    writeFileSync(join(out, outName), encodeGsp(st.doc));
  }
}
