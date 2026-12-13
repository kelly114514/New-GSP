import { readFileSync } from 'node:fs';
import { decodeFile } from '../../../src/gsp/codec';
const f = decodeFile(new Uint8Array(readFileSync(process.argv[2])), 'x.gsp');
const objs = f.doc.pages[0].objects;
const frees = objs.map((o, i) => [i, o.id, o.def.k, o.def.k === 'free' ? [(o.def as any).x, (o.def as any).y] : undefined] as const).filter(r => r[2] === 'free');
console.log(JSON.stringify(frees.slice(0, 50)));
console.log('n', objs.length, 'scroll', JSON.stringify(f.doc.pages[0].scroll));
