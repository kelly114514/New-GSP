import type { Shape } from '../core/engine';
import { shapeHitsRect, type Rect } from '../core/hit';
import type { Obj } from '../core/model';
import type { Store } from '../core/store';
import { AgentError, dict, fieldProjection, invalid, number, paginate, string, type Parameters } from './response';

export function rect(value: unknown): Rect {
  const raw = dict(value, 'region');
  const bounds = { x0: number(raw.x0, 'region.x0', -1e9, 1e9), y0: number(raw.y0, 'region.y0', -1e9, 1e9),
    x1: number(raw.x1, 'region.x1', -1e9, 1e9), y1: number(raw.y1, 'region.y1', -1e9, 1e9) };
  if (bounds.x0 >= bounds.x1 || bounds.y0 >= bounds.y1) invalid('region', '右下角必须在左上角右下方');
  return bounds;
}

export function shapeSummary(shape: Shape | undefined): object | undefined {
  switch (shape?.k) {
    case undefined: return undefined;
    case 'pt': return shape.p;
    case 'line': return { type: shape.k, ...shape.s };
    case 'circle': return { type: shape.k, ...shape.c };
    case 'arc': case 'disk': case 'sector': return { type: shape.k, center: shape.c, radius: shape.r };
    case 'num': return { type: shape.k, quantity: { ...shape.q, v: Number.isFinite(shape.q.v) ? shape.q.v : String(shape.q.v) } };
    case 'coords': return { type: shape.k, x: shape.x, y: shape.y };
    case 'text': return { type: shape.k, text: shape.text.slice(0, 300) };
    case 'multi': return { type: shape.k, items: shape.items.length };
    case 'iter': return { type: shape.k, states: shape.states.length };
    case 'poly': return { type: shape.k, vertices: shape.pts.length };
    case 'paths': return { type: shape.k, paths: shape.paths.length };
    case 'table': return { type: shape.k, rows: shape.rows.length, columns: shape.cols.length };
    case 'box': return { type: shape.k, at: shape.at, width: shape.w, height: shape.h };
    default: return shape && { type: shape.k };
  }
}

const leafCounts = new WeakMap<Shape, number>();
const generatedSnapshots = new WeakMap<Shape, string>();
function count(shape: Shape): number {
  if (shape.k !== 'multi') return 1;
  const cached = leafCounts.get(shape);
  if (cached !== undefined) return cached;
  const value = shape.items.reduce((sum, next) => sum + count(next), 0);
  leafCounts.set(shape, value);
  return value;
}

export function generatedCounts(store: Store) {
  let iterations = 0, states = 0, imageObjects = 0, evaluatedShapes = 0, visibleShapes = 0;
  for (const obj of store.page.objects) {
    if (obj.def.k !== 'iterate' && obj.def.k !== 'iterimg') continue;
    const shape = store.results.get(obj.id)?.shape;
    if (obj.def.k === 'iterate') {
      iterations++;
      if (shape?.k === 'iter') states += shape.states.length;
    } else {
      imageObjects++;
      if (shape) {
        const size = count(shape);
        evaluatedShapes += size;
        if (!obj.hidden) visibleShapes += size;
      }
    }
  }
  return { iterations, states, imageObjects, evaluatedShapes, visibleShapes };
}

export function generated(store: Store, obj: Obj, params: Parameters) {
  const shape = store.results.get(obj.id)?.shape;
  if (!shape || shape.k !== 'multi') throw new AgentError('invalid_geometry', '此对象没有可查询的生成图形');
  let snapshot = generatedSnapshots.get(shape);
  if (!snapshot) { snapshot = crypto.randomUUID(); generatedSnapshots.set(shape, snapshot); }
  if (params.snapshot !== undefined && params.snapshot !== snapshot) throw new AgentError('document_changed', '生成结果已经变化，请从第一页重新查询');
  const kind = params.kind === undefined ? undefined : string(params.kind, 'kind', 60);
  const region = params.region === undefined ? undefined : rect(params.region);
  const depth = params.depth === undefined ? undefined : number(params.depth, 'depth', 1, 100000, true);
  const source = obj.def.k === 'iterimg' ? store.results.get(obj.def.iter)?.shape : undefined;
  const layers = source?.k === 'iter' ? source.layers : undefined;
  if (!layers && depth !== undefined) throw new AgentError('invalid_geometry', '此对象没有迭代层索引');
  const depthOf = (state: number) => {
    if (!layers) return undefined;
    if ('first' in layers) return layers.first + state;
    for (let i = layers.starts.length - 1; i >= 0; i--) if (layers.starts[i].index <= state) return layers.starts[i].depth;
    return undefined;
  };
  function* matching(items: Shape[], index: number[] = [], level?: number): Generator<{ index: number[]; shape: Shape; depth?: number }> {
    for (let i = 0; i < items.length; i++) {
      const shape = items[i];
      const itemDepth = index.length ? level : depthOf(rootIndices?.[i] ?? i);
      if (depth !== undefined && itemDepth !== depth) continue;
      if (shape.k === 'multi') yield* matching(shape.items, [...index, i], itemDepth);
      else if ((!kind || shape.k === kind) && (!region || shapeHitsRect(obj, shape, region))) yield { index: [...index, i], shape, depth: itemDepth };
    }
  }
  const rootIndices = shape.stateIndices;
  const project = fieldProjection<{ index: number[]; depth?: number; kind: Shape['k']; value?: object }>(params.fields, ['index', 'depth', 'kind', 'value']);
  return { snapshot, ...paginate(matching(shape.items), params, ({ index, shape, depth }) => project({ index, depth, kind: shape.k, value: shapeSummary(shape) })) };
}
