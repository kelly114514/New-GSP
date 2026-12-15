/** 文档存储：事务、撤消/重做、标签分配、求值缓存。所有文档变更都经过 commit。 */
import { historyName } from './history-names';
import { retargetPageLink } from './button';
import { evaluatePage, type EvalCtx, type Results } from './engine';
import { baseGeometryDef, byId, defaultStyle, emptyPage, isArcDef, isCircleDef, isStraightDef, newDoc, page as curPage, parentsOf, descendants, type Def, type Doc, type FontSpec, type Id, type LabelFamily, type Obj, type Page, type Style } from './model';

interface Snapshot { json: string; pages: number[] }
type Landing = { id: Id; x: number; y: number };
// 同帧内每个落点仍可独立撤消。中间状态只记录不可变的改动，真正回退时再还原。
function intermediate(base: Snapshot, moves: Landing[], end: number): Snapshot {
  return {
    pages: base.pages,
    get json() {
      const doc = JSON.parse(base.json) as Doc, page = curPage(doc);
      for (let i = 0; i < end; i++) {
        const { id, x, y } = moves[i];
        byId(page, id)!.def = { k: 'free', x, y };
      }
      return JSON.stringify(doc);
    },
  };
}
/** 选区是保存时记录的视图状态，不属于文档编辑。 */
function editableJson(doc: Doc): string {
  if (!doc.pages.some(page => page.savedSelection !== undefined)) return JSON.stringify(doc);
  return JSON.stringify({ ...doc, pages: doc.pages.map(({ savedSelection: _selection, ...page }) => page) });
}
/** 撤消栈条目。selBefore 是命令开始时的选择；undoSel / redoSel 为空时分别回到该选择和命令结束时的选择。 */
interface HistoryEntry {
  name: string; before: Snapshot; after: Snapshot; seq: number;
  selBefore: Id[]; undoSel?: Id[]; redoSel?: Id[];
  /** 撤消后（对象重新出现时）追加到页面末尾的顺序，原版撤消删除就是这样排列。 */
  restoreOrder?: Id[];
}
/** 不进入撤消栈、但要在撤消其他操作后保留的对象外观改动（点型、线型、标签、追踪）。 */
type ObjAttrPatch = Partial<Pick<Obj, 'label' | 'labelShown' | 'trace' | 'font'>> & {
  style?: Partial<Style>; textFont?: { font: FontSpec; runs?: FontSpec[] };
};
interface AttrPatch { seq: number; page: number; objs: Map<Id, ObjAttrPatch>; labelCounter?: number; labelCounters?: Page['labelCounters'] }

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LINE_LETTERS = 'jklmnopqrstuvwxyzabcdefghi';
export function labelFor(n: number, letters = LETTERS): string {
  const sub = Math.floor(n / letters.length), ch = letters[n % letters.length];
  return sub === 0 ? ch : `${ch}[${sub}]`;
}

const LABEL_PREFIX = { circle: 'c', arc: 'a', disk: 'C', sector: 'A', locus: 'L' };
function labelFamily(def: Def): LabelFamily | undefined {
  if (isStraightDef(def)) return 'straight';
  if (isCircleDef(def)) return 'circle';
  if (isArcDef(def)) return 'arc';
  if (def.k === 'circle-int') return 'disk';
  if (def.k === 'arc-int') return 'sector';
  if (def.k === 'locus') return 'locus';
}

const attrFields = (o: Obj) => ({ label: o.label, labelShown: o.labelShown, trace: o.trace, font: o.font });
const textFont = (o?: Obj) => o?.def.k === 'text' ? { font: o.def.font, runs: o.def.runs?.map(r => r.font) } : undefined;

function changedFields<T extends object>(before: T | undefined, after: T): Partial<T> {
  if (!before) return structuredClone(after);
  const patch: Partial<T> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof T>) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) patch[key] = structuredClone(after[key]);
  }
  return patch;
}

export class Store {
  doc: Doc;
  results: Results = new Map();
  ctx: EvalCtx = {};
  private evaluatedPage?: Page;
  private defaultAngleUnit: NonNullable<EvalCtx['angleUnit']> = 'deg';
  dirty = false;                  // 相对上次保存是否有改动
  private undo: HistoryEntry[] = [];
  private redo: HistoryEntry[] = [];
  private tx?: { name: string; before: Snapshot; page: number; selBefore: Id[]; undoSel?: Id[]; redoSel?: Id[]; restoreOrder?: Id[]; history: boolean; objects: Set<Id> };
  private seq = 0;
  revision = 0;
  private patches: AttrPatch[] = [];
  // 页号会因插入和删除而变化。历史及剪贴板使用仅在当前编辑会话中存在的页标识。
  private readonly pageKeys = new WeakMap<Page, number>();
  private readonly coordinateSystems = new Map<number, Id>();
  private nextPageKey = 1;
  /** 当前选择（由文档视图提供），撤消时据此恢复。 */
  selection: () => Id[] = () => [];
  private listeners = new Set<() => void>();
  private savedJson?: string;
  /** 恢复文件或打开文件时用于对比的来源（编码层使用）。 */
  source?: unknown;
  /** 文件含新版不能处理的对象时的只读原因；存在时拒绝一切编辑。 */
  protectedReason?: string;

  constructor(doc: Doc = newDoc(), { unsaved = false, view }: { unsaved?: boolean; view?: EvalCtx['view'] } = {}) {
    if (view) this.ctx.view = view;
    this.doc = doc;
    this.dirty = unsaved;
    if (!unsaved) this.savedJson = editableJson(doc);
    this.recompute();
  }

  get page(): Page { return curPage(this.doc); }
  get coordinateSystem(): Obj | undefined {
    const id = this.coordinateSystems.get(this.pageKey(this.page));
    const marked = id === undefined ? undefined : this.get(id);
    return marked?.def.k === 'sys' ? marked : this.page.objects.find(o => o.def.k === 'sys');
  }
  markCoordinateSystem(id: Id) { this.coordinateSystems.set(this.pageKey(this.page), id); }
  pageKey(page: Page): number {
    let key = this.pageKeys.get(page);
    if (key === undefined) { key = this.nextPageKey++; this.pageKeys.set(page, key); }
    return key;
  }
  pageNumber(key: number): number { return this.doc.pages.findIndex(page => this.pageKey(page) === key) + 1; }
  private historyJson(): string { return JSON.stringify({ ...this.doc, name: '' }); }
  private snapshot(): Snapshot {
    const json = this.historyJson();
    // 会话状态也可能在事务外变化，只在逐字相同时复用上一次提交。
    const previous = this.tx ? undefined : this.undo.at(-1)?.after.json;
    return { json: previous === json ? previous : json, pages: this.doc.pages.map(page => this.pageKey(page)) };
  }
  private restoreSnapshot(snapshot: Snapshot): Doc {
    const doc = JSON.parse(snapshot.json) as Doc;
    // 文件名由打开或保存决定，独立于几何操作的历史。
    doc.name = this.doc.name;
    doc.pages.forEach((page, i) => this.pageKeys.set(page, snapshot.pages[i]));
    return doc;
  }
  private committedDocument(): Doc {
    return this.tx ? { ...JSON.parse(this.tx.before.json) as Doc, name: this.doc.name } : this.doc;
  }
  recoveryJson(): string { return JSON.stringify(this.committedDocument()); }
  on(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit() { for (const f of this.listeners) f(); }

  fullEvalMs = 0;
  recompute(changed?: Iterable<Id>) {
    const page = this.page;
    if (page !== this.evaluatedPage) {
      // 运动值和增量求值缓存只属于实际求值的那份页面，编号在其他页面会重复。
      const { tOverride: _t, valOverride: _v, posOverride: _p, ...ctx } = this.ctx;
      this.ctx = ctx;
      this.evaluatedPage = page;
      changed = undefined;
    }
    const angleUnit = page.display?.angleUnit ?? this.doc.settings.display?.angleUnit ?? this.defaultAngleUnit;
    if (this.ctx.angleUnit !== angleUnit) {
      this.ctx = { ...this.ctx, angleUnit };
      changed = undefined;
    }
    const start = performance.now();
    this.results = evaluatePage(page, changed, changed ? this.results : undefined, this.ctx);
    if (!changed) this.fullEvalMs = performance.now() - start;
  }

  syncAngleUnit(fallback: NonNullable<EvalCtx['angleUnit']>) {
    this.defaultAngleUnit = fallback;
    if (this.ctx.angleUnit !== (this.page.display?.angleUnit ?? this.doc.settings.display?.angleUnit ?? fallback)) this.recompute();
  }

  private lineDriven(d: Extract<import('./model').Def, { k: 'locus' }>): boolean {
    if (d.pathRange) return false;
    const drv = this.page.objects.find(o => o.id === d.driver)?.def, pathId = d.path ?? (drv?.k === 'onpath' ? drv.path : undefined);
    const shape = pathId === undefined ? undefined : this.results.get(pathId)?.shape;
    return shape?.k === 'line' && shape.s.ext !== 'segment';
  }

  setView(view: EvalCtx['view']) {
    if (JSON.stringify(view) === JSON.stringify(this.ctx.view)) return;
    this.ctx = { ...this.ctx, view };
    // 函数图像和直线/射线上的轨迹按视图取样，视图变化时重算
    const viewDependent = this.page.objects.filter(o => o.def.k === 'plot' || (o.def.k === 'locus' && !o.def.parameter && this.lineDriven(o.def)));
    if (viewDependent.length) { this.recompute(viewDependent.map(o => o.id)); this.emit(); }
  }

  // ---------- 事务 ----------
  /** 开始一次可撤消的操作；拖动期间连续调用 update，结束时 commit。 */
  begin(name: string, options: { history?: boolean } = {}) {
    if (this.protectedReason) throw new Error(`${this.protectedReason}，已按只读打开，不能修改`);
    if (!this.tx) this.tx = { name, before: this.snapshot(), page: this.pageKey(this.page), selBefore: this.selection().slice(), history: options.history !== false, objects: new Set(this.page.objects.map(o => o.id)) };
  }
  /** 在事务内声明撤消后的选择、重做后的选择（默认选中重做后新出现的对象）和重新出现对象的排列。 */
  setUndoInfo(info: { undoSel?: Id[]; redoSel?: Id[]; restoreOrder?: Id[] }) { if (this.tx) Object.assign(this.tx, info); }
  get inTransaction() { return !!this.tx; }
  commit(name?: string) {
    if (!this.tx) return;
    const after = this.snapshot(), tx = this.tx;
    if (after.json !== tx.before.json || after.pages.some((key, i) => key !== tx.before.pages[i])) {
      this.seq++;
      this.revision++;
      if (tx.history) {
        // 原版撤消新建的对象后，选中它们的父对象（按创建的逆序，每个对象按父对象顺序），没有新对象时回到命令开始时的选择
        const samePage = this.pageKey(this.page) === tx.page;
        const created = samePage ? this.page.objects.filter(o => !tx.objects.has(o.id)) : [], fromParents: Id[] = [];
        for (const o of created.slice().reverse()) for (const parent of parentsOf(o.def)) if (tx.objects.has(parent) && !fromParents.includes(parent) && this.get(parent)?.def.k !== 'sys') fromParents.push(parent);
        const entry: HistoryEntry = { name: name ?? historyName(tx.name, created, id => this.get(id)) ?? tx.name, before: tx.before, after, seq: this.seq, selBefore: tx.selBefore,
          undoSel: tx.undoSel ?? (fromParents.length ? fromParents : tx.selBefore), redoSel: tx.redoSel, restoreOrder: tx.restoreOrder };
        // 只有构造和度量命令顺带改外观（作弧时变虚的圆、度量时显示的标签），撤消时要保留；颜色、标签、属性等本身就是外观的命令仍整体撤消
        if (samePage && /^(构造|度量)/.test(tx.name)) this.recordAttrPatch(tx.before);
        this.undo.push(entry);
        if (this.undo.length > 200) this.undo.shift();
        this.redo = [];
      } else this.recordAttrPatch(tx.before);
      this.markDirty();
    }
    this.tx = undefined;
    this.emit();
  }
  /** 原版的撤消只回退对象的存在、定义和显示隐藏，不回退外观（点型、线型、颜色、标签、追踪、字体）：
   *  命令顺带改变的外观（度量时显示的标签、作弧时变虚的圆）撤消后依然保留。 */
  private recordAttrPatch(snapshot: Snapshot) {
    const key = this.pageKey(this.page);
    const before = (JSON.parse(snapshot.json) as Doc).pages[snapshot.pages.indexOf(key)];
    if (!before) return;
    const was = new Map(before.objects.map(o => [o.id, o] as const));
    const objs: AttrPatch['objs'] = new Map();
    for (const o of this.page.objects) {
      const old = was.get(o.id);
      if (!old) continue;
      const patch: ObjAttrPatch = changedFields(attrFields(old), attrFields(o));
      const style = changedFields(old.style, o.style);
      if (Object.keys(style).length) patch.style = style;
      const font = textFont(o);
      if (font && JSON.stringify(font) !== JSON.stringify(textFont(old))) patch.textFont = structuredClone(font);
      if (Object.keys(patch).length) objs.set(o.id, patch);
    }
    if (!objs.size) return;
    this.patches.push({ seq: this.seq, page: key, objs, labelCounter: this.page.labelCounter, labelCounters: structuredClone(this.page.labelCounters) });
    if (this.patches.length > 400) this.patches.shift();
  }
  /** 可传入事务开始时在同一视图和动画状态下的完整结果。 */
  cancel(originalResults?: Results) {
    const tx = this.tx;
    if (!tx) return;
    this.tx = undefined;
    const changed = this.historyJson() !== tx.before.json || this.doc.pages.some((page, i) => this.pageKey(page) !== tx.before.pages[i]);
    if (changed) this.doc = this.restoreSnapshot(tx.before);
    if (originalResults) { this.evaluatedPage = this.page; this.results = originalResults; }
    else if (changed) this.recompute();
    this.emit();
  }
  /** 一次性事务：fn 内修改文档，返回后提交。出错则回滚。 */
  run<T>(name: string, fn: () => T, options: { history?: boolean } = {}): T {
    const owned = !this.tx;
    this.begin(name, options);
    try { const r = fn(); if (owned) this.commit(); return r; }
    catch (e) { if (owned) this.cancel(); throw e; }
  }

  get canUndo() { return this.undo.length > 0; }
  get canRedo() { return this.redo.length > 0; }
  get undoName() { return this.undo[this.undo.length - 1]?.name; }
  get redoName() { return this.redo[this.redo.length - 1]?.name; }
  /** 撤消一步，返回撤消后应有的选择（对象编号）。 */
  doUndo(): Id[] | undefined {
    const e = this.undo.pop(); if (!e) return;
    this.redo.push(e); this.restore(e.before, e, e.restoreOrder);
    return e.undoSel ?? e.selBefore;
  }
  doRedo(all = false): Id[] | undefined {
    const beforePages = this.doc.pages;
    let entry = this.redo.pop();
    if (!entry) return;
    while (true) {
      this.undo.push(entry);
      this.restore(entry.after, entry);
      const next = all ? this.redo.pop() : undefined;
      if (!next) break;
      entry = next;
    }
    if (entry.redoSel) return entry.redoSel;
    const key = this.pageKey(this.page);
    const before = beforePages.find(page => this.pageKey(page) === key);
    const ids = new Set(before?.objects.map(o => o.id));
    const created = this.page.objects.filter(o => !ids.has(o.id)).map(o => o.id);
    return created.length ? created : undefined;
  }
  private restore(snapshot: Snapshot, entry: HistoryEntry, order?: Id[]) {
    this.revision++;
    const doc = this.restoreSnapshot(snapshot);
    this.doc = doc;
    const page = this.page;
    if (order?.length) {
      const rank = new Map(order.map((id, i) => [id, i] as const));
      const current = new Set((JSON.parse(entry.after.json) as Doc).pages[entry.after.pages.indexOf(this.pageKey(page))]?.objects.map(o => o.id) ?? []);
      const back = page.objects.filter(o => !current.has(o.id) && rank.has(o.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
      if (back.length) page.objects = [...page.objects.filter(o => !back.includes(o)), ...back];
    }
    const pages = new Map(doc.pages.map(page => [this.pageKey(page), page]));
    for (const patch of this.patches) {
      if (patch.seq < entry.seq) continue;
      const target = pages.get(patch.page); if (!target) continue;
      for (const o of target.objects) {
        const next = patch.objs.get(o.id); if (!next) continue;
        const { style, textFont, ...attrs } = next;
        Object.assign(o, structuredClone(attrs));
        if (style) o.style = { ...o.style, ...style };
        if (textFont && o.def.k === 'text') {
          const runs = o.def.runs, saved = textFont.runs;
          o.def = { ...o.def, font: structuredClone(textFont.font), ...(runs && saved && runs.length === saved.length ? { runs: runs.map((r, i) => ({ ...r, font: structuredClone(saved[i]) })) } : {}) };
        }
      }
      if (patch.labelCounter !== undefined && patch.labelCounter > (target.labelCounter ?? 0)) target.labelCounter = patch.labelCounter;
      if (patch.labelCounters) { const counters = target.labelCounters ??= {}; for (const [k, v] of Object.entries(patch.labelCounters)) if (v > ((counters as Record<string, number>)[k] ?? 0)) (counters as Record<string, number>)[k] = v; }
    }
    this.recompute();
    this.markDirty();
    this.emit();
  }
  private markDirty(doc = this.doc) { this.dirty = editableJson(doc) !== this.savedJson; }
  markSaved(doc = this.doc) {
    this.revision++;
    this.savedJson = editableJson(doc);
    // 文件选择器返回时，可能已经开始了下一次尚未提交的拖动。
    this.markDirty(this.committedDocument());
    this.emit();
  }
  resetHistory() { this.undo = []; this.redo = []; this.patches = []; }

  // ---------- 对象操作（须在事务内调用） ----------
  get(id: Id): Obj | undefined { return byId(this.page, id); }

  add(def: Def, partial: Partial<Obj> = {}, recompute = true): Obj {
    const p = this.page;
    const obj: Obj = { id: p.nextId++, def, style: { ...defaultStyle(def), ...partial.style }, hidden: false, labelShown: false, ...partial };
    if (partial.style) obj.style = { ...defaultStyle(def), ...partial.style };
    p.objects.push(obj);
    if (recompute) this.recompute([obj.id]);
    if (this.doc.settings.autoLabelPoints && partial.labelShown === undefined && this.isPoint(obj)) this.showLabel(obj.id, true);
    return obj;
  }

  private isPoint(o: Obj) { return ['free', 'onpath', 'mid', 'inter', 'translate', 'rotate', 'dilate', 'reflect', 'plotxy', 'plotfix', 'axispt', 'pointval', 'combine', 'iterpt'].includes(baseGeometryDef(this.page, o.def).k); }

  update(id: Id, def: Def, recompute = true) {
    const o = this.get(id); if (!o) return;
    o.def = def;
    this.ctx.tOverride?.delete(id); this.ctx.valOverride?.delete(id); this.ctx.posOverride?.delete(id);
    if (recompute) this.recompute([id]);
  }
  /** 拖动用：改自由点坐标；同时移动多个点时传 recompute=false，全部改完再统一 recompute。 */
  moveFree(id: Id, x: number, y: number, recompute = true) {
    const o = this.get(id); if (!o || o.def.k !== 'free') return;
    o.def = { k: 'free', x, y };
    this.ctx.posOverride?.delete(id);
    if (recompute) this.recompute([id]);
  }
  /** 仅用于同帧结束、目标已确定的自由点。混合路径与坐标系移动仍按依赖顺序提交。 */
  finishFreeMoves(landings: Landing[], touched: Id[]) {
    if (this.tx || this.protectedReason) throw new Error('当前无法提交移动');
    const base = this.snapshot(), selBefore = this.selection().slice();
    const moves: Landing[] = [];
    let final: Snapshot;
    try {
      for (const { id, x, y } of landings) {
        const prev = this.get(id)?.def;
        if (prev?.k !== 'free') continue;
        this.moveFree(id, x, y, false);
        if (JSON.stringify(prev) !== JSON.stringify(this.get(id)!.def)) moves.push({ id, x, y });
      }
      this.recompute(touched);
      if (!moves.length) return;
      final = this.snapshot();
    } catch (error) {
      this.doc = this.restoreSnapshot(base);
      this.recompute();
      throw error;
    }
    let before = base;
    for (let i = 1; i <= moves.length; i++) {
      const after = i === moves.length ? final : intermediate(base, moves, i);
      this.undo.push({ name: '移动点', before, after, seq: ++this.seq, selBefore });
      this.revision++;
      before = after;
    }
    if (this.undo.length > 200) this.undo.splice(0, this.undo.length - 200);
    this.redo = [];
    this.markDirty();
    this.emit();
  }
  setStyle(ids: Iterable<Id>, patch: Partial<Style>) { for (const id of ids) { const o = this.get(id); if (o) o.style = { ...o.style, ...patch }; } }
  setHidden(ids: Iterable<Id>, hidden: boolean) { for (const id of ids) { const o = this.get(id); if (o) o.hidden = hidden; } }

  /** 显示或隐藏标签；第一次显示时按对象所属类别分配默认名称。 */
  showLabel(id: Id, show: boolean) {
    const o = this.get(id); if (!o) return;
    if (show && o.label === undefined) o.label = this.defaultLabel(o);
    o.labelShown = show && o.label !== undefined;
  }
  defaultLabel(o: Obj): string | undefined {
    if (this.isPoint(o)) return labelFor(this.page.labelCounter++);
    if (o.def.k === 'param') return o.def.name;
    const family = labelFamily(baseGeometryDef(this.page, o.def));
    if (!family) return;
    const counters = this.page.labelCounters ??= {};
    const n = counters[family] ?? 0;
    counters[family] = n + 1;
    return family === 'straight' ? labelFor(n, LINE_LETTERS) : `${LABEL_PREFIX[family]}[${n + 1}]`;
  }

  /** 删除对象及其所有后代；返回被删除的 ID。 */
  remove(ids: Iterable<Id>): Set<Id> {
    const p = this.page, start = new Set(ids), gone = new Set<Id>([...start, ...descendants(p, start)]);
    // 删除多边形顶点时，多边形内部一并删除（已由 parentsOf 覆盖）
    p.objects = p.objects.filter(o => !gone.has(o.id));
    if (p.savedSelection) {
      p.savedSelection = p.savedSelection.filter(id => !gone.has(id));
      if (!p.savedSelection.length) delete p.savedSelection;
    }
    this.recompute();
    return gone;
  }

  parents(id: Id): Id[] { const o = this.get(id); return o ? parentsOf(o.def) : []; }

  // ---------- 页面与文档 ----------
  private renumberPageLinks(renumber: (page: number) => number) {
    for (const page of this.doc.pages) for (const obj of page.objects) {
      const def = obj.def;
      if (def.k !== 'button' || def.action.type !== 'link' || def.action.url || def.action.page < 1) continue;
      const target = renumber(def.action.page);
      if (def.action.page === target) continue;
      obj.def = { ...def };
      retargetPageLink(obj.def, target);
    }
  }

  addPage(copy: boolean, from = this.doc.current) {
    const base = this.doc.pages[from] ?? this.page, np = copy ? JSON.parse(JSON.stringify(base)) as Page : emptyPage();
    np.name = String(this.doc.pages.length + 1);
    const index = this.doc.current + 1;
    this.doc.pages.splice(index, 0, np);
    this.renumberPageLinks(page => page > index ? page + 1 : page);
    this.doc.current++;
    this.recompute();
  }
  removePage(i: number) {
    if (i < 0 || i >= this.doc.pages.length || this.doc.pages.length <= 1) return;
    this.doc.pages.splice(i, 1);
    const removed = i + 1;
    this.renumberPageLinks(page => page === removed ? 0 : page > removed ? page - 1 : page);
    this.doc.current = Math.min(this.doc.current - (i < this.doc.current ? 1 : 0), this.doc.pages.length - 1);
    this.recompute();
  }
  switchPage(i: number) {
    if (i < 0 || i >= this.doc.pages.length) return;
    if (i !== this.doc.current) this.revision++;
    this.doc.current = i;
    const view = this.ctx.view;
    if (view) {
      const { x, y } = this.page.scroll ?? { x: 0, y: 0 };
      this.ctx = { ...this.ctx, view: { x0: x, y0: y, x1: x + (view.x1 - view.x0), y1: y + (view.y1 - view.y0) } };
    }
    this.recompute();
    this.emit();
  }
  replaceDoc(doc: Doc, source?: unknown) {
    this.revision++;
    this.doc = doc; this.source = source; this.undo = []; this.redo = []; this.patches = []; this.tx = undefined;
    this.savedJson = editableJson(doc); this.dirty = false;
    this.recompute(); this.emit();
  }
}
