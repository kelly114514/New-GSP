import type { Results, Shape } from './engine';
import type { Id } from './model';

type Point = Extract<Shape, { k: 'pt' }>;
interface Block { id: Id; xy: Float64Array }
export type DragFrame = Results | { map: Results; blocks: Block[] };

function simple(s?: Shape): s is Point {
  return s?.k === 'pt' && Object.keys(s).length === 2 && Object.keys(s.p).length === 2 &&
    typeof s.p.x === 'number' && typeof s.p.y === 'number';
}

/** 只把无附加属性的坐标列转成可移交缓冲区，颜色、层次、状态索引等留在原位。 */
export function packFrame(results: Results): { frame: DragFrame; transfer: ArrayBuffer[] } {
  const blocks: Block[] = [], transfer: ArrayBuffer[] = [];
  let map: Results | undefined;
  for (const [id, result] of results) {
    const s = result.shape;
    if (s?.k !== 'iter' && s?.k !== 'multi') continue;
    const count = s.k === 'iter' ? s.states.length : s.items.length;
    if (count < 2048) continue;
    if (s.k === 'iter' ? !s.states.every(row => row.length === 1 && !('randomPoints' in row) && row[0].status === 'ok' &&
      Object.keys(row[0]).length === 2 && simple(row[0].shape)) : !s.items.every(simple)) continue;
    const xy = new Float64Array(count * 2);
    for (let i = 0; i < count; i++) {
      const { p } = (s.k === 'iter' ? s.states[i][0].shape : s.items[i]) as Point;
      xy[2*i] = p.x; xy[2*i+1] = p.y;
    }
    map ??= new Map(results);
    map.set(id, { ...result, shape: s.k === 'iter' ? { ...s, states: [] } : { ...s, items: [] } });
    blocks.push({ id, xy }); transfer.push(xy.buffer);
  }
  return { frame: map ? { map, blocks } : results, transfer };
}

export function unpackFrame(frame: DragFrame): Results {
  if (frame instanceof Map) return frame;
  for (const { id, xy } of frame.blocks) {
    const s = frame.map.get(id)!.shape!;
    for (let i = 0; i < xy.length; i += 2) {
      const shape: Point = { k: 'pt', p: { x: xy[i], y: xy[i+1] } };
      if (s.k === 'iter') s.states.push([{ shape, status: 'ok' }]);
      else if (s.k === 'multi') s.items.push(shape);
    }
  }
  return frame.map;
}
