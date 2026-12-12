/** 应用外壳：多文档、菜单、工具箱、状态栏、文件与剪贴板、动画。 */
import { addFunction, classOf, createSystem, findSys, functionPlotSystem, setGridStyle } from './core/construct';
import { buttonSize } from './core/button';
import { copyObjects, pasteObjects, type CopiedObjects } from './core/copy-objects';
import { formatQ, parseExpr, ParseError, usesX, type Expr } from './core/expr';
import { DEFAULT_COLORS, DEFAULT_DISPLAY, TEXT_DEFAULTS, childrenOf, deletionOrder, parentsOf, newDoc, pageAutoSnap, pageDisplay, type ButtonAction, type DisplayPrefs, type Doc, type FontSpec, type Id, type Obj } from './core/model';
import type { Pt } from './core/geom';
import { Store } from './core/store';
import { initialPlotDomain, projectOnPath, tableCellOf, type Shape } from './core/engine';
import { legacyHelpTopic } from './core/link';
import { analyse, CMD_ITER_DOWN, CMD_ITER_UP, CMD_RES_DOWN, CMD_RES_UP, coordinateUnits, detachedPoint, executeCommand, fontTargets, mergeTextSource, queryCommand, type Ctx, type Sel } from './commands';
import { Dialogs } from './ui/dialogs';
import { comboOf, SHORTCUTS } from './shortcuts';
import { DocView, type ToolId } from './ui/docview';
import { buildMenus, ContextMenu } from './ui/menus';
import { applyDisplay, measureName, typeName } from './ui/render';
import { remapDef } from './core/remap';
import { playFunctions } from './ui/sound';
import { desktop, type FileVersion, type SavedFile } from './desktop';
import { editMathObject } from './ui/math-tools';
import { decodeFile, encodeFile, encodeNgsp, encodeToolBody, type Source } from './gsp/codec';
import { Animator } from './anim';
import { Mdi } from './ui/mdi';
import { Toolbox } from './ui/toolbox';
import { Motion } from './ui/motion';
import { printDocument } from './ui/print';
import { createToolObjects, toolInputPrompt, type Tool } from './core/tooling';
import { loadToolFile, resolveEmbedded, resolveTool, type ToolGroup, type ToolRef } from './toolkit';

export interface Settings {
  power: 'low' | 'mid' | 'high';
  font: FontSpec;
  polygonBorders: boolean;
  autoSnap: boolean;
  autoLabel: boolean;
  textbarOnEdit: boolean;
  recent: string[];
  doubleClickDeselect: boolean;
  /** 度量时给被度量的对象显示标签。 */
  autoLabelMeasured: boolean;
  /** 新建参数显示编辑框。 */
  paramEdit: boolean;
  /** 新函数默认用“y=”记号。 */
  funcSymbol: boolean;
  /** 新建对象的默认颜色和内部设置。 */
  colors: { point: string; line: string; circle: string; plot: string; locus: string; interior: string; randomInterior: boolean; autoUpdate: boolean; fade: boolean; fadeTime: number };
  /** 新建多边形透明度（百分比，100 = 完全不透明）。 */
  polyOpacity: number;
  marker: { color: string; thick: boolean };
  infoDescribe: 'parents' | 'children' | 'both';
  /** 单位、精度、背景等；“所有新建画板”写这里，“当前画板”写在文档里。 */
  display: DisplayPrefs;
  toolFolder?: string;
}
const DEFAULT_SETTINGS: Settings = {
  power: 'low', font: { name: 'Times New Roman', size: 16, bold: false, italic: false, underline: false, color: '#000000' }, polygonBorders: false, autoSnap: false, autoLabel: false, textbarOnEdit: true, recent: [], doubleClickDeselect: false,
  autoLabelMeasured: true, paramEdit: true, funcSymbol: false,
  colors: { point: '#ff0000', line: '#000080', circle: '#008000', plot: '#000080', locus: '#000080', interior: '#ffff00', randomInterior: true, autoUpdate: true, fade: false, fadeTime: 5 },
  polyOpacity: 50, marker: { color: '#ff0000', thick: true }, infoDescribe: 'parents', display: { ...DEFAULT_DISPLAY },
};

export class App {
  root: HTMLElement;
  docs: DocView[] = [];
  active!: DocView;
  settings: Settings = { ...DEFAULT_SETTINGS };
  /** 工具文件夹里载入的工具（按文件分组）和当前选用的自定义工具。 */
  toolGroups: ToolGroup[] = [];
  customTool?: Tool;
  dlg = new Dialogs(this);
  anim = new Animator(this);
  mdi: Mdi;
  motion = new Motion(this);
  toolbox: Toolbox;
  status = document.createElement('div');
  textbar = document.createElement('div');
  menubar = document.createElement('nav');
  pagebar = document.createElement('div');
  textbarVisible = false;
  toolboxVisible = true;
  private clipboardObjects?: CopiedObjects;
  private clipboardWrite?: Promise<void>;
  private sysImage = false;
  private readonly saves = new WeakMap<DocView, Promise<boolean>>();
  private readonly fileVersions = new WeakMap<DocView, FileVersion>();
  private readonly savingPaths = new Map<string, Promise<void>>();
  private readonly recoverySnapshots = new WeakSet<DocView>();
  private closing?: DocView;
  private quitting = false;
  private discardingRecovery = false;
  private counter = 0;
  private ctxMenu = new ContextMenu(this);
  private flash?: number;

  constructor(root: HTMLElement) {
    this.root = root;
    this.loadSettings();
    root.className = 'app';
    this.menubar.id = 'menubar';
    const main = document.createElement('div'); main.className = 'main';
    this.toolbox = new Toolbox(this);
    const area = document.createElement('div'); area.className = 'docarea';
    this.mdi = new Mdi(area, this);
    this.textbar.id = 'textbar'; this.textbar.hidden = true;
    this.pagebar.id = 'pagebar'; this.pagebar.hidden = true;
    this.status.id = 'status';
    const right = document.createElement('div'); right.className = 'right'; right.append(area, this.pagebar, this.textbar, this.status);
    main.append(this.toolbox.el, right);
    root.append(this.menubar, main, this.ctxMenu.el);
    this.buildTextbar();
    buildMenus(this);
    window.addEventListener('keydown', e => this.onKey(e), true);
    window.setInterval(() => this.fadeTraces(), 200);
    window.addEventListener('beforeunload', e => { if (this.docs.some(d => d.store.dirty)) { e.preventDefault(); e.returnValue = ''; } });
    window.addEventListener('resize', () => this.docs.forEach(d => d.resize()));
    window.addEventListener('focus', () => {
      const write = this.clipboardWrite;
      void desktop.readClipboardImage().then(image => {
        if (this.clipboardWrite !== write) return;
        this.sysImage = !!image;
        buildMenus(this, true);
      });
    });
    window.addEventListener('paste', e => {
      const file = [...(e.clipboardData?.files ?? [])].find(x => x.type.startsWith('image/'));
      const view = this.active;
      if (!file || this.dlg.open || this.printPreviewOpen || view.textEdit || view.agentLocked || view.store.protectedReason) return;
      const page = view.store.page, targets = analyse(view).images;
      e.preventDefault();
      void file.arrayBuffer().then(buf => {
        if (view.store.page !== page) return;
        const bytes = new Uint8Array(buf); let data = '';
        for (let i = 0; i < bytes.length; i += 0x8000) data += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return this.pasteImage(view, btoa(data), file.type, targets);
      }).catch(() => this.dlg.message('无法粘贴这张图片。'));
    });
    desktop.onCloseRequested(async () => this.quit());
    void this.reloadToolFolder();
    this.newDocument();
    this.updateStatus();
  }

  // ---------- 设置 ----------
  loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem('newgsp.settings') ?? '{}') as Partial<Settings>;
      Object.assign(this.settings, saved);
      // 老设置文件里没有的子项用默认值补齐
      this.settings.colors = { ...DEFAULT_SETTINGS.colors, ...saved.colors };
      this.settings.marker = { ...DEFAULT_SETTINGS.marker, ...saved.marker };
      this.settings.display = { ...DEFAULT_DISPLAY, ...saved.display };
    } catch { /* 用默认值 */ }
    this.applyNewObjectDefaults();
  }
  /** 把参数选项里的默认颜色和透明度用到之后新建的对象上。 */
  applyNewObjectDefaults() {
    const c = this.settings.colors;
    Object.assign(DEFAULT_COLORS, { point: c.point, dependentPoint: c.point, line: c.line, circle: c.circle, arc: c.circle, plot: c.plot, locus: c.locus, interior: c.interior, randomInterior: c.randomInterior, interiorAlpha: Math.max(0, Math.min(100, this.settings.polyOpacity)) / 100 });
  }
  /** 淡入淡出：追踪踪迹按设定的时间逐渐消失。 */
  private fadeTraces() {
    const c = this.settings.colors;
    if (c.fade) for (const d of this.docs) d.fadeTrace(0.2 / Math.max(0.5, c.fadeTime));
  }
  /** 选择工具文件夹：读出里面的工具文件；桌面版可以顺便复制到新版自己的工具文件夹。按住 Shift 选“忽略工具文件夹”。 */
  async chooseToolFolder(ignore = false) {
    if (ignore) { this.toolGroups = []; this.customTool = undefined; delete this.settings.toolFolder; this.saveSettings(); this.setTool('move'); return; }
    let path: string | undefined, files;
    try {
      path = await desktop.pickFolder();
      files = desktop.native ? path && await desktop.readToolFolder(path) : await desktop.pickBrowserFolder();
    } catch (e) {
      await this.dlg.message(`无法读取工具文件夹：${String(e)}`);
      return;
    }
    if (!files) return;
    let groups = this.parseToolFiles(files);
    if (!groups.length) { await this.dlg.message('这个文件夹里没有找到带自定义工具的画板文件。'); return; }
    const total = groups.reduce((n, g) => n + g.tools.length, 0);
    let copyError: string | undefined;
    if (path && await this.dlg.confirm(`找到 ${groups.length} 个工具文件、${total} 个工具。要把它们复制到新版自己的工具文件夹吗？复制后不再依赖原来的文件夹。`)) {
      try {
        const dest = await desktop.importToolFolder(path, groups.map(g => g.file));
        const imported = this.parseToolFiles(await desktop.readToolFolder(dest));
        if (!groups.every(group => imported.some(file => file.file === group.file))) throw new Error('部分工具复制后无法读回');
        groups = imported;
        path = dest;
      } catch (e) { copyError = String(e); }
    }
    this.toolGroups = groups;
    if (path) this.settings.toolFolder = path;
    this.saveSettings();
    const loaded = groups.reduce((n, g) => n + g.tools.length, 0);
    await this.dlg.message(copyError ? `工具复制失败，已从所选文件夹载入 ${loaded} 个工具。\n${copyError}` :
      `已载入 ${groups.length} 个工具文件、${loaded} 个工具，在自定义工具菜单里选用。`);
  }
  private parseToolFiles(files: { name: string; bytes: Uint8Array }[]): ToolGroup[] {
    return files.flatMap(f => { try { const g = loadToolFile(f.name, f.bytes); return g ? [g] : []; } catch { return []; } });
  }
  /** 启动时按上次记下的工具文件夹重新载入（桌面版）。 */
  async reloadToolFolder() {
    const dir = this.settings.toolFolder;
    if (!dir || !desktop.native) return;
    try { this.toolGroups = this.parseToolFiles(await desktop.readToolFolder(dir)); } catch { /* 文件夹没了就当没有 */ }
  }
  /** 选用一个工具：之后在画板里依次点选它的前提条件。 */
  useTool(t: Tool) {
    this.customTool = t;
    this.setTool('custom');
  }
  useToolRef(r: ToolRef) { this.useTool(resolveTool(r)); }
  /** 当前文档里内嵌的工具（解析好的）。 */
  docTools(): Tool[] { return (this.active?.store.doc.tools ?? []).map(t => resolveEmbedded(t)); }
  /** 由当前选中的对象创建工具，放进当前文档，并马上选用。 */
  async createToolFromSelection() {
    const v = this.active; if (!v) return;
    const made = createToolObjects(v.store.page, v.sel);
    if ('error' in made) { await this.dlg.message(made.error); return; }
    const info = await this.dlg.newToolInfo(v.store.doc.tools?.map(t => t.name) ?? []);
    if (!info) return;
    let emb;
    try { emb = encodeToolBody(made.objects, info.name, made.prereq, info.comment || undefined, true); }
    catch (e) { await this.dlg.message(`这些对象暂时不能做成工具：${(e as Error).message}`); return; }
    v.store.run('创建新工具', () => { (v.store.doc.tools ??= []).push(emb); });
    this.useTool(resolveEmbedded(emb));
  }
  saveSettings() { try { localStorage.setItem('newgsp.settings', JSON.stringify(this.settings)); } catch { /* 无法持久化时忽略 */ } }

  // ---------- 文档 ----------
  get view(): DocView { return this.active; }
  ctx(shift = false): Ctx { return { app: this, view: this.active, shift }; }

  addView(store: Store, path?: string, recoveryId?: string, activate = true): DocView {
    const v = new DocView(this, store, recoveryId);
    if (recoveryId) this.recoverySnapshots.add(v);
    v.path = path;
    v.tool = this.toolbox.current;
    this.docs.push(v);
    this.mdi.add(v);
    if (activate || !this.active) this.focusDoc(v);
    v.resize();
    return v;
  }
  newDocument(activate = true) {
    const doc = newDoc(`未命名${++this.counter}`);
    doc.settings.autoLabelPoints = this.settings.autoLabel;
    doc.settings.display = structuredClone(this.settings.display);
    return this.addView(new Store(doc), undefined, undefined, activate);
  }
  focusDoc(v: DocView) {
    if (this.active !== v) {
      this.active?.commitText();
      this.active?.finishParameterEdit();
      this.active?.cancelCanvasPick();
    }
    this.active = v; this.mdi.activate(v); this.refresh();
  }

  private viewForFile(identity: string): DocView | undefined {
    return this.docs.find(view => this.fileVersions.get(view)?.identity === identity);
  }

  private trackSavePath(identity: string): () => void {
    let complete!: () => void;
    const done = new Promise<void>(resolve => { complete = resolve; });
    this.savingPaths.set(identity, done);
    return () => {
      this.savingPaths.delete(identity);
      complete();
    };
  }

  openFile(path?: string): Promise<void>;
  openFile(path: string, agent: true): Promise<DocView | undefined>;
  async openFile(path?: string, agent = false): Promise<DocView | void> {
    try {
      let f = await desktop.openFile(path);
      while (f?.version) {
        const { identity } = f.version;
        const existing = this.viewForFile(identity);
        if (existing) { if (!agent) this.focusDoc(existing); return existing; }
        const writing = this.savingPaths.get(identity);
        if (!writing) break;
        await writing;
        const saved = this.viewForFile(identity);
        if (saved) { if (!agent) this.focusDoc(saved); return saved; }
        f = await desktop.openFile(f.path);
      }
      if (!f) return;
      const r = decodeFile(f.bytes, f.name);
      r.doc.name = f.name.replace(/\.n?gsp$/i, '');
      const store = new Store(r.doc);
      store.source = r.source;
      store.protectedReason = (r.source as Source).protectedReason;
      const v = this.addView(store, f.path, undefined, !agent);
      if (f.version) this.fileVersions.set(v, f.version);
      v.setSel(store.page.savedSelection ?? []);
      if (r.notes.length && !agent) this.dlg.message(r.notes.join('\n'));
      this.addRecent(f.path ?? f.name);
      v.resize();
      if (agent) return v;
      for (const id of store.page.savedSelection ?? []) {
        const button = store.get(id);
        if (button?.def.k !== 'button') continue;
        const action = button.def.action.type;
        if (action === 'animate' || action === 'hideshow' || action === 'series' || action === 'scroll' || (action === 'move' && !store.protectedReason)) {
          if (action === 'hideshow' || action === 'series' || action === 'scroll') v.clearSel();
          this.pressButton(v, button, [], true);
        }
      }
      return v;
    } catch (e) {
      if (agent) throw e;
      this.dlg.message(`无法打开文件：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  addRecent(p: string) { this.settings.recent = [p, ...this.settings.recent.filter(x => x !== p)].slice(0, 8); this.saveSettings(); buildMenus(this); }

  agentBusy(v: DocView) { return v.interactionBusy || v.store.inTransaction || v.backgroundDragging || v.dragCompleting || this.dlg.open || this.saves.has(v) || this.closing === v || this.quitting; }

  async save(v: DocView, saveAs: boolean): Promise<boolean> {
    if (v.agentLocked) return false;
    const previous = this.saves.get(v);
    const pending = previous ? previous.then(() => this.saveDocument(v, saveAs)) : this.saveDocument(v, saveAs);
    this.saves.set(v, pending);
    try { return await pending; }
    finally { if (this.saves.get(v) === pending) this.saves.delete(v); }
  }

  private async saveDocument(v: DocView, saveAs: boolean): Promise<boolean> {
    let finishWriting: (() => void) | undefined;
    try {
      v.finishParameterEdit();
      v.commitText();
      if (v.dragCompleting) await v.waitForDrag();
      const st = v.store;
      const doc = structuredClone(v.documentForSave());
      let bytes: Uint8Array, ext: 'gsp' | 'ngsp' = 'gsp', notes: string[] = [];
      let src = st.source as Source | undefined;
      if (src?.kind === 'ngsp' && v.path?.toLowerCase().endsWith('.ngsp') && !saveAs) { bytes = encodeNgsp(doc); ext = 'ngsp'; }
      else {
        const enc = encodeFile(doc, st.source);
        if (enc.ok) { bytes = enc.bytes; src = enc.source; notes = enc.notes ?? []; }
        else {
          const go = await this.dlg.confirm(`${enc.reason}

可以改存为“新版课件”（.ngsp），保留当前画板和修改，原文件保持原样。新版课件只能用新版打开。要这样保存吗？`);
          if (!go) return false;
          bytes = encodeNgsp(doc); ext = 'ngsp'; src = { kind: 'ngsp' };
        }
      }
      const keepPath = !saveAs && v.path && v.path.toLowerCase().endsWith(`.${ext}`) ? v.path : undefined;
      const res = await desktop.saveFile(bytes, keepPath, `${doc.name}.${ext}`, ext, identity => {
        const existing = this.viewForFile(identity), writing = this.savingPaths.get(identity);
        if ((existing && existing !== v) || writing) throw new Error('目标课件已在另一个窗口打开或正在保存，请选择其他文件');
        const version = this.fileVersions.get(v);
        if (keepPath && version?.path === keepPath && version.identity !== identity) throw new Error('原路径已指向其他文件，请另存为其他文件');
        finishWriting = this.trackSavePath(identity);
        return version?.identity === identity ? version.revision : undefined;
      });
      if (!res) return false;
      this.finishSave(v, doc, src, res);
      this.setStatus(`已保存 ${res.name}${st.dirty ? '，仍有未保存的修改' : ''}`);
      if (notes.length) void this.dlg.message(`已保存。注意：${notes.join('；')}。`);
      return true;
    } catch (e) { this.dlg.message(`保存失败，原文件保持不变：${e instanceof Error ? e.message : String(e)}`); return false; }
    finally { finishWriting?.(); }
  }

  private finishSave(v: DocView, doc: Doc, source: Source | undefined, res: SavedFile) {
    const st = v.store;
    v.path = res.path;
    if (res.version) this.fileVersions.set(v, res.version); else this.fileVersions.delete(v);
    st.doc.name = doc.name = res.name.replace(/\.n?gsp$/i, '');
    st.source = source;
    st.markSaved(doc);
    if (res.path) this.addRecent(res.path);
  }

  async saveAgentDocument(v: DocView, alternate: string | undefined, overwrite: boolean, expected: string | undefined) {
    const reject = (code: string, message: string) => ({ ok: false as const, code, message });
    const path = alternate ?? v.path;
    if (!path) return reject('path_required', '新建课件需要另存路径');
    if (!/\.n?gsp$/i.test(path)) return reject('invalid_params', '课件路径必须以 .gsp 或 .ngsp 结尾');
    const version = this.fileVersions.get(v), st = v.store;
    const doc = structuredClone(v.documentForSave());
    let bytes: Uint8Array, source: Source;
    if (/\.ngsp$/i.test(path)) { bytes = encodeNgsp(doc); source = { kind: 'ngsp' }; }
    else {
      const encoded = encodeFile(doc, st.source);
      if (!encoded.ok) return reject('format_requires_ngsp', encoded.reason);
      bytes = encoded.bytes;
      source = encoded.source;
    }
    const identity = await desktop.documentIdentity(path);
    if (!alternate && version?.identity !== identity) return reject('file_conflict', '原路径已指向其他课件，请另存');
    const existing = this.viewForFile(identity), writing = this.savingPaths.get(identity);
    if ((existing && existing !== v) || writing) return reject('file_conflict', '目标课件已在另一个窗口打开或正在保存');
    const finishWriting = this.trackSavePath(identity);
    try {
      const checkRevision = expected ?? (version?.identity === identity ? version.revision : undefined);
      const res = await desktop.saveAgentFile(bytes, path, identity, checkRevision, !!alternate && !overwrite);
      this.finishSave(v, doc, source, res);
      return { ok: true as const, path: res.path, revision: res.version?.revision, dirty: st.dirty };
    } catch (e) {
      if (e && typeof e === 'object' && 'code' in e && 'message' in e) return reject(String(e.code), String(e.message));
      return reject('save_failed', String(e));
    } finally { finishWriting(); }
  }
  /** 关闭前询问是否保存；返回 false 表示用户取消。 */
  async confirmClose(v: DocView): Promise<boolean> {
    await this.saves.get(v);
    v.finishParameterEdit();
    v.commitText();
    await v.waitForDrag();
    if (!v.store.dirty) return true;
    const r = await this.dlg.ask(`要保存对“${v.store.doc.name}”的修改吗？`, ['保存', '不保存', '取消']);
    if (r === '取消' || r === undefined) return false;
    if (r === '保存') return await this.save(v, false) && !v.store.dirty;
    return true;
  }
  async closeDocument(v: DocView) {
    if (v.agentLocked || this.closing || this.quitting || !this.docs.includes(v)) return;
    this.closing = v;
    try {
      if (await this.confirmClose(v) && !v.agentLocked && this.docs.includes(v)) this.removeDocument(v);
    } finally { this.closing = undefined; }
  }
  removeDocument(v: DocView) {
    const wasActive = this.active === v;
    this.anim.stopView(v);
    v.cancelDrag();
    void desktop.deleteRecovery(v.rid).catch(() => undefined);
    v.dispose();
    this.docs = this.docs.filter(d => d !== v);
    this.mdi.remove(v);
    if (!this.docs.length) this.newDocument();
    else if (wasActive) this.focusDoc(this.docs[this.docs.length - 1]);
  }
  async quit(): Promise<boolean> {
    if (this.quitting || this.closing) return false;
    if (this.docs.some(v => v.agentLocked)) { this.flashStatus('请先接管正在由 Agent 编辑的课件'); return false; }
    this.quitting = true;
    try {
      for (const v of [...this.docs]) { this.focusDoc(v); if (!(await this.confirmClose(v))) return false; }
      this.anim.stopAll();
      this.discardingRecovery = true;
      await Promise.all(this.docs.map(v => desktop.deleteRecovery(v.rid).catch(() => undefined)));
      await desktop.exit();
      return true;
    } finally { this.discardingRecovery = this.quitting = false; }
  }
  checkpointRecovery() {
    if (this.discardingRecovery) return;
    for (const v of this.docs) if (v.store.dirty) {
      this.recoverySnapshots.add(v);
      void desktop.writeRecovery(v.rid, v.store.recoveryJson()).catch(() => undefined);
    }
  }
  clearCleanRecovery(v: DocView) {
    if (!v.store.dirty && this.recoverySnapshots.delete(v)) void desktop.deleteRecovery(v.rid).catch(() => undefined);
  }
  printPreview(v: DocView) { printDocument(v, true); }
  print(v: DocView) { printDocument(v, false); }
  get printPreviewOpen() { return !!document.getElementById('printpreview'); }

  // ---------- 选择 / 编辑 ----------
  setTool(t: ToolId) {
    this.toolbox.setTool(t);
    for (const d of this.docs) {
      if (d.tool === 'info' && t !== 'info') d.clearBubbles();
      d.tool = t;
      d.cancelDrag();
    }
    this.updateStatus();
  }
  toolHint(): string {
    const h: Record<string, string> = {
      move: '', rotate: '拖动选中的对象绕标记中心旋转', scale: '拖动选中的对象围绕标记中心缩放', point: '单击放置点；在线或圆上单击放置依附点',
      circle: '单击或按下圆心，再单击或拖到圆周上的点', segment: '单击或按下起点，再单击或拖到终点', ray: '单击或按下起点，再单击或拖向射线方向', line: '单击或按下一点，再单击或拖向直线方向',
      'poly-fill': '依次单击顶点；双击末点或回到首点结束', 'poly-both': '依次单击顶点；双击末点或回到首点结束', 'poly-edges': '依次单击顶点；双击末点或回到首点结束',
      text: this.active?.pointerOnCanvas ? '拖动创建文字说明' : '', marker: '按住拖动绘制笔迹', info: '单击对象查看它的说明', custom: '',
    };
    if (this.toolbox.current === 'custom') {
      const t = this.customTool, v = this.active;
      if (!t) return '从自定义工具菜单里选一个工具';
      v?.fillAutoInputs(t);
      const i = v ? v.nextToolInput(t) ?? t.inputs.length : 0, need = t.inputs[i];
      const label = need?.label ? `（${need.label}）` : '';
      return `${t.name}：${need ? `第 ${i + 1}/${t.inputs.length} 个前提条件${label}，请${toolInputPrompt(need)}` : '单击画板应用工具'}`;
    }
    return h[this.toolbox.current] ?? '';
  }
  toolSelectAllName(v: DocView): string | undefined {
    const m: Partial<Record<ToolId, string>> = { point: '点', circle: '圆', segment: '线段', ray: '射线', line: '直线', 'poly-fill': '多边形', 'poly-both': '多边形', 'poly-edges': '多边形', text: '文本', marker: '标记' };
    return m[v.tool];
  }
  selectAll(v: DocView) {
    const st = v.store;
    const filt: Partial<Record<ToolId, (o: Obj) => boolean>> = {
      point: o => classOf(o, st.page) === 'point', circle: o => classOf(o, st.page) === 'circle', segment: o => o.def.k === 'seg', ray: o => o.def.k === 'ray', line: o => o.def.k === 'line',
      'poly-fill': o => o.def.k === 'poly', 'poly-both': o => o.def.k === 'poly', 'poly-edges': o => o.def.k === 'poly', text: o => o.def.k === 'text', marker: o => o.def.k === 'stroke',
    };
    const f = filt[v.tool];
    const ids = st.page.objects.filter(o => !o.hidden && (!f || f(o))).map(o => o.id);
    const visible = new Set(ids);
    v.setSel([...v.sel.filter(id => visible.has(id)), ...ids]);
  }
  /** name 是菜单名（清除、剪切）；撤消栈里原版把“清除”记作“删除”。 */
  clearSelected(v: DocView, name: string) {
    const ids = v.sel.slice(), st = v.store, kind = analyse(v).sameType ?? '对象';
    st.run(`${name === '清除' ? '删除' : name}${kind}`, () => {
      const order = deletionOrder(st.page, ids), hidden = new Set(st.page.objects.filter(o => o.hidden).map(o => o.id));
      const gone = st.remove(ids), back = order.filter(id => gone.has(id));
      st.setUndoInfo({ restoreOrder: back, undoSel: back.filter(id => !hidden.has(id)) });
    });
    v.sel = [];
    this.anim.prune(v);
  }

  // ---------- 剪贴板（新版格式，保留内部依赖） ----------
  copy(v: DocView) {
    this.clipboardObjects = copyObjects(v.store, v.rid, v.sel);
    this.sysImage = false;
    this.clipboardWrite = desktop.writeClipboardText(JSON.stringify({ app: 'newgsp', objs: this.clipboardObjects.objs })).catch(() => undefined);
  }
  clipboardIsImage() { return this.sysImage; }
  /** 桌面版读系统剪贴板要起一个 PowerShell，焦点事件之间剪贴板可能变化，所以桌面版的粘贴始终可用（没有图片时什么也不做）。 */
  canPaste() { return !!this.clipboardObjects || this.sysImage || desktop.native; }
  async paste(v: DocView) {
    const st = v.store, page = st.page, targets = analyse(v).images, data = this.clipboardObjects;
    await this.clipboardWrite;
    const image = await desktop.readClipboardImage();
    this.sysImage = !!image;
    if (v.agentLocked || st.protectedReason || st.inTransaction || v.pointerGestureActive || !this.docs.includes(v) || st.page !== page) return;
    if (image) { await this.pasteImage(v, image.data, image.mime, targets); return; }
    if (!data) return;
    const made = st.run('粘贴', () => pasteObjects(st, v.rid, data));
    v.setSel(made.map(obj => obj.id));
  }
  /** 粘贴图片：统一转成 PNG（原版文件里图片只有 PNG 一种存法），按原始像素大小放在画板左上角（原版默认位置约 (14, 9)）。 */
  async pasteImage(v: DocView, data: string, mime: string, targets = analyse(v).images) {
    if (v.agentLocked || v.store.protectedReason) return;
    const st = v.store, page = st.page;
    const png = await toPng(data, mime);
    if (v.agentLocked || st.protectedReason || st.inTransaction || v.pointerGestureActive || !this.docs.includes(v) || st.page !== page) return;
    if (targets.length) {
      const liveTargets = targets.filter(o => st.get(o.id) === o);
      const roots = new Set(liveTargets.map(o => imageSource(st, o)?.id).filter((id): id is Id => id !== undefined));
      if (!roots.size) return;
      st.run('粘贴替换图片', () => {
        for (const id of roots) {
          const o = st.get(id)!;
          if (o.def.k === 'image') st.update(id, { ...o.def, data: png.data, mime: png.mime }, false);
        }
        for (const o of page.objects) {
          if (o.def.k !== 'image-clip' || !roots.has(imageSource(st, o)?.id ?? -1)) continue;
          const [w, h, clipW, clipH] = o.def.size;
          const scale = (n: number, before: number, after: number) => before > 0 ? Math.round(n * after / before) : n;
          st.update(o.id, { ...o.def, size: [png.w, png.h, scale(clipW, w, png.w), scale(clipH, h, png.h)] }, false);
        }
        st.recompute(roots);
      });
      v.setSel(liveTargets.map(o => o.id));
      return;
    }
    const k = Math.min(1, 800 / Math.max(png.w, png.h));
    const made = st.run('粘贴图片', () => st.add({ k: 'image', data: png.data, mime: png.mime, at: { x: 14, y: 9 }, w: Math.max(1, Math.round(png.w * k)), h: Math.max(1, Math.round(png.h * k)) }));
    v.setSel([made.id]);
  }

  /** 分离/合并：合并两点、合并点到路径、从路径分离点、从定义分离点、合并文本到点。 */
  splitMerge(v: DocView, s: Sel, shift: boolean) {
    const st = v.store, pos = (id: Id) => { const r = st.results.get(id)?.shape; return r?.k === 'pt' ? r.p : undefined; };
    const source = shift ? mergeTextSource(s) : undefined;
    const detach = detachedPoint(s);
    if (source && source.def.k !== 'text') {
      const anchor = s.pts[0].id, p = pos(anchor);
      if (!p) return;
      const w = 40, h = 24, off = { x: -w / 2, y: -h / 2 };
      const copy = st.run('合并文本到点', () => st.add({
        k: 'text', text: '0', refs: [source.id], anchor, off,
        at: { x: p.x + off.x, y: p.y + off.y }, w, h, font: { ...this.settings.font },
      }));
      v.setSel([copy.id]);
      return;
    }
    st.run('分离/合并', () => {
      if (s.n === 2 && s.pts.length === 2) {
        // 第一个点并入第二个点：凡是依赖前者的对象改为依赖后者，然后删除前者
        let [from, to] = s.pts;
        if (from.def.k !== 'free') [from, to] = [to, from];
        const order = new Map(st.page.objects.map((o, i) => [o.id, i]));
        const children = st.page.objects.filter(o => o.id !== from.id && st.parents(o.id).includes(from.id));
        if (children.some(c => order.get(c.id)! < order.get(to.id)!)) throw new Error('目标点比依赖它的对象创建得晚，不能合并');
        const map = new Map<Id, Id>([[from.id, to.id]]);
        for (const c of children) c.def = remapDef(structuredClone(c.def), map);
        st.page.objects = st.page.objects.filter(o => o.id !== from.id);
        st.recompute();
      } else if (detach) {
        const p = pos(detach.id);
        if (p) st.update(detach.id, { k: 'free', x: p.x, y: p.y });
      } else if (s.n === 2 && s.pts.length === 1 && s.paths.length === 1) {
        const p = s.pts[0], path = s.paths[0], at = pos(p.id), shape = st.results.get(path.id)?.shape;
        if (p.def.k !== 'free' || !at) throw new Error('只有自由点可以合并到路径上');
        const pr = projectOnPath(st.page, st.results, path.id, at); void shape;
        if (!pr) throw new Error('这个点不能合并到所选路径');
        if (st.page.objects.findIndex(o => o.id === path.id) > st.page.objects.findIndex(o => o.id === p.id)) throw new Error('路径比这个点创建得晚，不能合并');
        st.update(p.id, { k: 'onpath', path: path.id, t: pr.t, ...(pr.side ?? {}), ...(pr.abs ? { abs: true } : {}) });
      } else if (shift && s.n === 1 && s.pts.length === 1 && ['rotate', 'reflect', 'dilate', 'translate'].includes(s.pts[0].def.k)) {
        const p = pos(s.pts[0].id);
        if (p) st.update(s.pts[0].id, { k: 'free', x: p.x, y: p.y });
      } else if (source) {
        const t = source;
        const ap = pos(s.pts[0].id), tb = st.results.get(t.id)?.shape;
        if (t.def.k === 'text' && ap && tb?.k === 'box') st.update(t.id, { ...t.def, anchor: s.pts[0].id, off: { x: tb.at.x - ap.x, y: tb.at.y - ap.y } });   // 文本随点移动
      }
    });
  }
  editDefinition(v: DocView, o: Obj) {
    const d = o.def;
    if (d.k === 'param') void this.dlg.editParam(v, o);
    else if (d.k === 'calc') void this.dlg.editCalc(v, o);
    else if (d.k === 'func') void this.dlg.editFunc(v, o);
    else if (d.k === 'text') v.beginTextEdit(o.id);
    else if (d.k === 'plot' || d.k === 'pcurve' || d.k === 'math') void editMathObject(this, v, o);
  }

  addTableRows(v: DocView, o: Obj, count: number) {
    const d = o.def, st = v.store;
    if (d.k !== 'table') return;
    if (count < 0) {
      if (d.rows.length) st.run('删除表中数据', () => st.update(o.id, { ...d, rows: d.rows.slice(0, count) }));
      return;
    }
    const precision = pageDisplay(st.doc, st.page).otherPrec;
    const row = d.cols.map(id => tableCellOf(st.results.get(id)?.shape, precision));
    st.run('添加表中数据', () => st.update(o.id, { ...d, rows: [...d.rows, ...Array.from({ length: count }, () => [...row])] }));
  }

  // ---------- 创建杂项对象 ----------
  /** 新度量/参数的默认位置：左上角依次排列，避免重叠。 */
  nextTextPos(v: DocView): Pt {
    const n = v.store.page.objects.filter(o => o.at && ['math', 'measure', 'param', 'calc', 'table', 'func', 'picfunc'].includes(o.def.k)).length;
    return { x: v.scroll.x + 24, y: v.scroll.y + 24 + n * 24 };
  }
  makeButton(v: DocView, action: ButtonAction, text?: string) {
    const st = v.store;
    const label = text ?? buttonText(v, action);
    const n = st.page.objects.filter(o => o.def.k === 'button').length;
    let made: Obj | undefined;
    st.run('构造按钮', () => { made = st.add({ k: 'button', action, text: label, at: { x: v.scroll.x + 24, y: v.scroll.y + 24 + n * 36 }, ...buttonSize(label) }); });
    if (made) v.setSel([made.id]);
  }
  makeTable(v: DocView, s: Sel) {
    const st = v.store;
    let made: Obj | undefined;
    st.run('制表', () => {
      const cols = s.objs.map(o => o.id);
      const precision = pageDisplay(st.doc, st.page).otherPrec;
      const row = cols.map(id => tableCellOf(st.results.get(id)?.shape, precision));
      made = st.add({ k: 'table', cols, rows: [row] }, { at: this.nextTextPos(v) });
    });
    if (made) v.setSel([made.id]);
  }
  async newFunction(v: DocView, plot: boolean) {
    const r = await this.dlg.func(v, undefined);
    if (!r) return;
    const st = v.store;
    const made: Id[] = [];
    st.run(plot ? '绘制新函数' : '新建函数', () => {
      const f = addFunction(st, { k: 'func', name: r.name, expr: r.expr, param: r.variable, ...(r.form !== 'y=f(x)' ? { form: r.form } : {}), ...(r.symbol ? { symbol: true } : {}) }, { at: this.nextTextPos(v), label: r.name });
      made.push(f.id);
      if (plot) made.push(this.addFunctionPlot(v, f).id);
    });
    v.setSel(made.slice(-1));
  }
  /** 为已有函数画图像（选中函数时的“绘制函数”）。 */
  plotFunction(v: DocView, f: Obj) {
    const made = v.store.run('绘制函数', () => this.addFunctionPlot(v, f));
    if (made) v.setSel([made.id]);
  }
  private addFunctionPlot(v: DocView, f: Obj): Obj {
    const st = v.store, sys = functionPlotSystem(st);
    const form = f.def.k === 'func' ? f.def.form : undefined;
    const domain = form === 'r=f(t)' || form === 't=f(r)' ? undefined
      : initialPlotDomain(st.results.get(sys.id)?.shape, v.viewRect(), form === 'x=f(y)');
    return st.add({ k: 'plot', func: f.id, sys: sys.id, samples: 750, ...domain }, { style: { color: '#000080', pointSize: 2, width: 2, dash: 'solid' } });
  }
  makeParamCurve(v: DocView, r: { fx: Id; fy: Id; polar: boolean; lo: number; hi: number }) {
    const st = v.store;
    let made: Obj | undefined;
    st.run('绘制曲线', () => {
      let sys = findSys(st);
      if (!sys) { sys = createSystem(st); if (r.polar) setGridStyle(st, sys, 'polar'); }   // 没有坐标系时按所选模式建立（原版实测：极坐标建极坐标网格）
      made = st.add({ k: 'pcurve', fx: r.fx, fy: r.fy, sys: sys.id, lo: r.lo, hi: r.hi, polar: r.polar, samples: 750 });
    });
    if (made) v.setSel([made.id]);
  }
  /** 原版实测（第四十轮）：选一个点以它为原点，选线段或数值以它的值为单位长度，其余情形在视图中心建系；
   *  前两种结束后选中新建的可见对象（不含隐藏的纵轴单位点与坐标系），后一种不选任何对象。 */
  defineSystem(v: DocView, s: Sel) {
    const st = v.store;
    const [unit, unitY] = coordinateUnits(v, s);
    if (findSys(st) && !unit) { this.dlg.message('页面上已经有坐标系了。'); return; }
    const onePoint = s.pts.length === 1 && (s.n === 1 || !!unit) ? s.pts[0] : undefined;
    const before = new Set(st.page.objects.map(o => o.id));
    const system = st.run(unit ? '定义单位长度' : onePoint ? '定义原点' : '定义坐标系',
      () => createSystem(st, undefined, { originId: onePoint?.id, unit: unit?.id, unitY: unitY?.id }));
    st.markCoordinateSystem(system.id);
    const made = st.page.objects.filter(o => !before.has(o.id) && !o.hidden && o.def.k !== 'sys').map(o => o.id);
    v.setSel(onePoint || unit ? made : []);
  }
  /** 三角坐标轴（原版实测，第四十轮）：本页角度单位不是弧度时先问是否改成弧度；选“是”改单位，“否”保持，两种都建三角坐标轴。
   *  关掉询问框（Esc）按取消处理，这一步原版没有验证。 */
  async setGrid(v: DocView, grid: 'square' | 'rect' | 'polar' | 'tri') {
    const st = v.store;
    let radians = false;
    if (grid === 'tri' && pageDisplay(st.doc, st.page).angleUnit !== 'rad') {
      const answer = await this.dlg.ask('三角坐标轴适合用弧度作角度单位。要把这一页的角度单位从度改成弧度吗？', ['是(Y)', '否(N)'], '三角函数');
      if (answer === undefined) return;
      radians = answer === '是(Y)';
    }
    const had = !!findSys(st);
    st.run('网格样式', () => {
      const existing = findSys(st);
      // 已有坐标系时，“三角坐标轴”不改网格样式，只把横轴改成以 π 为单位（原版实测）
      if (grid === 'tri' && existing?.def.k === 'sys') st.update(existing.id, { ...existing.def, piX: true });
      else setGridStyle(st, existing ?? createSystem(st), grid);
      if (radians) {
        const cur = pageDisplay(st.doc, st.page), next = { ...cur, angleUnit: 'rad' as const };
        delete next.fromFile;
        if (st.page.display) st.page.display = { ...st.page.display, angleUnit: 'rad' }; else st.doc.settings.display = next;
      }
    });
    // 原版实测：已有坐标系时改成矩形网格，露出来的纵轴单位点被选中
    const sys = findSys(st);
    if (had && grid === 'rect' && sys?.def.k === 'sys') v.setSel([sys.def.unitY]);
    else v.setSel(v.sel.filter(id => !st.get(id)?.hidden));   // 纵轴单位点重新隐藏后，不再留在选择里
  }
  toggleGrid(v: DocView, whole: boolean) {
    const st = v.store;
    st.run(whole ? '显示坐标系' : '显示网格', () => {
      const sys = findSys(st);
      if (whole && sys) { st.setHidden([sys.id, (sys.def as { axisX: Id }).axisX, (sys.def as { axisY: Id }).axisY], !sys.hidden); return; }
      if (!sys) { createSystem(st); return; }   // 没有坐标系时“显示网格”就是建一个带网格的坐标系（原版实测）
      if (sys.def.k === 'sys') st.update(sys.id, { ...sys.def, showGrid: !sys.def.showGrid });
    });
  }
  toggleGridPoints(v: DocView) {
    const st = v.store;
    st.run('格点', () => {
      const s = findSys(st) ?? createSystem(st);   // 没有坐标系时先建一个，并开启格点（原版实测）
      if (s.def.k !== 'sys') return;
      const d = s.def; st.update(s.id, { ...d, gridPoints: d.gridPoints ? undefined : true });
    });
  }
  toggleAutoSnap(v: DocView) { const st = v.store; st.run('自动吸附网格', () => { st.page.autoSnap = !pageAutoSnap(st.page); }); }
  async plotPoint(v: DocView, s: Sel) {
    const st = v.store;
    const sys = findSys(st);
    if (s.n === 2 && s.numeric.length === 2) {
      let m: Obj | undefined;
      st.run('绘制点', () => { const sy = sys ?? createSystem(st); m = st.add({ k: 'plotxy', x: s.numeric[0].id, y: s.numeric[1].id, sys: sy.id }); });
      if (m) v.setSel([m.id]); return;
    }
    const r = await this.dlg.plotXY(v);
    if (!r) return;
    let m: Obj | undefined;
    st.run('绘制点', () => {
      const sy = sys ?? createSystem(st);
      const coord = (c: typeof r.x, name: string, unit: 'none' | 'angle') => 'ref' in c
        ? c.ref : st.add({ k: 'param', name, value: c.fixed, unit, showEdit: false }, { hidden: true }).id;
      const x = coord(r.x, 'x', 'none'), y = coord(r.y, 'y', r.polar ? 'angle' : 'none');
      m = st.add({ k: 'plotxy', x, y, sys: sy.id, ...(r.polar ? { polar: true } : {}) });
    });
    if (m) v.setSel([m.id]);
  }
  async plotTable(v: DocView, t: Obj) {
    if (t.def.k !== 'table') return;
    const st = v.store, page = st.page, d = t.def;
    const r = await this.dlg.plotTable(v, d);
    if (!r || st.page !== page || st.get(t.id)?.def !== d) return;
    const rows = d.rows.flatMap(row => {
      const x = row[r.x], y = row[r.y];
      return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y) ? [{ x, y }] : [];
    });
    if (!rows.length) return;
    const made: Id[] = [], coord = st.results.get(d.cols[r.y])?.shape;
    st.run('绘制表中数据', () => {
      let sy = findSys(st);
      if (!sy) {
        sy = createSystem(st);
        if (r.polar) setGridStyle(st, sy, 'polar');
      }
      for (const [i, row] of rows.entries()) {
        const x = st.add({ k: 'param', name: `x${i + 1}`, value: row.x, unit: 'none', showEdit: false }, { hidden: true });
        const y = st.add({ k: 'param', name: `y${i + 1}`, value: row.y, unit: r.polar && coord?.k === 'num' && coord.q.u === 'angle' ? 'angle' : 'none', showEdit: false }, { hidden: true });
        made.push(st.add({ k: 'plotxy', x: x.id, y: y.id, sys: sy.id, ...(r.polar ? { polar: true } : {}) }).id);
      }
    });
    v.setSel(made);
  }

  async colorByParameter(v: DocView, s: Sel) {
    const targets = s.objs.filter(o => !s.numeric.includes(o) && !s.images.includes(o));
    if (!targets.length) { await this.dlg.message('请选择要着色的对象。'); return; }
    const st = v.store, page = st.page;
    const isScalar = (shape?: Shape) => shape?.k === 'num' && Number.isFinite(shape.q.v);
    const param = s.numeric.find(o => isScalar(st.results.get(o.id)?.shape)) ??
      await v.pickOnCanvas('单击画板上的参数或数值来着色。按 Esc 取消。', {
        classes: ['measure'],
        links: true,
        accepts: (_o, shape) => isScalar(shape),
      });
    if (!param || st.page !== page) return;
    const r = await this.dlg.colorParam(param.id);
    if (!r || st.page !== page || st.get(param.id) !== param) return;
    st.run('颜色', () => {
      for (const o of targets) if (st.get(o.id) === o) o.colorBy = { ...r };
    });
  }

  // ---------- 文本格式 ----------
  private objectFont(v: DocView, o: Obj): FontSpec {
    if (o.def.k === 'text') return o.def.font;
    const cat = o.def.k === 'button' ? 'button' : o.def.k === 'table' || o.def.k === 'itertable' ? 'table' : 'value';
    return o.font ?? { ...TEXT_DEFAULTS[cat].style, ...pageDisplay(v.store.doc, v.store.page, v.fallbackDisplay).textStyles?.[cat] };
  }
  private formatObjects(v: DocView, apply: (f: FontSpec) => FontSpec) {
    const targets = fontTargets(analyse(v));
    v.store.run('文本格式', () => { for (const o of targets) {
      if (o.def.k === 'text') v.store.update(o.id, { ...o.def, font: apply(o.def.font), ...(o.def.runs ? { runs: o.def.runs.map(r => ({ ...r, font: apply(r.font) })) } : {}) });
      else o.font = apply(this.objectFont(v, o));
    } }, { history: false });
    v.invalidate();
  }
  toggleFont(v: DocView, key: 'bold' | 'italic' | 'underline') {
    const apply = (f: FontSpec) => ({ ...f, [key]: !f[key] });
    if (v.textEdit) {
      const f = v.textEditFont(); if (!f) return;
      const value = !f[key]; v.styleTextSelection(font => ({ ...font, [key]: value }));
      this.settings.font = { ...f, [key]: value }; this.refreshTextbar(); return;
    }
    const sel = fontTargets(analyse(v));
    this.formatObjects(v, apply);
    if (sel[0]?.def.k === 'text') this.settings.font = sel[0].def.font;
    this.refreshTextbar();
  }
  fontSize(v: DocView, delta: number) {
    const apply = (f: FontSpec) => ({ ...f, size: Math.max(6, Math.min(96, f.size + delta)) });
    if (v.textEdit) {
      v.styleTextSelection(apply); this.refreshTextbar(); return;
    }
    this.formatObjects(v, apply);
    const selected = fontTargets(analyse(v))[0];
    if (selected?.def.k === 'text') this.settings.font = { ...this.settings.font, size: selected.def.font.size };
    this.refreshTextbar();
  }
  setFont(v: DocView, patch: Partial<FontSpec>) {
    if (v.textEdit) v.styleTextSelection(f => ({ ...f, ...patch }));
    else this.formatObjects(v, f => ({ ...f, ...patch }));
    Object.assign(this.settings.font, patch);
    v.store.recompute(); v.invalidate(); this.refreshTextbar();
  }
  private buildTextbar() {
    const bar = this.textbar, mk = <K extends keyof HTMLElementTagNameMap>(t: K, cls = '') => { const e = document.createElement(t); if (cls) e.className = cls; return e; };
    const font = mk('select'), size = mk('select');
    for (const f of ['Microsoft YaHei', 'SimSun', 'SimHei', 'KaiTi', 'Times New Roman', 'Arial', 'Consolas']) font.add(new Option(f, f));
    for (const s of [10, 12, 14, 16, 18, 20, 24, 28, 36, 48]) size.add(new Option(String(s), String(s)));
    const color = mk('input'); color.type = 'color';
    const b = (t: string, k: 'bold' | 'italic' | 'underline') => { const x = mk('button'); x.textContent = t; x.dataset.k = k; x.onmousedown = e => e.preventDefault(); x.onclick = () => this.toggleFont(this.active, k); x.style.fontWeight = k === 'bold' ? 'bold' : ''; x.style.fontStyle = k === 'italic' ? 'italic' : ''; x.style.textDecoration = k === 'underline' ? 'underline' : ''; return x; };
    font.onchange = () => this.setFont(this.active, { name: font.value }); size.onchange = () => this.setFont(this.active, { size: Number(size.value) });
    color.oninput = () => this.setFont(this.active, { color: color.value });
    const sym = mk('button'); sym.textContent = 'Ω'; sym.title = '插入符号'; sym.onmousedown = e => e.preventDefault();
    sym.onclick = () => { const ta = this.active.textEdit?.ta; if (ta) { ta.setRangeText('∠', ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus(); } };
    bar.append(font, size, color, b('B', 'bold'), b('I', 'italic'), b('U', 'underline'), sym);
    this.textbarEls = { font, size, color };
  }
  private textbarEls!: { font: HTMLSelectElement; size: HTMLSelectElement; color: HTMLInputElement };
  refreshTextbar(showOnEdit = false) {
    const v = this.active; if (!v) return;
    const editing = !!v.textEdit, selText = fontTargets(analyse(v))[0];
    const o = editing ? v.store.get(v.textEdit!.id) : selText;
    const f = (editing ? v.textEditFont() : undefined) ?? (o ? this.objectFont(v, o) : this.settings.font);
    const { font, size, color } = this.textbarEls;
    font.value = f.name; size.value = String(f.size); color.value = f.color;
    const on = editing || !!selText;
    for (const el of this.textbar.querySelectorAll<HTMLElement>('select,input,button')) (el as HTMLButtonElement).disabled = !on;
    this.textbar.querySelectorAll<HTMLElement>('button[data-k]').forEach(el => el.classList.toggle('on', !!(f as unknown as Record<string, boolean>)[el.dataset.k!]));
    if (showOnEdit && editing && this.settings.textbarOnEdit && !this.textbarVisible) { this.textbarVisible = true; this.textbar.hidden = false; }
  }
  toggleTextbar() { this.textbarVisible = !this.textbarVisible; this.textbar.hidden = !this.textbarVisible; this.refreshTextbar(); this.docs.forEach(d => d.resize()); }
  toggleToolbox() { this.toolboxVisible = !this.toolboxVisible; this.toolbox.el.hidden = !this.toolboxVisible; this.docs.forEach(d => d.resize()); }

  // ---------- 按钮、信息 ----------
  pressButton(v: DocView, o: Obj, path: readonly Id[] = [], startup = false, authorized?: () => boolean) {
    const st = v.store;
    const epoch = v.agentControlEpoch;
    const allowed = authorized ?? (() => !v.agentLocked && epoch === v.agentControlEpoch);
    if (!allowed() || o.def.k !== 'button' || path.includes(o.id) || !this.docs.includes(v) || st.get(o.id) !== o) return;
    const a = o.def.action;
    if ((a.type === 'animate' || a.type === 'move') && this.anim.stopButton(v, o.id)) return;
    switch (a.type) {
      case 'hideshow': {
        const targets = a.targets.map(id => st.get(id)).filter((x): x is Obj => !!x);
        const hide = a.mode === 'toggle' ? (a.first ? a.first === 'hide' : !targets.every(t => t.hidden)) : a.mode === 'hide';
        const change = () => {
          for (const t of targets) t.hidden = hide;
          if (a.mode === 'toggle' && a.first) a.first = hide ? 'show' : 'hide';
          st.recompute();
        };
        if (startup || st.protectedReason) change();
        else st.run(hide ? '隐藏按钮目标' : '显示按钮目标', change);
        if (!hide && a.select !== false) v.setSel(targets.map(t => t.id));
        else this.refresh();
        v.invalidate(); break;
      }
      case 'animate': this.anim.toggle(v, a.targets.map(id => st.get(id)).filter((x): x is Obj => !!x), a.speed, a.direction, a, o.id); break;
      case 'move': {
        this.anim.movePairs(v, [[a.from, a.to], ...(a.pairs ?? [])], a.speed, a.toInitial, o.id);
        break;
      }
      case 'link': {
        const topic = a.url && legacyHelpTopic(a.url);
        if (topic) void this.dlg.message(topic);
        else if (a.url) void desktop.openUrl(a.url).catch(() => this.dlg.message('系统未能打开这个链接。'));
        else if (a.page >= 1 && a.page <= st.doc.pages.length) v.switchPage(a.page - 1, v.agentLocked);
        else if (v === this.active) this.flashStatus('链接的目标页不存在');
        break;
      }
      case 'scroll': { const s = st.results.get(a.point)?.shape; if (s?.k === 'pt') { v.scroll = a.where === 'center' ? { x: s.p.x - (v.canvas.width / v.dpr) / 2, y: s.p.y - (v.canvas.height / v.dpr) / 2 } : { x: s.p.x, y: s.p.y }; v.updateView(); v.eraseTraces(); v.invalidate(); } break; }
      case 'sound': playFunctions(v, a.funcs); break;
      case 'series': {
        // 开始前：取消选定 / 停止动画 / 清除追踪；然后同时或依序执行各按钮；“持续时间”到点后停止动画
        if (a.deselect) v.setSel([]);
        if (a.stopAnim) this.anim.stopView(v);
        if (a.clearTraces) v.eraseTraces();
        const steps = a.buttons.map(id => st.get(id)).filter((x): x is Obj => !!x && x.def.k === 'button');
        // 只拦截当前执行路径上的循环，允许一个系列正常重复执行同一按钮。
        const nextPath = [...path, o.id];
        const press = (b: Obj) => this.pressButton(v, b, nextPath, startup, allowed);
        if (a.mode === 'seq') { let t = 0; for (const b of steps) { window.setTimeout(() => press(b), t); t += (a.seconds ?? 0) * 1000 + (b.def.k === 'button' && (b.def.action.type === 'move' || b.def.action.type === 'animate') ? 1000 : 0); } }
        else steps.forEach(press);
        if (a.after === 'duration' && a.seconds) window.setTimeout(() => { if (allowed()) this.anim.stopView(v); }, a.seconds * 1000);
        break;
      }
    }
  }
  describe(v: DocView, id: Id): string {
    const st = v.store, o = st.get(id)!;
    const nm = (i: Id) => { const x = st.get(i); return x ? (x.label ?? `${typeName(x, st.page)}#${this.ordinal(v, x)}`) : '?'; };
    const head = `${typeName(o, st.page)} #${this.ordinal(v, o)}`;
    const d = o.def;
    switch (d.k) {
      case 'free': return `${head}\n独立的点`;
      case 'onpath': return `${head}\n依附于 ${nm(d.path)} 的点`;
      case 'mid': return `${head}\n${nm(d.seg)} 的中点`;
      case 'inter': return `${head}\n${nm(d.a)} 与 ${nm(d.b)} 的交点`;
      case 'seg': case 'ray': case 'line': return `${head}\n经过 ${nm(d.a)} 和 ${nm(d.b)}`;
      case 'circle': return `${head}\n圆心 ${nm(d.c)}，经过 ${nm(d.p)}`;
      default: { const ps = parentsOf(d); return ps.length ? `${head}\n由 ${ps.map(nm).join('、')} 确定` : head; }
    }
  }
  /** 信息工具的气泡：按参数选项描述父对象、子对象或两者。 */
  describeForInfo(v: DocView, id: Id): string {
    const mode = this.settings.infoDescribe, st = v.store;
    const base = this.describe(v, id);
    if (mode === 'parents') return base;
    const kids = childrenOf(st.page, id).map(o => o.label ?? `${typeName(o, st.page)} #${this.ordinal(v, o)}`);
    const kidLine = kids.length ? `子对象：${kids.join('、')}` : '没有子对象';
    return mode === 'children' ? `${base.split('\n')[0]}\n${kidLine}` : `${base}\n${kidLine}`;
  }
  /** 对象的序号（属性对话框标题用）。 */
  ordinalOf(v: DocView, o: Obj): number { return this.ordinal(v, o); }
  private ordinal(v: DocView, o: Obj): number {
    const page = v.store.page;
    const point = classOf(o, page) === 'point', type = typeName(o, page);
    return page.objects.filter(x => point ? classOf(x, page) === 'point' : typeName(x, page) === type).indexOf(o) + 1;
  }

  // ---------- 状态与刷新 ----------
  setStatus(t: string) { this.status.textContent = t; }
  /** 箭头指向对象时显示可执行的动作，其余情况下显示选择或工具提示。 */
  updateStatus(pointerHit?: Id | null) {
    const v = this.active;
    if (v?.canvasPickHint) { this.setStatus(v.canvasPickHint); return; }
    if (this.flash) return;
    const tool = this.toolbox.current;
    const hint = v?.pointerAction(pointerHit);
    if (hint !== undefined || tool === 'custom' || tool === 'text') { this.setStatus(hint ?? this.toolHint()); return; }
    const s = v ? analyse(v) : undefined;
    this.setStatus(s?.n ? `${s.n} ${s.sameType ?? '对象'}` : this.toolHint());
  }
  clearStatus() {
    window.clearTimeout(this.flash);
    this.flash = undefined;
    this.setStatus('');
  }
  flashStatus(t: string) { this.setStatus(t); window.clearTimeout(this.flash); this.flash = window.setTimeout(() => { this.flash = undefined; this.updateStatus(); }, 2500); }
  traceAvailabilityChanged(v: DocView) { if (v === this.active) buildMenus(this, true); }
  refresh() {
    this.docs.forEach(d => d.store.syncAngleUnit(d.fallbackDisplay.angleUnit));
    if (this.active) applyDisplay(pageDisplay(this.active.store.doc, this.active.store.page, this.active.fallbackDisplay));
    this.textbar.inert = !!(this.active?.agentLocked || this.active?.store.protectedReason);
    buildMenus(this, true);
    this.refreshTextbar();
    this.refreshPageBar();
    this.mdi.titles();
    this.docs.forEach(d => d.invalidate());
    this.motion.refresh();
    const title = this.active ? `${this.active.store.doc.name}${this.active.store.dirty ? ' *' : ''} - 新版` : '新版';
    if (title !== document.title) desktop.setTitle(title);
    this.updateStatus();
  }
  refreshPageBar() {
    const v = this.active; if (!v) return;
    const doc = v.store.doc, show = doc.pages.length > 1 && doc.settings.showPageTabs !== false;
    this.pagebar.hidden = !show;
    if (!show) return;
    this.pagebar.replaceChildren(...doc.pages.map((p, i) => { const b = document.createElement('button'); b.textContent = p.name; b.className = i === doc.current ? 'on' : ''; b.onclick = () => v.switchPage(i); return b; }));
  }
  showContextMenu(v: DocView, e: MouseEvent, p: Pt) {
    if (v.agentLocked) return;
    // 右键不会经过 DocView.onDown 的前台切换；先激活目标文档，避免从另一个文档取命令状态或执行目标。
    if (this.active !== v) this.focusDoc(v);
    // 右键先选中被点的对象
    const hit = (hitFirst(v, p));
    if (hit !== undefined && !v.sel.includes(hit)) v.setSel([hit]);
    else if (hit === undefined) v.setSel([]);
    this.ctxMenu.show(v, e.clientX, e.clientY);
  }

  // ---------- 键盘 ----------
  private onKey(e: KeyboardEvent) {
    const v = this.active; if (!v) return;
    if (e.isComposing || v.textEdit?.composing) return;
    const target = e.target as HTMLElement | null;
    const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (this.dlg.open || this.printPreviewOpen || v.dragCompleting || ((v.pointerGestureActive || v.backgroundDragging) && e.key !== 'Escape')) return;
    if (v.canvasPickHint) {
      if (e.key === 'Escape') {
        e.preventDefault();
        v.cancelCanvasPick();
        v.clearSel();
      }
      return;
    }
    if (typing && target !== v.textEdit?.ta) return;
    const combo = comboOf(e);
    // 菜单快捷键
    const id = SHORTCUTS.get(combo);
    if (id !== undefined) {
      if (v.textEdit && ['Ctrl+Z', 'Ctrl+C', 'Ctrl+X', 'Ctrl+V', 'Ctrl+A'].includes(combo)) return; // 文本编辑里交给浏览器
      if (id === 36880 && !this.canPaste()) return; // 浏览器仍可通过系统粘贴事件收到图片
      e.preventDefault();
      void executeCommand(id, this.ctx(e.shiftKey));
      return;
    }
    if (v.textEdit) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { if (v.sel.length) { e.preventDefault(); void executeCommand(36881, this.ctx()); } return; }
    if (e.key === 'ArrowUp' && e.altKey) { e.preventDefault(); void executeCommand(36890, this.ctx()); return; }
    if (e.key === 'ArrowDown' && e.altKey) { e.preventDefault(); void executeCommand(36891, this.ctx()); return; }
    if (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        this.toolbox.cycle(e.key === 'ArrowLeft' ? -1 : 1)) { e.preventDefault(); return; }
    if (!v.agentLocked && v.onKey(e)) e.preventDefault();
  }

  adjustSelectedSampling(direction: number): boolean {
    const ctx = this.ctx();
    const commands = direction < 0 ? [CMD_ITER_DOWN, CMD_RES_DOWN] : [CMD_ITER_UP, CMD_RES_UP];
    const command = commands.find(id => queryCommand(id, ctx).enabled);
    if (command === undefined) return false;
    void executeCommand(command, ctx);
    return true;
  }

  queryMenu(id: number, shift = false) { return queryCommand(id, this.ctx(shift)); }
  exec(id: number, shift = false) {
    if (id !== 36908) this.active.cancelCanvasPick();
    return executeCommand(id, this.ctx(shift));
  }
  parseText(v: DocView, text: string, variable?: string, aliases?: ReadonlyMap<Id, string>, secondary = false): Expr {
    const st = v.store, named = st.page.objects.filter(o => ['param', 'calc', 'measure', 'func', 'picfunc'].includes(o.def.k) || st.results.get(o.id)?.shape?.k === 'num');
    const nameOf = (o: Obj) => (o.def.k === 'param' ? o.def.name : o.def.k === 'func' ? o.def.name : o.label ?? measureName(st.page, st.results, o));
    const values = new Map<string, Id[]>(), functions = new Map<string, Id[]>();
    for (const o of named) {
      const group = classOf(o) === 'func' ? functions : values;
      const name = nameOf(o).trim().replace(/\s+/g, ' ');
      group.set(name, [...(group.get(name) ?? []), o.id]);
      const alias = aliases?.get(o.id);
      if (alias) group.set(alias, [o.id]);
    }
    const find = (group: Map<string, Id[]>, name: string) => {
      const ids = group.get(name);
      if (ids && ids.length > 1) throw new ParseError(`“${name}”有重名对象，请从列表选择具体对象`);
      return ids?.[0];
    };
    return parseExpr(text, { names: [...values.keys(), ...functions.keys()], variable, secondary, resolve: n => find(values, n), funcs: n => find(functions, n) });
  }
}

function hitFirst(v: DocView, p: Pt): Id | undefined {
  return hitAllFirst(v, p);
}
import { hitAll } from './core/hit';
function hitAllFirst(v: DocView, p: Pt): Id | undefined { return hitAll(v.store.page, v.store.results, p, v.app.settings.power)[0]; }

function buttonText(v: DocView, a: ButtonAction): string {
  const names = (ids: Id[]) => { const o = v.store.get(ids[0]); return o ? (o.label ?? typeName(o)) : '对象'; };
  switch (a.type) {
    case 'hideshow': return a.mode === 'show' ? `显示${names(a.targets)}` : a.mode === 'hide' ? `隐藏${names(a.targets)}` : a.first === 'show' ? `显示${names(a.targets)}` : `隐藏${names(a.targets)}`;
    case 'animate': return `动画${names(a.targets)}`;
    case 'move': return `移动${names([a.from])}到${names([a.to])}`;
    case 'link': return a.url ?? `第${a.page}页`;
    case 'scroll': return `滚动到${names([a.point])}`;
    case 'sound': return `听到函数 ${a.funcs.map(id => { const o = v.store.get(id); return o?.def.k === 'func' ? o.def.name : o?.label ?? 'f'; }).join(' ')}`;
    case 'series': return `系列${a.buttons.length}个动作`;
    default: return '按钮';
  }
}

export { formatQ, usesX };

function imageSource(st: Store, obj: Obj): Obj | undefined {
  let o: Obj | undefined = obj;
  const visited = new Set<Id>();
  while (o && !visited.has(o.id)) {
    if (o.def.k === 'image') return o;
    if (!['image-clip', 'custom-image', 'translate', 'rotate', 'dilate', 'reflect', 'colorize'].includes(o.def.k) || !('src' in o.def)) return;
    visited.add(o.id);
    o = st.get(o.def.src);
  }
}

/** 把任意浏览器能解码的图片转成 PNG，并返回原始像素大小。 */
async function toPng(data: string, mime: string): Promise<{ data: string; mime: string; w: number; h: number }> {
  const img = new Image(); img.src = `data:${mime};base64,${data}`; await img.decode();
  const w = img.naturalWidth, h = img.naturalHeight;
  if (mime === 'image/png') return { data, mime, w, h };
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d')!.drawImage(img, 0, 0);
  return { data: cv.toDataURL('image/png').split(',')[1], mime: 'image/png', w, h };
}
