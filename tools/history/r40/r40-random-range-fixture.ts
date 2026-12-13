/** 第四十轮：随机迭代的目标在线段、射线、直线上的取样范围。只写到传入的系统临时目录。 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constructIteration } from '../../../src/core/iterate';
import { evaluatePage } from '../../../src/core/engine';
import { Store } from '../../../src/core/store';
import { encodeFile } from '../../../src/gsp/codec';

const out = process.argv[2];
if (!out) throw new Error('请指定系统临时目录');
mkdirSync(out, { recursive: true });
for (const kind of ['seg', 'ray', 'line'] as const) {
  const st = new Store();
  const point = (x: number, y: number, hidden = true) => st.add({ k: 'free', x, y }, { hidden }).id;
  const a = point(300, 300), b = point(500, 300);
  const path = st.add({ k: kind, a, b }, { hidden: false, style: { color: '#c0c0c0', pointSize: 1, width: 1, dash: 'solid' } }).id;
  const target = st.add({ k: 'onpath', path, t: 0.5 }, { hidden: true }).id;
  const source = point(100, 500, false);
  const fixed = point(100, 500);
  const side = st.add({ k: 'seg', a: source, b: fixed }, { hidden: true }).id;
  st.add({ k: 'mid', seg: side }, { style: { color: '#ff0000', pointSize: 3, dash: 'solid', width: 1 } });
  constructIteration(st, { pre: [source], maps: [[target]], depth: { fixed: 300 }, random: true });
  const saved = encodeFile(st.doc, undefined);
  if (!saved.ok) throw new Error(saved.reason);
  writeFileSync(join(out, `random-range-${kind}.gsp`), saved.bytes);
  const results = evaluatePage(st.page, undefined, undefined, {});
  const kinds = [...new Set(st.page.objects.map(o => o.def.k))];
  const xs: number[] = [];
  for (const o of st.page.objects) {
    const r = results.get(o.id) as { multi?: { shape: { k: string; p?: { x: number } } }[] } | undefined;
    if (o.def.k.startsWith('iter')) for (const m of r?.multi ?? []) if (m.shape.k === 'pt' && m.shape.p) xs.push(m.shape.p.x);
  }
  console.log(kind, kinds.join(','), 'points', xs.length, xs.length ? [Math.min(...xs).toFixed(1), Math.max(...xs).toFixed(1)] : '');
}
