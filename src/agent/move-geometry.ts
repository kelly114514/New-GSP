import { classOf, movableRoots, ptOf } from '../core/construct';
import { projectOnPath } from '../core/engine';
import { add, dilatePt, rotatePt, type Pt } from '../core/geom';
import type { Obj } from '../core/model';
import type { Store } from '../core/store';
import { choice, targets } from './buttons';
import { AgentError, number, type Parameters } from './response';

export function moveGeometry(store: Store, args: Parameters, resolve: (input: unknown) => Obj) {
  const bounds = (value: unknown, label: string) => number(value, label, -1e9, 1e9);
  const mode = choice(args.mode, 'mode', ['move', 'rotate', 'scale'] as const);
  const selected = targets(args.objects, 'objects', resolve);
  const roots = movableRoots(store, selected), requested = new Set(selected);
  const one = selected.length === 1 ? store.get(selected[0]) : undefined;
  if (mode === 'move' && one && classOf(one, store.page) === 'point' && !roots.free.has(one.id) && !roots.path.has(one.id)) {
    throw new AgentError('invalid_geometry', '派生点需要移动它的构造前提');
  }
  let transform: (point: Pt) => Pt;
  if (mode === 'move') {
    const delta = { x: bounds(args.dx, 'dx'), y: bounds(args.dy, 'dy') };
    transform = p => add(p, delta);
  } else {
    const center = ptOf(store, resolve(args.center).id);
    if (!center) throw new AgentError('invalid_geometry', '中心应为已定义的点');
    if (mode === 'rotate') {
      const radians = bounds(args.degrees, 'degrees') * Math.PI / 180;
      transform = p => rotatePt(p, center, radians);
    } else {
      const factor = number(args.factor, 'factor', 1e-9, 1e9);
      transform = p => dilatePt(p, center, factor);
    }
  }
  const slide: { obj: Obj; at: Pt }[] = [];
  if (mode === 'move') for (const id of roots.path) {
    const obj = store.get(id), at = ptOf(store, id);
    if (obj?.def.k === 'onpath' && at && !requested.has(obj.def.path)) slide.push({ obj, at });
  }
  if (!roots.free.size && !slide.length) throw new AgentError('invalid_geometry', '所给对象没有可移动的前提');
  for (const id of roots.free) {
    const d = store.get(id)?.def;
    if (d?.k === 'free') {
      const p = transform(d);
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new AgentError('invalid_geometry', '目标坐标超出可表示范围');
      store.moveFree(id, p.x, p.y, false);
    }
  }
  if (roots.free.size) store.recompute(roots.free);
  for (const { obj, at } of slide) {
    const d = obj.def;
    if (d.k !== 'onpath') continue;
    const projected = projectOnPath(store.page, store.results, d.path, transform(at), !!d.abs);
    if (!projected) throw new AgentError('undefined_geometry', '不能把路径点投影到更新后的路径');
    store.update(obj.id, { ...d, t: projected.t, ...(d.edge !== undefined ? projected.side : undefined), ...(projected.abs ? { abs: true } : {}) });
  }
  return { objects: [], affected: roots.free.size + slide.length };
}
