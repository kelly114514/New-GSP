import type { App } from '../app';
import type { DocView } from '../ui/docview';
import { classOf } from '../core/construct';
import { pageDisplay, parentsOf, type Obj, type Page } from '../core/model';
import { dist } from '../core/geom';
import { hitAll, shapeHitsRect } from '../core/hit';
import { AgentError, bytes, dict, failure, fieldProjection, number, paginate, reply, string, textBudget, type Parameters } from './response';
import { AgentLeases } from './leases';
import { AgentJobs, type Group, type GroupOutcome } from './jobs';
import { createFreePoint, tools, type StepResult } from './operations';
import { CustomTools } from './custom-tools';
import { generated, generatedCounts, rect, shapeSummary } from './generated';
import { choice, targets } from './buttons';
import { copyObjects, pasteObjects, type CopiedObjects } from '../core/copy-objects';
import { analyseSelection, canSplitMerge } from '../application/selection';
import * as s from './tool-schema';

const standalone = {
  save: { name: '保存或另存课件', inputSchema: s.args({}, { path: s.text, overwrite: s.bool, expectedRevision: s.text }) },
  close: { name: '关闭课件', inputSchema: s.args({}, { discard: s.bool }) },
  undo: { name: '撤销一组', inputSchema: s.args() }, redo: { name: '重做一组', inputSchema: s.args() },
  create_tool: { name: '从课件对象创建自定义工具', inputSchema: s.args({ name: s.text, objects: s.refs() }, { comment: s.text }) },
  paste: { name: '粘贴通过 copy 取得的对象', inputSchema: s.args({ clip: s.text }, { dx: s.num, dy: s.num }, { dependentRequired: { dx: ['dy'], dy: ['dx'] } }) },
  split_merge: { name: '分离或合并点、路径和文本', inputSchema: s.args({ objects: s.refs() }, { variant: s.choices('definition_or_text') }) },
  press_button: { name: '执行动作按钮', inputSchema: s.args({ button: s.ref('按钮') }) }, animation: { name: '控制课件动画', inputSchema: s.args({ mode: s.choices('toggle', 'stop', 'reverse') }, { objects: s.refs() },
  { if: { properties: { mode: { const: 'toggle' } } }, then: { required: ['objects'] } }) },
  select: { name: '设置对象选区', inputSchema: s.args({ objects: s.refs() }) }, erase_traces: { name: '清除追踪画面', inputSchema: s.args() },
  view_scroll: { name: '设置视口滚动位置', inputSchema: s.args(s.xy) },
  mark: { name: '标记变换参照或坐标系', inputSchema: s.args({ kind: s.choices('center', 'mirror', 'vector', 'angle', 'ratio', 'distance', 'system'), objects: s.refs() }) },
  document_options: { name: '设置课件及当前页选项', inputSchema: s.args({}, { showPageTabs: s.bool, autoSnap: s.bool, angleUnit: s.choices('deg', 'dir', 'rad'), background: s.text }) },
  page_select: { name: '切换课件页面', inputSchema: s.args({ page: s.page }) }, page_create: { name: '添加或复制页面', inputSchema: s.args({}, { page: s.page, copy: s.bool, name: s.text }) },
  page_rename: { name: '重命名页面', inputSchema: s.args({ name: s.text }, { page: s.page }) }, page_delete: { name: '删除页面', inputSchema: s.args({}, { page: s.page }) },
};

export class AgentService {
  private readonly references = new WeakMap<Obj, string>();
  readonly leases: AgentLeases;
  private readonly jobs: AgentJobs;
  private readonly custom: CustomTools;
  private readonly clips = new Map<string, { contents: CopiedObjects; expiresAt: number }>();
  private opening = 0;
  private stopping = false;

  constructor(private readonly app: App, private readonly background = false) {
    this.leases = new AgentLeases(app);
    this.jobs = new AgentJobs(this.leases, (view, group, aliases, lease) => this.executeGroup(view, group, aliases, lease));
    this.custom = new CustomTools(app);
  }

  async dispatch(method: string, parameters: unknown): Promise<unknown> {
    try {
      this.leases.expire();
      const result = reply(await this.run(method, dict(parameters)));
      if (method !== 'screenshot' && bytes(result) > textBudget) throw new AgentError('response_budget', '结果太大，请缩小查询范围');
      return result;
    } catch (e) { return failure(e); }
  }

  private view(params: Parameters): DocView {
    const document = string(params.document, 'document', 160);
    const view = this.app.docs.find(view => view.agentId === document);
    if (!view) throw new AgentError('document_not_found', '课件已经关闭或文档标识无效');
    return view;
  }

  private page(view: DocView, params: Parameters): Page {
    if (params.page === undefined) return view.store.page;
    const key = number(params.page, 'page', 1, Number.MAX_SAFE_INTEGER, true);
    const page = view.store.doc.pages.find(page => view.store.pageKey(page) === key);
    if (!page) throw new AgentError('page_not_found', '页面已删除或页面标识无效');
    return page;
  }

  private reference(object: Obj): string {
    let key = this.references.get(object);
    if (!key) { key = crypto.randomUUID(); this.references.set(object, key); }
    return key;
  }

  private object(view: DocView, page: Page, obj: Obj, selected?: ReadonlySet<number>) {
    const result = page === view.store.page ? view.store.results.get(obj.id) : undefined;
    const value = shapeSummary(result?.shape);
    return { ref: this.reference(obj), id: obj.id, kind: obj.def.k, class: classOf(obj, page), label: obj.label?.slice(0, 256),
      hidden: !!obj.hidden, selected: page === view.store.page && (selected ? selected.has(obj.id) : view.sel.includes(obj.id)), status: result?.status, value };
  }

  private readReference(page: Page, reference: unknown) {
    const ref = string(reference, 'ref', 160);
    const obj = page.objects.find(obj => this.references.get(obj) === ref);
    if (!obj) throw new AgentError('stale_reference', '对象已失效，请重新查询页面');
    return obj;
  }

  private async executeGroup(view: DocView, group: Group, aliases: Map<string, string>, lease: unknown): Promise<GroupOutcome> {
    if (group.page === undefined) return this.executeOnPage(view, group, aliases, lease);
    const store = view.store, previous = store.pageKey(store.page);
    const index = store.pageNumber(group.page) - 1;
    if (index < 0) throw new AgentError('page_not_found', '执行组所指定的页面已删除');
    view.switchPage(index, true);
    try { return await this.executeOnPage(view, group, aliases, lease); }
    catch (error) {
      view.switchPage(store.pageNumber(previous) - 1, true);
      throw error;
    }
  }

  private executeOnPage(view: DocView, group: Group, aliases: Map<string, string>, lease: unknown): GroupOutcome | Promise<GroupOutcome> {
    const store = view.store;
    const currentReference = (input: unknown) => {
      const key = string(input, '对象引用', 120);
      const ref = key.startsWith('$') ? aliases.get(key.slice(1)) : key;
      return this.readReference(store.page, ref);
    };
    if (group.steps.length === 1) {
      const { tool, args: raw } = group.steps[0];
      const args = dict(raw ?? {}, 'args');
      if (tool === 'save') {
        const path = args.path === undefined ? undefined : string(args.path, 'path', 32767);
        const revision = args.expectedRevision === undefined ? undefined : string(args.expectedRevision, 'expectedRevision', 64);
        return this.app.saveAgentDocument(view, path, args.overwrite === true, revision).catch(error => {
          throw new AgentError('save_failed', failure(error).error.message);
        }).then(result => {
          if (!result.ok) throw new AgentError(result.code, result.message, { step: 1, ...(result.code === 'format_requires_ngsp' ? { format: 'ngsp' } : {}) });
          return { affected: 1, saved: { path: result.path, revision: result.revision, dirty: result.dirty } };
        });
      }
      if (tool === 'close') {
        if (store.dirty && args.discard !== true) throw new AgentError('unsaved_changes', '课件有未保存的修改，请先保存');
        this.leases.revoke(view);
        this.app.removeDocument(view);
        return { affected: 1 };
      }
      if (tool === 'press_button' || tool === 'animation') {
        if (tool === 'press_button') {
          const obj = currentReference(args.button);
          if (obj.def.k !== 'button') throw new AgentError('invalid_geometry', '指定对象不是动作按钮');
          if (store.protectedReason && ['move', 'hideshow', 'series'].includes(obj.def.action.type)) throw new AgentError('read_only', store.protectedReason);
          this.app.pressButton(view, obj, [], false, () => this.leases.canWrite(view, lease));
        } else {
          const mode = choice(args.mode, 'mode', ['toggle', 'stop', 'reverse'] as const);
          if (mode === 'stop') this.app.anim.stopView(view);
          if (mode === 'reverse') this.app.anim.reverseView(view);
          if (mode === 'toggle') this.app.anim.toggle(view, targets(args.objects, 'objects', currentReference).map(id => store.get(id)!));
        }
        return { affected: 1 };
      }
      if (tool === 'select' || tool === 'erase_traces' || tool === 'mark' || tool === 'document_options' || tool === 'view_scroll') {
        if (tool === 'select') {
          if (!Array.isArray(args.objects)) throw new AgentError('invalid_params', 'objects 应为对象引用列表');
          view.setSel(args.objects.map(reference => currentReference(reference).id));
        } else if (tool === 'erase_traces') view.eraseTraces();
        else if (tool === 'view_scroll') {
          view.scroll = { x: number(args.x, 'x', -1e9, 1e9), y: number(args.y, 'y', -1e9, 1e9) };
          view.updateView();
          view.eraseTraces();
          view.invalidate();
        }
        else if (tool === 'mark') {
          this.mark(view, args, currentReference);
        } else {
          const st = view.store, settings = pageDisplay(st.doc, st.page, view.fallbackDisplay);
          this.transaction(view, group.label, () => {
            if (typeof args.showPageTabs === 'boolean') st.doc.settings.showPageTabs = args.showPageTabs;
            if (typeof args.autoSnap === 'boolean') st.page.autoSnap = args.autoSnap;
            if (args.angleUnit !== undefined) st.page.display = { ...settings, angleUnit: choice(args.angleUnit, 'angleUnit', ['deg', 'dir', 'rad'] as const) };
            if (args.background !== undefined) {
              const color = string(args.background, 'background', 7);
              if (!/^#[0-9a-f]{6}$/i.test(color)) throw new AgentError('invalid_params', 'background 应为 #rrggbb');
              st.page.background = color;
            }
          });
          this.app.refresh();
        }
        return { affected: 1 };
      }
      if (tool === 'undo' || tool === 'redo') {
        if (store.protectedReason) throw new AgentError('read_only', store.protectedReason);
        if (!(tool === 'undo' ? store.canUndo : store.canRedo)) throw new AgentError('history_empty', '没有可执行的撤销或重做');
        const result = tool === 'undo' ? store.doUndo() : store.doRedo();
        view.setSel(result ?? view.sel);
        return { affected: 1 };
      }
      if (tool === 'page_select' || tool === 'page_create' || tool === 'page_rename' || tool === 'page_delete') {
        const page = this.page(view, args), index = store.doc.pages.indexOf(page);
        if (tool === 'page_select') view.switchPage(index, true);
        else {
          const name = args.name === undefined ? undefined : string(args.name, 'name', 160);
          this.transaction(view, group.label, () => {
            if (tool === 'page_create') { store.addPage(args.copy === true, index); if (name) store.page.name = name; }
            if (tool === 'page_rename') page.name = string(name, 'name', 160);
            if (tool === 'page_delete') {
              if (store.doc.pages.length === 1) throw new AgentError('last_page', '课件至少保留一页');
              store.removePage(index);
            }
          });
          view.setSel(store.page.savedSelection ?? []);
        }
        return { affected: 1 };
      }
    }
    if (store.protectedReason) throw new AgentError('read_only', store.protectedReason);
    const oldPage = store.page;
    const oldSel = view.sel.slice();
    const working = new Map(aliases), byReference = new Map<string, Obj>();
    const resolve = (raw: unknown) => {
      const identifier = string(raw, '对象引用', 120);
      const ref = identifier.startsWith('$') ? working.get(identifier.slice(1)) : identifier;
      const object = ref && byReference.get(ref);
      if (!object || store.get(object.id) !== object) throw new AgentError('stale_reference', `对象不存在或不在当前页面：${identifier}`);
      return object;
    };
    for (const object of oldPage.objects) {
      const ref = this.references.get(object);
      if (ref) byReference.set(ref, object);
    }
    let affected = 0, stepIndex = 0;
    try {
      this.transaction(view, group.label, () => {
        // 连续自由点可以延后求值，别名、参数校验和错误步号仍按原顺序处理。
        const points: number[] = [];
        const flush = () => {
          if (points.length) { store.recompute(points); points.length = 0; }
        };
        for (const step of group.steps) {
          stepIndex++;
          const key = string(step.tool, 'tool', 80);
          const args = dict(step.args ?? {}, 'args');
          const tool = tools.get(key);
          if (key !== 'point') flush();
          const { objects, affected: count }: StepResult = key === 'point'
            ? { objects: [createFreePoint(store, args, false)] }
            : key.startsWith('custom-') ? this.custom.run(store, key, args, resolve)
            : key === 'create_tool' ? this.custom.create(store, args, resolve)
            : key === 'paste' ? this.paste(view, args)
            : key === 'split_merge' ? this.splitMerge(view, args, resolve)
            : tool ? tool.run(store, args, resolve) : this.unknownTool(key);
          if (key === 'point') points.push(objects[0].id);
          if (step.as !== undefined) {
            const names = Array.isArray(step.as) ? step.as : [step.as];
            if (names.length !== objects.length || !names.length) throw new AgentError('alias_result', 'as 的别名数量必须与返回对象数相同');
            names.forEach((name, index) => {
              const alias = string(name, 'as', 60), object = objects[index];
              if (working.has(alias)) throw new AgentError('duplicate_alias', `步骤别名已存在：${alias}`);
              const ref = this.reference(object);
              byReference.set(ref, object);
              working.set(alias, ref);
            });
          }
          affected += count ?? objects.length;
        }
        flush();
      });
    } catch (error) {
      view.setSel(oldSel);
      const reason = failure(error).error;
      throw new AgentError(reason.code, reason.message, { step: stepIndex });
    }
    view.invalidate();
    for (const [key, value] of working) aliases.set(key, value);
    return { affected };
  }

  private mark(view: DocView, args: Parameters, resolve: (reference: unknown) => Obj) {
    const kind = choice(args.kind, 'kind', ['center', 'mirror', 'vector', 'angle', 'ratio', 'distance', 'system'] as const);
    const ids = targets(args.objects, 'objects', resolve), [a, b, c] = ids;
    const shapes = ids.map(id => view.store.results.get(id)?.shape), [first] = shapes;
    const points = shapes.every(shape => shape?.k === 'pt');
    const segments = shapes.every(shape => shape?.k === 'line' && shape.s.ext === 'segment');
    const numeric = first?.k === 'num' && Number.isFinite(first.q.v) ? first.q : undefined;
    const marks = view.marks;
    if (kind === 'center' && ids.length === 1 && points) marks.center = a;
    else if (kind === 'mirror' && ids.length === 1 && first?.k === 'line') marks.mirror = a;
    else if (kind === 'vector' && ids.length === 2 && points) {
      marks.vector = [a, b];
      marks.translationMode = 'vector';
    } else if (kind === 'angle' && ids.length === 3 && points) marks.angle = [a, b, c];
    else if (kind === 'angle' && ids.length === 1 && numeric?.u === 'angle') marks.angle = { m: a };
    else if (kind === 'ratio' && ids.length === 3 && points) marks.ratio = { pts: [a, b, c] };
    else if (kind === 'ratio' && ids.length === 2 && segments) marks.ratio = { segs: [a, b] };
    else if (kind === 'ratio' && ids.length === 1 && numeric?.u === 'none') marks.ratio = { m: a };
    else if (kind === 'distance' && ids.length === 1 && numeric?.u === 'distance') {
      marks.distance = a;
      delete marks.rectDistances;
    } else if (kind === 'system' && ids.length === 1 && first?.k === 'sys') {
      const system = view.store.get(a)?.def;
      if (system?.k !== 'sys') throw new AgentError('invalid_geometry', '应引用一个坐标系');
      view.store.markCoordinateSystem(a);
      marks.center = system.origin;
    } else throw new AgentError('invalid_geometry', '对象数量、类型或单位不符合标记要求');
    view.invalidate();
  }

  private transaction(view: DocView, label: string, edit: () => void) {
    const store = view.store, previous = store.doc;
    if (store.protectedReason) throw new AgentError('read_only', store.protectedReason);
    const toolsBefore = previous.tools?.slice() ?? [];
    const references = new Map<number, Map<number, string>>();
    for (const page of previous.pages) {
      const issued = new Map<number, string>();
      for (const object of page.objects) {
        const ref = this.references.get(object);
        if (ref) issued.set(object.id, ref);
      }
      if (issued.size) references.set(store.pageKey(page), issued);
    }
    try { store.run(`Agent ${label}`, edit); }
    catch (error) {
      // Store 回滚会重建整份文档。页内编号可重复，失败组新建的对象也不能继承旧引用。
      if (previous !== store.doc) {
        for (const page of store.doc.pages) {
          const issued = references.get(store.pageKey(page));
          if (!issued) continue;
          for (const object of page.objects) {
            const ref = issued.get(object.id);
            if (ref) this.references.set(object, ref);
          }
        }
        this.custom.restoreKeys(toolsBefore, store.doc.tools ?? []);
      }
      throw error;
    }
  }

  private unknownTool(key: string): never { throw new AgentError('tool_not_found', `未知工具 ${key}`); }

  private paste(view: DocView, args: Parameters): StepResult {
    const clip = this.clips.get(string(args.clip, 'clip', 80));
    if (!clip || clip.expiresAt < Date.now()) throw new AgentError('clip_expired', '复制的对象已失效，请重新复制');
    const delta = args.dx === undefined && args.dy === undefined ? undefined : {
      x: number(args.dx, 'dx', -1e9, 1e9), y: number(args.dy, 'dy', -1e9, 1e9),
    };
    return { objects: pasteObjects(view.store, view.agentId, clip.contents, delta) };
  }

  private splitMerge(view: DocView, args: Parameters, resolve: (input: unknown) => Obj) {
    const sel = analyseSelection(view.store, targets(args.objects, 'objects', resolve)), shift = args.variant === 'definition_or_text';
    if (!canSplitMerge(view.store, sel, shift)) throw new AgentError('invalid_geometry', '所给对象不能执行分离或合并');
    this.app.splitMerge(view, sel, shift);
    return { objects: [], affected: sel.n };
  }

  private documents(params: Parameters) {
    return paginate(this.app.docs, params, view => ({
      document: view.agentId, name: view.store.doc.name.slice(0, 256), path: view.path,
      active: view === this.app.active, dirty: view.store.dirty, page: view.store.pageKey(view.store.page),
      pageCount: view.store.doc.pages.length, protected: !!view.store.protectedReason, controlled: view.agentLocked,
    }));
  }

  private run(method: string, params: Parameters): unknown {
    if (this.stopping) throw new AgentError('busy', '后台实例正在退出');
    if (method === 'stop') {
      if (!this.background) throw new AgentError('not_background', '请从桌面关闭普通窗口');
      if (this.opening || this.app.docs.some(view => view.agentLocked || this.app.agentBusy(view))) {
        throw new AgentError('busy', '请等待课件操作完成并释放编辑租约');
      }
      if (this.app.docs.some(view => view.store.dirty)) {
        throw new AgentError('unsaved_changes', '请先保存课件或显式放弃修改');
      }
      this.stopping = true;
      return { stopped: true };
    }
    if (method === 'documents') return this.documents(params);
    if (method === 'job') return this.jobs.lookup(string(params.document, 'document', 160), params);
    if (method === 'new') return { document: this.app.newDocument(false).agentId };
    if (method === 'open') {
      const path = string(params.path, 'path', 32767);
      this.opening++;
      return this.app.openFile(path, true).catch(error => {
        throw new AgentError('open_failed', failure(error).error.message);
      }).then(view => {
        if (!view) throw new AgentError('open_failed', '无法打开该课件');
        return { document: view.agentId, path: view.path };
      }).finally(() => { this.opening--; });
    }
    const view = this.view(params);
    if (method === 'acquire') return this.leases.acquire(view, params.ttl);
    if (method === 'renew') return this.leases.renew(view, params.lease, params.ttl);
    if (method === 'release') {
      this.leases.require(view, params.lease);
      this.leases.revoke(view);
      return { released: !view.agentLocked };
    }
    if (['execute', 'resume', 'cancel'].includes(method)) return this.jobs.handle(view, method, params);
    if (method === 'tools') {
      const query = params.query === undefined ? '' : string(params.query, 'query', 100).toLowerCase();
      const builtIn = [...tools, ...Object.entries(standalone)].map(([id, tool]) => ({ id, name: tool.name, source: 'built_in' }));
      const custom = [...this.custom.list(view.store)].map(({ id, name, source }) => ({ id, name, source }));
      const matches = [...builtIn, ...custom].filter(tool => tool.id.includes(query) || tool.name.toLowerCase().includes(query));
      return paginate(matches, params, ({ id, name, source }) => ({ id, name: name.slice(0, 160), source }));
    }
    if (method === 'tool') {
      const id = string(params.id, 'id', 80), tool = tools.get(id) ?? (Object.hasOwn(standalone, id) ? standalone[id as keyof typeof standalone] : undefined);
      if (id.startsWith('custom-')) return this.custom.describe(view.store, id);
      if (!tool) throw new AgentError('tool_not_found', `未知工具 ${id}`);
      const singleStep = Object.hasOwn(standalone, id) && !['create_tool', 'paste', 'split_merge'].includes(id);
      return { id, name: tool.name, ...s.describe(tool.inputSchema, singleStep) };
    }
    if (method === 'pages') return paginate(view.store.doc.pages, params, page => ({
      page: view.store.pageKey(page), name: page.name.slice(0, 256), active: view.store.page === page, objects: page.objects.length,
    }));
    const page = this.page(view, params);
    if (method === 'copy') {
      if (page !== view.store.page) throw new AgentError('view_not_ready', '请先切换到要复制的页面');
      const ids = targets(params.objects, 'objects', ref => this.readReference(page, ref));
      const contents = copyObjects(view.store, view.agentId, ids), clip = crypto.randomUUID();
      const expiresAt = Date.now() + 10 * 60 * 1000;
      this.clips.set(clip, { contents, expiresAt });
      if (this.clips.size > 8) this.clips.delete(this.clips.keys().next().value!);
      return { clip, expiresAt, selected: new Set(ids).size, included: contents.objs.length };
    }
    if (params.revision !== undefined && params.revision !== view.store.revision) throw new AgentError('document_changed', '课件在分页期间已改变，请重新查询');
    if (method === 'summary') {
      const byKind: Record<string, number> = {};
      for (const obj of page.objects) byKind[obj.def.k] = (byKind[obj.def.k] ?? 0) + 1;
      return { document: view.agentId, page: view.store.pageKey(page), active: view === this.app.active,
        name: page.name.slice(0, 256), objectCount: page.objects.length, byKind, dirty: view.store.dirty, revision: view.store.revision,
        generated: page === view.store.page ? generatedCounts(view.store) : undefined,
        view: page === view.store.page ? { bounds: view.viewRect(), tool: view.tool, selected: view.sel.length, motion: this.app.anim.targets.some(target => target.view === view) } : undefined,
        interactionBusy: view.interactionBusy, dialogOpen: this.app.dlg.open, canUndo: view.store.canUndo, canRedo: view.store.canRedo };
    }
    if (method === 'transforms') return paginate(page.transforms ?? [], params, transform => ({ name: transform.name.slice(0, 120), source: transform.src, image: transform.img }));
    if (method === 'hit') {
      if (page !== view.store.page) throw new AgentError('view_not_ready', '请先切换到要命中的页面');
      const position = { x: number(params.x, 'x', -1e9, 1e9), y: number(params.y, 'y', -1e9, 1e9) };
      const ids = hitAll(page, view.store.results, position, view.power);
      return paginate(ids, params, id => this.object(view, page, view.store.get(id)!));
    }
    if (method === 'objects') {
      const kind = params.kind === undefined ? undefined : string(params.kind, 'kind', 60);
      const label = params.label === undefined ? undefined : string(params.label, 'label', 256);
      const id = params.id === undefined ? undefined : number(params.id, 'id', 1, Number.MAX_SAFE_INTEGER, true);
      const bounds = params.region === undefined ? undefined : rect(params.region);
      if (bounds && page !== view.store.page) throw new AgentError('view_not_ready', '请先切换到要按区域筛选的页面');
      const base = page.objects.filter(obj => (id === undefined || obj.id === id) && (!kind || obj.def.k === kind) && (!label || obj.label === label));
      const source = bounds ? base.filter(obj => {
        const shape = view.store.results.get(obj.id)?.shape;
        return !!shape && shapeHitsRect(obj, shape, bounds);
      }) : base;
      const selection = new Set(view.sel);
      const project = fieldProjection<ReturnType<AgentService['object']>>(params.fields, ['ref', 'id', 'kind', 'class', 'label', 'hidden', 'selected', 'status', 'value']);
      return { revision: view.store.revision, ...paginate(source, params, obj => project(this.object(view, page, obj, selection))) };
    }
    if (method === 'distance') {
      if (page !== view.store.page) throw new AgentError('view_not_ready', '请先切换到要查询的页面');
      const point = (ref: unknown) => view.store.results.get(this.readReference(page, ref).id)?.shape;
      const a = point(params.a), b = point(params.b);
      if (a?.k !== 'pt' || b?.k !== 'pt') throw new AgentError('invalid_geometry', '两项都须为已定义的点');
      return { distance: dist(a.p, b.p), unit: 'page-px' };
    }
    if (method === 'object' || method === 'generated') {
      const obj = this.readReference(page, params.ref);
      if (method === 'generated') {
        if (page !== view.store.page) throw new AgentError('view_not_ready', '请先切换到要查询的页面');
        return generated(view.store, obj, params);
      }
      const { def } = obj;
      let definition: object = { k: def.k, truncated: true };
      if (def.k === 'image') {
        const { data, ...metadata } = def;
        definition = { ...metadata, encodedLength: data.length };
      } else if ((def.k !== 'table' || def.rows.length < 100) && (def.k !== 'stroke' || def.pts.length < 100) && bytes(def) < textBudget / 2) definition = def;
      const parentIds = parentsOf(def), parents = new Set(parentIds.slice(0, 100));
      const links = [...parents].flatMap(id => {
        const candidate = page.objects.find(object => object.id === id);
        return candidate ? [{ id, ref: this.reference(candidate) }] : [];
      });
      return { ...this.object(view, page, obj), definition, parentCount: parentIds.length, parents: links };
    }
    if (method === 'screenshot') {
      if (page !== view.store.page) throw new AgentError('view_not_ready', '请指定课件当前显示的页面');
      const maxSize = params.maxSize === undefined ? 900 : number(params.maxSize, 'maxSize', 64, 1200, true);
      const coordinates = params.region === undefined ? undefined : rect(params.region);
      const shot = view.captureCanvas(maxSize, coordinates);
      if (!shot) throw new AgentError('view_not_ready', '该画布尚无可用视口，或截图区域不在视口内');
      return { document: view.agentId, page: view.store.pageKey(page), ...shot };
    }
    throw new AgentError('method_not_found', '没有找到这个 Agent 接口方法');
  }
}
