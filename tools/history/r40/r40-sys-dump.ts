/** 打印 .gsp 中坐标系及相关对象的定义（第四十轮对照用）。 */
import { readFileSync } from 'node:fs';
import { decodeFile } from '../../../src/gsp/codec';
for (const f of process.argv.slice(2)) {
  const doc = decodeFile(readFileSync(f), 'x.gsp').doc;
  console.log('##', f.split(/[\/]/).slice(-2).join('/'), JSON.stringify({ unit: doc.settings.display?.angleUnit }));
  for (const o of doc.pages[0].objects) if (['sys', 'translate', 'axis-line', 'axis-unit', 'line', 'free'].includes(o.def.k)) console.log(' ', o.id, o.def.k, JSON.stringify(o.def), o.hidden ? 'hidden' : '');
}
