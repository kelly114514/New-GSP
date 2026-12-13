/** 第四十轮：随机迭代的映射目标是迭代主体内生成的路径上的点。只写到传入的系统临时目录。 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constructIteration } from '../../../src/core/iterate';
import { Store } from '../../../src/core/store';
import { encodeFile } from '../../../src/gsp/codec';

const out = process.argv[2];
if (!out) throw new Error('请指定系统临时目录');
mkdirSync(out, { recursive: true });
for (const kind of ['seg', 'circle'] as const) {
  const st = new Store();
  const point = (x: number, y: number, hidden = true) => st.add({ k: 'free', x, y }, { hidden }).id;
  const source = point(300, 300, false);
  const anchor = point(520, 360);
  const path = kind === 'seg' ? st.add({ k: 'seg', a: source, b: anchor }, { hidden: true }).id : st.add({ k: 'circle', c: source, p: anchor }, { hidden: true }).id;
  const target = st.add({ k: 'onpath', path, t: 0.5 }, { hidden: true }).id;
  const fixed = point(100, 500);
  const side = st.add({ k: 'seg', a: target, b: fixed }, { hidden: true }).id;
  st.add({ k: 'mid', seg: side }, { style: { color: '#ff0000', pointSize: 3, dash: 'solid', width: 1 } });
  constructIteration(st, { pre: [source], maps: [[target]], depth: { fixed: 150 }, random: true });
  const saved = encodeFile(st.doc, undefined);
  if (!saved.ok) throw new Error(saved.reason);
  writeFileSync(join(out, `bodypath-${kind}.gsp`), saved.bytes);
}
