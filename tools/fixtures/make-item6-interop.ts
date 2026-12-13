/** 生成第六项收尾互读夹具（迭代位置扩展、六类工具显式前提、方法 122 图片函数与绘图函数含断点）。输出仅写入系统临时目录。 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { encode as encodePng } from 'fast-png';
import { Store } from '../../src/core/store';
import { createSystem, dragSysUnit } from '../../src/core/construct';
import { constructIteration } from '../../src/core/iterate';
import { createToolObjects } from '../../src/core/tooling';
import { encodeFile, encodeToolBody } from '../../src/gsp/codec';

const rawOut = process.argv[2];
if (!rawOut) throw new Error('请指定系统临时目录');
const out = resolve(rawOut);
const rel = relative(tmpdir(), out);
if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('夹具须放在系统临时目录的子目录');
mkdirSync(out, { recursive: true });

// 1. 迭代位置选项补充夹具：双原象独立路径初象、原象派生路径上的点
for (const random of [false, true]) {
  {
    const st = new Store();
    const pt = (x: number, y: number) => st.add({ k: 'free', x, y }, { hidden: true }).id;
    const a1 = pt(100, 200), a2 = pt(100, 400);
    const s1 = st.add({ k: 'seg', a: pt(250, 120), b: pt(550, 120) }, { hidden: true }).id;
    const s2 = st.add({ k: 'seg', a: pt(250, 380), b: pt(550, 380) }, { hidden: true }).id;
    const p1 = st.add({ k: 'onpath', path: s1, t: 0.2 }, { hidden: true }).id;
    const p2 = st.add({ k: 'onpath', path: s2, t: 0.8 }, { hidden: true }).id;
    const midSeg = st.add({ k: 'seg', a: a1, b: a2 }, { hidden: true }).id;
    st.add({ k: 'mid', seg: midSeg }, { style: { color: '#ff0000', pointSize: 3, width: 1, dash: 'solid' } });
    constructIteration(st, { pre: [a1, a2], maps: [[p1, p2]], depth: { fixed: 4 }, random });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    writeFileSync(join(out, `iter-two-pre-${random ? 'random' : 'relative'}.gsp`), saved.bytes);
  }
  {
    const st = new Store();
    const pt = (x: number, y: number) => st.add({ k: 'free', x, y }, { hidden: true }).id;
    const a = pt(100, 150), b = pt(300, 150), c = pt(500, 350);
    const s = st.add({ k: 'seg', a, b }, { hidden: true }).id;
    st.add({ k: 'onpath', path: s, t: 0.25 }, { style: { color: '#ff0000', pointSize: 3, width: 1, dash: 'solid' } });
    constructIteration(st, { pre: [a, b], maps: [[b, c]], depth: { fixed: 4 }, random });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    writeFileSync(join(out, `iter-body-onpath-${random ? 'random' : 'relative'}.gsp`), saved.bytes);
  }
}

// 2. 自定义工具显式前提（派生点、角度度量、比值度量、直线路径、圆弧路径、坐标系）
{
  const st = new Store();
  const a = st.add({ k: 'free', x: 100, y: 150 });
  const b = st.add({ k: 'free', x: 260, y: 150 });
  const c = st.add({ k: 'free', x: 200, y: 270 });
  const d = st.add({ k: 'free', x: 340, y: 270 });
  const sAB = st.add({ k: 'seg', a: a.id, b: b.id });
  const sCD = st.add({ k: 'seg', a: c.id, b: d.id });
  const lAC = st.add({ k: 'line', a: a.id, b: c.id });
  const lBD = st.add({ k: 'line', a: b.id, b: d.id });
  const midAB = st.add({ k: 'mid', seg: sAB.id });
  const interP = st.add({ k: 'inter', a: lAC.id, b: lBD.id, branch: 0 });
  const cirDerived = st.add({ k: 'circle', c: midAB.id, p: interP.id });
  const segDerived = st.add({ k: 'seg', a: midAB.id, b: interP.id });

  const angM = st.add({ k: 'measure', m: 'angle', refs: [a.id, c.id, b.id] }, { at: { x: 20, y: 20 } });
  const rotPt = st.add({ k: 'rotate', src: b.id, center: a.id, angle: { mode: 'value', m: angM.id } });

  const ratioM = st.add({ k: 'measure', m: 'ratio', refs: [sAB.id, sCD.id] }, { at: { x: 20, y: 50 } });
  const dilPt = st.add({ k: 'dilate', src: b.id, center: a.id, ratio: { mode: 'value', m: ratioM.id } });

  const perpL = st.add({ k: 'perp', pt: c.id, line: sAB.id });
  const parOut = st.add({ k: 'parallel', pt: d.id, line: perpL.id });
  const distOut = st.add({ k: 'measure', m: 'distance', refs: [d.id, perpL.id] }, { at: { x: 20, y: 80 } });

  const arc3 = st.add({ k: 'arc3', a: a.id, b: c.id, c: b.id });
  const sectorOut = st.add({ k: 'arc-int', arc: arc3.id, mode: 'sector' });
  const arcLenOut = st.add({ k: 'measure', m: 'arclength', refs: [arc3.id] }, { at: { x: 20, y: 110 } });

  const sys = createSystem(st, { x: 420, y: 300 });
  const fn = st.add({ k: 'func', name: 'f', param: 'x', expr: { t: 'bin', op: '*', a: { t: 'x' }, b: { t: 'num', v: 2 } } }, { at: { x: 20, y: 140 } });
  const absOut = st.add({ k: 'measure', m: 'abscissa', refs: [d.id, sys.id] }, { at: { x: 20, y: 170 } });
  const plotOut = st.add({ k: 'plot', sys: sys.id, func: fn.id, lo: -3, hi: 3, samples: 100 });

  const toolSpecs: [string, number[]][] = [
    ['派生点作圆', [midAB.id, interP.id, cirDerived.id, segDerived.id]],
    ['角度度量旋转', [a.id, b.id, angM.id, rotPt.id]],
    ['比值度量缩放', [a.id, b.id, ratioM.id, dilPt.id]],
    ['直线路径作平行', [perpL.id, d.id, parOut.id, distOut.id]],
    ['圆弧路径作扇形', [arc3.id, sectorOut.id, arcLenOut.id]],
    ['坐标系与函数绘图', [sys.id, d.id, fn.id, absOut.id, plotOut.id]],
  ];
  const hostDoc = new Store().doc;
  hostDoc.tools = toolSpecs.map(([name, sel]) => {
    const made = createToolObjects(st.page, sel);
    if ('error' in made) throw new Error(`${name}: ${made.error}`);
    return encodeToolBody(made.objects, name, made.prereq);
  });
  const savedTools = encodeFile(hostDoc, undefined);
  if (!savedTools.ok) throw new Error(savedTools.reason);
  writeFileSync(join(out, 'tool-givens-all.gsp'), savedTools.bytes);
}

// 3. 方法 122 图片函数与绘图函数（含透明断列、取值计算与曲线附着点）
function makeGapPngBase64(rCol: number, gCol: number, bCol: number): string {
  const w = 100, h = 60;
  const rgba = new Uint8Array(w * h * 4);
  for (let x = 0; x < w; x++) {
    if (x >= 40 && x < 60) continue;
    const topY = x < 40 ? 10 : 30;
    for (let y = topY; y < topY + 6; y++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = rCol; rgba[idx + 1] = gCol; rgba[idx + 2] = bCol; rgba[idx + 3] = 255;
    }
  }
  const pngBytes = encodePng({ width: w, height: h, data: rgba, channels: 4, depth: 8 });
  return Buffer.from(pngBytes).toString('base64');
}

for (const isDrawing of [false, true]) {
  const st = new Store();
  const sys = createSystem(st, { x: 200, y: 300 });
  if (sys.def.k !== 'sys') throw new Error('缺坐标系');
  dragSysUnit(st, sys, sys.def.unitX, { x: 250, y: 300 });
  const data = makeGapPngBase64(isDrawing ? 0 : 220, isDrawing ? 128 : 40, 200);
  const img = st.add({ k: 'image', data, mime: 'image/png', at: { x: 200, y: 200 }, w: 100, h: 60, ...(isDrawing ? { drawing: true as const } : {}) });
  const pf = st.add({ k: 'picfunc', stroke: img.id, sys: sys.id, height: true }, { at: { x: 20, y: 20 }, label: 'f' });
  const plot = st.add({ k: 'plot', sys: sys.id, func: pf.id, lo: -0.5, hi: 2.5, samples: 301 });
  st.add({ k: 'calc', expr: { t: 'call', func: pf.id, a: { t: 'num', v: 0.4 } }, unit: 'none' }, { at: { x: 20, y: 55 } });
  st.add({ k: 'calc', expr: { t: 'call', func: pf.id, a: { t: 'num', v: 1.0 } }, unit: 'none' }, { at: { x: 20, y: 85 } });
  st.add({ k: 'calc', expr: { t: 'call', func: pf.id, a: { t: 'num', v: 1.6 } }, unit: 'none' }, { at: { x: 20, y: 115 } });
  st.add({ k: 'onpath', path: plot.id, t: 0.2 }, { style: { color: '#ff0000', pointSize: 3, width: 1, dash: 'solid' } });
  const saved = encodeFile(st.doc, undefined);
  if (!saved.ok) throw new Error(saved.reason);
  writeFileSync(join(out, `method122-${isDrawing ? 'drawfunc' : 'imgfunc'}-gap.gsp`), saved.bytes);
}
