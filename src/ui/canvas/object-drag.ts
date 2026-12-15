/** 对象拖动、旋转和缩放。管理后台重算的提交、取消及工作线程生命周期。 */
import * as G from '../../core/geom';
import { classOf, dragSysUnit, movableRoots } from '../../core/construct';
import { unpackFrame, type DragFrame } from '../../core/drag-transfer';
import { projectOnPath } from '../../core/engine';
import type { Pt } from '../../core/geom';
import { descendants, type Id, type Obj, type Page } from '../../core/model';
import { typeName } from '../../core/object-names';
import type { CanvasInput } from './input';
import { boxAt, isBoxy, type BackgroundDrag } from './interaction';

export class ObjectDrag {
  constructor(private readonly input: CanvasInput) {}

  private get view() { return this.input.view; }

  // ---- 拖动对象 ----
  /** 一个对象依赖的自由点（沿依赖链向上直到自由点或路径点）。 */
  dragObjects(p: Pt) {
    const d = this.input.drag, st = this.view.store;
    if (!d.down) return;
    if (d.unit) { const sys = st.get(d.unit.sys); if (sys) { dragSysUnit(st, sys, d.unit.point, p); st.recompute(); } return; }
    if (d.boxes) { this.moveBoxes(p); return; }
    if (!d.base!.size && !d.basePathPoints!.size) {
      // 第一次移动：确定要移动谁
      const clicked = st.get(d.down.id)!;
      if (this.view.tool === 'move' && !d.down.wasSelected && !d.shift) this.view.setSel([clicked.id]);
      // 坐标系的单位点：拖动改变单位长度
      const sys = classOf(clicked, st.page) === 'point' ? st.page.objects.find(o => o.def.k === 'sys' && (o.def.unitX === clicked.id || o.def.unitY === clicked.id)) : undefined;
      if (sys) { st.begin('移动点'); d.unit = { sys: sys.id, point: clicked.id }; dragSysUnit(st, sys, clicked.id, p); st.recompute(); return; }
      // 按在文字型对象上：只移动选中的文字型对象本身；按在几何对象上：只移动几何对象（选中的度量值不把它度量的点一起带走）
      const selected = (this.view.sel.includes(d.down.id) ? this.view.sel : [d.down.id]).map(id => st.get(id)).filter((o): o is Obj => !!o);
      if (isBoxy(clicked)) {
        const boxes = new Map<Id, Pt>();
        for (const o of selected) { const at = isBoxy(o) ? boxAt(o) : undefined; if (at) boxes.set(o.id, { ...at }); }
        if (!boxes.size) { d.mode = 'none'; return; }
        st.begin(`移动${typeName(clicked)}`); d.boxes = boxes; this.moveBoxes(p); return;
      }
      const target = selected.filter(o => !isBoxy(o)).map(o => o.id);
      const r = movableRoots(st, target);
      // 在点上拖动：只动它；路径点沿路径滑动
      if (classOf(clicked, st.page) === 'point' && target.length <= 1) {
        const pr = movableRoots(st, [d.down.id]);
        r.free = pr.free; r.path = pr.path;
        if (clicked.def.k !== 'free' && clicked.def.k !== 'onpath') { r.free = new Set(); r.path = new Set(); }
      }
      if (!r.free.size && !r.path.size) { d.mode = 'none'; return; }
      st.begin(this.dragName(clicked));
      for (const id of r.free) { const o = st.get(id)!; if (o.def.k === 'free') d.base!.set(id, { x: o.def.x, y: o.def.y }); }
      for (const id of r.path) {
        const o = st.get(id)!, shape = st.results.get(id)?.shape;
        if (o.def.k === 'onpath' && shape?.k === 'pt' && !target.includes(o.def.path)) d.basePathPoints!.set(id, shape.p);
      }
      if (!d.basePathPoints!.size) this.startBackgroundDrag(r.free);
    }
    const dx = p.x - d.start.x, dy = p.y - d.start.y;
    // 先合并自由点的变更，再把路径点投影到更新后的路径。
    if (d.base!.size) {
      const snap = d.base!.size === 1 && classOf(st.get(d.down.id)!, st.page) === 'point';
      const positions = new Map<Id, Pt>();
      for (const [id, b] of d.base!) {
        const at = { x: b.x + dx, y: b.y + dy };
        positions.set(id, snap ? this.input.gridSnap(at) : at);
      }
      this.moveFreePoints(positions);
    }
    // 路径若也由本批路径点驱动，保留原来的顺序投影及求值。
    const points = d.basePathPoints!;
    const affected = points.size > 1 ? descendants(st.page, points.keys()) : undefined;
    const batch = affected && !Array.from(points.keys()).some(id => {
      const def = st.get(id)?.def;
      return def?.k === 'onpath' && affected.has(def.path);
    });
    const changed: Id[] = [];
    for (const [id, origin] of points) {
      const o = st.get(id)!; if (o.def.k !== 'onpath') continue;
      const pr = projectOnPath(st.page, st.results, o.def.path, { x: origin.x + dx, y: origin.y + dy }, !!o.def.abs);
      if (pr) { st.update(id, { ...o.def, t: pr.t, ...(o.def.edge !== undefined ? pr.side : undefined), ...(pr.abs ? { abs: true } : {}) }, !batch); if (batch) changed.push(id); }
    }
    if (changed.length) st.recompute(changed);
  }
  private moveBoxes(p: Pt) {
    const d = this.input.drag, st = this.view.store, dx = p.x - d.start.x, dy = p.y - d.start.y;
    for (const [id, b] of d.boxes!) {
      const o = st.get(id); if (!o) continue;
      const at = { x: b.x + dx, y: b.y + dy };
      if (o.def.k === 'text' && o.def.anchor !== undefined) st.update(id, { ...o.def, off: at }, false);
      else if (o.def.k === 'image' && o.def.affine) { const m = [...o.def.affine] as import('../../core/image').Affine; m[2] += at.x - o.def.at.x; m[5] += at.y - o.def.at.y; st.update(id, { ...o.def, at, affine: m }, false); }
      else if (o.def.k === 'text' || o.def.k === 'button' || o.def.k === 'image') st.update(id, { ...o.def, at }, false);
      else o.at = at;
    }
    st.recompute([...d.boxes!.keys()]);
  }
  private dragName(o: Obj): string {
    const page = this.view.store.page;
    return classOf(o, page) === 'point' ? '移动点' : `平移${typeName(o, page)}`;
  }

  // ---- 旋转 / 缩放工具 ----
  transformDrag(p: Pt) {
    const d = this.input.drag, st = this.view.store;
    if (!d.base) return;
    if (!d.center) {
      const shape = st.results.get(this.transformCenter())?.shape;
      if (shape?.k !== 'pt') return;
      d.center = shape.p;
    }
    if (!st.inTransaction) {
      st.begin(this.view.tool === 'rotate' ? '旋转' : '缩放');
      this.startBackgroundDrag(d.base.keys());
    }
    const c = d.center;
    const a0 = G.angleOf(c, d.start), a1 = G.angleOf(c, p), k = G.dist(c, p) / Math.max(1e-6, G.dist(c, d.start));
    const positions = new Map<Id, Pt>();
    for (const [id, b] of d.base) positions.set(id, this.view.tool === 'rotate' ? G.rotatePt(b, c, a1 - a0) : G.dilatePt(b, c, k));
    this.moveFreePoints(positions);
  }

  /** 只对依赖重型轨迹或迭代的自由点拖动启用。普通图形和依赖当前路径的投影继续同步计算。 */
  private startBackgroundDrag(ids: Iterable<Id>) {
    const st = this.view.store;
    if (st.fullEvalMs < 40 || this.view.app.anim.running || st.ctx.posOverride?.size) return;
    const affected = descendants(st.page, ids);
    if (!st.page.objects.some(o => affected.has(o.id) && (o.def.k === 'locus' || o.def.k === 'iterate'))) return;
    let worker: Worker;
    try { worker = new Worker(new URL('../drag-worker.ts', import.meta.url), { type: 'module' }); }
    catch { return; }
    const bg: BackgroundDrag = { worker, page: st.page, original: { ctx: st.ctx, results: st.results } };
    this.input.drag.background = bg;
    worker.onmessage = (event: MessageEvent<DragFrame>) => {
      if (event.currentTarget !== bg.worker || this.input.drag.background !== bg || !bg.running) return;
      const { positions, results, ctx } = bg.running;
      bg.running = undefined;
      if (st.page !== bg.page || !st.inTransaction) { this.stopBackgroundDrag(); return; }
      if (st.results === results && st.ctx === ctx && (!bg.dialog || bg.next === positions)) {
        this.applyFreePoints(positions);
        st.results = unpackFrame(event.data);
        bg.shown = positions;
        this.view.invalidate();
      }
      if (bg.dialog && bg.shown === bg.next) {
        this.stopBackgroundDrag();
        st.commit();
      } else this.runBackgroundDrag(bg);
    };
    worker.onerror = e => {
      e.preventDefault();
      if (e.currentTarget !== bg.worker || this.input.drag.background !== bg) return;
      const { next, dialog } = bg;
      this.stopBackgroundDrag();
      if (next && st.page === bg.page && st.inTransaction) {
        this.moveFreePoints(next);
        if (dialog) st.commit();
        this.view.invalidate();
      }
    };
  }

  private applyFreePoints(positions: Map<Id, Pt>) {
    for (const [id, at] of positions) this.view.store.moveFree(id, at.x, at.y, false);
  }

  private moveFreePoints(positions: Map<Id, Pt>) {
    const bg = this.input.drag.background;
    if (!bg) {
      this.applyFreePoints(positions);
      this.view.store.recompute(positions.keys());
      return;
    }
    if (bg.next && [...positions].every(([id, at]) => {
      const last = bg.next!.get(id);
      return last?.x === at.x && last.y === at.y;
    })) return;
    bg.next = positions;
    this.runBackgroundDrag(bg);
  }

  private runBackgroundDrag(bg: BackgroundDrag) {
    const st = this.view.store, positions = bg.next;
    if (bg.running || !positions || positions === bg.shown) return;
    bg.running = { positions, results: st.results, ctx: st.ctx };
    const page: Page = { ...st.page, objects: st.page.objects.map(o => {
      const at = positions.get(o.id);
      return at && o.def.k === 'free' ? { ...o, def: { k: 'free', ...at } } : o;
    }) };
    const posOverride = new Map(st.ctx.posOverride);
    for (const id of positions.keys()) posOverride.delete(id);
    bg.worker.postMessage({ page, ctx: { ...st.ctx, posOverride } });
  }

  get dragCompleting() { return !!this.input.drag.background?.dialog; }
  get backgroundDragging() { return !!this.input.drag.background; }

  finishBackgroundDrag(bg: BackgroundDrag) {
    if (bg.shown === bg.next) { this.stopBackgroundDrag(); this.view.store.commit(); return; }
    const dialog = document.createElement('dialog');
    dialog.className = 'dlg';
    const message = document.createElement('div');
    message.className = 'dlg-body';
    message.textContent = '正在计算拖动后的图形…';
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    cancel.onclick = () => this.input.cancelDrag();
    dialog.addEventListener('cancel', e => { e.preventDefault(); this.input.cancelDrag(); });
    dialog.append(message, cancel);
    bg.dialog = dialog;
    bg.completion = new Promise(resolve => { bg.settle = resolve; });
    document.body.append(dialog);
    dialog.showModal();

    // 松手后只等最终落点。中途帧仍在算时，释放旧 Worker 并直接算最终帧。
    if (bg.running && bg.running.positions !== bg.next) {
      const old = bg.worker;
      try {
        const worker = new Worker(new URL('../drag-worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = old.onmessage;
        worker.onerror = old.onerror;
        bg.worker = worker;
        old.terminate();
        bg.running = undefined;
        this.runBackgroundDrag(bg);
      } catch { /* 旧 Worker 仍可接着处理最终帧。 */ }
    }
  }

  stopBackgroundDrag() {
    const bg = this.input.drag.background;
    if (!bg) return;
    this.input.drag.background = undefined;
    bg.worker.terminate();
    bg.dialog?.remove();
    bg.settle?.();
  }

  /** 从系统标题栏关闭时，也要等松手时的最后一次提交。 */
  async waitForDrag() {
    await this.input.drag.background?.completion;
  }

  /** 旋转和缩放共用中心，未标记时取离绘图区中心最近的点。 */
  transformCenter(): Id {
    const st = this.view.store, marked = this.view.marks.center;
    if (marked !== undefined && st.results.get(marked)?.shape?.k === 'pt') return marked;
    const { x0, x1, y0, y1 } = this.view.viewRect();
    const middle = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    let nearest: Id | undefined, distance = Infinity;
    for (const obj of st.page.objects) {
      if (obj.hidden) continue;
      const shape = st.results.get(obj.id)?.shape;
      if (shape?.k !== 'pt') continue;
      const d = G.dist(shape.p, middle);
      if (d < distance) { nearest = obj.id; distance = d; }
    }
    return this.view.marks.center = nearest ?? st.run('建立变换中心', () => st.add({ k: 'free', ...middle })).id;
  }

  /** 记录自由点初始位置。首次移动时才决定变换中心。 */
  beginTransform(p: Pt) {
    const st = this.view.store, d = this.input.drag;
    const roots = movableRoots(st, this.view.sel).free;
    if (!roots.size) return;
    const base = new Map<Id, Pt>();
    for (const id of roots) { const o = st.get(id); if (o?.def.k === 'free') base.set(id, { x: o.def.x, y: o.def.y }); }
    d.mode = 'transform'; d.base = base; d.start = p;
  }
}
