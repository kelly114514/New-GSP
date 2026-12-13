import { readFileSync } from 'node:fs';
import { decodeFile } from '../../../src/gsp/codec';
for (const f of process.argv.slice(2)) {
  const d = decodeFile(readFileSync(f), 'x.gsp').doc;
  console.log(f.split(/[\/]/).slice(-2).join('/'), JSON.stringify({ doc: d.settings.display?.angleUnit, pages: d.pages.map(p => p.display?.angleUnit) }));
}
