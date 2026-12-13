/** 第四十轮：随机迭代的自映射（原象是路径点，映射目标就是它自己）。只写到传入的系统临时目录。 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constructIteration } from '../../../src/core/iterate';
import { Store } from '../../../src/core/store';
import { encodeFile } from '../../../src/gsp/codec';

const out = process.argv[2];
if (!out) throw new Error('请指定系统临时目录');
mkdirSync(out, { recursive: true });
for (const scene of ['self', 'self-circle', 'self-two'] as const) {
  const st = new Store();
  const point = (x: number, y: number, hidden = true) => st.add({ k: 'free', x, y }, { hidden }).id;
  const seg = st.add({ k: 'seg', a: point(300, 300), b: point(500, 300) }, { hidden: false, style: { color: '#c0c0c0', pointSize: 1, width: 1, dash: 'solid' } }).id;
  const circle = st.add({ k: 'circle', c: point(700, 300), p: point(800, 300) }, { hidden: false, style: { color: '#c0c0c0', pointSize: 1, width: 1, dash: 'solid' } }).id;
  const p = st.add({ k: 'onpath', path: scene === 'self-circle' ? circle : seg, t: scene === 'self-circle' ? 0.2 : 0.3 }, { hidden: true }).id;
  const q = st.add({ k: 'onpath', path: seg, t: 0.8 }, { hidden: true }).id;
  const fixed = point(100, 500);
  const side = st.add({ k: 'seg', a: p, b: fixed }, { hidden: true }).id;
  st.add({ k: 'mid', seg: side }, { style: { color: '#ff0000', pointSize: 3, dash: 'solid', width: 1 } });
  if (scene === 'self-two') constructIteration(st, { pre: [p, q], maps: [[q, p]], depth: { fixed: 300 }, random: true });
  else constructIteration(st, { pre: [p], maps: [[p]], depth: { fixed: 300 }, random: true });
  const saved = encodeFile(st.doc, undefined);
  if (!saved.ok) throw new Error(saved.reason);
  writeFileSync(join(out, `selfmap-${scene}.gsp`), saved.bytes);
}
