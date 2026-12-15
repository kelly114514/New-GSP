/** 画布指针、键盘与作图手势。每个窗口独立维护选择、吸附和手势状态。 */
import * as G from '../../core/geom';
import {
  classOf,
  constructCurveIntersection,
  constructInterior,
  constructLines,
  constructPointOnPath,
  isCurvePair,
} from '../../core/construct';
import { findCurveIntersections, intersectionProbe, fromSys, projectToPath, toSys } from '../../core/engine';
import type { Pt } from '../../core/geom';
import { hitAll, hitRect, nearestPointId, normRect, type Rect } from '../../core/hit';
import { pageAutoSnap, type Id, type Obj } from '../../core/model';
import { acceptsInput, applyTool, automaticToolInputs, toolInputFromHits, toolInputLabel, type Tool } from '../../core/tooling';
import { markerDrawing } from '../bitmap-function';
import { embeddedButtonAt, labelAnchor, parameterEditors } from '../render';
import { typeName } from '../../core/object-names';
import type { DocView } from '../docview';
import type { CanvasEditors } from './editors';
import { BOXY, inBox, stepDirection, type Drag, type Snap } from './interaction';
import { ObjectDrag } from './object-drag';

export class CanvasInput {
  readonly movement = new ObjectDrag(this);

  constructor(readonly view: DocView, private readonly editors: CanvasEditors) {}

  drag: Drag = { mode: 'none', start: { x: 0, y: 0 }, cur: { x: 0, y: 0 }, moved: false, shift: false };
  private pointerId?: number;
  poly: Snap[] = [];
  private infoEscapePending = false;
  /** 作图工具单击放下的起点：下一次单击连到这里（线段、射线、直线、圆都可以“点两下”作图）。 */
  pendingFirst?: Id;
  hoverId?: Id;
  readonly labelHit = new Map<Obj, Rect>();
  bubbles: { at: Pt; text: string; age: number }[] = [];
  pointer: Pt = { x: 0, y: 0 };

  get pointerGestureActive() { return this.pointerId !== undefined; }

  // ------------- 吸附与命中 -------------
  snapPoint(s: Snap): Pt {
    if (s.kind === 'point') { const r = this.view.store.results.get(s.id)?.shape; return r?.k === 'pt' ? r.p : { x: 0, y: 0 }; }
    return s.p;
  }
  /** 构造工具终点吸附：10 px 内的点 > 路径（依附点）> 自由。 */
  snapAt(p: Pt): Snap {
    const st = this.view.store, rad = 10 / this.view.dpr;
    const id = nearestPointId(st.page, st.results, p, rad);
    if (id !== undefined) return { kind: 'point', id };
    const paths = hitAll(st.page, st.results, p, this.view.power, { classes: ['straight', 'circle', 'arc', 'locus', 'plot'] });
    if (paths.length) { const pr = projectToPath(st.results.get(paths[0])?.shape, p); if (pr) return { kind: 'path', id: paths[0], p: pr.p }; }
    return { kind: 'free', p: this.gridSnap(p) };
  }
  gridSnap(p: Pt): Pt {
    if (!pageAutoSnap(this.view.store.page)) return p;
    const sys = this.view.store.coordinateSystem;
    if (sys?.def.k !== 'sys' || !sys.def.showGrid) return p;
    const sh = sys && this.view.store.results.get(sys.id)?.shape;
    if (sh?.k !== 'sys') return p;
    const c = toSys(sh, p); if (!c) return p;
    return fromSys(sh, Math.round(c.x), Math.round(c.y));
  }
  /** 把 Snap 变成对象：点直接用，路径上放依附点，空白处放自由点。必须在事务内。 */
  materialize(s: Snap): Id {
    if (s.kind === 'point') return s.id;
    if (s.kind === 'path') { const o = constructPointOnPath(this.view.store, s.id, s.p); if (o) return o.id; }
    const p = s.kind === 'free' ? s.p : s.p;
    return this.view.store.add({ k: 'free', x: p.x, y: p.y }).id;
  }

  // ------------- 指针事件 -------------
  bind(el: HTMLElement) {
    el.addEventListener('pointerdown', e => this.onDown(e));
    el.addEventListener('pointermove', e => this.onMove(e));
    el.addEventListener('pointerup', e => this.onUp(e));
    const cancel = (e: PointerEvent) => { if (e.pointerId === this.pointerId) this.cancelDrag(); };
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('lostpointercapture', cancel);
    el.addEventListener('pointerleave', () => {
      this.view.pointerOnCanvas = false;
      this.hoverId = undefined;
      this.view.app.updateStatus();
      this.view.invalidate();
    });
    el.addEventListener('contextmenu', e => { e.preventDefault(); this.view.app.showContextMenu(this.view, e, this.view.toPage(e)); });
    el.addEventListener('dblclick', e => this.onDouble(e));
    el.addEventListener('wheel', e => { this.view.scroll = { x: this.view.scroll.x + (e.shiftKey ? e.deltaY : e.deltaX), y: this.view.scroll.y + (e.shiftKey ? 0 : e.deltaY) }; this.view.updateView(); this.view.eraseTraces(); this.view.invalidate(); e.preventDefault(); }, { passive: false });
  }

  cancelDrag() {
    this.releasePointer();
    this.view.cancelCanvasPick();
    this.editors.commitText();
    const st = this.view.store, bg = this.drag.background;
    this.movement.stopBackgroundDrag();
    if (st.inTransaction) {
      const original = bg?.page === st.page && bg.original.ctx === st.ctx && !this.view.app.anim.running ? bg.original.results : undefined;
      st.cancel(original);
    }
    this.drag = { ...this.drag, mode: 'none' };
    this.poly = [];
    this.pendingFirst = undefined;
    this.view.toolPicks = [];
    this.view.invalidate();
  }

  private releasePointer() {
    const id = this.pointerId;
    this.pointerId = undefined;
    if (id !== undefined && this.view.overlay.hasPointerCapture(id)) this.view.overlay.releasePointerCapture(id);
  }

  private onDown(e: PointerEvent) {
    if (this.view.agentLocked || this.pointerGestureActive || !e.isPrimary) return;
    if (e.button !== 0 || this.movement.dragCompleting) return;
    this.editors.finishParameterEdit();
    this.view.overlay.setPointerCapture(e.pointerId);
    this.pointerId = e.pointerId;
    this.view.app.focusDoc(this.view);
    this.editors.commitText();
    const p = this.view.toPage(e), shift = e.shiftKey;
    this.pointer = p;
    this.view.pointerOnCanvas = true;
    this.drag = { mode: 'none', start: p, cur: p, moved: false, shift };
    const tool = this.view.tool;
    if ((tool === 'move' || tool === 'rotate' || tool === 'scale' || tool === 'text') && this.downLabel(p)) return;
    if (tool === 'move' || tool === 'rotate' || tool === 'scale') return this.downSelect(p, shift);
    if (this.view.store.protectedReason && tool !== 'info') return;
    if (tool === 'point') return; // 在松开时放置
    if (tool === 'segment' || tool === 'ray' || tool === 'line' || tool === 'circle') {
      if (this.pendingFirst !== undefined && !this.view.store.get(this.pendingFirst)) this.pendingFirst = undefined;   // 起点已被撤消或删除
      this.drag.mode = 'construct'; this.drag.first = this.pendingFirst !== undefined ? { kind: 'point', id: this.pendingFirst } : this.snapAt(p); this.view.invalidate(); return;
    }
    if (tool === 'marker') { this.drag.mode = 'stroke'; this.drag.stroke = [p]; return; }
    if (tool === 'text') {
      const hit = hitAll(this.view.store.page, this.view.store.results, p, this.view.power)[0];
      const object = hit === undefined ? undefined : this.view.store.get(hit);
      if (object?.def.k === 'text') { this.view.setSel([object.id]); this.editors.beginTextEdit(object.id); return; }
      if (object && labelAnchor(object, this.view.store.results.get(object.id)?.shape)) {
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
      if (o.labelShown && !o.hidden && !o.unselectable && inBox(p, bounds) && this.view.store.get(o.id) === o) hit = o;
    }
    return hit;
  }

  private downLabel(p: Pt): boolean {
    const object = this.labelAt(p);
    if (!object) return false;
    const shape = this.view.store.results.get(object.id)?.shape;
    const pos = labelAnchor(object, shape), base = labelAnchor({ ...object, labelDx: 0, labelDy: 0 }, shape);
    if (!pos || !base) return false;
    this.drag.mode = 'label';
    this.drag.label = { object, offset: G.sub(pos, base) };
    return true;
  }

  /** 展开后的按钮可能超出原文本框，从最上层文本起按实际文字边界命中。 */
  private hitEmbeddedText(p: Pt): Id | undefined {
    const st = this.view.store, objects = st.page.objects, ctx = this.view.canvas.getContext('2d')!;
    for (let i = objects.length - 1; i >= 0; i--) {
      const o = objects[i];
      if (!o.hidden && !o.unselectable && o.def.k === 'text' && o.def.refs?.length
        && embeddedButtonAt(ctx, st.page, st.results, o, p)) return o.id;
    }
  }

  private downSelect(p: Pt, shift: boolean) {
    const st = this.view.store;
    const embedded = this.hitEmbeddedText(p);
    const hits = embedded !== undefined ? [embedded] : hitAll(st.page, st.results, p, this.view.power);
    if (hits.length) {
      const id = hits[0], was = this.view.sel.includes(id), object = st.get(id)!;
      // 点与点以外的路径相交处：当场产生交点
      if (!st.protectedReason && classOf(object, st.page) !== 'point') {
        const created = this.intersectionAt(p, hits.filter(i => classOf(st.get(i)!, st.page) !== 'point' && st.results.get(i)?.shape?.k !== 'poly'));
        if (created !== undefined) { this.view.setSel([...this.view.sel, created]); this.drag = { ...this.drag, mode: 'none' }; return; }
      }
      this.drag.mode = 'object'; this.drag.down = { id, wasSelected: was };
      if (!was) this.view.setSel([...this.view.sel, id]);
      else if (object.def.k === 'button') this.view.invalidate();
      this.drag.base = new Map(); this.drag.basePathPoints = new Map();
      const cls = classOf(object, st.page);
      if (!st.protectedReason && (this.view.tool === 'rotate' || this.view.tool === 'scale') && !(cls !== 'image' && BOXY.has(cls))) this.movement.beginTransform(p);
      return;
    }
    this.drag.mode = 'box'; this.drag.rect = normRect(p, p);
    void shift;
  }

  /** 若点击处同时靠近两个路径对象且它们相交，建立交点。 */
  private intersectionAt(p: Pt, paths: Id[]): Id | undefined {
    if (paths.length < 2) return undefined;
    let probe: ReturnType<typeof intersectionProbe> | undefined;
    const st = this.view.store;
    for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) {
      const a = paths[i], b = paths[j];
      // 直线类只有一个可能的交点。先用与正式求值相同的范围和距离判定，避免无效事务。
      const x = st.results.get(a)?.shape, y = st.results.get(b)?.shape;
      if (x?.k === 'line' && y?.k === 'line') {
        const q = G.intersectStraights(x.s, y.s);
        if (!q || !(G.dist(q, p) <= 12)) continue;
      }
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
        if (x?.k !== 'line' || y?.k !== 'line') {
          const candidate = (probe ??= intersectionProbe(st.page, st.results))(trial);
          if (candidate?.k !== 'pt' || !(G.dist(candidate.p, p) <= 12)) continue;
        }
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
    const p = this.view.toPage(e);
    this.pointer = p;
    this.view.pointerOnCanvas = true;
    const d = this.drag;
    if (this.movement.dragCompleting) return;
    if (d.mode === 'none' && !(e.buttons & 1)) { this.updateHover(p); if ((this.view.tool.startsWith('poly') && this.poly.length) || this.pendingFirst !== undefined) this.view.invalidate(); return; }
    d.cur = p;
    if (!d.moved && G.dist(d.start, p) < 3) return;
    d.moved = true;
    switch (d.mode) {
      case 'box': d.rect = normRect(d.start, p); this.previewBox(d.rect, e.shiftKey); break;
      case 'object': if (!this.view.store.protectedReason) this.movement.dragObjects(p); break;
      case 'construct': this.view.invalidate(); break;
      case 'stroke': d.stroke!.push(p); this.view.invalidate(); break;
      case 'text-box': d.rect = normRect(d.start, p); this.view.invalidate(); break;
      case 'transform': this.movement.transformDrag(p); break;
      case 'label': {
        const label = d.label;
        if (label?.offset && !this.view.store.protectedReason) {
          if (!this.view.store.inTransaction) this.view.store.begin('移动标签');
          label.object.labelDx = Math.round(label.offset.x + p.x - d.start.x);
          label.object.labelDy = Math.round(label.offset.y + p.y - d.start.y);
        }
        break;
      }
    }
    if (!d.background) this.view.invalidate();
  }

  private updateHover(p: Pt) {
    const h = hitAll(this.view.store.page, this.view.store.results, p, this.view.power)[0];
    if (this.view.app.active === this.view && (this.view.tool === 'move' || this.view.tool === 'text')) this.view.app.updateStatus(h ?? null);
    const tool = this.view.tool;
    const arrow = tool === 'move' || tool === 'rotate' || tool === 'scale';
    const id = arrow || tool === 'info' ? undefined : h;
    const obj = h === undefined ? undefined : this.view.store.get(h);
    const editor = obj && tool === 'move' ? parameterEditors.get(obj) : undefined;
    const overLabel = (arrow || tool === 'text') && this.labelAt(p);
    const cursor = overLabel ? 'move' : editor && inBox(p, editor.bounds) ? 'text' : h !== undefined && (arrow || tool === 'info') ? 'var(--cursor-on)' : 'default';
    if (this.view.overlay.style.cursor !== cursor) this.view.overlay.style.cursor = cursor;
    if (id !== this.hoverId) { this.hoverId = id; this.view.invalidate(); }
    if (this.view.tool === 'point' || this.view.tool === 'circle' || this.view.tool === 'segment' || this.view.tool === 'ray' || this.view.tool === 'line') {
      const s = this.snapAt(p), hid = s.kind === 'free' ? undefined : s.id;
      if (hid !== this.hoverId) { this.hoverId = hid; this.view.invalidate(); }
    }
  }

  pointerAction(hit?: Id | null): string | undefined {
    if (!this.view.pointerOnCanvas || this.view.tool !== 'move') return;
    const id = this.drag.down && this.drag.mode === 'object' ? this.drag.down.id
      : hit === undefined ? hitAll(this.view.store.page, this.view.store.results, this.pointer, this.view.power)[0] : hit;
    if (id == null) return;
    const obj = this.view.store.get(id);
    if (!obj) return;
    const name = classOf(obj, this.view.store.page) === 'point' ? '点' : typeName(obj, this.view.store.page);
    const selected = this.view.sel.includes(id);
    const target = selected && this.view.sel.length > 1 ? '已选对象' : name;
    return `拖动可移动${target}，单击可${selected ? '取消选择' : '选择'}此${name}`;
  }

  private previewBox(r: Rect, shift: boolean) {
    const hit = hitRect(this.view.store.page, this.view.store.results, r);
    const base = shift ? this.view.sel : [];
    this.selTemp = [...new Set([...base, ...hit])];
    this.view.sel = this.selTemp;
  }
  private selTemp: Id[] = [];

  private onUp(e: PointerEvent) {
    if (this.view.agentLocked || e.pointerId !== this.pointerId || e.button !== 0 || this.movement.dragCompleting) return;
    const d = this.drag, p = this.view.toPage(e), st = this.view.store;
    this.pointer = p;
    this.releasePointer();
    if (d.mode === 'label' && d.label) {
      const { object, offset } = d.label;
      if (offset && d.moved && st.inTransaction) st.commit();
      else if (!offset && !d.moved && !st.protectedReason) st.run(object.labelShown ? '隐藏标签' : '显示标签', () => st.showLabel(object.id, !object.labelShown), { history: false });
      d.mode = 'none';
      this.view.invalidate();
      return;
    }
    const tool = this.view.tool;
    if (tool === 'move' || tool === 'rotate' || tool === 'scale') {
      if (d.background && d.moved && G.dist(d.cur, p) > 0) {
        if (d.mode === 'object') this.movement.dragObjects(p);
        else if (d.mode === 'transform') this.movement.transformDrag(p);
      }
      if (d.background) {
        d.mode = 'none';
        this.movement.finishBackgroundDrag(d.background);
        return;
      }
      if ((tool === 'rotate' || tool === 'scale') && d.mode === 'transform' && !d.moved) { this.finishSelectClick(d, e); }
      else if (d.mode === 'object') {
        const pressed = d.down && !d.moved ? st.get(d.down.id) : undefined;
        const editor = !st.protectedReason && pressed?.def.k === 'param' && tool === 'move' && !d.shift ? parameterEditors.get(pressed) : undefined;
        if (d.moved && st.inTransaction) st.commit();
        else if (editor && pressed && inBox(d.start, editor.bounds) && inBox(p, editor.bounds)) this.editors.beginParameterEdit(pressed, editor, p.x);
        else if (pressed?.def.k === 'button') this.view.app.pressButton(this.view, pressed);     // 三种箭头均可执行按钮
        else if (pressed?.def.k === 'text') {
          const button = embeddedButtonAt(this.view.canvas.getContext('2d')!, st.page, st.results, pressed, p);
          if (button) this.view.app.pressButton(this.view, button); else this.finishSelectClick(d, e);
        }
        else this.finishSelectClick(d, e);
      } else if (d.mode === 'box') {
        if (d.moved) { this.view.sel = this.selTemp; this.view.app.refresh(); }
        else if (!e.shiftKey && !this.view.app.settings.doubleClickDeselect) this.view.clearSel();
      } else if (d.mode === 'transform' && st.inTransaction) st.commit();
      this.drag = { ...d, mode: 'none' };
      if (this.view.pointerOnCanvas) this.updateHover(p);
      this.view.invalidate();
      return;
    }
    this.drag = { ...d, mode: 'none' };
    if (st.protectedReason) return;
    if (tool === 'point') { this.placePoint(p); return; }
    if (tool === 'custom') { this.customClick(p); return; }
    if (d.mode === 'construct' && d.first) { this.finishConstruct(d, p); return; }
    if (d.mode === 'stroke' && d.stroke && d.stroke.length > 1) {
      const pts = d.stroke;
      const mk = this.view.app.settings.marker;
      const drawing = markerDrawing(pts, mk.color, mk.thick ? 4 : 2);
      const o = st.run('构造绘图', () => drawing ? st.add(drawing) : st.add({ k: 'stroke', pts }, { style: { color: mk.color, pointSize: 2, width: mk.thick ? 3 : 1, dash: 'solid' } }));
      this.view.setSel([o.id]); return;
    }
    if (d.mode === 'text-box' && d.rect && (d.rect.x1 - d.rect.x0 > 8 || d.rect.y1 - d.rect.y0 > 8)) { this.editors.createText(d.rect); return; }
    if (d.mode === 'poly') this.polyClick(p);
    this.view.invalidate();
  }

  /** 选择工具下的单击收尾：已选中的对象再次单击取消选中。 */
  private finishSelectClick(d: Drag, e: PointerEvent) {
    if (!d.down) return;
    if (d.down.wasSelected) this.view.setSel(this.view.sel.filter(i => i !== d.down!.id));
    void e;
  }

  private onDouble(e: MouseEvent) {
    if (this.view.agentLocked) return;
    if (e.button !== 0) return;
    if (this.view.tool.startsWith('poly')) { if (!this.view.store.protectedReason) this.finishPoly(); return; }
    if (!['move', 'rotate', 'scale', 'text'].includes(this.view.tool)) return;
    const p = this.view.toPage(e);
    const label = this.labelAt(p);
    if (label) { if (!this.view.store.protectedReason) void this.view.app.dlg.label(this.view, [label]); return; }
    const st = this.view.store;
    const hit = this.hitEmbeddedText(p) ?? hitAll(st.page, st.results, p, this.view.power)[0];
    if (this.view.tool === 'text') {
      if (st.protectedReason) return;
      const o = hit === undefined ? undefined : st.get(hit);
      if (!o) this.editors.createText({ x0: p.x, y0: p.y, x1: p.x + 120, y1: p.y + 24 });
      else if (['measure', 'func'].includes(classOf(o))) void this.view.app.dlg.label(this.view, [o]);
      return;
    }
    if (hit === undefined) {
      if (this.view.app.settings.doubleClickDeselect && !e.shiftKey) this.view.clearSel();
      return;
    }
    const o = st.get(hit)!;
    const cls = classOf(o, st.page);
    if (cls === 'point') { this.view.markCenter(hit); return; }
    if (cls === 'straight') { this.view.markMirror(hit); return; }
    if (st.protectedReason) return;
    if (o.def.k === 'table') this.view.app.addTableRows(this.view, o, e.shiftKey ? -1 : 1);
    else if (o.def.k === 'param') {
      const editor = parameterEditors.get(o);
      if (editor) this.editors.beginParameterEdit(o, editor, p.x);
      else this.view.app.editDefinition(this.view, o);
    } else if (o.def.k === 'calc' || o.def.k === 'func') this.view.app.editDefinition(this.view, o);
    else if (o.def.k === 'text' && !embeddedButtonAt(this.view.canvas.getContext('2d')!, st.page, st.results, o, p)) {
      this.view.setSel([hit]);
      this.editors.beginTextEdit(hit);
      const ta = this.editors.textEdit?.ta;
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

  // ---- 自定义工具 ----
  /** 显式匹配选中的对象；每个前提必须有唯一候选，歧义时不执行。 */
  matchSelectedToolInputs() {
    const tool = this.view.app.customTool, st = this.view.store;
    if (!tool || st.protectedReason) return;
    const picks: Id[] = [];
    for (const input of tool.inputs) {
      const candidates = this.view.sel.filter(id => !picks.includes(id)).filter(id => {
        const o = st.get(id);
        return !!o && acceptsInput(input.kind, o, st.results, input.unit) && (input.kind !== 'axis' || st.page.objects.some(s => s.def.k === 'sys' && [s.def.axisX, s.def.axisY].includes(id)));
      });
      if (candidates.length !== 1) { void this.view.app.dlg.message('无法唯一匹配所有前提条件，请逐一点选或调整选择。'); return; }
      picks.push(candidates[0]);
    }
    this.view.toolPicks = picks;
    this.runTool(tool);
    this.view.app.updateStatus();
  }
  fillAutoInputs(tool: Tool) {
    const automatic = automaticToolInputs(tool, this.view.store.page, this.view.store.results);
    automatic.forEach((id, i) => { if (id !== undefined && this.view.toolPicks[i] === undefined) this.view.toolPicks[i] = id; });
    return automatic;
  }
  /** 下一个还没匹配的前提条件序号；全部匹配时为 undefined。 */
  nextToolInput(tool: Tool): number | undefined {
    const i = tool.inputs.findIndex((_, n) => this.view.toolPicks[n] === undefined);
    return i < 0 ? undefined : i;
  }
  /**
   * 自定义工具下的单击。原版不严格按顺序：点中的对象匹配第一个种类相符的前提，
   * 点空白处匹配第一个“点”前提（逐工具实测：数值前提排在前面时，先点空白也会先放点）。
   */
  private customClick(p: Pt) {
    const tool = this.view.app.customTool, st = this.view.store;
    if (!tool) { this.view.app.status.textContent = '先从自定义工具菜单里选一个工具'; return; }
    const automatic = this.fillAutoInputs(tool);
    if (this.nextToolInput(tool) === undefined) { this.runTool(tool); this.view.app.updateStatus(); return; }
    const used = this.view.toolPicks.filter((id, i): id is Id => id !== undefined && id !== automatic[i]);
    const hits = hitAll(st.page, st.results, p, this.view.power);
    let slot = -1, id: Id | undefined;
    tool.inputs.forEach((inp, i) => {
      if (slot >= 0 || this.view.toolPicks[i] !== undefined || inp.kind === 'point') return;
      const found = toolInputFromHits(inp.kind, hits, st.page, st.results, used, inp.unit);
      if (found !== undefined) { slot = i; id = found; }
    });
    if (slot < 0) {
      slot = tool.inputs.findIndex((inp, i) => inp.kind === 'point' && this.view.toolPicks[i] === undefined);
      if (slot < 0) return;
      const snap = this.snapAt(p);
      if (snap.kind === 'point' && used.includes(snap.id)) return;   // 同一个点不重复当前提条件（推测，待原版验证）
      id = snap.kind === 'point' ? snap.id : st.run('构造点', () => {
        const made = this.materialize(snap), label = toolInputLabel(tool, tool.inputs[slot].index), o = st.get(made);
        if (label && o && !o.labelShown) { o.label = label; o.labelShown = true; }
        return made;
      });
    }
    this.view.toolPicks[slot] = id!;
    this.fillAutoInputs(tool);
    this.view.setSel(this.view.toolPicks.filter((x): x is Id => x !== undefined));
    if (this.nextToolInput(tool) === undefined) this.runTool(tool);
    this.view.app.updateStatus();
  }
  private runTool(tool: Tool) {
    const picks = this.view.toolPicks.slice() as Id[], st = this.view.store;
    this.view.toolPicks = [];
    let made: Obj[] = [];
    try { st.run(tool.name, () => { made = applyTool(st, tool, picks, () => this.view.app.nextTextPos(this.view)); }); }
    catch (e) { void this.view.app.dlg.message(`这个工具没能用上：${(e as Error).message}`); return; }
    this.view.setSel(made.map(o => o.id));
  }

  // ---- 点工具 ----
  private placePoint(p: Pt) {
    const st = this.view.store, snap = this.snapAt(p);
    if (snap.kind === 'point') { this.view.setSel([...this.view.sel, snap.id]); return; }
    const intersection = this.intersectionAt(p, hitAll(st.page, st.results, p, this.view.power, { classes: ['straight', 'circle', 'arc', 'plot', 'locus'] }));
    if (intersection !== undefined) { this.view.setSel([intersection]); return; }
    const o = st.run('构造点', () => this.materialize(snap));
    this.view.setSel([o]);
  }

  // ---- 线段/射线/直线/圆 ----
  private finishConstruct(d: Drag, p: Pt) {
    const st = this.view.store;
    const first = d.first!;
    const end = this.snapAt(p);
    const pending = this.pendingFirst;
    if (!d.moved && pending === undefined) {
      // 单击：放下起点，下一次单击（或拖动）在这里结束
      const id = st.run('构造点', () => this.materialize(first));
      this.pendingFirst = id;
      this.view.setSel([id]); return;
    }
    this.pendingFirst = undefined;
    if (pending !== undefined && end.kind === 'point' && end.id === pending) { this.view.invalidate(); return; }   // 又点回起点：不作图
    const tool = this.view.tool as 'segment' | 'ray' | 'line' | 'circle';
    let made: Obj | undefined;
    st.run(`构造${tool === 'segment' ? '线段' : tool === 'ray' ? '射线' : tool === 'line' ? '直线' : '圆'}`, () => {
      const a = this.materialize(first);
      let b = this.materialize(end);
      if (a === b) { b = this.materialize({ kind: 'free', p: { x: p.x, y: p.y } }); }
      made = tool === 'circle' ? st.add({ k: 'circle', c: a, p: b }) : constructLines(st, tool === 'segment' ? 'seg' : tool, [a, b])[0];
    });
    if (made) this.view.setSel([made.id]);
  }

  // ---- 多边形 ----
  private polyClick(p: Pt) {
    const snap = this.snapAt(p), at = this.snapPoint(snap);
    this.poly = this.poly.filter(s => s.kind !== 'point' || this.view.store.get(s.id));
    const duplicate = this.poly.findIndex(vertex => G.dist(at, this.snapPoint(vertex)) <= 6);
    if (duplicate === 0 && this.poly.length >= 3) { this.finishPoly(); return; }
    if (duplicate >= 0) return;
    this.poly.push(snap);
    this.view.invalidate();
  }
  private finishPoly() {
    const st = this.view.store, vertices = this.poly.filter(s => s.kind !== 'point' || st.get(s.id));
    if (vertices.length < 3) return;
    this.poly = [];
    const kind = this.view.tool;
    const name = vertices.length === 3 ? '构造三角形' : vertices.length === 4 ? '构造四边形' : `构造${vertices.length}边形`;
    let made: Obj[] = [];
    st.run(name, () => {
      const pts = vertices.map(s => this.materialize(s));
      if (kind !== 'poly-edges') made = constructInterior(st, pts.map(i => st.get(i)!));
      if (kind !== 'poly-fill' || this.view.app.settings.polygonBorders) made.push(...constructLines(st, 'seg', pts));
    });
    this.view.setSel(made.map(o => o.id));
  }

  // ---- 信息工具 ----
  private infoAt(p: Pt) {
    const hit = hitAll(this.view.store.page, this.view.store.results, p, this.view.power)[0];
    if (hit === undefined) return;
    this.bubbles.push({ at: p, text: this.view.app.describeForInfo(this.view, hit), age: 0 });
    this.infoEscapePending = true;
    if (this.bubbles.length > 8) this.bubbles.shift();
    this.view.invalidate();
  }
  clearBubbles() { this.bubbles = []; this.infoEscapePending = false; this.view.invalidate(); }

  // ------------- 键盘 -------------
  onKey(e: KeyboardEvent): boolean {
    if (e.key === 'Escape') {
      this.pendingFirst = undefined;
      if (this.editors.textEdit) { this.editors.commitText(); return true; }
      if (this.view.tool === 'info') {
        if (this.infoEscapePending) this.infoEscapePending = false;
        else this.view.app.setTool('move');
        return true;
      }
      if (this.drag.mode !== 'none' || this.poly.length) { this.poly = []; this.cancelDrag(); this.view.setSel([]); this.view.app.setTool('move'); return true; }
      this.view.setSel([]);
      this.view.app.setTool('move');
      return true;
    }
    if (e.key === 'Tab') { this.tabSelect(e.shiftKey); return true; }
    if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && this.view.sel.length === 1) {
      const o = this.view.store.get(this.view.sel[0]);
      if (o?.def.k === 'button') { if (!e.repeat) this.view.app.pressButton(this.view, o); return true; }
    }
    const direction = stepDirection(e);
    if (direction && !this.view.store.protectedReason) return this.editors.stepParameters(this.view.sel, direction) || this.view.app.adjustSelectedSampling(direction);
    return false;
  }
  /** Tab 改选同类对象。按住 Shift 时保留原有选择并跳过已选项。 */
  private tabSelect(add: boolean) {
    const objs = this.view.store.page.objects.filter(o => !o.hidden && !o.unselectable);
    const selected = this.view.store.get(this.view.sel[this.view.sel.length - 1]);
    const page = this.view.store.page;
    const cls = selected ? classOf(selected, page) : 'point';
    if (this.view.sel.some(id => { const o = this.view.store.get(id); return o && classOf(o, page) !== cls; })) return;
    const similar = objs.filter(o => classOf(o, page) === cls);
    const pool = selected || similar.length ? similar : objs;
    const n = pool.length;
    const idx = selected ? pool.indexOf(selected) : -1;
    const next = idx < 0 ? Math.max(0, n - 2)
      : selected && cls === 'point' && selected.def.k !== 'free' ? 0 : (idx + n - 1) % n;
    for (let i = 0; i < n; i++) {
      const id = pool[(next + n - i) % n].id;
      if (add && this.view.sel.includes(id) || i === 0 && id === selected?.id && n > 1) continue;
      this.view.setSel(add ? [...this.view.sel, id] : [id]);
      return;
    }
  }
}
