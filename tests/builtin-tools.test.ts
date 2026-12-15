import { expect, it } from 'vitest';
import { availableGroups, builtinGroups } from '../src/builtin-tools';
import { Store } from '../src/core/store';
import { applyTool } from '../src/core/tooling';
import { resolveTool } from '../src/toolkit';
import { decodeFile, encodeNgsp } from '../src/gsp/codec';

const refs = builtinGroups.flatMap(g => g.tools);

it('仅合并内置工具的完整副本，保留自建同名工具', () => {
  expect(builtinGroups.map(g => g.tools.length)).toEqual([5, 4, 6, 4, 5]);
  const group = builtinGroups[4], space = group.tools[1];
  expect(space.name).toContain('空间点');
  const copy = { ...group, name: '立体几何平台', tools: [space] };
  expect(availableGroups([copy])).toEqual(builtinGroups);
  const other = { ...space, embedded: { ...space.embedded, data: 'different' } };
  expect(availableGroups([{ ...copy, tools: [space, other] }]).at(-1)?.tools).toEqual([other]);
});

for (const ref of refs) it(`内置工具可重放、移动、保存和撤销 · ${ref.name}`, () => {
  const tool = resolveTool(ref), st = new Store();
  expect(tool.blocked).toBeUndefined();
  expect(tool.inputs.every(i => i.kind === 'point' && i.label)).toBe(true);
  expect(tool.objects.some(o => ['func', 'plot', 'calc', 'unknown'].includes(o.def.k))).toBe(false);
  const coords = [[350, 300], [450, 300], [420, 165], [270, 200], [120, 560]];
  const picks = st.run('输入', () => tool.inputs.map((_, i) => {
    const [x, y] = coords[i];
    return st.add({ k: 'free', x, y }).id;
  }));
  const made = st.run(tool.name, () => applyTool(st, tool, picks, () => ({ x: 0, y: 0 })));
  expect(made.length).toBeGreaterThan(0);
  const output = () => made.map(o => {
    expect(st.results.get(o.id)?.status, String(o.id)).toBe('ok');
    return st.results.get(o.id)?.shape;
  });
  const original = output();
  st.run('移动', () => st.moveFree(picks[0], 330, 315));
  expect(output()).not.toEqual(original);
  const restored = new Store(decodeFile(encodeNgsp(st.doc), '测试.ngsp').doc);
  expect(restored.results).toEqual(st.results);
  st.doUndo();
  st.doUndo();
  expect(st.page.objects.map(o => o.id)).toEqual(picks);
});
