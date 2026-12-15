/** 单个文档窗口。管理页面、视口与绘制，保留命令和工具使用的画布接口。 */
import * as G from '../core/geom';
import type { App } from '../app';
import { marksUsable, type Marks } from '../core/construct';
import { isLine, type Results } from '../core/engine';
import type { Pt } from '../core/geom';
import { hitRadii, shapeHitsRect, view as hitView, type Power, type Rect } from '../core/hit';
import { visitShapes } from '../core/iteration-display';
import {
  byId,
  DEFAULT_DISPLAY,
  pageDisplay,
  type DisplayPrefs,
  type Doc,
  type FontSpec,
  type Id,
  type Obj,
  type Page,
} from '../core/model';
import { Store } from '../core/store';
import type { Tool } from '../core/tooling';
import { paintMarker } from './bitmap-function';
import { CanvasEditors } from './canvas/editors';
import { CanvasInput } from './canvas/input';
import type { Snap } from './canvas/interaction';
import { CanvasPicking, type CanvasPick } from './canvas/picking';
import { applyDisplay, clipStraight, drawPage, drawPoint, releaseImages, strokeShape } from './render';

export type ToolId = 'move' | 'rotate' | 'scale' | 'point' | 'circle' | 'segment' | 'ray' | 'line' | 'poly-fill' | 'poly-both' | 'poly-edges' | 'text' | 'marker' | 'info' | 'custom';
export const CONSTRUCT_TOOLS: ToolId[] = ['point', 'circle', 'segment', 'ray', 'line'];

/** 标记闪烁各帧的持续时间和轮廓半径。原版实测见 canvas-interactions.md §22。 */
const MARK_FRAME_MS = 62;
const CENTER_RINGS = [[], [], [10], [14], [10, 18], [14], [10], [], []];
const MIRROR_SQUARES = [[], [6], [10], [6, 14], [10, 18], [6, 14], [10], [6], []];
/** 直线型对象落在视图里的可见部分（线段取全长，射线从端点起，直线两头到视图边），完全在外面则 undefined。 */
function visibleSpan(s: { a: Pt; b: Pt; ext: G.Extent }, r: Rect): [Pt, Pt] | undefined {
  const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
  if (!dx && !dy) return undefined;
  let t0 = s.ext === 'line' ? -Infinity : 0, t1 = s.ext === 'segment' ? 1 : Infinity;
  for (const [p, q] of [[-dx, s.a.x - r.x0], [dx, r.x1 - s.a.x], [-dy, s.a.y - r.y0], [dy, r.y1 - s.a.y]] as const) {
    if (p === 0) { if (q < 0) return undefined; continue; }
    const t = q / p; if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
  }
  return t0 > t1 ? undefined : [{ x: s.a.x + dx * t0, y: s.a.y + dy * t0 }, { x: s.a.x + dx * t1, y: s.a.y + dy * t1 }];
}
export class DocView {
  private readonly editors = new CanvasEditors(this);
  private readonly input = new CanvasInput(this, this.editors);
  private readonly picking = new CanvasPicking(this, {
    disposed: () => this.disposed,
    clearHover: () => { this.input.hoverId = undefined; },
    invalidateOverlay: () => this.invalidateOverlay(),
  });

  readonly agentId = crypto.randomUUID();
  agentLocked = false;
  agentControlEpoch = 0;
  userCommands = 0;
  /** 打开文档时的程序默认值；之后修改“新建画板”默认值不改变已打开的旧文档。 */
  readonly fallbackDisplay: DisplayPrefs;
  readonly el = document.createElement('div');
  readonly canvas = document.createElement('canvas');
  readonly trace = document.createElement('canvas');
  readonly overlay = document.createElement('canvas');
  readonly title = document.createElement('div');
  store: Store;
  sel: Id[] = [];
  private readonly pageSelections = new Map<number, Id[]>();
  private readonly pageMarks = new Map<number, Marks>();
  private shownPage: number;
  get marks(): Marks {
    const key = this.store.pageKey(this.store.page);
    let marks = this.pageMarks.get(key);
    if (!marks) this.pageMarks.set(key, marks = {});
    return marks;
  }
  set marks(marks: Marks) { this.pageMarks.set(this.store.pageKey(this.store.page), marks); }
  /** 标记指示只在发起动作的页面上绘制。 */
  private markFx?: { kind: 'center' | 'mirror'; id: Id; page: Page; t0: number };
  path?: string;
  tool: ToolId = 'move';
  /** 自定义工具已经点选的前提条件（对象 ID，按点选顺序）。 */
  toolPicks: (Id | undefined)[] = [];
  pointerOnCanvas = false;
  /** 对话框里的变换预览（浅色画在预览层）。 */
  ghost?: { page: Page; results: Results };
  private raf = 0;
  private overlayRaf = 0;
  private tracedLast = new Map<Id, string | undefined>();
  private traceRemaining = 0;
  private disposed = false;
  private hasViewport = false;
  private stopStore: () => void;
  private resizeObserver: ResizeObserver;
  private onImageLoaded = () => { this.painted = undefined; this.invalidate(); };
  scroll: Pt = { x: 0, y: 0 };
  tChanges = new Map<Id, number>();       // 动画运行时覆盖（不写入定义）

  constructor(public app: App, store: Store, readonly rid = `doc-${crypto.randomUUID()}`) {
    this.fallbackDisplay = structuredClone(app.settings.display ?? DEFAULT_DISPLAY);
    this.store = store;
    store.selection = () => this.sel;
    this.el.className = 'docwin';
    this.canvas.addEventListener('contextrestored', () => { this.painted = undefined; this.invalidate(); });
    this.title.className = 'doctitle';
    this.canvas.className = 'cv'; this.trace.className = 'cv'; this.overlay.className = 'cv';
    const box = document.createElement('div'); box.className = 'cvbox';
    box.append(this.trace, this.canvas, this.overlay);
    // 文档窗口右侧、底部的滚动条（原版空白文档也显示）
    const wrap = document.createElement('div'); wrap.className = 'cvwrap';
    this.sbV.className = 'sb sbv'; this.sbH.className = 'sb sbh';
    this.sbV.append(this.sbVin); this.sbH.append(this.sbHin);
    const corner = document.createElement('div'); corner.className = 'sbcorner';
    wrap.append(box, this.sbV, this.sbH, corner);
    this.el.append(this.title, wrap);
    this.sbV.addEventListener('scroll', () => this.onBar());
    this.sbH.addEventListener('scroll', () => this.onBar());
    this.input.bind(this.overlay);
    this.scroll = { ...(store.page.scroll ?? { x: 0, y: 0 }) };
    this.shownPage = store.pageKey(store.page);
    this.stopStore = store.on(() => {
      this.syncPageState();
      const marks = this.pageMarks.get(this.shownPage);
      if (marks) {
        const usable = marksUsable(store, marks);
        for (const key of Object.keys(usable) as (keyof typeof usable)[]) if (!usable[key]) delete marks[key];
        if (marks.rectDistances?.some(id => !store.get(id))) delete marks.rectDistances;
      }
      this.app.clearCleanRecovery(this);
      this.invalidate();
    });
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(box);
  }

  dispose() {
    this.disposed = true;
    this.cancelCanvasPick();
    this.finishParameterEdit(false);
    this.input.movement.stopBackgroundDrag();
    this.stopStore();
    releaseImages(this.onImageLoaded);
    this.resizeObserver.disconnect();
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.overlayRaf) cancelAnimationFrame(this.overlayRaf);
    this.raf = this.overlayRaf = 0;
    for (const c of [this.canvas, this.trace, this.overlay]) { c.width = 1; c.height = 1; }
  }

  private sbV = document.createElement('div');
  private sbH = document.createElement('div');
  private sbVin = document.createElement('div');
  private sbHin = document.createElement('div');
  private barMin: Pt = { x: 0, y: 0 };
  private barSync = false;

  /** 滚动范围：内容范围与当前视图的并集，四周留些余量。 */
  private syncBars() {
    const vr = this.viewRect(), w = vr.x1 - vr.x0, h = vr.y1 - vr.y0;
    let x0 = Math.min(0, vr.x0), y0 = Math.min(0, vr.y0), x1 = Math.max(w, vr.x1), y1 = Math.max(h, vr.y1);
    const grow = (x: number, y: number) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      // 发散迭代可得到极大的有限坐标；滚动条不能按这些值分配原生布局范围。
      x = Math.max(vr.x0 - 1e6, Math.min(vr.x1 + 1e6, x));
      y = Math.max(vr.y0 - 1e6, Math.min(vr.y1 + 1e6, y));
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    };
    for (const o of this.store.page.objects) {
      if (o.hidden) continue;
      const s = this.store.results.get(o.id)?.shape;
      if (s?.k === 'pt') grow(s.p.x, s.p.y);
      else if (s?.k === 'box') { grow(s.at.x, s.at.y); grow(s.at.x + s.w, s.at.y + s.h); }
      else if (s?.k === 'circle') { grow(s.c.c.x - s.c.r, s.c.c.y - s.c.r); grow(s.c.c.x + s.c.r, s.c.c.y + s.c.r); }
      else if (o.at) grow(o.at.x, o.at.y);
    }
    this.barMin = { x: x0, y: y0 };
    // 拖动时范围常常不变；写尺寸和滚动位置都会强制重新布局，没变就不写。
    const b = this.barShown, h1 = Math.ceil(y1 - y0), w1 = Math.ceil(x1 - x0), top = this.scroll.y - y0, left = this.scroll.x - x0;
    if (b.h === h1 && b.w === w1 && b.top === top && b.left === left) return;
    this.barSync = true;
    if (b.h !== h1) this.sbVin.style.height = `${h1}px`;
    if (b.w !== w1) this.sbHin.style.width = `${w1}px`;
    this.sbV.scrollTop = top; this.sbH.scrollLeft = left;
    this.barShown = { h: h1, w: w1, top, left };
    this.barSync = false;
  }
  private barShown = { h: -1, w: -1, top: NaN, left: NaN };
  private onBar() {
    if (this.disposed || this.barSync) return;
    const nx = this.barMin.x + this.sbH.scrollLeft, ny = this.barMin.y + this.sbV.scrollTop;
    if (Math.abs(nx - this.scroll.x) < 0.5 && Math.abs(ny - this.scroll.y) < 0.5) return;
    this.scroll = { x: nx, y: ny }; this.updateView(); this.eraseTraces(); this.invalidate();
  }

  get dpr() { return window.devicePixelRatio || 1; }
  get power(): Power { return this.app.settings.power; }
  get box() { return this.canvas.parentElement!; }

  resize() {
    if (this.disposed) return;
    let r = this.box.getBoundingClientRect();
    const d = this.dpr;
    if (r.width < 1 || r.height < 1) {
      if (this.hasViewport || this.app.active === this) return;
      const viewport = this.app.active?.box.getBoundingClientRect();
      if (!viewport?.width || !viewport.height) return;
      r = viewport; // 新打开的后台课件沿用当前文档区尺寸，不必抢占焦点。
    }
    this.hasViewport = true;
    hitView.zoom = d;
    const w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d));
    const resetTrace = this.trace.width !== w || this.trace.height !== h;
    for (const c of [this.canvas, this.trace, this.overlay]) {
      c.style.width = `${r.width}px`; c.style.height = `${r.height}px`;
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    }
    this.updateView();
    if (resetTrace) { this.painted = undefined; this.eraseTraces(); }
    this.invalidate();
  }
  /** 页面坐标：1 单位 = 1 个 96 dpi 的逻辑像素（CSS 像素），和原版文件里的坐标一致；屏幕缩放 150% 时画出来是 1.5 个物理像素。 */
  toPage(e: { clientX: number; clientY: number }): Pt {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left + this.scroll.x, y: e.clientY - r.top + this.scroll.y };
  }
  viewRect(): Rect { const d = this.dpr; return { x0: this.scroll.x, y0: this.scroll.y, x1: this.scroll.x + this.canvas.width / d, y1: this.scroll.y + this.canvas.height / d }; }
  updateView() { this.store.setView(this.viewRect()); }

  get interactionBusy() {
    return this.userCommands > 0 || this.pointerGestureActive || this.drag.mode !== 'none' || !!(this.textEdit || this.editors.parameterEdit || this.picking.pendingCanvasPick || this.picking.dialogPick);
  }

  captureCanvas(maxSize: number, region?: Rect) {
    if (this.disposed || !this.hasViewport || this.backgroundDragging || this.dragCompleting) return undefined;
    if (this.raf || this.deferredPaint) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      try { this.paint(); }
      finally {
        const active = this.app.active;
        if (active && active !== this) applyDisplay(pageDisplay(active.store.doc, active.store.page, active.fallbackDisplay));
      }
    }
    const viewport = this.viewRect(), dpr = this.dpr;
    const x = Math.max(0, Math.floor(((region?.x0 ?? viewport.x0) - viewport.x0) * dpr));
    const y = Math.max(0, Math.floor(((region?.y0 ?? viewport.y0) - viewport.y0) * dpr));
    const w = Math.min(this.canvas.width, Math.ceil(((region?.x1 ?? viewport.x1) - viewport.x0) * dpr)) - x;
    const h = Math.min(this.canvas.height, Math.ceil(((region?.y1 ?? viewport.y1) - viewport.y0) * dpr)) - y;
    if (w < 1 || h < 1) return undefined;
    const scale = Math.min(1, maxSize / Math.max(w, h));
    const output = document.createElement('canvas');
    output.width = Math.max(1, Math.round(w * scale));
    output.height = Math.max(1, Math.round(h * scale));
    const ctx = output.getContext('2d')!;
    const prefs = pageDisplay(this.store.doc, this.store.page, this.fallbackDisplay);
    ctx.fillStyle = this.store.page.background ?? prefs.background;
    ctx.fillRect(0, 0, output.width, output.height);
    for (const layer of [this.trace, this.canvas, this.overlay]) {
      ctx.drawImage(layer, x, y, w, h, 0, 0, output.width, output.height);
    }
    const png = output.toDataURL();
    const dataUrl = png.length <= 1400000 ? png : output.toDataURL('image/jpeg', 0.88);
    const encoding = dataUrl.indexOf(',');
    return {
      image: { mimeType: dataUrl.slice(5, encoding).split(';')[0], data: dataUrl.slice(encoding + 1) },
      width: output.width, height: output.height, viewport,
      pageX: viewport.x0 + x / dpr, pageY: viewport.y0 + y / dpr,
      pageUnitsPerPixelX: w / dpr / output.width, pageUnitsPerPixelY: h / dpr / output.height,
    };
  }

  invalidate() { if (!this.disposed && !this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); }

  private invalidateOverlay() {
    if (this.disposed || this.raf || this.overlayRaf) return;
    this.overlayRaf = requestAnimationFrame(() => {
      this.overlayRaf = 0;
      if (this.raf) return;
      applyDisplay(pageDisplay(this.store.doc, this.store.page, this.fallbackDisplay));
      this.paintOverlay();
    });
  }

  private painted?: { results: WeakRef<Results>; key: string };
  private deferredPaint = false;
  deferPaint() { this.deferredPaint = true; }
  private paint() {
    this.deferredPaint = false;
    const ctx = this.canvas.getContext('2d')!, page = this.store.page;
    const prefs = pageDisplay(this.store.doc, page, this.fallbackDisplay);
    applyDisplay(prefs);
    const background = page.background ?? prefs.background;
    if (this.shownBackground !== background) this.box.style.background = this.shownBackground = background;
    const hl = this.input.hoverId !== undefined ? [this.input.hoverId] : [];
    if (this.drag.mode === 'construct' && this.drag.first) { const s = this.snapAt(this.drag.cur); if (s.kind !== 'free') hl.push(s.kind === 'point' || s.kind === 'path' ? s.id : 0); }
    const edit = this.editors.parameterEdit;
    const activePick = this.picking.dialogPick?.pick.active;
    const activeId = activePick?.();
    const selection = activePick ? new Set(activeId === undefined ? [] : [activeId]) : new Set(this.sel);
    const pressedButton = this.drag.mode === 'object' && !this.drag.moved ? this.drag.down?.id : undefined;
    const runningButtons = this.app.anim.runningButtons(this), pickLinks = this.picking.dialogPick?.pick.links;
    const view = this.viewRect(), results = this.store.results;
    // 大型静态迭代页只比较定义和显示状态，不序列化展开的图形，也不另存一张位图。
    // 追踪、图片解码及编辑期间仍逐帧画；页面或视图变化必须清除旧命中区域。
    const reusable = !edit && !this.textEdit && !this.store.inTransaction && page.objects.length <= 1000 &&
      page.objects.some(o => {
        if (o.hidden || o.def.k !== 'iterimg') return false;
        const shape = results.get(o.id)?.shape;
        return shape?.k === 'multi' && shape.items.length >= 4096;
      }) && !page.objects.some(o => o.trace || o.def.k === 'image');
    const key = reusable ? JSON.stringify([this.store.revision, page, prefs, view, this.dpr, [...selection],
      hl, pressedButton, runningButtons && [...runningButtons], pickLinks]) : undefined;
    if (!key || this.painted?.results.deref() !== results || this.painted.key !== key) {
      this.painted = undefined;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.setTransform(this.dpr, 0, 0, this.dpr, -this.scroll.x * this.dpr, -this.scroll.y * this.dpr);
      this.input.labelHit.clear();
      drawPage(ctx, page, this.store.results, { selection, highlight: hl, hideHidden: true, skip: this.textEdit ? new Set([this.textEdit.id]) : undefined, labelHit: this.input.labelHit,
        onImageLoaded: this.onImageLoaded, pressedButton, runningButtons,
        parameterEdit: edit && { id: edit.id, text: edit.input.value }, pickLinks, view });
      if (key && key.length <= 262144) this.painted = { results: new WeakRef(results), key };
    }
    if (edit) this.editors.positionParameterEditor();
    this.paintTrace();
    this.paintOverlay();
    this.syncBars();
    const title = this.store.doc.name + (this.store.dirty ? ' *' : '');
    if (this.shownTitle !== title) this.title.textContent = this.shownTitle = title;
  }
  private shownBackground?: string;
  private shownTitle?: string;

  // ------------- 追踪 -------------
  setTracing(targets: Obj[]) {
    const on = !targets.every(o => o.trace);
    this.store.run('追踪', () => {
      for (const o of targets) {
        if (!!o.trace === on) continue;
        o.trace = on;
        if (on) this.tracedLast.set(o.id, JSON.stringify(this.store.results.get(o.id)?.shape));
        else this.tracedLast.delete(o.id);
      }
    }, { history: false });
  }

  private paintTrace() {
    const wasEmpty = !this.hasTraces;
    const ctx = this.trace.getContext('2d')!;
    const view = this.viewRect();
    const clip = { x0: view.x0 - 3, y0: view.y0 - 3, x1: view.x1 + 3, y1: view.y1 + 3 };
    for (const id of this.tracedLast.keys()) {
      const o = this.store.get(id);
      if (!o?.trace || o.hidden) this.tracedLast.delete(id);
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, -this.scroll.x * this.dpr, -this.scroll.y * this.dpr);
    for (const o of this.store.page.objects) {
      if (!o.trace || o.hidden) continue;
      const s = this.store.results.get(o.id)?.shape;
      const key = JSON.stringify(s);
      const moved = this.tracedLast.has(o.id) && this.tracedLast.get(o.id) !== key;
      this.tracedLast.set(o.id, key);
      if (!moved || !s) continue;
      ctx.save(); ctx.strokeStyle = o.style.color; ctx.fillStyle = o.style.color; ctx.lineWidth = 1;
      visitShapes(s, shape => {
        if (shape.k === 'line') {
          const line = clipStraight(shape.s, clip);
          if (!line) return;
          ctx.beginPath(); ctx.moveTo(line[0].x, line[0].y); ctx.lineTo(line[1].x, line[1].y); ctx.stroke();
        } else if (!shapeHitsRect(o, shape, clip)) return;
        else if (shape.k === 'pt') { ctx.beginPath(); ctx.arc(shape.p.x, shape.p.y, 2, 0, G.TAU); ctx.fill(); }
        else if (shape.k === 'circle') { ctx.beginPath(); ctx.arc(shape.c.c.x, shape.c.c.y, shape.c.r, 0, G.TAU); ctx.stroke(); }
        else if (shape.k === 'paths' || shape.k === 'arc') strokeShape(ctx, o, shape, false, false);
        else return;
        this.traceRemaining = 1;
      });
      ctx.restore();
    }
    if (wasEmpty && this.hasTraces) this.app.traceAvailabilityChanged(this);
  }
  eraseTraces() {
    const hadTraces = this.hasTraces;
    const c = this.trace, g = c.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, c.width, c.height);
    this.traceRemaining = 0;
    // 擦除后当前位置不重画：下一次对象移动才会继续留下痕迹
    this.tracedLast.clear();
    for (const o of this.store.page.objects) if (o.trace) this.tracedLast.set(o.id, JSON.stringify(this.store.results.get(o.id)?.shape));
    if (hadTraces) this.app.traceAvailabilityChanged(this);
  }
  /** 淡入淡出：把已有踪迹按比例擦淡一点。 */
  fadeTrace(k: number) {
    if (!this.hasTraces) return;
    if (this.traceRemaining <= k) { this.eraseTraces(); return; }
    const alpha = k / this.traceRemaining;
    this.traceRemaining -= k;
    const g = this.trace.getContext('2d')!;
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'destination-out'; g.fillStyle = `rgba(0,0,0,${alpha})`; g.fillRect(0, 0, this.trace.width, this.trace.height); g.restore();
  }
  get hasTraces() { return this.traceRemaining > 0; }

  // ------------- 预览层 -------------
  private paintOverlay() {
    const ctx = this.overlay.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, this.overlay.width, this.overlay.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, -this.scroll.x * this.dpr, -this.scroll.y * this.dpr);
    const d = this.drag;
    ctx.save();
    if (this.ghost) { ctx.save(); ctx.globalAlpha = 0.4; drawPage(ctx, this.ghost.page, this.ghost.results, { selection: new Set(), hideHidden: true, view: this.viewRect() }); ctx.restore(); }
    if (d.mode === 'box' && d.rect) {
      ctx.fillStyle = 'rgba(200,200,200,0.35)'; ctx.strokeStyle = '#e060a0'; ctx.lineWidth = 1;
      ctx.fillRect(d.rect.x0, d.rect.y0, d.rect.x1 - d.rect.x0, d.rect.y1 - d.rect.y0); ctx.strokeRect(d.rect.x0 + .5, d.rect.y0 + .5, d.rect.x1 - d.rect.x0, d.rect.y1 - d.rect.y0);
    }
    const liveFirst: Snap | undefined = d.mode === 'construct' && d.first ? d.first : this.input.pendingFirst !== undefined ? { kind: 'point', id: this.input.pendingFirst } : undefined;
    if (liveFirst && ['segment', 'ray', 'line', 'circle'].includes(this.tool)) {
      const a = this.snapPoint(liveFirst), s = this.snapAt(d.mode === 'construct' ? d.cur : this.input.pointer), b = this.snapPoint(s);
      ctx.strokeStyle = '#444'; ctx.lineWidth = 1;
      ctx.beginPath();
      if (this.tool === 'circle') ctx.arc(a.x, a.y, G.dist(a, b), 0, G.TAU);
      else {
        const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
        const p0 = this.tool === 'line' ? { x: a.x - dx / l * 4000, y: a.y - dy / l * 4000 } : a;
        const p1 = this.tool === 'segment' ? b : { x: a.x + dx / l * 4000, y: a.y + dy / l * 4000 };
        ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y);
      }
      ctx.stroke();
      if (s.kind === 'point') { const o = this.store.get(s.id)!, p = this.snapPoint(s); drawPoint(ctx, { ...o, style: { ...o.style, pointSize: 3 } }, p, false, true); }
    }
    if (d.mode === 'poly' || (this.tool.startsWith('poly') && this.input.poly.length)) {
      const pts = this.input.poly.filter(s => s.kind !== 'point' || this.store.get(s.id)).map(s => this.snapPoint(s));
      const cur = this.snapPoint(this.snapAt(this.input.pointer));
      if (pts.length >= 1) {
        ctx.fillStyle = 'rgba(128,128,128,0.35)';
        ctx.beginPath(); [...pts, cur].forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); if (pts.length >= 1) ctx.fill();
        ctx.strokeStyle = '#666'; ctx.setLineDash([3, 3]); ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.lineTo(cur.x, cur.y); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = '#ed21d5';
        for (const p of pts) { ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, G.TAU); ctx.fill(); }
      }
    }
    if (d.mode === 'stroke' && d.stroke) {
      const mk = this.app.settings.marker;
      paintMarker(ctx, d.stroke, mk.color, mk.thick ? 4 : 2);
    }
    if (d.mode === 'text-box' && d.rect) { ctx.setLineDash([4, 3]); ctx.strokeStyle = '#333'; ctx.strokeRect(d.rect.x0 + .5, d.rect.y0 + .5, d.rect.x1 - d.rect.x0, d.rect.y1 - d.rect.y0); }
    // 信息气泡
    ctx.font = "13px 'Microsoft YaHei',sans-serif"; ctx.textBaseline = 'top';
    this.bubbles.forEach((b, i) => {
      const last = i === this.bubbles.length - 1;
      ctx.globalAlpha = last ? 1 : 0.45;
      const lines = b.text.split('\n'), w = Math.max(...lines.map(l => ctx.measureText(l).width)) + 14, h = lines.length * 18 + 10;
      ctx.fillStyle = '#fffbe0'; ctx.strokeStyle = '#888'; ctx.beginPath(); ctx.roundRect(b.at.x + 12, b.at.y + 12, w, h, 6); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#000'; lines.forEach((l, j) => ctx.fillText(l, b.at.x + 19, b.at.y + 17 + j * 18));
    });
    this.paintMarkFx(ctx);
    this.picking.paintDialogPick(ctx);
    ctx.restore();
  }

  // ------------- 选择 -------------
  setSel(ids: Id[]) { this.sel = [...new Set(ids)].filter(i => this.store.get(i)); this.app.refresh(); this.invalidate(); }
  switchPage(index: number, agent = false) {
    if (this.agentLocked && !agent) return;
    if (index === this.store.doc.current || index < 0 || index >= this.store.doc.pages.length) return;
    this.commitText();
    this.finishParameterEdit();
    if (this.pointerGestureActive || this.drag.background) this.cancelDrag();
    this.store.switchPage(index);
    this.app.refresh();
  }

  /** 页面更替也可能来自文档选项、撤消或重做。 */
  syncPageState() {
    const page = this.store.page, key = this.store.pageKey(page);
    if (key === this.shownPage) return;
    this.pageSelections.set(this.shownPage, this.sel);
    this.shownPage = key;
    this.sel = (this.pageSelections.get(key) ?? page.savedSelection ?? []).filter(id => this.store.get(id));
    this.cancelCanvasPick();
    this.input.poly = [];
    this.input.pendingFirst = undefined;
    this.toolPicks = [];
    this.input.hoverId = undefined;
    this.clearBubbles();
    this.scroll = { ...(page.scroll ?? { x: 0, y: 0 }) };
    this.updateView();
    this.eraseTraces();
  }

  documentForSave(): Doc {
    const { doc } = this.store;
    return { ...doc, pages: doc.pages.map((page, i) => {
      const ids = i === doc.current ? this.sel : this.pageSelections.get(this.store.pageKey(page));
      if (ids === undefined) return { ...page };
      const existing = new Set(page.objects.map(o => o.id));
      const savedSelection = ids.filter(id => existing.has(id));
      return { ...page, savedSelection: savedSelection.length ? savedSelection : undefined };
    }) };
  }
  clearSel() { if (this.sel.length) this.setSel([]); }

  /** 标记变换中心。由调用方决定该入口是否改变选择。 */
  markCenter(id: Id) {
    this.marks.center = id;
    this.markFx = { kind: 'center', id, page: this.store.page, t0: performance.now() };
    this.app.flashStatus('已标记中心');
    this.invalidateOverlay();
  }

  markMirror(id: Id) {
    this.marks.mirror = id;
    this.markFx = { kind: 'mirror', id, page: this.store.page, t0: performance.now() };
    this.app.flashStatus('已标记镜面');
    this.invalidateOverlay();
  }

  private paintMarkFx(ctx: CanvasRenderingContext2D) {
    const fx = this.markFx;
    if (!fx) return;
    const frame = Math.floor((performance.now() - fx.t0) / MARK_FRAME_MS);
    if (frame >= CENTER_RINGS.length || fx.page !== this.store.page || this.store.get(fx.id)?.hidden) { this.markFx = undefined; return; }
    const sh = this.store.results.get(fx.id)?.shape;
    ctx.save(); ctx.strokeStyle = '#171717'; ctx.lineWidth = 2;
    if (fx.kind === 'center' && sh?.k === 'pt') {
      const { x, y } = sh.p;
      for (const radius of CENTER_RINGS[frame]) {
        ctx.beginPath(); ctx.arc(x, y, radius, 0, G.TAU); ctx.stroke();
      }
      if (frame % 2 === 0) {
        ctx.strokeStyle = '#ed21d5';
        ctx.beginPath(); ctx.arc(x, y, 5.5, 0, G.TAU); ctx.stroke();
      }
      const arm = frame % 2 === 0 ? 3 : 1.5;
      ctx.strokeStyle = '#00cddb'; ctx.lineWidth = frame % 2 === 0 ? 2 : 1;
      ctx.beginPath(); ctx.moveTo(x - arm, y); ctx.lineTo(x + arm, y);
      ctx.moveTo(x, y - arm); ctx.lineTo(x, y + arm); ctx.stroke();
    } else if (fx.kind === 'mirror' && sh?.k === 'line') {
      const span = visibleSpan(sh.s, this.viewRect());
      if (span) {
        ctx.save(); ctx.globalAlpha = 0.75; ctx.strokeStyle = '#ed21d5'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(span[0].x, span[0].y); ctx.lineTo(span[1].x, span[1].y); ctx.stroke(); ctx.restore();
        for (const k of [1 / 3, 2 / 3]) {
          const x = span[0].x + (span[1].x - span[0].x) * k, y = span[0].y + (span[1].y - span[0].y) * k;
          for (const radius of MIRROR_SQUARES[frame]) ctx.strokeRect(x - radius, y - radius, 2 * radius, 2 * radius);
        }
      }
    }
    ctx.restore();
    this.invalidateOverlay();
  }

  private get drag() { return this.input.drag; }
  private get bubbles() { return this.input.bubbles; }

  // 对话框与画布点选
  /** 对话框的悬停和点选共用同一套命中条件。 */
  bindDialogPick(back: HTMLElement, pick: CanvasPick): () => void { return this.picking.bindDialogPick(back, pick); }
  get canvasPickHint() { return this.picking.canvasPickHint; }
  cancelCanvasPick() { return this.picking.cancelCanvasPick(); }
  pickOnCanvas(hint: string, pick: Omit<CanvasPick, 'view' | 'select'>): Promise<Obj | undefined> { return this.picking.pickOnCanvas(hint, pick); }

  // 手势、吸附与工具
  get pointerGestureActive() { return this.input.pointerGestureActive; }
  snapPoint(s: Snap): Pt { return this.input.snapPoint(s); }
  /** 构造工具终点吸附：10 px 内的点 > 路径（依附点）> 自由。 */
  snapAt(p: Pt): Snap { return this.input.snapAt(p); }
  gridSnap(p: Pt): Pt { return this.input.gridSnap(p); }
  /** 把 Snap 变成对象：点直接用，路径上放依附点，空白处放自由点。必须在事务内。 */
  materialize(s: Snap): Id { return this.input.materialize(s); }
  cancelDrag() { return this.input.cancelDrag(); }
  pointerAction(hit?: Id | null): string | undefined { return this.input.pointerAction(hit); }
  /** 显式匹配选中的对象；每个前提必须有唯一候选，歧义时不执行。 */
  matchSelectedToolInputs() { return this.input.matchSelectedToolInputs(); }
  fillAutoInputs(tool: Tool) { return this.input.fillAutoInputs(tool); }
  /** 下一个还没匹配的前提条件序号；全部匹配时为 undefined。 */
  nextToolInput(tool: Tool): number | undefined { return this.input.nextToolInput(tool); }
  clearBubbles() { return this.input.clearBubbles(); }
  onKey(e: KeyboardEvent): boolean { return this.input.onKey(e); }

  // 对象拖动与变换
  get dragCompleting() { return this.input.movement.dragCompleting; }
  get backgroundDragging() { return this.input.movement.backgroundDragging; }
  /** 从系统标题栏关闭时，也要等松手时的最后一次提交。 */
  waitForDrag() { return this.input.movement.waitForDrag(); }
  /** 旋转和缩放共用中心，未标记时取离绘图区中心最近的点。 */
  transformCenter(): Id { return this.input.movement.transformCenter(); }

  // 文本与参数编辑
  get textEdit() { return this.editors.textEdit; }
  createText(r: Rect) { return this.editors.createText(r); }
  beginTextEdit(id: Id, creating = false) { return this.editors.beginTextEdit(id, creating); }
  textEditFont(): FontSpec | undefined { return this.editors.textEditFont(); }
  styleTextSelection(apply: (f: FontSpec) => FontSpec) { return this.editors.styleTextSelection(apply); }
  commitText() { return this.editors.commitText(); }
  finishParameterEdit(commit = true, keepInvalid = false) { return this.editors.finishParameterEdit(commit, keepInvalid); }
  stepParameters(ids: Id[], direction: number): boolean { return this.editors.stepParameters(ids, direction); }
}

export type { CanvasPick } from './canvas/picking';
export { isLine, byId, hitRadii };
