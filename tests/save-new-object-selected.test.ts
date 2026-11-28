/** 第四十轮：打开课件、放一个点并选中它，再保存，不能被误拒（桌面冒烟发现）。 */
import { expect, it } from 'vitest';
import { Store } from '../src/core/store';
import { decodeFile, encodeFile, encodeGsp } from '../src/gsp/codec';

it('可重建的 .gsp 里新增对象并选中它后仍能保存回 .gsp', () => {
  const st0 = new Store();
  const a = st0.add({ k: 'free', x: 100, y: 100 }).id, b = st0.add({ k: 'free', x: 300, y: 100 }).id;
  st0.add({ k: 'seg', a, b });
  const bytes = encodeGsp(st0.doc);
  const f = decodeFile(bytes, '样本.gsp');
  const st = new Store(f.doc); st.source = f.source;
  const id = st.run('构造点', () => st.add({ k: 'free', x: 200, y: 200 }).id);
  st.page.savedSelection = [id];
  const saved = encodeFile(st.doc, st.source);
  expect(saved.ok).toBe(true);
  if (saved.ok) expect(decodeFile(saved.bytes, '样本.gsp').doc.pages[0].savedSelection).toHaveLength(1);
});
