import { constructCurveIntersection, isCurvePair } from '../core/construct';
import { findCurveIntersections } from '../core/engine';
/** 单个文档窗口：画布、选择、工具交互。几何运算全部在 core 里，这里只做输入到命令的翻译。 */
import { classOf, constructLines, constructInterior, constructPointOnPath, dragSysUnit, marksUsable, movableRoots, type Marks, type ObjClass } from '../core/construct';
import * as G from '../core/geom';
import type { Pt } from '../core/geom';
import { hitAll, hitRect, hitRadii, nearestPointId, normRect, shapeHitsRect, view as hitView, type Power, type Rect } from '../core/hit';
import { visitShapes } from '../core/iteration-display';
import { isLine, projectToPath, projectOnPath, toSys, fromSys } from '../core/engine';
import { CM, formatQ, type Unit } from '../core/expr';
import { byId, descendants, pageAutoSnap, type Id, type Obj, type FontSpec, type TextRun } from '../core/model';
import { fontAt, replaceText, styleRange } from '../core/text-runs';
import { Store } from '../core/store';
import { toolInputFromHits, toolInputLabel, acceptsInput, applyTool, automaticToolInputs, type Tool } from '../core/tooling';
import { applyDisplay, clipStraight, drawPage, drawPickFeedback, drawPoint, labelAnchor, typeName, wrap, imageLoaded, embeddedButtonAt, embeddedLinkAt, parameterEditors, parameterValueParts, strokeShape, type ParameterEditor } from './render';
import { DEFAULT_DISPLAY, pageDisplay, type DisplayPrefs, type Doc, type Page } from '../core/model';
import { markerDrawing, paintMarker } from './bitmap-function';
import type { EvalCtx, Results, Shape } from '../core/engine';
import type { App } from '../app';

export type ToolId = 'move' | 'rotate' | 'scale' | 'point' | 'circle' | 'segment' | 'ray' | 'line' | 'poly-fill' | 'poly-both' | 'poly-edges' | 'text' | 'marker' | 'info' | 'custom';
export const CONSTRUCT_TOOLS: ToolId[] = ['point', 'circle', 'segment', 'ray', 'line'];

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

type Snap = { kind: 'point'; id: Id } | { kind: 'path'; id: Id; p: Pt } | { kind: 'free'; p: Pt };

interface Drag {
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

interface BackgroundDrag {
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


/** 标记闪烁各帧的持续时间和轮廓半径。原版实测见 canvas-interactions.md §22。 */
const MARK_FRAME_MS = 62;
const CENTER_RINGS = [[], [], [10], [14], [10, 18], [14], [10], [], []];
const MIRROR_SQUARES = [[], [6], [10], [6, 14], [10, 18], [6, 14], [10], [6], []];
const PICK_FX_MS = 400;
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
const BOXY = new Set(['measure', 'table', 'text', 'button', 'image', 'func']);
const isBoxy = (o: Obj) => BOXY.has(classOf(o)) && o.def.k !== 'image-clip' && o.def.k !== 'custom-image' && !(o.def.k === 'image' && o.def.placement);
const boxAt = (o: Obj): Pt | undefined => (o.def.k === 'text' || o.def.k === 'button' || o.def.k === 'image' ? (o.def.k === 'text' && o.def.anchor !== undefined ? o.def.off : o.def.at) : o.at);
const inBox = (p: Pt, r: Rect) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;

function stepDirection(e: KeyboardEvent): number {
  if (e.altKey || e.ctrlKey || e.metaKey) return 0;
  if (e.key === '+' || (e.shiftKey && e.code === 'Equal')) return 1;
  if (e.key === '-' || (e.shiftKey && e.code === 'Minus')) return -1;
  return 0;
}

export class DocView {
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
  private drag: Drag = { mode: 'none', start: { x: 0, y: 0 }, cur: { x: 0, y: 0 }, moved: false, shift: false };
  private pointerId?: number;
  private poly: Snap[] = [];
  pointerOnCanvas = false;
  private infoEscapePending = false;
  /** 作图工具单击放下的起点：下一次单击连到这里（线段、射线、直线、圆都可以“点两下”作图）。 */
  private pendingFirst?: Id;
  /** 对话框里的变换预览（浅色画在预览层）。 */
  ghost?: { page: Page; results: Results };
  private hoverId?: Id;
  private readonly labelHit = new Map<Obj, Rect>();
  private dialogPick?: { pick: CanvasPick; hover?: PickTarget; flash?: { target: PickTarget; time: number } };
  private pendingCanvasPick?: { hint: string; finish: (o?: Obj) => void };
  private bubbles: { at: Pt; text: string; age: number }[] = [];
  private raf = 0;
  private overlayRaf = 0;
  private pointer: Pt = { x: 0, y: 0 };
  private tracedLast = new Map<Id, string | undefined>();
  private traceRemaining = 0;
  private disposed = false;
  private hasViewport = false;
  private stopStore: () => void;
  private resizeObserver: ResizeObserver;
  private onImageLoaded = () => this.invalidate();
  textEdit?: { id: Id; ta: HTMLTextAreaElement; preview: HTMLDivElement; runs: TextRun[]; originalRuns?: TextRun[]; composing: boolean; creating: boolean };
  private parameterEdit?: { id: Id; input: HTMLInputElement; original: string; unitScale: number };
  scroll: Pt = { x: 0, y: 0 };
  tChanges = new Map<Id, number>();       // 动画运行时覆盖（不写入定义）

  constructor(public app: App, store: Store, readonly rid = `doc-${crypto.randomUUID()}`) {
    this.fallbackDisplay = structuredClone(app.settings.display ?? DEFAULT_DISPLAY);
    this.store = store;
    store.selection = () => this.sel;
    this.el.className = 'docwin';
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
    this.bind(this.overlay);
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
    imageLoaded.add(this.onImageLoaded);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(box);
  }

  dispose() {
    this.disposed = true;
    this.cancelCanvasPick();
    this.finishParameterEdit(false);
    this.stopBackgroundDrag();
    this.stopStore();
    imageLoaded.delete(this.onImageLoaded);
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
    if (resetTrace) this.eraseTraces();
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
    return this.userCommands > 0 || this.pointerGestureActive || this.drag.mode !== 'none' || !!(this.textEdit || this.parameterEdit || this.pendingCanvasPick || this.dialogPick);
  }

  get pointerGestureActive() { return this.pointerId !== undefined; }

  captureCanvas(maxSize: number, region?: Rect) {
    if (this.disposed || !this.hasViewport || this.backgroundDragging || this.dragCompleting) return undefined;
    if (this.raf) {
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

  private paint() {
    const ctx = this.canvas.getContext('2d')!, page = this.store.page;
    const prefs = pageDisplay(this.store.doc, page, this.fallbackDisplay);
    applyDisplay(prefs);
    const background = page.background ?? prefs.background;
    if (this.shownBackground !== background) this.box.style.background = this.shownBackground = background;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, -this.scroll.x * this.dpr, -this.scroll.y * this.dpr);
    const hl = this.hoverId !== undefined ? [this.hoverId] : [];
    if (this.drag.mode === 'construct' && this.drag.first) { const s = this.snapAt(this.drag.cur); if (s.kind !== 'free') hl.push(s.kind === 'point' || s.kind === 'path' ? s.id : 0); }
    const edit = this.parameterEdit;
    const activePick = this.dialogPick?.pick.active;
    const activeId = activePick?.();
    const selection = activePick ? new Set(activeId === undefined ? [] : [activeId]) : new Set(this.sel);
    const pressedButton = this.drag.mode === 'object' && !this.drag.moved ? this.drag.down?.id : undefined;
    this.labelHit.clear();
    drawPage(ctx, page, this.store.results, { selection, highlight: hl, hideHidden: true, skip: this.textEdit ? new Set([this.textEdit.id]) : undefined, labelHit: this.labelHit,
      pressedButton, runningButtons: this.app.anim.runningButtons(this),
      parameterEdit: edit && { id: edit.id, text: edit.input.value }, pickLinks: this.dialogPick?.pick.links, view: this.viewRect() });
    if (edit) this.positionParameterEditor();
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
    const liveFirst: Snap | undefined = d.mode === 'construct' && d.first ? d.first : this.pendingFirst !== undefined ? { kind: 'point', id: this.pendingFirst } : undefined;
    if (liveFirst && ['segment', 'ray', 'line', 'circle'].includes(this.tool)) {
      const a = this.snapPoint(liveFirst), s = this.snapAt(d.mode === 'construct' ? d.cur : this.pointer), b = this.snapPoint(s);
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
    if (d.mode === 'poly' || (this.tool.startsWith('poly') && this.poly.length)) {
      const pts = this.poly.filter(s => s.kind !== 'point' || this.store.get(s.id)).map(s => this.snapPoint(s));
      const cur = this.snapPoint(this.snapAt(this.pointer));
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
    this.paintDialogPick(ctx);
    ctx.restore();
  }

  private paintDialogPick(ctx: CanvasRenderingContext2D) {
    const state = this.dialogPick;
    if (!state) return;
    const st = this.store;
    const draw = ({ id, caption, bounds }: PickTarget, progress?: number) => {
      const obj = st.get(id), shape = st.results.get(id)?.shape, visible = caption === undefined ? obj : st.get(caption);
      if (obj && visible && !visible.hidden && !obj.unselectable && shape &&
        (progress !== undefined || state.pick.accepts?.(obj, shape) !== false)) {
        drawPickFeedback(ctx, obj, shape, this.viewRect(), progress, bounds);
      }
    };
    if (state.hover !== undefined) draw(state.hover);
    if (!state.flash) return;
    const progress = (performance.now() - state.flash.time) / PICK_FX_MS;
    if (progress >= 1) { state.flash = undefined; return; }
    draw(state.flash.target, progress);
    this.invalidateOverlay();
  }

  /** 对话框的悬停和点选共用同一套命中条件。 */
  bindDialogPick(back: HTMLElement, pick: CanvasPick): () => void {
    return this.bindCanvasPick(back, pick);
  }

  get canvasPickHint() { return this.pendingCanvasPick?.hint; }
  cancelCanvasPick() { this.pendingCanvasPick?.finish(); }

  pickOnCanvas(hint: string, pick: Omit<CanvasPick, 'view' | 'select'>): Promise<Obj | undefined> {
    this.cancelCanvasPick();
    const surface = this.overlay, cursor = surface.style.cursor;
    surface.tabIndex = -1;
    surface.style.cursor = 'crosshair';
    surface.focus({ preventScroll: true });
    return new Promise(resolve => {
      const finish = (o?: Obj) => {
        this.pendingCanvasPick = undefined;
        stop();
        surface.style.cursor = cursor;
        this.app.updateStatus();
        resolve(o);
      };
      const stop = this.bindCanvasPick(surface, { ...pick, view: this, select: finish });
      this.pendingCanvasPick = { hint, finish };
      this.app.updateStatus();
    });
  }

  private bindCanvasPick(surface: HTMLElement, pick: CanvasPick): () => void {
    const state: NonNullable<DocView['dialogPick']> = { pick };
    const previous = this.dialogPick;
    const listeners = new AbortController();
    const onCanvas = surface === this.overlay, options = { capture: onCanvas, signal: listeners.signal };
    this.dialogPick = state;
    this.hoverId = undefined;
    this.invalidate();
    const find = (e: PointerEvent) => {
      if (e.target !== surface || this.disposed || this.app.active !== this) return;
      const p = this.toPage(e);
      if (!inBox(p, this.viewRect())) return;
      const st = this.store;
      if (pick.links) for (const caption of st.page.objects) {
        if (caption.def.k !== 'text' || !caption.def.refs?.length || caption.hidden || caption.unselectable) continue;
        const link = embeddedLinkAt(st.results.get(caption.id)?.shape, p);
        if (!link) continue;
        const obj = st.get(link.id), result = st.results.get(link.id), shape = result?.shape;
        if (obj && !obj.unselectable && result?.status === 'ok' && shape &&
          pick.classes.includes(classOf(obj, this.store.page)) && pick.accepts?.(obj, shape) !== false) {
          return { obj, shape, target: { id: obj.id, caption: caption.id, bounds: link.rect } };
        }
      }
      for (const id of hitAll(st.page, st.results, p, this.power, { classes: pick.classes })) {
        const obj = st.get(id), shape = st.results.get(id)?.shape;
        if (obj && shape && pick.accepts?.(obj, shape) !== false) return { obj, shape, target: { id } };
      }
    };
    const hover = (target?: PickTarget) => {
      const last = state.hover;
      if (last?.id === target?.id && last?.bounds === target?.bounds) return;
      state.hover = target;
      this.invalidateOverlay();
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
      this.invalidateOverlay();
    }, options);
    return () => {
      listeners.abort();
      if (this.dialogPick === state) this.dialogPick = previous;
      this.invalidate();
    };
  }

  // ------------- 吸附与命中 -------------
  snapPoint(s: Snap): Pt {
    if (s.kind === 'point') { const r = this.store.results.get(s.id)?.shape; return r?.k === 'pt' ? r.p : { x: 0, y: 0 }; }
    return s.p;
  }
  /** 构造工具终点吸附：10 px 内的点 > 路径（依附点）> 自由。 */
  snapAt(p: Pt): Snap {
    const st = this.store, rad = 10 / this.dpr;
    const id = nearestPointId(st.page, st.results, p, rad);
    if (id !== undefined) return { kind: 'point', id };
    const paths = hitAll(st.page, st.results, p, this.power, { classes: ['straight', 'circle', 'arc', 'locus', 'plot'] });
    if (paths.length) { const pr = projectToPath(st.results.get(paths[0])?.shape, p); if (pr) return { kind: 'path', id: paths[0], p: pr.p }; }
    return { kind: 'free', p: this.gridSnap(p) };
  }
  gridSnap(p: Pt): Pt {
    if (!pageAutoSnap(this.store.page)) return p;
    const sys = this.store.coordinateSystem;
    if (sys?.def.k !== 'sys' || !sys.def.showGrid) return p;
    const sh = sys && this.store.results.get(sys.id)?.shape;
    if (sh?.k !== 'sys') return p;
    const c = toSys(sh, p); if (!c) return p;
    return fromSys(sh, Math.round(c.x), Math.round(c.y));
  }
  /** 把 Snap 变成对象：点直接用，路径上放依附点，空白处放自由点。必须在事务内。 */
  materialize(s: Snap): Id {
    if (s.kind === 'point') return s.id;
    if (s.kind === 'path') { const o = constructPointOnPath(this.store, s.id, s.p); if (o) return o.id; }
    const p = s.kind === 'free' ? s.p : s.p;
    return this.store.add({ k: 'free', x: p.x, y: p.y }).id;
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
    this.poly = [];
    this.pendingFirst = undefined;
    this.toolPicks = [];
    this.hoverId = undefined;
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

  // ------------- 指针事件 -------------
  private bind(el: HTMLElement) {
    el.addEventListener('pointerdown', e => this.onDown(e));
    el.addEventListener('pointermove', e => this.onMove(e));
    el.addEventListener('pointerup', e => this.onUp(e));
    const cancel = (e: PointerEvent) => { if (e.pointerId === this.pointerId) this.cancelDrag(); };
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('lostpointercapture', cancel);
    el.addEventListener('pointerleave', () => {
      this.pointerOnCanvas = false;
      this.hoverId = undefined;
      this.app.updateStatus();
      this.invalidate();
    });
    el.addEventListener('contextmenu', e => { e.preventDefault(); this.app.showContextMenu(this, e, this.toPage(e)); });
    el.addEventListener('dblclick', e => this.onDouble(e));
    el.addEventListener('wheel', e => { this.scroll = { x: this.scroll.x + (e.shiftKey ? e.deltaY : e.deltaX), y: this.scroll.y + (e.shiftKey ? 0 : e.deltaY) }; this.updateView(); this.eraseTraces(); this.invalidate(); e.preventDefault(); }, { passive: false });
  }

  cancelDrag() {
    this.releasePointer();
    this.cancelCanvasPick();
    this.commitText();
    const st = this.store, bg = this.drag.background;
    this.stopBackgroundDrag();
    if (st.inTransaction) {
      const original = bg?.page === st.page && bg.original.ctx === st.ctx && !this.app.anim.running ? bg.original.results : undefined;
      st.cancel(original);
    }
    this.drag = { ...this.drag, mode: 'none' };
    this.poly = [];
    this.pendingFirst = undefined;
    this.toolPicks = [];
    this.invalidate();
  }

  private releasePointer() {
    const id = this.pointerId;
    this.pointerId = undefined;
    if (id !== undefined && this.overlay.hasPointerCapture(id)) this.overlay.releasePointerCapture(id);
  }

  private onDown(e: PointerEvent) {
    if (this.agentLocked || this.pointerGestureActive || !e.isPrimary) return;
    if (e.button !== 0 || this.dragCompleting) return;
    this.finishParameterEdit();
    this.overlay.setPointerCapture(e.pointerId);
    this.pointerId = e.pointerId;
    this.app.focusDoc(this);
    this.commitText();
    const p = this.toPage(e), shift = e.shiftKey;
    this.pointer = p;
    this.pointerOnCanvas = true;
    this.drag = { mode: 'none', start: p, cur: p, moved: false, shift };
    const tool = this.tool;
    if ((tool === 'move' || tool === 'rotate' || tool === 'scale' || tool === 'text') && this.downLabel(p)) return;
    if (tool === 'move' || tool === 'rotate' || tool === 'scale') return this.downSelect(p, shift);
    if (this.store.protectedReason && tool !== 'info') return;
    if (tool === 'point') return; // 在松开时放置
    if (tool === 'segment' || tool === 'ray' || tool === 'line' || tool === 'circle') {
      if (this.pendingFirst !== undefined && !this.store.get(this.pendingFirst)) this.pendingFirst = undefined;   // 起点已被撤消或删除
      this.drag.mode = 'construct'; this.drag.first = this.pendingFirst !== undefined ? { kind: 'point', id: this.pendingFirst } : this.snapAt(p); this.invalidate(); return;
    }
    if (tool === 'marker') { this.drag.mode = 'stroke'; this.drag.stroke = [p]; return; }
    if (tool === 'text') {
      const hit = hitAll(this.store.page, this.store.results, p, this.power)[0];
      const object = hit === undefined ? undefined : this.store.get(hit);
      if (object?.def.k === 'text') { this.setSel([object.id]); this.beginTextEdit(object.id); return; }
      if (object && labelAnchor(object, this.store.results.get(object.id)?.shape)) {
        this.drag.mode = 'label'; this.drag.label = { object }; return;
      }
      this.drag.mode = 'text-box'; this.drag.rect = normRect(p, p); return;
    }
    if (tool.startsWith('poly')) { this.drag.mode = 'poly'; return; }
    if (tool === 'info') { this.infoAt(p); return; }
  }

  private labelAt(p: Pt): Obj | undefined {
    let hit: Obj | undefined;
    for (const [o, bounds] of this.labelHit) {
      if (o.labelShown && !o.hidden && !o.unselectable && inBox(p, bounds) && this.store.get(o.id) === o) hit = o;
    }
    return hit;
  }

  private downLabel(p: Pt): boolean {
    const object = this.labelAt(p);
    if (!object) return false;
    const shape = this.store.results.get(object.id)?.shape;
    const pos = labelAnchor(object, shape), base = labelAnchor({ ...object, labelDx: 0, labelDy: 0 }, shape);
    if (!pos || !base) return false;
    this.drag.mode = 'label';
    this.drag.label = { object, offset: G.sub(pos, base) };
    return true;
  }

  /** 展开后的按钮可能超出原文本框，从最上层文本起按实际文字边界命中。 */
  private hitEmbeddedText(p: Pt): Id | undefined {
    const st = this.store, objects = st.page.objects, ctx = this.canvas.getContext('2d')!;
    for (let i = objects.length - 1; i >= 0; i--) {
      const o = objects[i];
      if (!o.hidden && !o.unselectable && o.def.k === 'text' && o.def.refs?.length
        && embeddedButtonAt(ctx, st.page, st.results, o, p)) return o.id;
    }
  }

  private downSelect(p: Pt, shift: boolean) {
    const st = this.store;
    const embedded = this.hitEmbeddedText(p);
    const hits = embedded !== undefined ? [embedded] : hitAll(st.page, st.results, p, this.power);
    if (hits.length) {
      const id = hits[0], was = this.sel.includes(id), object = st.get(id)!;
      // 点与点以外的路径相交处：当场产生交点
      if (!st.protectedReason && classOf(object, st.page) !== 'point') {
        const created = this.intersectionAt(p, hits.filter(i => classOf(st.get(i)!, st.page) !== 'point' && st.results.get(i)?.shape?.k !== 'poly'));
        if (created !== undefined) { this.setSel([...this.sel, created]); this.drag = { ...this.drag, mode: 'none' }; return; }
      }
      this.drag.mode = 'object'; this.drag.down = { id, wasSelected: was };
      if (!was) this.setSel([...this.sel, id]);
      else if (object.def.k === 'button') this.invalidate();
      this.drag.base = new Map(); this.drag.basePathPoints = new Map();
      const cls = classOf(object, st.page);
      if (!st.protectedReason && (this.tool === 'rotate' || this.tool === 'scale') && !(cls !== 'image' && BOXY.has(cls))) this.beginTransform(p);
      return;
    }
    this.drag.mode = 'box'; this.drag.rect = normRect(p, p);
    void shift;
  }

  /** 若点击处同时靠近两个路径对象且它们相交，建立交点。 */
  private intersectionAt(p: Pt, paths: Id[]): Id | undefined {
    if (paths.length < 2) return undefined;
    const st = this.store;
    for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) {
      const a = paths[i], b = paths[j];
      if (isCurvePair(st, a, b)) {
        const points = findCurveIntersections(st.page, st.results, a, b, st.ctx.angleUnit);
        let branch = -1, closest = 12;
        for (const [index, point] of points.entries()) {
          const distance = G.dist(point, p);
          if (distance <= closest) { branch = index; closest = distance; }
        }
        if (branch >= 0) {
          let made: Id | undefined;
          st.run('构造交点', () => { made = constructCurveIntersection(st, a, b, branch).id; });
          return made;
        }
        continue;
      }
      for (let branch = 0; branch < 2; branch++) {
        const trial = { k: 'inter' as const, a, b, branch };
        let found: Id | undefined;
        st.run('构造交点', () => {
          const o = st.add(trial, { labelShown: false });
          const s = st.results.get(o.id)?.shape;
          if (s?.k === 'pt' && G.dist(s.p, p) <= 12) {
            if (st.doc.settings.autoLabelPoints) st.showLabel(o.id, true);
            found = o.id;
          }
          else { st.page.objects.pop(); st.page.nextId--; st.recompute(); }
        });
        if (found !== undefined) return found;
      }
    }
    return undefined;
  }

  private onMove(e: PointerEvent) {
    if (!e.isPrimary || (this.pointerGestureActive && e.pointerId !== this.pointerId)) return;
    const p = this.toPage(e);
    this.pointer = p;
    this.pointerOnCanvas = true;
    const d = this.drag;
    if (this.dragCompleting) return;
    if (d.mode === 'none' && !(e.buttons & 1)) { this.updateHover(p); if ((this.tool.startsWith('poly') && this.poly.length) || this.pendingFirst !== undefined) this.invalidate(); return; }
    d.cur = p;
    if (!d.moved && G.dist(d.start, p) < 3) return;
    d.moved = true;
    switch (d.mode) {
      case 'box': d.rect = normRect(d.start, p); this.previewBox(d.rect, e.shiftKey); break;
      case 'object': if (!this.store.protectedReason) this.dragObjects(p); break;
      case 'construct': this.invalidate(); break;
      case 'stroke': d.stroke!.push(p); this.invalidate(); break;
      case 'text-box': d.rect = normRect(d.start, p); this.invalidate(); break;
      case 'transform': this.transformDrag(p); break;
      case 'label': {
        const label = d.label;
        if (label?.offset && !this.store.protectedReason) {
          if (!this.store.inTransaction) this.store.begin('移动标签');
          label.object.labelDx = Math.round(label.offset.x + p.x - d.start.x);
          label.object.labelDy = Math.round(label.offset.y + p.y - d.start.y);
        }
        break;
      }
    }
    if (!d.background) this.invalidate();
  }

  private updateHover(p: Pt) {
    const h = hitAll(this.store.page, this.store.results, p, this.power)[0];
    if (this.app.active === this && (this.tool === 'move' || this.tool === 'text')) this.app.updateStatus(h ?? null);
    const tool = this.tool;
    const arrow = tool === 'move' || tool === 'rotate' || tool === 'scale';
    const id = arrow || tool === 'info' ? undefined : h;
    const obj = h === undefined ? undefined : this.store.get(h);
    const editor = obj && tool === 'move' ? parameterEditors.get(obj) : undefined;
    const overLabel = (arrow || tool === 'text') && this.labelAt(p);
    const cursor = overLabel ? 'move' : editor && inBox(p, editor.bounds) ? 'text' : h !== undefined && (arrow || tool === 'info') ? 'var(--cursor-on)' : 'default';
    if (this.overlay.style.cursor !== cursor) this.overlay.style.cursor = cursor;
    if (id !== this.hoverId) { this.hoverId = id; this.invalidate(); }
    if (this.tool === 'point' || this.tool === 'circle' || this.tool === 'segment' || this.tool === 'ray' || this.tool === 'line') {
      const s = this.snapAt(p), hid = s.kind === 'free' ? undefined : s.id;
      if (hid !== this.hoverId) { this.hoverId = hid; this.invalidate(); }
    }
  }

  pointerAction(hit?: Id | null): string | undefined {
    if (!this.pointerOnCanvas || this.tool !== 'move') return;
    const id = this.drag.down && this.drag.mode === 'object' ? this.drag.down.id
      : hit === undefined ? hitAll(this.store.page, this.store.results, this.pointer, this.power)[0] : hit;
    if (id == null) return;
    const obj = this.store.get(id);
    if (!obj) return;
    const name = classOf(obj, this.store.page) === 'point' ? '点' : typeName(obj, this.store.page);
    const selected = this.sel.includes(id);
    const target = selected && this.sel.length > 1 ? '已选对象' : name;
    return `拖动可移动${target}，单击可${selected ? '取消选择' : '选择'}此${name}`;
  }

  private previewBox(r: Rect, shift: boolean) {
    const hit = hitRect(this.store.page, this.store.results, r);
    const base = shift ? this.sel : [];
    this.selTemp = [...new Set([...base, ...hit])];
    this.sel = this.selTemp;
  }
  private selTemp: Id[] = [];

  // ---- 拖动对象 ----
  /** 一个对象依赖的自由点（沿依赖链向上直到自由点或路径点）。 */
  private dragObjects(p: Pt) {
    const d = this.drag, st = this.store;
    if (!d.down) return;
    if (d.unit) { const sys = st.get(d.unit.sys); if (sys) { dragSysUnit(st, sys, d.unit.point, p); st.recompute(); } return; }
    if (d.boxes) { this.moveBoxes(p); return; }
    if (!d.base!.size && !d.basePathPoints!.size) {
      // 第一次移动：确定要移动谁
      const clicked = st.get(d.down.id)!;
      if (this.tool === 'move' && !d.down.wasSelected && !d.shift) this.setSel([clicked.id]);
      // 坐标系的单位点：拖动改变单位长度
      const sys = classOf(clicked, st.page) === 'point' ? st.page.objects.find(o => o.def.k === 'sys' && (o.def.unitX === clicked.id || o.def.unitY === clicked.id)) : undefined;
      if (sys) { st.begin('移动点'); d.unit = { sys: sys.id, point: clicked.id }; dragSysUnit(st, sys, clicked.id, p); st.recompute(); return; }
      // 按在文字型对象上：只移动选中的文字型对象本身；按在几何对象上：只移动几何对象（选中的度量值不把它度量的点一起带走）
      const selected = (this.sel.includes(d.down.id) ? this.sel : [d.down.id]).map(id => st.get(id)).filter((o): o is Obj => !!o);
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
        positions.set(id, snap ? this.gridSnap(at) : at);
      }
      this.moveFreePoints(positions);
    }
    for (const [id, origin] of d.basePathPoints!) {
      const o = st.get(id)!; if (o.def.k !== 'onpath') continue;
      const pr = projectOnPath(st.page, st.results, o.def.path, { x: origin.x + dx, y: origin.y + dy }, !!o.def.abs);
      if (pr) { st.update(id, { ...o.def, t: pr.t, ...(o.def.edge !== undefined ? pr.side : undefined), ...(pr.abs ? { abs: true } : {}) }); }
    }
  }
  private moveBoxes(p: Pt) {
    const d = this.drag, st = this.store, dx = p.x - d.start.x, dy = p.y - d.start.y;
    for (const [id, b] of d.boxes!) {
      const o = st.get(id); if (!o) continue;
      const at = { x: b.x + dx, y: b.y + dy };
      if (o.def.k === 'text' && o.def.anchor !== undefined) st.update(id, { ...o.def, off: at }, false);
      else if (o.def.k === 'image' && o.def.affine) { const m = [...o.def.affine] as import('../core/image').Affine; m[2] += at.x - o.def.at.x; m[5] += at.y - o.def.at.y; st.update(id, { ...o.def, at, affine: m }, false); }
      else if (o.def.k === 'text' || o.def.k === 'button' || o.def.k === 'image') st.update(id, { ...o.def, at }, false);
      else o.at = at;
    }
    st.recompute([...d.boxes!.keys()]);
  }
  private dragName(o: Obj): string {
    const page = this.store.page;
    return classOf(o, page) === 'point' ? '移动点' : `平移${typeName(o, page)}`;
  }

  // ---- 旋转 / 缩放工具 ----
  private transformDrag(p: Pt) {
    const d = this.drag, st = this.store;
    if (!d.base) return;
    if (!d.center) {
      const shape = st.results.get(this.transformCenter())?.shape;
      if (shape?.k !== 'pt') return;
      d.center = shape.p;
    }
    if (!st.inTransaction) {
      st.begin(this.tool === 'rotate' ? '旋转' : '缩放');
      this.startBackgroundDrag(d.base.keys());
    }
    const c = d.center;
    const a0 = G.angleOf(c, d.start), a1 = G.angleOf(c, p), k = G.dist(c, p) / Math.max(1e-6, G.dist(c, d.start));
    const positions = new Map<Id, Pt>();
    for (const [id, b] of d.base) positions.set(id, this.tool === 'rotate' ? G.rotatePt(b, c, a1 - a0) : G.dilatePt(b, c, k));
    this.moveFreePoints(positions);
  }

  /** 只对依赖重型轨迹或迭代的自由点拖动启用。普通图形和依赖当前路径的投影继续同步计算。 */
  private startBackgroundDrag(ids: Iterable<Id>) {
    const st = this.store;
    if (st.fullEvalMs < 40 || this.app.anim.running || st.ctx.posOverride?.size) return;
    const affected = descendants(st.page, ids);
    if (!st.page.objects.some(o => affected.has(o.id) && (o.def.k === 'locus' || o.def.k === 'iterate'))) return;
    let worker: Worker;
    try { worker = new Worker(new URL('./drag-worker.ts', import.meta.url), { type: 'module' }); }
    catch { return; }
    const bg: BackgroundDrag = { worker, page: st.page, original: { ctx: st.ctx, results: st.results } };
    this.drag.background = bg;
    worker.onmessage = (event: MessageEvent<Results>) => {
      if (event.currentTarget !== bg.worker || this.drag.background !== bg || !bg.running) return;
      const { positions, results, ctx } = bg.running;
      bg.running = undefined;
      if (st.page !== bg.page || !st.inTransaction) { this.stopBackgroundDrag(); return; }
      if (st.results === results && st.ctx === ctx && (!bg.dialog || bg.next === positions)) {
        this.applyFreePoints(positions);
        st.results = event.data;
        bg.shown = positions;
        this.invalidate();
      }
      if (bg.dialog && bg.shown === bg.next) {
        this.stopBackgroundDrag();
        st.commit();
      } else this.runBackgroundDrag(bg);
    };
    worker.onerror = e => {
      e.preventDefault();
      if (e.currentTarget !== bg.worker || this.drag.background !== bg) return;
      const { next, dialog } = bg;
      this.stopBackgroundDrag();
      if (next && st.page === bg.page && st.inTransaction) {
        this.moveFreePoints(next);
        if (dialog) st.commit();
        this.invalidate();
      }
    };
  }

  private applyFreePoints(positions: Map<Id, Pt>) {
    for (const [id, at] of positions) this.store.moveFree(id, at.x, at.y, false);
  }

  private moveFreePoints(positions: Map<Id, Pt>) {
    const bg = this.drag.background;
    if (!bg) {
      this.applyFreePoints(positions);
      this.store.recompute(positions.keys());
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
    const st = this.store, positions = bg.next;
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

  get dragCompleting() { return !!this.drag.background?.dialog; }
  get backgroundDragging() { return !!this.drag.background; }

  private finishBackgroundDrag(bg: BackgroundDrag) {
    if (bg.shown === bg.next) { this.stopBackgroundDrag(); this.store.commit(); return; }
    const dialog = document.createElement('dialog');
    dialog.className = 'dlg';
    const message = document.createElement('div');
    message.className = 'dlg-body';
    message.textContent = '正在计算拖动后的图形…';
    const cancel = document.createElement('button');
    cancel.textContent = '取消';
    cancel.onclick = () => this.cancelDrag();
    dialog.addEventListener('cancel', e => { e.preventDefault(); this.cancelDrag(); });
    dialog.append(message, cancel);
    bg.dialog = dialog;
    bg.completion = new Promise(resolve => { bg.settle = resolve; });
    document.body.append(dialog);
    dialog.showModal();

    // 松手后只等最终落点。中途帧仍在算时，释放旧 Worker 并直接算最终帧。
    if (bg.running && bg.running.positions !== bg.next) {
      const old = bg.worker;
      try {
        const worker = new Worker(new URL('./drag-worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = old.onmessage;
        worker.onerror = old.onerror;
        bg.worker = worker;
        old.terminate();
        bg.running = undefined;
        this.runBackgroundDrag(bg);
      } catch { /* 旧 Worker 仍可接着处理最终帧。 */ }
    }
  }

  private stopBackgroundDrag() {
    const bg = this.drag.background;
    if (!bg) return;
    this.drag.background = undefined;
    bg.worker.terminate();
    bg.dialog?.remove();
    bg.settle?.();
  }

  /** 从系统标题栏关闭时，也要等松手时的最后一次提交。 */
  async waitForDrag() {
    await this.drag.background?.completion;
  }

  private onUp(e: PointerEvent) {
    if (this.agentLocked || e.pointerId !== this.pointerId || e.button !== 0 || this.dragCompleting) return;
    const d = this.drag, p = this.toPage(e), st = this.store;
    this.pointer = p;
    this.releasePointer();
    if (d.mode === 'label' && d.label) {
      const { object, offset } = d.label;
      if (offset && d.moved && st.inTransaction) st.commit();
      else if (!offset && !d.moved && !st.protectedReason) st.run(object.labelShown ? '隐藏标签' : '显示标签', () => st.showLabel(object.id, !object.labelShown), { history: false });
      d.mode = 'none';
      this.invalidate();
      return;
    }
    const tool = this.tool;
    if (tool === 'move' || tool === 'rotate' || tool === 'scale') {
      if (d.background && d.moved && G.dist(d.cur, p) > 0) {
        if (d.mode === 'object') this.dragObjects(p);
        else if (d.mode === 'transform') this.transformDrag(p);
      }
      if (d.background) {
        d.mode = 'none';
        this.finishBackgroundDrag(d.background);
        return;
      }
      if ((tool === 'rotate' || tool === 'scale') && d.mode === 'transform' && !d.moved) { this.finishSelectClick(d, e); }
      else if (d.mode === 'object') {
        const pressed = d.down && !d.moved ? st.get(d.down.id) : undefined;
        const editor = !st.protectedReason && pressed?.def.k === 'param' && tool === 'move' && !d.shift ? parameterEditors.get(pressed) : undefined;
        if (d.moved && st.inTransaction) st.commit();
        else if (editor && pressed && inBox(d.start, editor.bounds) && inBox(p, editor.bounds)) this.beginParameterEdit(pressed, editor, p.x);
        else if (pressed?.def.k === 'button') this.app.pressButton(this, pressed);     // 三种箭头均可执行按钮
        else if (pressed?.def.k === 'text') {
          const button = embeddedButtonAt(this.canvas.getContext('2d')!, st.page, st.results, pressed, p);
          if (button) this.app.pressButton(this, button); else this.finishSelectClick(d, e);
        }
        else this.finishSelectClick(d, e);
      } else if (d.mode === 'box') {
        if (d.moved) { this.sel = this.selTemp; this.app.refresh(); }
        else if (!e.shiftKey && !this.app.settings.doubleClickDeselect) this.clearSel();
      } else if (d.mode === 'transform' && st.inTransaction) st.commit();
      this.drag = { ...d, mode: 'none' };
      if (this.pointerOnCanvas) this.updateHover(p);
      this.invalidate();
      return;
    }
    this.drag = { ...d, mode: 'none' };
    if (st.protectedReason) return;
    if (tool === 'point') { this.placePoint(p); return; }
    if (tool === 'custom') { this.customClick(p); return; }
    if (d.mode === 'construct' && d.first) { this.finishConstruct(d, p); return; }
    if (d.mode === 'stroke' && d.stroke && d.stroke.length > 1) {
      const pts = d.stroke;
      const mk = this.app.settings.marker;
      const drawing = markerDrawing(pts, mk.color, mk.thick ? 4 : 2);
      const o = st.run('构造绘图', () => drawing ? st.add(drawing) : st.add({ k: 'stroke', pts }, { style: { color: mk.color, pointSize: 2, width: mk.thick ? 3 : 1, dash: 'solid' } }));
      this.setSel([o.id]); return;
    }
    if (d.mode === 'text-box' && d.rect && (d.rect.x1 - d.rect.x0 > 8 || d.rect.y1 - d.rect.y0 > 8)) { this.createText(d.rect); return; }
    if (d.mode === 'poly') this.polyClick(p);
    this.invalidate();
  }

  /** 选择工具下的单击收尾：已选中的对象再次单击取消选中。 */
  private finishSelectClick(d: Drag, e: PointerEvent) {
    if (!d.down) return;
    if (d.down.wasSelected) this.setSel(this.sel.filter(i => i !== d.down!.id));
    void e;
  }

  private onDouble(e: MouseEvent) {
    if (this.agentLocked) return;
    if (e.button !== 0) return;
    if (this.tool.startsWith('poly')) { if (!this.store.protectedReason) this.finishPoly(); return; }
    if (!['move', 'rotate', 'scale', 'text'].includes(this.tool)) return;
    const p = this.toPage(e);
    const label = this.labelAt(p);
    if (label) { if (!this.store.protectedReason) void this.app.dlg.label(this, [label]); return; }
    const st = this.store;
    const hit = this.hitEmbeddedText(p) ?? hitAll(st.page, st.results, p, this.power)[0];
    if (this.tool === 'text') {
      if (st.protectedReason) return;
      const o = hit === undefined ? undefined : st.get(hit);
      if (!o) this.createText({ x0: p.x, y0: p.y, x1: p.x + 120, y1: p.y + 24 });
      else if (['measure', 'func'].includes(classOf(o))) void this.app.dlg.label(this, [o]);
      return;
    }
    if (hit === undefined) {
      if (this.app.settings.doubleClickDeselect && !e.shiftKey) this.clearSel();
      return;
    }
    const o = st.get(hit)!;
    const cls = classOf(o, st.page);
    if (cls === 'point') { this.markCenter(hit); return; }
    if (cls === 'straight') { this.markMirror(hit); return; }
    if (st.protectedReason) return;
    if (o.def.k === 'table') this.app.addTableRows(this, o, e.shiftKey ? -1 : 1);
    else if (o.def.k === 'param') {
      const editor = parameterEditors.get(o);
      if (editor) this.beginParameterEdit(o, editor, p.x);
      else this.app.editDefinition(this, o);
    } else if (o.def.k === 'calc' || o.def.k === 'func') this.app.editDefinition(this, o);
    else if (o.def.k === 'text' && !embeddedButtonAt(this.canvas.getContext('2d')!, st.page, st.results, o, p)) {
      this.setSel([hit]);
      this.beginTextEdit(hit);
      const ta = this.textEdit?.ta;
      if (ta?.value) {
        const caret = document.caretPositionFromPoint?.(e.clientX, e.clientY);
        if (caret?.offsetNode === ta) {
          const index = Math.min(caret.offset, ta.value.length - 1);
          const word = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(ta.value).containing(index);
          if (word) ta.setSelectionRange(word.index, word.index + word.segment.length);
        } else ta.select();
      }
    }
  }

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

  // ---- 自定义工具 ----
  /** 显式匹配选中的对象；每个前提必须有唯一候选，歧义时不执行。 */
  matchSelectedToolInputs() {
    const tool = this.app.customTool, st = this.store;
    if (!tool || st.protectedReason) return;
    const picks: Id[] = [];
    for (const input of tool.inputs) {
      const candidates = this.sel.filter(id => !picks.includes(id)).filter(id => {
        const o = st.get(id);
        return !!o && acceptsInput(input.kind, o, st.results, input.unit) && (input.kind !== 'axis' || st.page.objects.some(s => s.def.k === 'sys' && [s.def.axisX, s.def.axisY].includes(id)));
      });
      if (candidates.length !== 1) { void this.app.dlg.message('无法唯一匹配所有前提条件，请逐一点选或调整选择。'); return; }
      picks.push(candidates[0]);
    }
    this.toolPicks = picks;
    this.runTool(tool);
    this.app.updateStatus();
  }
  fillAutoInputs(tool: Tool) {
    const automatic = automaticToolInputs(tool, this.store.page, this.store.results);
    automatic.forEach((id, i) => { if (id !== undefined && this.toolPicks[i] === undefined) this.toolPicks[i] = id; });
    return automatic;
  }
  /** 下一个还没匹配的前提条件序号；全部匹配时为 undefined。 */
  nextToolInput(tool: Tool): number | undefined {
    const i = tool.inputs.findIndex((_, n) => this.toolPicks[n] === undefined);
    return i < 0 ? undefined : i;
  }
  /**
   * 自定义工具下的单击。原版不严格按顺序：点中的对象匹配第一个种类相符的前提，
   * 点空白处匹配第一个“点”前提（逐工具实测：数值前提排在前面时，先点空白也会先放点）。
   */
  private customClick(p: Pt) {
    const tool = this.app.customTool, st = this.store;
    if (!tool) { this.app.status.textContent = '先从自定义工具菜单里选一个工具'; return; }
    const automatic = this.fillAutoInputs(tool);
    if (this.nextToolInput(tool) === undefined) { this.runTool(tool); this.app.updateStatus(); return; }
    const used = this.toolPicks.filter((id, i): id is Id => id !== undefined && id !== automatic[i]);
    const hits = hitAll(st.page, st.results, p, this.power);
    let slot = -1, id: Id | undefined;
    tool.inputs.forEach((inp, i) => {
      if (slot >= 0 || this.toolPicks[i] !== undefined || inp.kind === 'point') return;
      const found = toolInputFromHits(inp.kind, hits, st.page, st.results, used, inp.unit);
      if (found !== undefined) { slot = i; id = found; }
    });
    if (slot < 0) {
      slot = tool.inputs.findIndex((inp, i) => inp.kind === 'point' && this.toolPicks[i] === undefined);
      if (slot < 0) return;
      const snap = this.snapAt(p);
      if (snap.kind === 'point' && used.includes(snap.id)) return;   // 同一个点不重复当前提条件（推测，待原版验证）
      id = snap.kind === 'point' ? snap.id : st.run('构造点', () => {
        const made = this.materialize(snap), label = toolInputLabel(tool, tool.inputs[slot].index), o = st.get(made);
        if (label && o && !o.labelShown) { o.label = label; o.labelShown = true; }
        return made;
      });
    }
    this.toolPicks[slot] = id!;
    this.fillAutoInputs(tool);
    this.setSel(this.toolPicks.filter((x): x is Id => x !== undefined));
    if (this.nextToolInput(tool) === undefined) this.runTool(tool);
    this.app.updateStatus();
  }
  private runTool(tool: Tool) {
    const picks = this.toolPicks.slice() as Id[], st = this.store;
    this.toolPicks = [];
    let made: Obj[] = [];
    try { st.run(tool.name, () => { made = applyTool(st, tool, picks, () => this.app.nextTextPos(this)); }); }
    catch (e) { void this.app.dlg.message(`这个工具没能用上：${(e as Error).message}`); return; }
    this.setSel(made.map(o => o.id));
  }

  // ---- 点工具 ----
  private placePoint(p: Pt) {
    const st = this.store, snap = this.snapAt(p);
    if (snap.kind === 'point') { this.setSel([...this.sel, snap.id]); return; }
    const intersection = this.intersectionAt(p, hitAll(st.page, st.results, p, this.power, { classes: ['straight', 'circle', 'arc', 'plot', 'locus'] }));
    if (intersection !== undefined) { this.setSel([intersection]); return; }
    const o = st.run('构造点', () => this.materialize(snap));
    this.setSel([o]);
  }

  // ---- 线段/射线/直线/圆 ----
  private finishConstruct(d: Drag, p: Pt) {
    const st = this.store;
    const first = d.first!;
    const end = this.snapAt(p);
    const pending = this.pendingFirst;
    if (!d.moved && pending === undefined) {
      // 单击：放下起点，下一次单击（或拖动）在这里结束
      const id = st.run('构造点', () => this.materialize(first));
      this.pendingFirst = id;
      this.setSel([id]); return;
    }
    this.pendingFirst = undefined;
    if (pending !== undefined && end.kind === 'point' && end.id === pending) { this.invalidate(); return; }   // 又点回起点：不作图
    const tool = this.tool as 'segment' | 'ray' | 'line' | 'circle';
    let made: Obj | undefined;
    st.run(`构造${tool === 'segment' ? '线段' : tool === 'ray' ? '射线' : tool === 'line' ? '直线' : '圆'}`, () => {
      const a = this.materialize(first);
      let b = this.materialize(end);
      if (a === b) { b = this.materialize({ kind: 'free', p: { x: p.x, y: p.y } }); }
      made = tool === 'circle' ? st.add({ k: 'circle', c: a, p: b }) : constructLines(st, tool === 'segment' ? 'seg' : tool, [a, b])[0];
    });
    if (made) this.setSel([made.id]);
  }

  // ---- 多边形 ----
  private polyClick(p: Pt) {
    const snap = this.snapAt(p), at = this.snapPoint(snap);
    this.poly = this.poly.filter(s => s.kind !== 'point' || this.store.get(s.id));
    const duplicate = this.poly.findIndex(vertex => G.dist(at, this.snapPoint(vertex)) <= 6);
    if (duplicate === 0 && this.poly.length >= 3) { this.finishPoly(); return; }
    if (duplicate >= 0) return;
    this.poly.push(snap);
    this.invalidate();
  }
  private finishPoly() {
    const st = this.store, vertices = this.poly.filter(s => s.kind !== 'point' || st.get(s.id));
    if (vertices.length < 3) return;
    this.poly = [];
    const kind = this.tool;
    const name = vertices.length === 3 ? '构造三角形' : vertices.length === 4 ? '构造四边形' : `构造${vertices.length}边形`;
    let made: Obj[] = [];
    st.run(name, () => {
      const pts = vertices.map(s => this.materialize(s));
      if (kind !== 'poly-edges') made = constructInterior(st, pts.map(i => st.get(i)!));
      if (kind !== 'poly-fill' || this.app.settings.polygonBorders) made.push(...constructLines(st, 'seg', pts));
    });
    this.setSel(made.map(o => o.id));
  }

  // ---- 信息工具 ----
  private infoAt(p: Pt) {
    const hit = hitAll(this.store.page, this.store.results, p, this.power)[0];
    if (hit === undefined) return;
    this.bubbles.push({ at: p, text: this.app.describeForInfo(this, hit), age: 0 });
    this.infoEscapePending = true;
    if (this.bubbles.length > 8) this.bubbles.shift();
    this.invalidate();
  }
  clearBubbles() { this.bubbles = []; this.infoEscapePending = false; this.invalidate(); }

  // ---- 文本 ----
  createText(r: Rect) {
    const st = this.store;
    this.commitText();
    st.begin('构造说明');
    const o = st.add({ k: 'text', text: '', at: { x: r.x0, y: r.y0 }, w: Math.max(40, r.x1 - r.x0), h: Math.max(24, r.y1 - r.y0), font: { ...this.app.settings.font } }, { style: { color: '#000000', pointSize: 2, width: 2, dash: 'solid' } });
    this.setSel([o.id]);
    this.beginTextEdit(o.id, true);
  }
  beginTextEdit(id: Id, creating = false) {
    this.commitText();
    const o = this.store.get(id); if (!o || o.def.k !== 'text') return;
    const ta = document.createElement('textarea');
    ta.className = 'textedit';
    const preview = document.createElement('div');
    preview.className = 'textedit-preview';
    preview.setAttribute('aria-hidden', 'true');
    const f = o.def.font;
    ta.value = o.def.text;
    const shape = this.store.results.get(id)?.shape;
    const at = shape?.k === 'box' ? shape.at : o.def.at;
    const bounds = { left: `${at.x - this.scroll.x}px`, top: `${at.y - this.scroll.y}px`, width: `${Math.max(o.def.w, 60)}px`, height: `${Math.max(o.def.h, 28)}px` };
    Object.assign(ta.style, bounds);
    Object.assign(preview.style, bounds);
    this.box.append(preview, ta);
    this.textEdit = { id, ta, preview, runs: structuredClone(o.def.runs ?? [{ text: o.def.text, font: f }]), originalRuns: o.def.runs && structuredClone(o.def.runs), composing: false, creating };
    this.paintTextEditor(f);
    ta.addEventListener('compositionstart', () => {
      if (this.textEdit?.ta !== ta) return;
      this.textEdit.composing = true;
      this.paintTextEditor(f);
    });
    ta.addEventListener('compositionend', () => {
      if (this.textEdit?.ta !== ta) return;
      this.textEdit.composing = false;
      this.paintTextEditor(f);
    });
    ta.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !ev.isComposing && !this.textEdit?.composing) { ev.preventDefault(); this.commitText(); } ev.stopPropagation(); });
    ta.addEventListener('blur', ev => { if (this.textEdit?.ta === ta && !this.app.textbar.contains(ev.relatedTarget as Node | null)) this.commitText(); });
    ta.addEventListener('input', () => {
      const te = this.textEdit;
      if (te?.ta === ta) {
        te.runs = replaceText(te.runs, ta.value, f);
        this.paintTextEditor(f);
      }
      this.app.refreshTextbar();
    });
    ta.addEventListener('scroll', () => { preview.scrollTop = ta.scrollTop; preview.scrollLeft = ta.scrollLeft; });
    ta.addEventListener('select', () => this.app.refreshTextbar());
    ta.focus();
    this.app.refreshTextbar(true);
    this.invalidate();
  }
  private paintTextEditor(base: FontSpec) {
    const te = this.textEdit;
    if (!te) return;
    const { ta, preview, runs } = te;
    const useRuns = runs.length > 1 && !te.composing;
    const style = (el: HTMLElement, font: FontSpec) => Object.assign(el.style, {
      fontFamily: `${font.name}, 'Microsoft YaHei'`, fontSize: `${font.size}px`,
      fontWeight: font.bold ? 'bold' : 'normal', fontStyle: font.italic ? 'italic' : 'normal',
      color: font.color, textDecoration: font.underline ? 'underline' : 'none',
    });
    const font = runs[0]?.font ?? base;
    style(ta, font);
    ta.style.caretColor = font.color;
    if (useRuns) {
      ta.style.color = 'transparent';
      ta.style.textDecoration = 'none';
    }
    ta.classList.toggle('textedit-mixed', useRuns);
    preview.hidden = !useRuns;
    if (!useRuns) return;
    style(preview, font);
    preview.style.textDecoration = 'none';
    preview.replaceChildren(...runs.map(run => {
      const span = document.createElement('span');
      style(span, run.font);
      span.textContent = run.text;
      return span;
    }));
    preview.scrollTop = ta.scrollTop;
    preview.scrollLeft = ta.scrollLeft;
  }
  textEditFont(): FontSpec | undefined {
    const te = this.textEdit, o = te && this.store.get(te.id);
    return te && o?.def.k === 'text' ? fontAt(te.runs, te.ta.selectionStart, o.def.font) : undefined;
  }
  styleTextSelection(apply: (f: FontSpec) => FontSpec) {
    const te = this.textEdit, o = te && this.store.get(te.id);
    if (!te || o?.def.k !== 'text') return;
    let start = te.ta.selectionStart, end = te.ta.selectionEnd;
    // 没有选区时沿用文本框整体格式操作；有选区时只改所选文字。
    if (start === end) { start = 0; end = te.ta.value.length; }
    te.runs = styleRange(te.runs, start, end, apply);
    this.paintTextEditor(o.def.font);
    this.app.refreshTextbar();
  }
  commitText() {
    const te = this.textEdit; if (!te) return;
    this.textEdit = undefined;
    const text = te.ta.value;
    te.ta.remove();
    te.preview.remove();
    const st = this.store, o = st.get(te.id);
    if (o?.def.k === 'text') {
      if (!text.trim()) {
        if (te.creating) st.cancel();
        else st.run('清除说明', () => st.remove([te.id]));
        this.sel = this.sel.filter(i => i !== te.id);
      } else if (text !== o.def.text || JSON.stringify(te.runs) !== JSON.stringify(te.originalRuns ?? [{ text: o.def.text, font: o.def.font }])) {
        const def = o.def, ctx = this.canvas.getContext('2d')!;
        const f = te.runs.length === 1 ? te.runs[0].font : def.font;
        ctx.font = `${f.italic ? 'italic ' : ''}${f.bold ? 'bold ' : ''}${f.size}px ${f.name}`;
        const lines = wrap(ctx, text, o.def.w - 6), h = Math.round(Math.max(24, lines.length * f.size * 1.3 + 8));
        const w = Math.round(Math.min(o.def.w, Math.max(...lines.map(l => ctx.measureText(l).width)) + 10));
        const runs = te.runs.length === 1 ? undefined : te.runs;
        st.run('编辑说明', () => st.update(te.id, { ...def, text, font: f, runs, h, w: Math.max(30, w) }));
        if (te.creating) st.commit();
      }
    }
    this.app.refreshTextbar();
    this.app.refresh();
    this.invalidate();
  }

  private parameterUnitScale(unit: Unit, prefs: DisplayPrefs): number {
    if (unit === 'angle' && prefs.angleUnit === 'rad') return Math.PI / 180;
    if (unit === 'distance' && prefs.distUnit === 'in') return 1 / 2.54;
    if (unit === 'distance' && prefs.distUnit === 'px') return CM;
    return 1;
  }

  private beginParameterEdit(o: Obj, layout: ParameterEditor, clickX: number) {
    if (o.def.k !== 'param') return;
    const input = document.createElement('input');
    input.className = 'parameter-edit';
    input.type = 'text';
    input.inputMode = 'decimal';
    input.setAttribute('aria-label', `${o.def.name} 的数值`);
    input.value = layout.text;
    const prefs = pageDisplay(this.store.doc, this.store.page, this.fallbackDisplay);
    const edit = this.parameterEdit = { id: o.id, input, original: layout.text, unitScale: this.parameterUnitScale(o.def.unit, prefs) };
    this.setSel([o.id]);
    this.box.append(input);
    this.positionParameterEditor();
    input.addEventListener('input', () => { input.removeAttribute('aria-invalid'); this.invalidate(); });
    input.addEventListener('blur', () => this.finishParameterEdit());
    input.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        this.finishParameterEdit(e.key === 'Enter', e.key === 'Enter');
        return;
      }
      const direction = stepDirection(e);
      // 选中文字或已经开始输入时，让正负号按普通字符处理。
      if (!direction || input.value !== edit.original || input.selectionStart !== input.selectionEnd) return;
      e.preventDefault();
      const caret = input.selectionStart ?? input.value.length;
      if (this.stepParameters([o.id], direction)) {
        const shape = this.store.results.get(o.id)?.shape;
        const text = shape?.k === 'num' && parameterValueParts(formatQ(shape.q, o.decimals, prefs))?.[1];
        if (!text) return;
        input.value = edit.original = text;
        input.setSelectionRange(caret, caret);
        this.invalidate();
      }
    });
    input.focus({ preventScroll: true });
    const ctx = this.canvas.getContext('2d')!;
    ctx.save();
    ctx.font = layout.font;
    let caret = 0, right = 0;
    while (caret < input.value.length) {
      const next = ctx.measureText(input.value.slice(0, caret + 1)).width;
      if (clickX - layout.x < (right + next) / 2) break;
      caret++;
      right = next;
    }
    ctx.restore();
    input.setSelectionRange(caret, caret);
  }

  private positionParameterEditor() {
    const edit = this.parameterEdit;
    if (!edit) return;
    const o = this.store.get(edit.id);
    const layout = o && !o.hidden && parameterEditors.get(o);
    if (!layout) { this.finishParameterEdit(false); return; }
    const { bounds, x, width, font, color, paddingY } = layout;
    Object.assign(edit.input.style, { left: `${x - this.scroll.x}px`, top: `${bounds.y0 + 1 - this.scroll.y}px`,
      width: `${width}px`, height: `${bounds.y1 - bounds.y0 - 2}px`, font, color,
      paddingTop: `${Math.max(0, paddingY)}px`, paddingBottom: `${Math.max(0, -paddingY)}px` });
  }

  finishParameterEdit(commit = true, keepInvalid = false) {
    const edit = this.parameterEdit;
    if (!edit) return;
    const { id, input, original, unitScale } = edit;
    const text = input.value.trim().replace(/[，,]/g, '.').replace(/^[–−]/, '-');
    const value = text ? Number(text) / unitScale : NaN;
    if (keepInvalid && !Number.isFinite(value)) { input.setAttribute('aria-invalid', 'true'); return; }
    this.parameterEdit = undefined;
    input.remove();
    const st = this.store, o = st.get(id);
    if (commit && input.value !== original && o?.def.k === 'param' && Number.isFinite(value) && value !== o.def.value) {
      const def = o.def;
      if (this.app.anim.involves(this, [o])) this.app.anim.stopFor(this, [o]);
      st.run('更改参数数值', () => st.update(id, { ...def, value }));
    }
    this.invalidate();
  }

  stepParameters(ids: Id[], direction: number): boolean {
    const st = this.store;
    if (st.inTransaction || st.protectedReason) return false;
    const prefs = pageDisplay(st.doc, st.page, this.fallbackDisplay);
    const targets = ids.flatMap(id => {
      const o = st.get(id);
      if (!o || o.hidden || o.def.k !== 'param') return [];
      const { unit, value } = o.def;
      const digits = o.decimals ?? (unit === 'angle' ? prefs.anglePrec : unit === 'distance' ? prefs.distPrec : prefs.otherPrec);
      const scale = this.parameterUnitScale(unit, prefs), factor = 10 ** digits;
      const ticks = (st.ctx.valOverride?.get(id) ?? value) * scale * factor;
      const nearest = Math.round(ticks);
      // 在精度格点上按整数累加，避免长按时逐步累积浮点误差。
      const aligned = Number.isSafeInteger(nearest) && Math.abs(ticks - nearest) <= Math.min(1e-7, Math.abs(ticks) * Number.EPSILON * 2);
      const next = ((aligned ? nearest : ticks) + direction) / factor / scale;
      return Number.isFinite(next) && next !== value ? [{ o, def: { ...o.def, value: next } }] : [];
    });
    if (!targets.length) return false;
    const objects = targets.map(({ o }) => o);
    if (this.app.anim.involves(this, objects)) this.app.anim.stopFor(this, objects);
    st.run(direction > 0 ? '增加数值' : '减少数值', () => {
      for (const { o, def } of targets) st.update(o.id, def, false);
      st.recompute(objects.map(o => o.id));
    });
    return true;
  }

  // ------------- 键盘 -------------
  onKey(e: KeyboardEvent): boolean {
    if (e.key === 'Escape') {
      this.pendingFirst = undefined;
      if (this.textEdit) { this.commitText(); return true; }
      if (this.tool === 'info') {
        if (this.infoEscapePending) this.infoEscapePending = false;
        else this.app.setTool('move');
        return true;
      }
      if (this.drag.mode !== 'none' || this.poly.length) { this.poly = []; this.cancelDrag(); this.setSel([]); this.app.setTool('move'); return true; }
      this.setSel([]);
      this.app.setTool('move');
      return true;
    }
    if (e.key === 'Tab') { this.tabSelect(e.shiftKey); return true; }
    if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && this.sel.length === 1) {
      const o = this.store.get(this.sel[0]);
      if (o?.def.k === 'button') { if (!e.repeat) this.app.pressButton(this, o); return true; }
    }
    const direction = stepDirection(e);
    if (direction && !this.store.protectedReason) return this.stepParameters(this.sel, direction) || this.app.adjustSelectedSampling(direction);
    return false;
  }
  /** Tab 改选同类对象。按住 Shift 时保留原有选择并跳过已选项。 */
  private tabSelect(add: boolean) {
    const objs = this.store.page.objects.filter(o => !o.hidden && !o.unselectable);
    const selected = this.store.get(this.sel[this.sel.length - 1]);
    const page = this.store.page;
    const cls = selected ? classOf(selected, page) : 'point';
    if (this.sel.some(id => { const o = this.store.get(id); return o && classOf(o, page) !== cls; })) return;
    const similar = objs.filter(o => classOf(o, page) === cls);
    const pool = selected || similar.length ? similar : objs;
    const n = pool.length;
    const idx = selected ? pool.indexOf(selected) : -1;
    const next = idx < 0 ? Math.max(0, n - 2)
      : selected && cls === 'point' && selected.def.k !== 'free' ? 0 : (idx + n - 1) % n;
    for (let i = 0; i < n; i++) {
      const id = pool[(next + n - i) % n].id;
      if (add && this.sel.includes(id) || i === 0 && id === selected?.id && n > 1) continue;
      this.setSel(add ? [...this.sel, id] : [id]);
      return;
    }
  }

  /** 旋转和缩放共用中心，未标记时取离绘图区中心最近的点。 */
  transformCenter(): Id {
    const st = this.store, marked = this.marks.center;
    if (marked !== undefined && st.results.get(marked)?.shape?.k === 'pt') return marked;
    const { x0, x1, y0, y1 } = this.viewRect();
    const middle = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    let nearest: Id | undefined, distance = Infinity;
    for (const obj of st.page.objects) {
      if (obj.hidden) continue;
      const shape = st.results.get(obj.id)?.shape;
      if (shape?.k !== 'pt') continue;
      const d = G.dist(shape.p, middle);
      if (d < distance) { nearest = obj.id; distance = d; }
    }
    return this.marks.center = nearest ?? st.run('建立变换中心', () => st.add({ k: 'free', ...middle })).id;
  }

  /** 记录自由点初始位置。首次移动时才决定变换中心。 */
  private beginTransform(p: Pt) {
    const st = this.store, d = this.drag;
    const roots = movableRoots(st, this.sel).free;
    if (!roots.size) return;
    const base = new Map<Id, Pt>();
    for (const id of roots) { const o = st.get(id); if (o?.def.k === 'free') base.set(id, { x: o.def.x, y: o.def.y }); }
    d.mode = 'transform'; d.base = base; d.start = p;
  }
}

export { isLine, byId, hitRadii };
