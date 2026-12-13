/** 用正式 CLI 在普通桌面实例逐个应用已收录工具。原版工具只读，夹具只写系统临时目录。 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeFile, encodeNgsp } from '../../src/gsp/codec';
import { loadToolFile, resolveTool } from '../../src/toolkit';
import { applyTool } from '../../src/core/tooling';
import { newDoc, type Def } from '../../src/core/model';
import { Store } from '../../src/core/store';
import { toolInputFixture } from '../compat/tool-input-fixture';

const exe = resolve(process.argv[2] ?? 'src-tauri/target/release/new-gsp.exe');
const folder = resolve(process.argv[3] ?? '../sketchpad5/Tool Folder');
const cli = join(dirname(exe), 'new-gsp-agent.exe');
const dir = mkdtempSync(join(tmpdir(), 'newgsp-agent-tool-library-'));
const env = { ...process.env, LOCALAPPDATA: join(dir, 'local'), NEW_GSP_TEST_RECOVERY_DIR: join(dir, 'recovery'),
  WEBVIEW2_USER_DATA_FOLDER: join(dir, 'profile'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '', NEW_GSP_TEST_UI: '' };

interface Entry { id: string; source: string; name: string }
interface Pick { id: number; ref: string; status?: string; kind: string }

function geometryEqual(actual: unknown, expected: unknown, path: string): void {
  if (typeof actual === 'number' && typeof expected === 'number' && (!Number.isInteger(actual) || !Number.isInteger(expected))) {
    // 本机 Node 与 WebView2 的数学函数可能相差几个末位。对象编号和分支等整数仍精确比较。
    const tolerance = 1e-10 * Math.max(1, Math.abs(actual), Math.abs(expected));
    assert(Math.abs(actual - expected) <= tolerance, `${path}：${actual} 与 ${expected}`);
    return;
  }
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object') {
    const a = Object.entries(actual).filter(([, value]) => value !== undefined), b = Object.entries(expected).filter(([, value]) => value !== undefined);
    assert.equal(Array.isArray(actual), Array.isArray(expected), path);
    assert.deepEqual(a.map(row => row[0]).sort(), b.map(row => row[0]).sort(), path);
    const values = new Map(b);
    for (const [key, value] of a) geometryEqual(value, values.get(key), `${path}.${key}`);
    return;
  }
  assert.equal(actual, expected, path);
}

const entries = readdirSync(folder).filter(name => /\.gsp$/i.test(name)).sort().flatMap(name => {
  const group = loadToolFile(name, readFileSync(join(folder, name)));
  return group?.tools.map(ref => ({ ref, display: `${group.name}/${ref.name}` })) ?? [];
});

function command(args: string[], kwargs?: object) {
  const result = spawnSync(cli, kwargs ? [...args, '-'] : args, { env, windowsHide: true, encoding: 'utf8',
    input: kwargs && JSON.stringify(kwargs), timeout: 60_000 });
  if (result.error) throw result.error;
  const reply = JSON.parse(result.stdout);
  assert(reply.ok, JSON.stringify(reply));
  return reply.result;
}

const child = spawn(exe, [], { env, stdio: 'ignore', windowsHide: true });
const blocked: string[] = [];
let done = 0;
try {
  let instance: string | undefined;
  for (let wait = 0; wait < 120 && child.exitCode === null && !instance; wait++) {
    instance = command(['instances']).items.find((item: { pid: number }) => item.pid === child.pid)?.instance;
    if (!instance) await delay(100);
  }
  assert(instance, '普通启动没有公布 Agent 实例');
  const call = (method: string, params: object = {}) => command(['call', instance, method], params);
  function all<T>(method: string, params: object) {
    let offset: number | undefined = 0;
    const result: T[] = [];
    do {
      const page = call(method, { ...params, offset, limit: 100 });
      result.push(...page.items);
      offset = page.next;
    } while (offset !== undefined);
    return result;
  }
  for (let cursor = 0; cursor < entries.length; cursor += 15) {
    const fixture = newDoc(`工具样本 ${cursor + 1}`);
    fixture.pages = [];
    fixture.tools = [];
    const expected: { name: string; picks: number[]; tool: ReturnType<typeof resolveTool> }[] = [];
    for (const { ref, display } of entries.slice(cursor, cursor + 15)) {
      const tool = resolveTool(ref);
      if (tool.blocked) { blocked.push(`${display}：${tool.blocked}`); continue; }
      const { st, picks } = toolInputFixture(tool);
      const page = structuredClone(st.page);
      page.name = String(fixture.pages.length + 1);
      fixture.pages.push(page);
      fixture.tools.push(ref.embedded);
      expected.push({ name: display, picks, tool });
    }
    if (!fixture.pages.length) continue;
    const file = join(dir, `工具样本-${cursor + 1}.ngsp`);
    writeFileSync(file, encodeNgsp(fixture));
    const { document } = call('open', { path: file }), { lease } = call('acquire', { document, ttl: 300 });
    const pages = all<{ page: number }>('pages', { document });
    const tools = all<Entry>('tools', { document }).filter(tool => tool.source === 'document');
    assert.equal(tools.length, expected.length);
    const expectedGeometry: Def[][] = [];
    for (const [i, checked] of expected.entries()) {
      const page = pages[i].page, tool = tools[i];
      const before = new Map(all<Pick>('objects', { document, page }).map(obj => [obj.id, obj.ref]));
      const inputs = checked.picks.map(id => {
        const ref = before.get(id);
        assert(ref, `${checked.name} 缺少前提 ${id}`);
        return ref;
      });
      const result = call('execute', { document, lease, id: `tool-${cursor}-${i}`,
        groups: [{ page, steps: [{ tool: tool.id, args: { inputs, seed: 123456789 } }] }] });
      assert.equal(result.state, 'succeeded', `${checked.name}：${JSON.stringify(result.error)}`);
      const after = all<Pick>('objects', { document, page });
      const bounds = call('summary', { document, page }).view.bounds;
      const control = new Store({ ...newDoc(), pages: [structuredClone(fixture.pages[i])] });
      // 在直线或射线上建立的随机点依赖作图视口，基准使用桌面返回的同一块区域。
      control.setView(bounds);
      let seed = 123456789;
      control.run(checked.name, () => applyTool(control, checked.tool, checked.picks, () => ({ x: 20, y: 200 }), {
        random: () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32),
      }));
      expectedGeometry.push(control.page.objects.map(obj => obj.def));
      assert.equal(after.length, control.page.objects.length, checked.name);
      assert(!after.some(obj => obj.kind === 'unknown' || obj.status === 'unsupported' || obj.status === 'missing'), checked.name);
      done++;
    }
    const output = join(dir, `工具结果-${cursor + 1}.ngsp`);
    const closed = call('execute', { document, lease, id: `tool-${cursor}-close`, groups: [
      { steps: [{ tool: 'save', args: { path: output } }] }, { steps: [{ tool: 'close' }] },
    ] });
    assert.equal(closed.state, 'succeeded');
    const saved = decodeFile(readFileSync(output), output).doc;
    for (const [i, checked] of expected.entries()) geometryEqual(saved.pages[i].objects.map(obj => obj.def), expectedGeometry[i], checked.name);
    console.log(`已通过 ${done} 个工具，发现界面标记受限 ${blocked.length} 个`);
  }
  console.log(JSON.stringify({ executed: done, blocked, total: entries.length }));
  assert.equal(done + blocked.length, entries.length);
} finally {
  if (child.pid && child.exitCode === null) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  const verified = resolve(dir);
  if (dirname(verified) === resolve(tmpdir()) && basename(verified).startsWith('newgsp-agent-tool-library-')) {
    await rm(verified, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }).catch(error => console.warn(String(error)));
  }
}
