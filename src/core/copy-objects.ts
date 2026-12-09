import { retargetPageLink } from './button';
import { type Pt } from './geom';
import { type Id, type Obj } from './model';
import { remapDef } from './remap';
import type { Store } from './store';

export interface CopiedObjects {
  docId: string;
  objs: (Obj & { external: boolean })[];
  linkTargets: Map<Id, number>;
}

export function copyObjects(st: Store, docId: string, ids: readonly Id[]): CopiedObjects {
  const selected = new Set(ids), need = new Set(ids), pending = [...selected];
  // 同时复制颜色参数和所有构造前提，使粘贴出的对象可独立求值。
  while (pending.length) {
    const id = pending.pop()!, colorParam = st.get(id)?.colorBy?.param;
    const parents = st.parents(id);
    if (colorParam !== undefined) parents.push(colorParam);
    for (const parent of parents) if (!need.has(parent)) { need.add(parent); pending.push(parent); }
  }
  const objs = st.page.objects.filter(o => need.has(o.id)).map(o => ({ ...structuredClone(o), external: !selected.has(o.id) }));
  const linkTargets = new Map<Id, number>();
  for (const { id, def } of objs) {
    if (def.k !== 'button' || def.action.type !== 'link' || def.action.url) continue;
    const target = st.doc.pages[def.action.page - 1];
    if (target) linkTargets.set(id, st.pageKey(target));
  }
  return { docId, objs, linkTargets };
}

/** 调用方负责事务与界面选区。 */
export function pasteObjects(st: Store, docId: string, data: CopiedObjects, delta: Pt = { x: 20, y: 20 }): Obj[] {
  const objects = structuredClone(data.objs), made: Obj[] = [];
  const map = new Map<Id, Id>(objects.map((o, i) => [o.id, st.page.nextId + i]));
  const offset = ({ x, y }: Pt) => ({ x: x + delta.x, y: y + delta.y });
  for (const { id, def: original, external, at, colorBy, ...attrs } of objects) {
    const def = remapDef(original, map);
    if (def.k === 'button' && def.action.type === 'link' && !def.action.url) {
      const key = data.docId === docId ? data.linkTargets.get(id) : undefined;
      retargetPageLink(def, key === undefined ? 0 : st.pageNumber(key));
    }
    if (def.k === 'free') Object.assign(def, offset(def));
    if (def.k === 'text' || def.k === 'button' || (def.k === 'image' && !def.placement)) def.at = offset(def.at);
    if (def.k === 'image' && !def.placement && def.affine) { def.affine[2] += delta.x; def.affine[5] += delta.y; }
    if (def.k === 'stroke') def.pts = def.pts.map(offset);
    const o = st.add(def, { ...attrs, at: at && offset(at), colorBy: colorBy && { ...colorBy, param: map.get(colorBy.param) ?? colorBy.param } }, false);
    if (!external) made.push(o);
  }
  st.recompute(map.values());
  return made;
}
