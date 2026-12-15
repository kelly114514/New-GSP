/** 动画：路径点沿路径运动、参数连续变化、“移动”按钮。运行时状态不写入构造定义；关闭文档时释放计时器。 */
import { motionPathParameter, pathPointAt, polygonEdgeAt, projectOnPath, type Shape } from './core/engine';
import { dragSysUnit } from './core/construct';
import * as G from './core/geom';
import { ancestors, byId, parentsOf, type ButtonAction, type Id, type Obj, type Page } from './core/model';
import { animationScalar, defaultParameterAnimation, originalAnimationOptions, parameterAnimation, targetAnimationSpec } from './gsp/animation';
import type { Store } from './core/store';
import type { App } from './app';
import type { DocView } from './ui/docview';

type Speed = 'slow' | 'medium' | 'fast' | 'high' | number;
type Direction = 'forward' | 'backward' | 'bounce' | 'random';
// 原版 PrintWindow 夹具中的线段和圆弧长，三档约为每秒 35、105、175 页面像素。
const ANIMATION_PX_PER_SEC = { slow: 35, medium: 105, fast: 175, high: 600 };
type AnimateButton = Extract<ButtonAction, { type: 'animate' }>;
type ParamRun = NonNullable<ReturnType<typeof parameterAnimation>> & { initial: number; elapsed: number; distance: number };
interface PathOnceRun { initialT: number; traveled: number }
interface Run { key: number; view: DocView; page: Page; id: Id; buttonId?: Id; dir: Direction; rate: number; factor: number; sign: 1 | -1; v?: { x: number; y: number }; param?: ParamRun; pathOnce?: PathOnceRun }
interface Move { view: DocView; page: Page; id: Id; buttonId?: Id; from: G.Pt; to: G.Pt; elapsed: number; dur: number; group?: object; follow?: { id: Id; speed: Speed }; t?: [number, number]; value?: [number, number]; sys?: Id }
export interface AnimatorRuntime { now(): number; random(): number; requestFrame(cb: FrameRequestCallback): number; cancelFrame(id: number): void }
const DEFAULT_RUNTIME: AnimatorRuntime = {
  now: () => performance.now(), random: () => Math.random(),
  requestFrame: cb => requestAnimationFrame(cb), cancelFrame: id => cancelAnimationFrame(id),
};

function wrap(value: number, lower: number, span: number): number {
  return lower + (value - lower - Math.floor((value - lower) / span) * span);
}

function cycleValue(run: Run, value: number, min: number, max: number): number {
  if (value >= min && value <= max) return value;
  const span = max - min;
  if (run.dir !== 'bounce' && run.dir !== 'random') return wrap(value, min, span);
  const phase = wrap(value, min, span * 2) - min;
  if (phase >= span) run.sign = run.sign === 1 ? -1 : 1;
  return min + Math.min(phase, 2 * span - phase);
}

/** 能反向移动的构造点，换成原象和对应的目标位置。 */
function movePointSource(st: Store, id: Id, target: G.Pt): { id: Id; target: G.Pt; along?: Id[] } {
  const d = st.get(id)?.def;
  if (d?.k === 'plotxy' && !d.polar) {
    const x = st.get(d.x)?.def, y = st.get(d.y)?.def;
    if (x?.k === 'measure' && x.m === 'abscissa' && y?.k === 'measure' && y.m === 'ordinate'
      && x.refs[0] === y.refs[0] && x.refs[1] === d.sys && y.refs[1] === d.sys
      && st.get(x.refs[0])?.def.k === 'free') {
      const source = x.refs[0], refs = ancestors(st.page, [d.sys]);
      // 原象参与定义坐标系时，原版同时平移坐标系的自由点，保留绘制点在系内的坐标。
      const along = refs.has(source) ? [...refs].filter(id => id !== source && st.get(id)?.def.k === 'free') : [];
      return { id: source, target, along };
    }
  }
  if (d?.k === 'dilate' && st.get(d.src)?.def.k === 'free' && d.ratio.mode !== 'marked') {
    const center = st.results.get(d.center)?.shape;
    const value = d.ratio.mode === 'value' ? st.results.get(d.ratio.m)?.shape : undefined;
    const ratio = d.ratio.mode === 'fixed' ? d.ratio.num / d.ratio.den : value?.k === 'num' ? value.q.v : NaN;
    const fixed = parentsOf(d).slice(1);
    if (center?.k === 'pt' && Number.isFinite(ratio) && Math.abs(ratio) > G.EPS
      && !fixed.includes(d.src) && !ancestors(st.page, fixed).has(d.src)) {
      return { id: d.src, target: G.dilatePt(target, center.p, 1 / ratio) };
    }
  }
  return { id, target };
}

export class Animator {
  private runs: Run[] = [];
  private moves: Move[] = [];
  private raf = 0;
  private last = 0;
  private nextRunKey = 1;
  private suspended: Run[] = [];
  factor = 1;
  paused = false;

  constructor(private app: App, private runtime: AnimatorRuntime = DEFAULT_RUNTIME) {}
  get running() { return this.runs.some(run => !run.view.agentLocked) || this.moves.some(move => !move.view.agentLocked); }
  private get shouldTick() {
    return this.paused ? this.runs.some(run => run.view.agentLocked) || this.moves.some(move => move.view.agentLocked) : this.runs.length > 0 || this.moves.length > 0;
  }
  private isAnimating(view: DocView, id: Id) { return this.runs.some(r => r.view === view && r.page === view.store.page && r.id === id); }

  /** 只标出启动了当前页动作的按钮。同一目标也可以由菜单或另一个按钮启动。 */
  runningButtons(view: DocView): ReadonlySet<Id> | undefined {
    let buttons: Set<Id> | undefined;
    for (const motions of [this.runs, this.suspended, this.moves]) for (const motion of motions) {
      if (motion.view === view && motion.page === view.store.page && motion.buttonId !== undefined) {
        (buttons ??= new Set()).add(motion.buttonId);
      }
    }
    return buttons;
  }

  stopButton(view: DocView, buttonId: Id): boolean {
    const keep = (motion: Run | Move) => motion.view !== view || motion.page !== view.store.page || motion.buttonId !== buttonId;
    if (this.runs.every(keep) && this.suspended.every(keep) && this.moves.every(keep)) return false;
    this.runs = this.runs.filter(keep);
    this.suspended = this.suspended.filter(keep);
    this.moves = this.moves.filter(keep);
    if (!this.shouldTick && this.raf) { this.runtime.cancelFrame(this.raf); this.raf = 0; }
    this.app.refresh();
    return true;
  }

  private animationRate(o: Obj, speed: Speed) {
    if (o.def.k === 'param') {
      const scale = o.def.unit === 'angle' ? 30 : 1;
      return (typeof speed === 'number' ? speed : { slow: 0.5, medium: 1, fast: 2, high: 4 }[speed]) * scale;
    }
    return typeof speed === 'number' ? animationScalar(Math.fround(speed)) * ANIMATION_PX_PER_SEC.slow : ANIMATION_PX_PER_SEC[speed];
  }

  /** 要动画的对象展开成可运动的单元：路径点、参数、自由点（几何对象则取其依赖的自由点）。 */
  private units(view: DocView, objs: Obj[]): Obj[] {
    const byId = new Map(view.store.page.objects.map(o => [o.id, o]));
    const seen = new Set<Id>(), out: Obj[] = [];
    const walk = (o: Obj) => {
      if (seen.has(o.id)) return;
      seen.add(o.id);
      if (o.def.k === 'onpath' || o.def.k === 'param' || o.def.k === 'free') { out.push(o); return; }
      for (const pid of parentsOf(o.def)) {
        const p = byId.get(pid);
        if (p) walk(p);
      }
    };
    objs.forEach(walk);
    return out;
  }
  /** 所选对象（或它们依赖的自由点、路径点、参数）里有没有正在运动的。 */
  involves(view: DocView, objs: Obj[]): boolean {
    const running = new Set(this.runs.filter(r => r.view === view).map(r => r.id));
    return running.size > 0 && this.units(view, objs).some(o => running.has(o.id));
  }
  /** 只停所选对象的动画。 */
  stopFor(view: DocView, objs: Obj[]) {
    const ids = new Set(this.units(view, objs).map(o => o.id));
    const keep = (r: Run) => r.view !== view || r.page !== view.store.page || !ids.has(r.id);
    this.runs = this.runs.filter(keep);
    this.suspended = this.suspended.filter(keep);
    if (!this.shouldTick && this.raf) { this.runtime.cancelFrame(this.raf); this.raf = 0; }
    this.app.refresh();
  }
  selectParents(view: DocView, points: Obj[], parents: Id[]) {
    const ids = new Set(points.filter(o => o.def.k === 'onpath' && parents.includes(o.def.path)).map(o => o.id));
    const leaving = (r: Run) => r.view === view && r.page === view.store.page && ids.has(r.id);
    this.suspended.push(...this.runs.filter(leaving));
    this.runs = this.runs.filter(r => !leaving(r));
    if (!this.shouldTick && this.raf) { this.runtime.cancelFrame(this.raf); this.raf = 0; }
  }
  selectChildren(view: DocView, parents: Set<Id>, children: Id[]) {
    this.suspended = this.suspended.filter(r => {
      if (r.view !== view || r.page !== view.store.page || !children.includes(r.id)) return true;
      const def = view.store.get(r.id)?.def;
      if (def?.k !== 'onpath' || !parents.has(def.path)) return true;
      if (!this.isAnimating(view, r.id)) this.runs.push(r);
      return false;
    });
    this.kick();
  }
  /** 只改所选对象的动画速度。 */
  speedFor(view: DocView, objs: Obj[], f: number) {
    const ids = new Set(this.units(view, objs).map(o => o.id));
    for (const r of this.runs) if (r.view === view && r.page === view.store.page && ids.has(r.id)) r.factor = Math.min(8, Math.max(0.125, r.factor * f));
  }
  toggle(view: DocView, objs: Obj[], speed?: Speed, dir?: Direction, button?: AnimateButton, buttonId?: Id) {
    const targets = this.units(view, objs);
    if (!targets.length) return;
    const allOn = targets.every(o => this.isAnimating(view, o.id));
    if (allOn) { this.stopFor(view, targets); }
    else for (const o of targets) {
      if (this.isAnimating(view, o.id)) continue;
      this.suspended = this.suspended.filter(r => r.view !== view || r.page !== view.store.page || r.id !== o.id);
      const buttonIndex = button ? button.targets.indexOf(o.id) : -1;
      const spec = button ? targetAnimationSpec(button, buttonIndex >= 0 ? buttonIndex : 0) : undefined;
      const d = (buttonIndex >= 0 ? spec?.direction : dir) ?? o.anim?.direction ?? 'forward';
      const ang = this.runtime.random() * Math.PI * 2;
      const st = view.store;
      const targetIdx = buttonIndex >= 0 ? buttonIndex : 0;
      const numeric = o.def.k === 'param' ? button ? parameterAnimation(button, o.def.unit, targetIdx)
        : speed === undefined && !o.anim ? defaultParameterAnimation(o.def.unit) : undefined : undefined;
      if (o.def.k === 'param' && !numeric && button) {
        const raw = originalAnimationOptions(button.gspOptions);
        if (raw) {
          const base = raw.length >= 4 + 32 * (targetIdx + 1) ? 4 + 32 * targetIdx : 4;
          const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
          if (dv.getFloat32(base + 8, true) !== 0 || dv.getFloat32(base + 16, true) !== 25600) continue;
        }
      }
      const initial = o.def.k === 'param' ? st.ctx.valOverride?.get(o.id) ?? o.def.value : 0;
      if (numeric && (initial > numeric.max || initial < numeric.min) && d !== 'random') continue;
      const sign = d === 'backward' || d === 'bounce' && numeric && initial === numeric.max ? -1 : 1;
      const targetSpeed = (buttonIndex >= 0 ? spec?.speed : speed) ?? o.anim?.speed ?? 'medium';
      const rate = numeric ? numeric.amount / numeric.interval : this.animationRate(o, targetSpeed);
      const param = numeric ? { ...numeric, initial, elapsed: numeric.discrete || d === 'random' ? numeric.interval : 0, distance: 0 } : undefined;
      const onceFlag = (buttonIndex >= 0 ? spec?.once : button?.once) ?? false;
      const pathOnce = o.def.k === 'onpath' && onceFlag ? {
        initialT: st.ctx.tOverride?.get(o.id) ?? motionPathParameter(o.def, st.results.get(o.def.path)?.shape),
        traveled: 0,
      } : undefined;
      this.runs.push({ key: this.nextRunKey++, view, page: st.page, id: o.id, buttonId, dir: d, rate, factor: 1, sign, param, pathOnce, v: o.def.k === 'free' ? { x: Math.cos(ang), y: Math.sin(ang) } : undefined });
    }
    if (!view.agentLocked) {
      this.paused = false;
      if (this.runs.length) this.app.motion.show();
    }
    this.kick(); this.app.refresh();
  }
  movePairs(view: DocView, pairs: [Id, Id][], speed: Speed, initial = false, buttonId?: Id) {
    const group = pairs.length > 1 ? {} : undefined;
    for (const [from, to] of pairs) this.moveTo(view, from, to, speed, initial, group, buttonId);
    if (buttonId !== undefined) view.invalidate();
  }
  moveTo(view: DocView, from: Id, to: Id, speed: Speed, initial = false, group?: object, buttonId?: Id) {
    const st = view.store, a = st.results.get(from)?.shape, targetDef = st.get(to)?.def;
    const b = initial && targetDef?.k === 'free' ? { k: 'pt' as const, p: { x: targetDef.x, y: targetDef.y } } : st.results.get(to)?.shape;
    const def = st.get(from)?.def;
    if (a?.k === 'num' && b?.k === 'num' && def?.k === 'param') {
      this.moves.push({ view, page: st.page, id: from, buttonId, from: { x: 0, y: 0 }, to: { x: 0, y: 0 }, value: [a.q.v, b.q.v], elapsed: 0, dur: speed === 'high' ? 0.01 : 0.5, group }); this.kick(); return;
    }
    if (a?.k !== 'pt' || b?.k !== 'pt') return;
    const sys = st.page.objects.find(o => o.def.k === 'sys' && [o.def.unitX, o.def.unitY].includes(from));
    const driver = sys ? { id: from, target: b.p } : movePointSource(st, from, b.p);
    const start = st.results.get(driver.id)?.shape;
    if (start?.k !== 'pt') return;
    const driverDef = st.get(driver.id)?.def;
    from = driver.id;
    if (driverDef?.k !== 'free' && driverDef?.k !== 'onpath' && !sys) return;
    let t: [number, number] | undefined;
    let moveDist = G.dist(a.p, b.p);
    if (driverDef?.k === 'onpath') {
      const pathShape = st.results.get(driverDef.path)?.shape;
      const p = projectOnPath(st.page, st.results, driverDef.path, driver.target, !!driverDef.abs); if (!p) return;
      const startT = st.ctx.tOverride?.get(from) ?? motionPathParameter(driverDef, pathShape);
      let target = p.t;
      if (pathShape?.k === 'circle') {
        target = startT + ((target - startT + Math.PI) % G.TAU + G.TAU) % G.TAU - Math.PI;
        moveDist = Math.abs(target - startT) * pathShape.c.r;
      } else if (pathShape?.k === 'disk') {
        moveDist = Math.abs(target - startT) * pathShape.r;
      } else if (pathShape?.k === 'arc' || pathShape?.k === 'sector') {
        moveDist = Math.abs(target - startT) * pathShape.r * pathShape.sweep;
      } else if (pathShape?.k === 'poly') {
        moveDist = Math.abs(target - startT) * G.polygonPerimeter(pathShape.pts);
      } else {
        moveDist = G.dist(start.p, p.p);
      }
      t = [startT, target];
    }
    const dur = this.moveDuration(moveDist, speed);
    const follow = !initial && !t && !sys && def?.k === 'free' && targetDef?.k === 'free' ? { id: to, speed } : undefined;
    this.moves.push({ view, page: st.page, id: from, buttonId, from: start.p, to: driver.target, elapsed: 0, dur, group, follow, ...(t ? { t } : {}), ...(sys ? { sys: sys.id } : {}) });
    const delta = G.sub(driver.target, start.p);
    for (const id of driver.along ?? []) {
      const shape = st.results.get(id)?.shape;
      if (shape?.k === 'pt') this.moves.push({ view, page: st.page, id, buttonId, from: shape.p, to: G.add(shape.p, delta), elapsed: 0, dur, group });
    }
    this.kick();
  }
  /** 按当前动画的唯一编号反向，未指定编号时反转所有动画。 */
  reverse(key?: number) { for (const r of this.runs) if (!r.view.agentLocked && (key === undefined || r.key === key)) r.sign = r.sign === 1 ? -1 : 1; }
  reverseView(view: DocView) { for (const r of this.runs) if (r.view === view) r.sign = r.sign === 1 ? -1 : 1; }
  /** 当前正在运动的对象（运动控制台的目标列表）。 */
  get targets(): Pick<Run, 'key' | 'view' | 'page' | 'id'>[] { return this.runs.map(({ key, view, page, id }) => ({ key, view, page, id })); }
  setPaused(on: boolean) { this.paused = on; if (!on) this.kick(); this.app.motion.refresh(); }
  setFactor(f: number) { this.factor = Math.min(8, Math.max(0.125, f)); this.app.motion.refresh(); }
  speedUp(f: number) { this.factor = Math.min(8, Math.max(0.125, this.factor * f)); }
  stopAll() {
    this.runs = this.runs.filter(run => run.view.agentLocked);
    this.suspended = this.suspended.filter(run => run.view.agentLocked);
    this.moves = this.moves.filter(move => move.view.agentLocked);
    this.paused = false;
    this.app.refresh();
  }
  stopView(v: DocView) {
    this.runs = this.runs.filter(r => r.view !== v);
    this.suspended = this.suspended.filter(r => r.view !== v);
    this.moves = this.moves.filter(m => m.view !== v);
    if (!this.shouldTick && this.raf) { this.runtime.cancelFrame(this.raf); this.raf = 0; }
    v.invalidate();
  }
  /** 删除对象后丢弃指向它们的动画。 */
  prune(v: DocView) {
    const keep = (r: Run) => r.view !== v || !!byId(r.page, r.id);
    this.runs = this.runs.filter(keep);
    this.suspended = this.suspended.filter(keep);
  }

  private kick() { if (!this.raf && this.shouldTick) { this.last = this.runtime.now(); this.raf = this.runtime.requestFrame(t => this.tick(t)); } }

  private tick(now: number) {
    this.raf = 0;
    if (!this.shouldTick) return;
    const seconds = Math.min(0.1, (now - this.last) / 1000);
    const elapsed = (view: DocView) => view.agentLocked ? seconds : this.paused ? 0 : seconds * this.factor;
    this.last = now;
    const touched = new Map<DocView, Id[]>();
    const mark = (v: DocView, id: Id) => { const l = touched.get(v) ?? []; l.push(id); touched.set(v, l); };
    for (const r of [...this.runs]) {
      if (this.paused && !r.view.agentLocked) continue;
      const dt = elapsed(r.view);
      const st = r.view.store, o = st.get(r.id);
      if (!o || r.page !== st.page) { this.runs = this.runs.filter(x => x !== r); continue; }
      st.ctx.tOverride ??= new Map(); st.ctx.valOverride ??= new Map();
      const advance = r.rate * r.factor * dt;
      if (o.def.k === 'free' && r.v) {
        st.ctx.posOverride ??= new Map();
        const cur = st.ctx.posOverride.get(r.id) ?? { x: o.def.x, y: o.def.y };
        const vr = r.view.viewRect();
        let nx = cur.x + r.v.x * advance * r.sign, ny = cur.y + r.v.y * advance * r.sign;
        if (nx < vr.x0 + 10 || nx > vr.x1 - 10) { r.v.x = -r.v.x; nx = Math.min(vr.x1 - 10, Math.max(vr.x0 + 10, nx)); }
        if (ny < vr.y0 + 10 || ny > vr.y1 - 10) { r.v.y = -r.v.y; ny = Math.min(vr.y1 - 10, Math.max(vr.y0 + 10, ny)); }
        if (r.dir === 'random' && this.runtime.random() < 0.03) { const a = this.runtime.random() * Math.PI * 2; r.v = { x: Math.cos(a), y: Math.sin(a) }; }
        st.ctx.posOverride.set(r.id, { x: nx, y: ny });
        mark(r.view, r.id);
      } else if (o.def.k === 'onpath') {
        const path = st.results.get(o.def.path)?.shape;
        let t = st.ctx.tOverride.get(r.id) ?? motionPathParameter(o.def, path);
        const len = this.pathLength(path);
        if (!path || len < 1e-6) continue;
        const absolute = o.def.abs && path.k === 'line';
        let step = absolute ? advance : advance / len;
        if (path.k === 'circle' || path.k === 'disk') step = advance / Math.max(1, len) * G.TAU;
        const isRay = path.k === 'line' && path.s.ext === 'ray';
        const isLine = path.k === 'line' && path.s.ext === 'line';
        const lo = isRay ? 0 : isLine ? (absolute ? -1500 : -2) : 0;
        const hi = absolute ? 1500 : isRay ? 2 : isLine ? 3 : path.k === 'circle' || path.k === 'disk' ? Infinity : 1;
        const wraps = path.k === 'poly' || path.k === 'circle' || path.k === 'disk';
        if (r.dir === 'random') r.sign = this.runtime.random() < 0.05 ? (r.sign === 1 ? -1 : 1) : r.sign;
        if (r.pathOnce && r.dir !== 'bounce') {
          const cyclePx = wraps ? len : absolute ? hi - lo : (hi - lo) * len;
          r.pathOnce.traveled += advance;
          if (r.pathOnce.traveled >= cyclePx) {
            st.ctx.tOverride.set(r.id, r.pathOnce.initialT);
            this.runs = this.runs.filter(run => run !== r);
            mark(r.view, r.id);
            continue;
          }
        }
        t += step * r.sign;
        if (!wraps) t = cycleValue(r, t, lo, hi);
        st.ctx.tOverride.set(r.id, t);
        mark(r.view, r.id);
      } else if (o.def.k === 'param') {
        const cur = st.ctx.valOverride.get(r.id) ?? o.def.value;
        if (!r.param) st.ctx.valOverride.set(r.id, cur + advance * r.sign);
        else {
          const p = r.param, span = p.max - p.min;
          let delta = advance;
          if (r.dir === 'random' || p.discrete) {
            p.elapsed += dt * r.factor;
            const steps = Math.floor(p.elapsed / p.interval);
            if (!steps) continue;
            p.elapsed -= steps * p.interval;
            if (r.dir === 'random') {
              st.ctx.valOverride.set(r.id, p.min + this.runtime.random() * span);
              if (p.once) this.runs = this.runs.filter(run => run !== r);
              mark(r.view, r.id);
              continue;
            }
            delta = steps * p.amount;
          }
          p.distance += delta;
          if (p.once && r.dir !== 'bounce' && p.distance >= span) {
            st.ctx.valOverride.set(r.id, p.initial);
            this.runs = this.runs.filter(run => run !== r);
          } else st.ctx.valOverride.set(r.id, cycleValue(r, cur + delta * r.sign, p.min, p.max));
        }
        mark(r.view, r.id);
      }
    }
    this.moves = this.moves.filter(m => m.page === m.view.store.page);
    this.resolveMoveTargets();
    const mixed = new Set(this.moves.filter(m => m.sys || m.t || m.value || m.view.store.get(m.id)?.def.k !== 'free').map(m => m.view));
    const landings = new Map<DocView, { id: Id; x: number; y: number }[]>();
    for (const m of [...this.moves]) {
      if (this.paused && !m.view.agentLocked) continue;
      const st = m.view.store;
      if (st.inTransaction) continue;
      m.elapsed += elapsed(m.view);
      st.ctx.posOverride ??= new Map();
      const u = m.dur === 0 ? 1 : Math.min(1, m.elapsed / m.dur);
      // 原版点移动的夹具从首个可见步进一直匀速。数值目标的插值仍需定标。
      const e = m.value ? (u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2) : u;
      const pos = { x: m.from.x + (m.to.x - m.from.x) * e, y: m.from.y + (m.to.y - m.from.y) * e };
      if (m.t) { st.ctx.tOverride ??= new Map(); st.ctx.tOverride.set(m.id, m.t[0] + (m.t[1] - m.t[0]) * e); }
      else if (m.value) { st.ctx.valOverride ??= new Map(); st.ctx.valOverride.set(m.id, m.value[0] + (m.value[1] - m.value[0]) * e); }
      else st.ctx.posOverride.set(m.id, pos);
      mark(m.view, m.id);
      if (u >= 1) {
        this.moves = this.moves.filter(x => x !== m);
        // 只读课件也可演示移动。保留运行时位置和参数，不改写原图定义。
        if (st.protectedReason) continue;
        st.ctx.posOverride.delete(m.id);
        if (!mixed.has(m.view)) {
          let list = landings.get(m.view);
          if (!list) landings.set(m.view, list = []);
          list.push({ id: m.id, x: m.to.x, y: m.to.y });
          continue;
        }
        st.run('移动点', () => {
          const o = st.get(m.id);
          if (m.t && o?.def.k === 'onpath') {
            const path = st.results.get(o.def.path)?.shape;
            const side = o.def.edge !== undefined && path?.k === 'poly' ? polygonEdgeAt(path.pts, m.t[1]) : undefined;
            st.update(m.id, { ...o.def, t: m.t[1], ...side });
          }
          else if (m.value && o?.def.k === 'param') st.update(m.id, { ...o.def, value: m.value[1] });
          else if (m.sys) { const sys = st.get(m.sys); if (sys) dragSysUnit(st, sys, m.id, m.to); }
          else st.moveFree(m.id, m.to.x, m.to.y);
        });
      }
    }
    for (const [v, ids] of touched) {
      const list = landings.get(v);
      if (list) v.store.finishFreeMoves(list, ids);
      else v.store.recompute(ids);
      v.invalidate();
    }
    this.app.motion.refresh();
    if (this.shouldTick) this.raf = this.runtime.requestFrame(t => this.tick(t));
    else this.app.refresh();
  }

  private moveDuration(distance: number, speed: Speed): number {
    if (speed === 'high') return 0;
    return distance / (typeof speed === 'number' ? speed : ANIMATION_PX_PER_SEC[speed]);
  }

  /** 同时移动的自由目标按其终点计算，且同一移动按钮内的多组点按最长耗时同步到达。 */
  private resolveMoveTargets() {
    if (this.moves.some(m => m.follow)) {
      const targets = new Map<DocView, Map<Id, Move>>();
      for (const move of this.moves) {
        if (move.t || move.value || move.sys) continue;
        const group = targets.get(move.view) ?? new Map<Id, Move>();
        group.set(move.id, move);
        targets.set(move.view, group);
      }
      for (const move of this.moves) {
        if (!move.follow) continue;
        const group = targets.get(move.view);
        const visited = new Set<Id>([move.id]);
        let target = group?.get(move.follow.id);
        while (target) {
          if (visited.has(target.id)) { target = undefined; break; }
          visited.add(target.id);
          const next = target.follow && group?.get(target.follow.id);
          if (!next) break;
          target = next;
        }
        if (!target || G.dist(move.to, target.to) < G.EPS) continue;
        move.to = target.to;
        move.dur = this.moveDuration(G.dist(move.from, move.to), move.follow.speed);
      }
    }
    if (this.moves.some(m => m.group)) {
      const maxDur = new Map<object, number>();
      for (const m of this.moves) if (m.group) maxDur.set(m.group, Math.max(maxDur.get(m.group) ?? 0, m.dur));
      for (const m of this.moves) if (m.group) m.dur = maxDur.get(m.group)!;
    }
  }

  private pathLength(p: Shape | undefined): number {
    if (!p) return 0;
    switch (p.k) {
      case 'line': return Math.max(1, G.dist(p.s.a, p.s.b));
      case 'circle': return G.TAU * p.c.r;
      case 'disk': return G.TAU * p.r;
      case 'arc': case 'sector': return p.r * p.sweep;
      case 'poly': return G.polygonPerimeter(p.pts);
      default: return pathPointAt(p, 0) ? 100 : 0;
    }
  }
}
