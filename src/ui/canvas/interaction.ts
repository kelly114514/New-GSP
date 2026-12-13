/** 输入、拖动及绘制共享的手势状态与命中计算。 */
import { classOf } from '../../core/construct';
import type { EvalCtx, Results } from '../../core/engine';
import type { Pt } from '../../core/geom';
import type { Rect } from '../../core/hit';
import type { Id, Obj, Page } from '../../core/model';

export type Snap = { kind: 'point'; id: Id } | { kind: 'path'; id: Id; p: Pt } | { kind: 'free'; p: Pt };

export interface Drag {
  mode: 'none' | 'object' | 'box' | 'construct' | 'poly' | 'text-box' | 'stroke' | 'transform' | 'label';
  start: Pt; cur: Pt; moved: boolean; shift: boolean;
  down?: { id: Id; wasSelected: boolean };
  base?: Map<Id, { x: number; y: number }>;      // 拖动前自由点坐标
  basePathPoints?: Map<Id, Pt>;
  first?: Snap;
  rect?: Rect;
  stroke?: Pt[];
  center?: Pt;
  label?: { object: Obj; offset?: Pt };
  textId?: Id;
  /** 拖动文字型对象（度量值、参数、文本、按钮、图片、表格）时它们的起始位置。 */
  boxes?: Map<Id, Pt>;
  /** 正在拖动坐标系的单位点。 */
  unit?: { sys: Id; point: Id };
  background?: BackgroundDrag;
}

export interface BackgroundDrag {
  worker: Worker;
  next?: Map<Id, Pt>;
  shown?: Map<Id, Pt>;
  running?: { positions: Map<Id, Pt>; results: Results; ctx: EvalCtx };
  page: Page;
  original: { ctx: EvalCtx; results: Results };
  dialog?: HTMLDialogElement;
  completion?: Promise<void>;
  settle?: () => void;
}
export const BOXY = new Set(['measure', 'table', 'text', 'button', 'image', 'func']);
export const isBoxy = (o: Obj) => BOXY.has(classOf(o)) && o.def.k !== 'image-clip' && o.def.k !== 'custom-image' && !(o.def.k === 'image' && o.def.placement);
export const boxAt = (o: Obj): Pt | undefined => (o.def.k === 'text' || o.def.k === 'button' || o.def.k === 'image' ? (o.def.k === 'text' && o.def.anchor !== undefined ? o.def.off : o.def.at) : o.at);
export const inBox = (p: Pt, r: Rect) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;

export function stepDirection(e: KeyboardEvent): number {
  if (e.altKey || e.ctrlKey || e.metaKey) return 0;
  if (e.key === '+' || (e.shiftKey && e.code === 'Equal')) return 1;
  if (e.key === '-' || (e.shiftKey && e.code === 'Minus')) return -1;
  return 0;
}
