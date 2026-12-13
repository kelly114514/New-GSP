import { classOf } from '../core/construct';
import { projectOnPath } from '../core/engine';
import { ancestors, baseGeometryDef, isPathDef, type FontSpec, type Id, type Obj } from '../core/model';
import { typeName } from '../core/object-names';
import { remapDef } from '../core/remap';
import type { Store } from '../core/store';

/** 选择的分类统计（保持选择顺序）。 */
export interface Sel {
  objs: Obj[];
  n: number;
  pts: Obj[]; straights: Obj[]; circles: Obj[]; arcs: Obj[]; interiors: Obj[];
  segs: Obj[]; measures: Obj[]; geo: Obj[]; paths: Obj[]; locus: Obj[]; tables: Obj[]; texts: Obj[]; images: Obj[]; buttons: Obj[]; funcs: Obj[]; plots: Obj[]; syss: Obj[];
  onpath: Obj[];
  numeric: Obj[];          // 度量/参数/计算：带数值的对象
  sameType: string | undefined;
}

export function analyseSelection(st: Store, selection: readonly Id[]): Sel {
  const objs = selection.map(id => st.get(id)).filter((o): o is Obj => !!o);
  const classes = new Map(objs.map(o => [o, classOf(o, st.page)]));
  const defs = new Map(objs.map(o => [o, baseGeometryDef(st.page, o.def)]));
  const objectClass = (o: Obj) => classes.get(o)!;
  const by = (c: string) => objs.filter(o => objectClass(o) === c);
  const types = new Set(objs.map(o => typeName(o, st.page)));
  const num = objs.filter(o => st.results.get(o.id)?.shape?.k === 'num' || o.def.k === 'measure' || o.def.k === 'param' || o.def.k === 'calc');
  return {
    objs, n: objs.length, pts: by('point'), straights: by('straight'), circles: by('circle'), arcs: by('arc'), interiors: by('interior'),
    segs: objs.filter(o => defs.get(o)?.k === 'seg'), measures: by('measure'), geo: objs.filter(o => ['point', 'straight', 'circle', 'arc', 'interior', 'locus', 'plot', 'stroke'].includes(objectClass(o))),
    paths: objs.filter(o => isPathDef(defs.get(o)!)), locus: by('locus'), tables: by('table'), texts: by('text'), images: by('image'), buttons: by('button'), funcs: by('func'),
    plots: by('plot'), syss: by('sys'), onpath: objs.filter(o => o.def.k === 'onpath'), numeric: num, sameType: types.size === 1 ? [...types][0] : undefined,
  };
}

export function mergeTextSource(s: Sel): Obj | undefined {
  if (s.n !== 2 || s.pts.length !== 1) return undefined;
  if (s.texts.length) return s.texts[0];
  // 数值快照里，先选点再选参数可用，先选度量再选点为灰。
  const last = s.objs[1];
  return s.numeric.includes(last) || s.funcs.includes(last) ? last : undefined;
}

export function detachedPoint(s: Sel) {
  const p = s.onpath[0];
  const path = p?.def.k === 'onpath' ? p.def.path : undefined;
  return path !== undefined && (s.n === 1 || (s.n === 2 && s.paths.some(o => o.id === path))) ? p : undefined;
}

export function canSplitMerge(st: Store, sel: Sel, shift: boolean) {
  if (detachedPoint(sel) || (shift && mergeTextSource(sel))) return true;
  if (sel.n === 2 && sel.pts.length === 2 && sel.pts.some(o => o.def.k === 'free')) {
    const [a, b] = sel.pts;
    return !ancestors(st.page, [a.id]).has(b.id) && !ancestors(st.page, [b.id]).has(a.id);
  }
  if (sel.n === 2 && sel.pts.length === 1 && sel.paths.length === 1 && sel.pts[0].def.k === 'free') return true;
  return shift && sel.n === 1 && sel.pts.length === 1 && ['rotate', 'reflect', 'dilate', 'translate'].includes(sel.pts[0].def.k);
}

/** 分离/合并：合并两点、合并点到路径、从路径分离点、从定义分离点、合并文本到点。 */
export function applySplitMerge(st: Store, s: Sel, shift: boolean, font: FontSpec): Id | undefined {
  const pos = (id: Id) => { const r = st.results.get(id)?.shape; return r?.k === 'pt' ? r.p : undefined; };
  const source = shift ? mergeTextSource(s) : undefined;
  const detach = detachedPoint(s);
  if (source && source.def.k !== 'text') {
    const anchor = s.pts[0].id, p = pos(anchor);
    if (!p) return;
    const w = 40, h = 24, off = { x: -w / 2, y: -h / 2 };
    const copy = st.run('合并文本到点', () => st.add({
      k: 'text', text: '0', refs: [source.id], anchor, off,
      at: { x: p.x + off.x, y: p.y + off.y }, w, h, font: { ...font },
    }));
    return copy.id;
  }
  st.run('分离/合并', () => {
    if (s.n === 2 && s.pts.length === 2) {
      // 第一个点并入第二个点：凡是依赖前者的对象改为依赖后者，然后删除前者
      let [from, to] = s.pts;
      if (from.def.k !== 'free') [from, to] = [to, from];
      const order = new Map(st.page.objects.map((o, i) => [o.id, i]));
      const children = st.page.objects.filter(o => o.id !== from.id && st.parents(o.id).includes(from.id));
      if (children.some(c => order.get(c.id)! < order.get(to.id)!)) throw new Error('目标点比依赖它的对象创建得晚，不能合并');
      const map = new Map<Id, Id>([[from.id, to.id]]);
      for (const c of children) c.def = remapDef(structuredClone(c.def), map);
      st.page.objects = st.page.objects.filter(o => o.id !== from.id);
      st.recompute();
    } else if (detach) {
      const p = pos(detach.id);
      if (p) st.update(detach.id, { k: 'free', x: p.x, y: p.y });
    } else if (s.n === 2 && s.pts.length === 1 && s.paths.length === 1) {
      const p = s.pts[0], path = s.paths[0], at = pos(p.id);
      if (p.def.k !== 'free' || !at) throw new Error('只有自由点可以合并到路径上');
      const pr = projectOnPath(st.page, st.results, path.id, at);
      if (!pr) throw new Error('这个点不能合并到所选路径');
      if (st.page.objects.findIndex(o => o.id === path.id) > st.page.objects.findIndex(o => o.id === p.id)) throw new Error('路径比这个点创建得晚，不能合并');
      st.update(p.id, { k: 'onpath', path: path.id, t: pr.t, ...(pr.side ?? {}), ...(pr.abs ? { abs: true } : {}) });
    } else if (shift && s.n === 1 && s.pts.length === 1 && ['rotate', 'reflect', 'dilate', 'translate'].includes(s.pts[0].def.k)) {
      const p = pos(s.pts[0].id);
      if (p) st.update(s.pts[0].id, { k: 'free', x: p.x, y: p.y });
    } else if (source) {
      const t = source;
      const ap = pos(s.pts[0].id), tb = st.results.get(t.id)?.shape;
      if (t.def.k === 'text' && ap && tb?.k === 'box') st.update(t.id, { ...t.def, anchor: s.pts[0].id, off: { x: tb.at.x - ap.x, y: tb.at.y - ap.y } });   // 文本随点移动
    }
  });
}
