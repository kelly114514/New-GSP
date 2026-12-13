/** 生成桌面冒烟用的自制课件（当前编码器可逐字节重建）。 */
import { writeFileSync } from 'node:fs';
import { Store } from '../../../src/core/store';
import { encodeGsp } from '../../../src/gsp/codec';
const st = new Store();
const a = st.add({ k: 'free', x: 120, y: 140 }).id, b = st.add({ k: 'free', x: 300, y: 140 }).id, c = st.add({ k: 'free', x: 220, y: 240 }).id;
st.add({ k: 'seg', a, b }); st.add({ k: 'seg', a: b, b: c }); st.add({ k: 'circle', c, p: a });
writeFileSync(process.argv[2], encodeGsp(st.doc));
