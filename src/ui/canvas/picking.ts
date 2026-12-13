/** 对话框与临时提示的画布选取。负责悬停反馈、选择和事件监听清理。 */
import { classOf, type ObjClass } from '../../core/construct';
import type { Shape } from '../../core/engine';
import { hitAll, type Rect } from '../../core/hit';
import type { Id, Obj } from '../../core/model';
import { drawPickFeedback, embeddedLinkAt } from '../render';
import type { DocView } from '../docview';
import { inBox } from './interaction';

export interface CanvasPick {
  view: DocView;
  classes: ObjClass[];
  links?: boolean;
  accepts?: (o: Obj, shape: Shape) => boolean;
  select: (o: Obj, shape: Shape) => void;
  /** 有逐项映射时，用当前原象的标记代替普通选择的绘制。 */
  active?: () => Id | undefined;
}
type PickTarget = { id: Id; caption?: Id; bounds?: Rect };
const PICK_FX_MS = 400;
export class CanvasPicking {
  constructor(private readonly view: DocView, private readonly hooks: {
    disposed(): boolean;
    clearHover(): void;
    invalidateOverlay(): void;
  }) {}

  dialogPick?: { pick: CanvasPick; hover?: PickTarget; flash?: { target: PickTarget; time: number } };
  pendingCanvasPick?: { hint: string; finish: (o?: Obj) => void };

  paintDialogPick(ctx: CanvasRenderingContext2D) {
    const state = this.dialogPick;
    if (!state) return;
    const st = this.view.store;
    const draw = ({ id, caption, bounds }: PickTarget, progress?: number) => {
      const obj = st.get(id), shape = st.results.get(id)?.shape, visible = caption === undefined ? obj : st.get(caption);
      if (obj && visible && !visible.hidden && !obj.unselectable && shape &&
        (progress !== undefined || state.pick.accepts?.(obj, shape) !== false)) {
        drawPickFeedback(ctx, obj, shape, this.view.viewRect(), progress, bounds);
      }
    };
    if (state.hover !== undefined) draw(state.hover);
    if (!state.flash) return;
    const progress = (performance.now() - state.flash.time) / PICK_FX_MS;
    if (progress >= 1) { state.flash = undefined; return; }
    draw(state.flash.target, progress);
    this.hooks.invalidateOverlay();
  }

  /** 对话框的悬停和点选共用同一套命中条件。 */
  bindDialogPick(back: HTMLElement, pick: CanvasPick): () => void {
    return this.bindCanvasPick(back, pick);
  }

  get canvasPickHint() { return this.pendingCanvasPick?.hint; }
  cancelCanvasPick() { this.pendingCanvasPick?.finish(); }

  pickOnCanvas(hint: string, pick: Omit<CanvasPick, 'view' | 'select'>): Promise<Obj | undefined> {
    this.cancelCanvasPick();
    const surface = this.view.overlay, cursor = surface.style.cursor;
    surface.tabIndex = -1;
    surface.style.cursor = 'crosshair';
    surface.focus({ preventScroll: true });
    return new Promise(resolve => {
      const finish = (o?: Obj) => {
        this.pendingCanvasPick = undefined;
        stop();
        surface.style.cursor = cursor;
        this.view.app.updateStatus();
        resolve(o);
      };
      const stop = this.bindCanvasPick(surface, { ...pick, view: this.view, select: finish });
      this.pendingCanvasPick = { hint, finish };
      this.view.app.updateStatus();
    });
  }

  private bindCanvasPick(surface: HTMLElement, pick: CanvasPick): () => void {
    const state: NonNullable<CanvasPicking['dialogPick']> = { pick };
    const previous = this.dialogPick;
    const listeners = new AbortController();
    const onCanvas = surface === this.view.overlay, options = { capture: onCanvas, signal: listeners.signal };
    this.dialogPick = state;
    this.hooks.clearHover();
    this.view.invalidate();
    const find = (e: PointerEvent) => {
      if (e.target !== surface || this.hooks.disposed() || this.view.app.active !== this.view) return;
      const p = this.view.toPage(e);
      if (!inBox(p, this.view.viewRect())) return;
      const st = this.view.store;
      if (pick.links) for (const caption of st.page.objects) {
        if (caption.def.k !== 'text' || !caption.def.refs?.length || caption.hidden || caption.unselectable) continue;
        const link = embeddedLinkAt(st.results.get(caption.id)?.shape, p);
        if (!link) continue;
        const obj = st.get(link.id), result = st.results.get(link.id), shape = result?.shape;
        if (obj && !obj.unselectable && result?.status === 'ok' && shape &&
          pick.classes.includes(classOf(obj, this.view.store.page)) && pick.accepts?.(obj, shape) !== false) {
          return { obj, shape, target: { id: obj.id, caption: caption.id, bounds: link.rect } };
        }
      }
      for (const id of hitAll(st.page, st.results, p, this.view.power, { classes: pick.classes })) {
        const obj = st.get(id), shape = st.results.get(id)?.shape;
        if (obj && shape && pick.accepts?.(obj, shape) !== false) return { obj, shape, target: { id } };
      }
    };
    const hover = (target?: PickTarget) => {
      const last = state.hover;
      if (last?.id === target?.id && last?.bounds === target?.bounds) return;
      state.hover = target;
      this.hooks.invalidateOverlay();
    };
    const updateHover = (e: PointerEvent) => {
      if (onCanvas) e.stopImmediatePropagation();
      hover(find(e)?.target);
    };
    surface.addEventListener('pointerover', updateHover, options);
    surface.addEventListener('pointermove', updateHover, options);
    surface.addEventListener('pointerout', e => { if (e.target === surface) hover(); }, options);
    surface.addEventListener('pointerleave', () => hover(), options);
    surface.addEventListener('pointercancel', () => hover(), options);
    if (onCanvas) {
      const suppress = (e: Event) => { e.stopImmediatePropagation(); e.preventDefault(); };
      surface.addEventListener('pointerdown', suppress, options);
      surface.addEventListener('dblclick', suppress, options);
      surface.addEventListener('contextmenu', suppress, options);
    }
    surface.addEventListener(onCanvas ? 'pointerup' : 'pointerdown', e => {
      if (e.button !== 0) return;
      if (onCanvas) e.stopImmediatePropagation();
      const hit = find(e);
      if (!hit) { hover(); return; }
      e.preventDefault();
      pick.select(hit.obj, hit.shape);
      // 点选可能推进到下一项。鼠标留在原处时，按新状态重算它下面的候选。
      updateHover(e);
      state.flash = { target: hit.target, time: performance.now() };
      this.hooks.invalidateOverlay();
    }, options);
    return () => {
      listeners.abort();
      if (this.dialogPick === state) this.dialogPick = previous;
      this.view.invalidate();
    };
  }
}
