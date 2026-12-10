import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentService } from '../src/agent/service';
import type { App } from '../src/app';
import type { Marks } from '../src/core/construct';
import { Store } from '../src/core/store';

function document() {
  const store = new Store(), document = '课件';
  const marks: Marks = {};
  const view = { store, marks, agentId: document, agentLocked: false, agentControlEpoch: 0, sel: [],
    switchPage: (index: number) => store.switchPage(index), setSel: vi.fn(), invalidate: vi.fn() };
  const app = {
    docs: [view], active: view, anim: { stopView: vi.fn() }, refresh: vi.fn(), agentBusy: () => false,
    openFile: async () => { throw new Error('文件不存在'); },
    saveAgentDocument: async () => { throw new Error('目录不存在'); },
  };
  const service = new AgentService(app as unknown as App);
  const call = (method: string, params: Record<string, unknown> = {}) => service.dispatch(method, { document, ...params });
  async function edit() {
    const grant = await call('acquire') as { result: { lease: string } };
    const lease = grant.result.lease;
    return {
      execute: (id: string, steps: object[], page?: number) => call('execute', { lease, id, groups: [{ steps, page }] }),
      release: () => call('release', { lease }),
    };
  }
  return { store, marks, call, edit };
}

describe('Agent 执行组', () => {
  beforeEach(() => { vi.stubGlobal('window', { setTimeout, clearTimeout }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('无效标记不会覆盖有效标记或返回成功', async () => {
    const { store, marks, call, edit } = document();
    const a = store.add({ k: 'free', x: 0, y: 0 });
    const b = store.add({ k: 'free', x: 100, y: 0 });
    store.add({ k: 'seg', a: a.id, b: b.id });
    const read = await call('objects') as { result: { items: { ref: string }[] } };
    const [root, end, segment] = read.result.items.map(item => item.ref);
    const { execute, release } = await edit();
    try {
      const mark = (kind: string, objects: string[]) => ({ tool: 'mark', args: { kind, objects } });
      await expect(execute('有效向量', [mark('vector', [root, end])])).resolves.toMatchObject({ result: { state: 'succeeded' } });
      await expect(execute('缺失终点', [mark('vector', [root])])).resolves.toMatchObject({ result: { state: 'paused', error: { code: 'invalid_geometry' } } });
      await expect(execute('线段不能作中心', [mark('center', [segment])])).resolves.toMatchObject({ result: { state: 'paused', error: { code: 'invalid_geometry' } } });
      await expect(execute('点不能作镜面', [mark('mirror', [root])])).resolves.toMatchObject({ result: { state: 'paused', error: { code: 'invalid_geometry' } } });
      expect(marks).toEqual({ vector: [a.id, b.id], translationMode: 'vector' });
    } finally { await release(); }
  });

  it('查询非活动页时按该页上的原象报告变换类型', async () => {
    const { store, call } = document();
    const a = store.add({ k: 'free', x: 0, y: 0 });
    const b = store.add({ k: 'free', x: 100, y: 0 });
    const line = store.add({ k: 'seg', a: a.id, b: b.id });
    const image = store.add({ k: 'translate', src: line.id, by: { mode: 'rect', dx: 0, dy: 0, dxPx: 20, dyPx: 10 } });
    const page = store.pageKey(store.page);
    store.addPage(false);
    await expect(call('objects', { page, id: image.id })).resolves.toMatchObject({
      result: { items: [{ kind: 'translate', class: 'straight' }] },
    });
  });

  it('跨页组失败后恢复此前的页面及两页对象', async () => {
    const { store, edit } = document();
    store.add({ k: 'free', x: 1, y: 2 });
    store.addPage(false);
    store.add({ k: 'free', x: 3, y: 4 });
    const second = store.pageKey(store.page);
    store.switchPage(0);
    const { execute, release } = await edit();
    try {
      await expect(execute('跨页失败', [
        { tool: 'point', args: { x: 20, y: 30 } },
        { tool: 'point', args: { x: 20, y: '无效坐标' } },
      ], second)).resolves.toMatchObject({ result: { state: 'paused', error: { detail: { step: 2 } } } });
      expect(store.doc.current).toBe(0);
      expect(store.doc.pages.map(page => page.objects.map(object => object.def))).toEqual([
        [{ k: 'free', x: 1, y: 2 }], [{ k: 'free', x: 3, y: 4 }],
      ]);
    } finally { await release(); }
  });

  it('对只读和文件失败返回对应的错误码', async () => {
    const { store, call, edit } = document();
    store.protectedReason = '测试只读课件';
    const { execute, release } = await edit();
    try {
      await expect(execute('只读背景', [{ tool: 'document_options', args: { background: '#ffffff' } }]))
        .resolves.toMatchObject({ result: { state: 'paused', error: { code: 'read_only' } } });
      await expect(execute('只读页名', [{ tool: 'page_rename', args: { name: '改名' } }]))
        .resolves.toMatchObject({ result: { state: 'paused', error: { code: 'read_only' } } });
      await expect(execute('目标目录不存在', [{ tool: 'save', args: { path: '另存.ngsp' } }]))
        .resolves.toMatchObject({ result: { state: 'paused', error: { code: 'save_failed', message: '目录不存在' } } });
      await expect(call('open', { path: '不存在.gsp' })).resolves.toMatchObject({ ok: false, error: { code: 'open_failed', message: '文件不存在' } });
    } finally { await release(); }
  });
});
