/** 通过普通桌面启动验证 Agent 协议。使用临时课件，不依赖 WebView2 调试端口。 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser } from '@playwright/test';
import { newDoc, defaultStyle } from '../../src/core/model';
import { Store } from '../../src/core/store';
import { dist } from '../../src/core/geom';
import { decodeFile, encodeGsp, encodeNgsp, encodeToolBody } from '../../src/gsp/codec';
import { builtInFixture } from './agent-built-in-fixture';

const exe = resolve(process.argv[2] ?? 'src-tauri/target/release/new-gsp.exe');
const cli = join(dirname(exe), 'new-gsp-agent.exe');
const dir = mkdtempSync(join(tmpdir(), 'new-gsp-agent-smoke-'));
const checkUi = process.argv.includes('--ui');
const port = 9600 + process.pid % 100;
const input = join(dir, '临时三角形.ngsp');
const toolFile = join(dir, '内嵌工具.ngsp');
const legacyFile = join(dir, '旧格式课件.gsp');
const protectedFile = join(dir, '带未识别记录的旧格式.gsp');
const saved = join(dir, '输出副本.ngsp');
const doc = newDoc('临时三角形');
const def = { k: 'free', x: 120, y: 140 } as const;
doc.pages[0].objects.push({ id: 1, def, style: defaultStyle(def), hidden: false, label: 'A', labelShown: true });
doc.pages[0].nextId = 2;
writeFileSync(input, encodeNgsp(doc));
const withTool = structuredClone(doc);
const segment = { k: 'seg', a: 1, b: 2 } as const;
const toolObjects = [doc.pages[0].objects[0], { ...doc.pages[0].objects[0], id: 2, def: { k: 'free', x: 240, y: 140 } as const, label: 'B' },
  { id: 3, def: segment, style: defaultStyle(segment), hidden: false, labelShown: false }];
withTool.tools = [encodeToolBody(toolObjects, '两点画边', [1, 2])];
writeFileSync(toolFile, encodeNgsp(withTool));
const legacyBytes = Buffer.from(encodeGsp(doc));
writeFileSync(legacyFile, legacyBytes);
const metadata = Buffer.alloc(12);
metadata.writeUInt32LE(4, 0);
metadata.writeUInt32LE(9008, 4);
metadata.writeUInt32LE(42, 8);
const protectedBytes = Buffer.concat([legacyBytes.subarray(0, -8), metadata, legacyBytes.subarray(-8)]);
writeFileSync(protectedFile, protectedBytes);

const env = { ...process.env, LOCALAPPDATA: join(dir, 'local'), NEW_GSP_TEST_RECOVERY_DIR: join(dir, 'recovery'),
  WEBVIEW2_USER_DATA_FOLDER: join(dir, 'profile'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: checkUi ? `--remote-debugging-port=${port}` : '',
  NEW_GSP_TEST_UI: checkUi ? '1' : '' };
const launch = () => spawn(exe, [input], { env, windowsHide: true, stdio: 'ignore' });
let app = launch();
const mcp = spawn(cli, ['mcp'], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
let id = 0;

async function rpc(method: string, params: object = {}) {
  const requestId = ++id;
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }) + '\n');
  const result = await Promise.race([lines.next(), delay(6000, undefined, { ref: false })]);
  assert(result?.value, `没有收到 MCP ${method} 响应`);
  const msg = JSON.parse(result.value);
  assert.equal(msg.id, requestId);
  assert(!msg.error, JSON.stringify(msg.error));
  return msg.result;
}

function response(args: string[], params?: object) {
  const result = spawnSync(cli, params ? [...args, '-'] : args, {
    env, windowsHide: true, encoding: 'utf8', input: params && JSON.stringify(params), timeout: 60_000, maxBuffer: 2_000_000,
  });
  if (result.error) throw result.error;
  const reply = JSON.parse(result.stdout);
  assert.equal(result.status, reply.ok ? 0 : reply.result ? 2 : 1, result.stdout);
  return reply;
}

function command(args: string[], params?: object) {
  const reply = response(args, params);
  assert(reply.ok, JSON.stringify(reply));
  return reply.result;
}

async function desktopWindow() {
  let browser: Browser | undefined;
  for (let i = 0; i < 50 && !browser; i++) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 300 }); }
    catch { await delay(100); }
  }
  assert(browser, '桌面交互夹具没有启动');
  return browser.contexts()[0].pages()[0];
}

try {
  assert.equal((await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'desktop-smoke', version: '1' } })).protocolVersion, '2025-11-25');
  mcp.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const directory = await rpc('tools/list');
  assert.deepEqual(command(['methods']), directory);
  const methodSchemas = new Map<string, { required: string[]; examples?: object[] }>();
  for (const entry of directory.tools) {
    for (const branch of entry.inputSchema.oneOf ?? []) {
      methodSchemas.set(branch.properties.method.const, branch.properties.params);
    }
  }
  for (const method of ['acquire', 'execute', 'resume', 'job']) {
    const schema = methodSchemas.get(method)!;
    assert(schema.examples?.length && schema.required.includes('document'), method);
    for (const example of schema.examples) assert(schema.required.every(field => Object.hasOwn(example, field)));
  }
  if (process.argv.includes('--background')) {
    const started = await rpc('tools/call', { name: 'gsp_start_background', arguments: {} });
    const reply = JSON.parse(started.content[0].text);
    assert(reply.ok && reply.result.background, JSON.stringify(reply));
    const instance = reply.result.instance;
    try {
      const document = command(['call', instance, 'new']).document;
      const summary = command(['call', instance, 'summary'], { document });
      assert.equal(summary.objectCount, 0);
    } finally {
      const stopped = await rpc('tools/call', {
        name: 'gsp_execute', arguments: { instance, method: 'stop', params: {} },
      });
      assert.equal(JSON.parse(stopped.content[0].text).result.stopped, true);
    }
    const output = join(dir, '后台撒针.gsp');
    const example = spawnSync('python', [resolve('tools/agent-buffon.py'), '--cli', cli, output], {
      env: { ...env, PYTHONIOENCODING: 'utf-8' }, windowsHide: true, encoding: 'utf8', timeout: 60_000,
    });
    assert.equal(example.status, 0, `${example.error ?? ''} ${example.stderr}`);
    const result = JSON.parse(example.stdout.trim().split('\n').at(-1)!);
    assert.equal(result.N, 500);
    assert.equal(result.h, 186);
    assert(Math.abs(result.pi - 600 / 186) < 1e-10);
    const decoded = decodeFile(readFileSync(output), output).doc;
    assert(decoded.pages[0].objects.some(obj => obj.def.k === 'iterpt'));
    console.log('通过 MCP 启停后台实例及 CLI 撒针示例。');
  }
  let instance: string | undefined;
  for (let i = 0; i < 120 && app.exitCode === null && !instance; i++) {
    instance = command(['instances']).items.find((item: { pid: number }) => item.pid === app.pid)?.instance;
    if (!instance) await delay(100);
  }
  assert(instance, '普通启动的新版没有公布 Agent 实例');
  const call = (method: string, params: object = {}) => command(['call', instance!, method], params);
  const stopped = (method: string, params: object) => {
    const reply = response(['call', instance!, method], params);
    assert.equal(reply.ok, false, JSON.stringify(reply));
    assert(reply.result && ['paused', 'cancelled'].includes(reply.result.state));
    return reply.result;
  };
  const mcpCall = async (name: string, method: string, params: object, expectError = false) => {
    const answer = await rpc('tools/call', { name, arguments: { instance, method, params } });
    const reply = JSON.parse(answer.content[0].text);
    assert.equal(answer.isError, expectError, JSON.stringify(reply));
    assert.equal(reply.ok, !expectError);
    if (expectError && reply.result?.error) assert.deepEqual(reply.error, reply.result.error);
    return reply;
  };
  let document: string | undefined;
  for (let i = 0; i < 120 && app.exitCode === null && !document; i++) {
    document = call('documents').items.find((item: { path?: string }) => item.path === input)?.document;
    if (!document) await delay(100);
  }
  assert(document, '没有发现通过启动参数打开的课件');
  const objects = call('objects', { document });
  assert.deepEqual(objects.items[0].value, { x: 120, y: 140 });
  const shot = await rpc('tools/call', { name: 'gsp_screenshot', arguments: { instance, method: 'screenshot', params: { document, maxSize: 320 } } });
  assert.equal(shot.isError, false, JSON.stringify(shot.content[0]));
  const meta = JSON.parse(shot.content[0].text).result;
  assert.equal(meta.document, document);
  assert(Math.max(meta.width, meta.height) <= 320);
  assert.match(shot.content[1].mimeType, /^image\/(png|jpeg)$/);
  assert(Buffer.from(shot.content[1].data, 'base64').length > 100);
  console.log('通过普通启动发现、CLI 读取和 MCP 画布截图。');

  const { lease } = call('acquire', { document });
  const ref = objects.items[0].ref;
  const plan = { document, lease, id: 'smoke-triangle', exports: ['B', 'side'], groups: [
    { label: '三角形边', steps: [
      { tool: 'point', args: { x: 240, y: 160 }, as: 'B' },
      { tool: 'seg', args: { a: ref, b: '$B' }, as: 'side' },
    ] },
    { label: '圆', steps: [
      { tool: 'midpoint', args: { segment: '$side' } },
      { tool: 'point', args: { x: '坏值', y: 200 } },
    ] },
    { label: '仅成功后保存', steps: [{ tool: 'save', args: { path: saved } }] },
  ] };
  const paused = stopped('execute', plan);
  assert.equal(paused.state, 'paused');
  assert.equal(paused.completed, 1);
  assert.equal(paused.error.detail.step, 2);
  assert.equal(call('summary', { document }).objectCount, 3);
  assert.equal(call('object', { document, ref }).label, 'A');
  assert(!existsSync(saved));
  assert.deepEqual(stopped('execute', plan), paused);
  const resumed = call('resume', { document, lease, id: plan.id, resumeId: '修正后', groups: [
    { label: '作圆', steps: [{ tool: 'midpoint', args: { segment: '$side' }, as: 'M' }, { tool: 'circle', args: { center: '$M', point: ref } }] },
    { steps: [{ tool: 'save', args: { path: saved } }] },
  ] });
  assert.equal(resumed.state, 'succeeded');
  assert.equal(resumed.saved.path, saved);
  assert.match(resumed.saved.revision, /^[a-f0-9]{64}$/);
  assert.equal(decodeFile(readFileSync(saved), saved).doc.pages[0].objects.length, 5);
  assert.equal(call('summary', { document }).objectCount, 5);
  const exists = stopped('execute', { document, lease, id: 'smoke-existing', groups: [{ steps: [{ tool: 'save', args: { path: saved } }] }] });
  assert.equal(exists.error.code, 'file_conflict');
  assert.equal(decodeFile(readFileSync(saved), saved).doc.pages[0].objects.length, 5);
  const fresh = call('new').document;
  assert.notEqual(fresh, document);
  assert.equal(call('documents').items.find((item: { active: boolean }) => item.active).document, document);
  const independent = call('acquire', { document: fresh }).lease;
  const backgroundJob = { document: fresh, lease: independent, id: 'smoke-cancellable' };
  const backgroundPlan = { ...backgroundJob, wait: false, groups: Array.from({ length: 100 }, (_, index) => ({
    steps: [{ tool: 'point', args: { x: index + 10, y: 60 } }],
  })) };
  const scheduled = call('execute', backgroundPlan);
  assert.equal(scheduled.state, 'running');
  let cancelled = call('cancel', backgroundJob);
  for (let i = 0; i < 20 && cancelled.state === 'running'; i++) { await delay(25); cancelled = call('job', backgroundJob); }
  assert.equal(cancelled.state, 'cancelled');
  assert.deepEqual(stopped('execute', backgroundPlan), cancelled);
  assert.equal((await mcpCall('gsp_execute', 'execute', backgroundPlan, true)).error.code, 'cancelled');
  assert.deepEqual((await mcpCall('gsp_execute', 'job', backgroundJob)).result, cancelled);
  assert(cancelled.completed < 100);
  assert.equal(call('summary', { document: fresh }).objectCount, cancelled.completed);
  assert.equal(call('release', { document: fresh, lease: independent }).released, true);
  assert.equal(call('release', { document, lease }).released, true);
  console.log('通过独占会话、跨步对象别名、分组回滚、断点续跑、异步取消和幂等重试。');

  const customDoc = call('open', { path: toolFile }).document;
  const customId = call('tools', { document: customDoc, query: '两点画边' }).items[0].id;
  assert.deepEqual(call('tool', { document: customDoc, id: customId }).inputs.map((input: { kind: string }) => input.kind), ['point', 'point']);
  const customLease = call('acquire', { document: customDoc }).lease;
  const customFirst = call('objects', { document: customDoc }).items[0].ref;
  const used = call('execute', { document: customDoc, lease: customLease, id: 'custom-tool', groups: [{ steps: [
    { tool: 'point', args: { x: 240, y: 180 }, as: 'B' }, { tool: customId, args: { inputs: [customFirst, '$B'] } },
  ] }] });
  assert.equal(used.state, 'succeeded', JSON.stringify(used));
  assert.equal(call('objects', { document: customDoc, kind: 'seg' }).items.length, 1);
  assert(call('release', { document: customDoc, lease: customLease }).released);
  console.log('通过内嵌工具发现、有序前提与桌面执行。');

  const legacy = call('open', { path: legacyFile }).document, legacyRef = call('objects', { document: legacy }).items[0].ref;
  const legacyLease = call('acquire', { document: legacy }).lease;
  const legacySave = call('execute', { document: legacy, lease: legacyLease, id: '旧格式保存', groups: [
    { steps: [{ tool: 'move_point', args: { point: legacyRef, x: 180, y: 190 } }] },
    { steps: [{ tool: 'save' }] },
  ] });
  assert.equal(legacySave.state, 'succeeded', JSON.stringify(legacySave));
  assert.equal(readFileSync(legacyFile).subarray(0, 4).toString(), 'GSP4');
  assert.deepEqual(decodeFile(readFileSync(legacyFile), legacyFile).doc.pages[0].objects[0].def, { k: 'free', x: 180, y: 190 });
  const paste = call('copy', { document: legacy, objects: [legacyRef] }).clip;
  const pasted = call('execute', { document: legacy, lease: legacyLease, id: '旧格式粘贴', groups: [{ steps: [{ tool: 'paste', args: { clip: paste } }] }] });
  assert.equal(pasted.state, 'succeeded');
  assert.equal(call('objects', { document: legacy }).items.length, 2);
  assert.equal(call('release', { document: legacy, lease: legacyLease }).released, true);
  console.log('通过 CLI 原版格式写回、读回和 Agent 专用对象复制粘贴。');

  const protectedDoc = call('open', { path: protectedFile }).document;
  const protectedRef = call('objects', { document: protectedDoc }).items[0].ref;
  const protectedLease = call('acquire', { document: protectedDoc }).lease;
  const shifted = call('execute', { document: protectedDoc, lease: protectedLease, id: '来源课件标签移位', groups: [
    { steps: [{ tool: 'label', args: { object: protectedRef, dx: 80 } }] }, { steps: [{ tool: 'save' }] },
  ] });
  assert.equal(shifted.state, 'succeeded');
  const stableBytes = readFileSync(protectedFile);
  assert(stableBytes.subarray(-20, -8).equals(metadata));
  assert.equal(decodeFile(stableBytes, protectedFile).doc.pages[0].objects[0].labelDx, 80);
  const protectedJob = { document: protectedDoc, lease: protectedLease, id: '源信息保护' };
  const denied = stopped('execute', { ...protectedJob, groups: [
    { steps: [{ tool: 'label', args: { object: protectedRef, label: '改写名称' } }] }, { steps: [{ tool: 'save' }] },
  ] });
  assert.equal(denied.state, 'paused', JSON.stringify(denied));
  assert.equal(denied.error.code, 'format_requires_ngsp');
  assert(readFileSync(protectedFile).equals(stableBytes));
  const fallback = join(dir, '保留编辑.ngsp');
  const fallbackSave = call('resume', { ...protectedJob, resumeId: '保留编辑', groups: [{ steps: [{ tool: 'save', args: { path: fallback } }] }] });
  assert.equal(fallbackSave.state, 'succeeded');
  const transferred = decodeFile(readFileSync(fallback), fallback).doc.pages[0].objects[0];
  assert.equal(transferred.labelDx, 80);
  assert.equal(transferred.label, '改写名称');
  assert(call('release', { document: protectedDoc, lease: protectedLease }).released);
  console.log('通过旧格式标签移位保留记录、标签改名触发来源保护和续跑转存 .ngsp。');

  if (process.argv.includes('--coverage')) {
    const oversized = spawnSync(cli, ['mcp'], {
      env, windowsHide: true, encoding: 'utf8', timeout: 6000,
      input: ' '.repeat(1024 * 1024) + '\n{"jsonrpc":"2.0","id":4,"method":"ping"}\n',
    });
    assert.equal(oversized.status, 0, String(oversized.error ?? oversized.stderr));
    const [badLine, nextLine] = oversized.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    assert.equal(badLine.error.code, -32700);
    assert.deepEqual(nextLine, { jsonrpc: '2.0', id: 4, result: {} });

    // 两页含相同页内编号。交叉使用 MCP 与 CLI，回滚后直接以原导出别名续跑。
    const multi = (await mcpCall('gsp_execute', 'new', {})).result.document;
    const grant = { document: multi, lease: (await mcpCall('gsp_session', 'acquire', { document: multi, ttl: 300 })).result.lease };
    const addPage = { ...grant, id: '加一页', groups: [{ steps: [{ tool: 'page_create' }] }] };
    assert.equal(call('execute', addPage).state, 'succeeded');
    const [first, second] = call('pages', { document: multi }).items.map((page: { page: number }) => page.page);
    const point = (x: number | string, y: number, as?: string) => ({ tool: 'point', args: { x, y }, as });
    const task = { ...grant, id: '跨页修正' };
    const initial = { ...task, exports: ['A', 'P', 'C', 'D'], groups: [
      { page: first, steps: [point(0, 0, 'A')] }, { page: second, steps: [point(42, 7, 'P')] },
      { steps: [{ tool: 'page_select', args: { page: first } }] },
      { page: second, steps: [{ tool: 'remove', args: { objects: ['$P'] } }, point('无效', 10)] },
    ] };
    const failure = (await mcpCall('gsp_execute', 'execute', initial, true)).result;
    assert.equal(failure.completed, 3);
    assert.equal(failure.error.detail.step, 2);
    assert.equal(call('summary', { document: multi }).page, first);
    assert.deepEqual(call('job', task), failure);
    assert.deepEqual(stopped('execute', initial), failure);
    for (const [page, ref] of [[first, failure.exports.A], [second, failure.exports.P]]) {
      const found = call('object', { document: multi, page, ref });
      assert.equal(found.id, 1);
    }
    assert.notEqual(failure.exports.A, failure.exports.P);
    const retry = { ...task, resumeId: '再次暂停', groups: [{ page: second, steps: [point('无效', 20)] }] };
    assert.deepEqual(stopped('resume', retry), (await mcpCall('gsp_execute', 'resume', retry, true)).result);
    const fixedPlan = { ...task, resumeId: '长度作圆', groups: [
      { page: second, steps: [{ tool: 'move_point', args: { point: '$P', x: 50, y: 9 } }] },
      { page: first, steps: [point(96, 0, 'B'), { tool: 'measure', as: 'D', args: { kind: 'distance', objects: ['$A', '$B'] } },
        { tool: 'calculate', as: 'twice', args: { expression: 'd+d', bindings: { d: '$D' } } },
        { tool: 'circle_by_radius', as: 'C', args: { center: '$A', radius: '$twice' } },
        { tool: 'move_point', args: { point: '$B', x: 192, y: 0 } }] },
      { steps: [{ tool: 'save', args: { path: join(dir, '跨页续跑.ngsp') } }] },
    ] };
    const fixed = (await mcpCall('gsp_execute', 'resume', fixedPlan)).result;
    assert.equal(fixed.state, 'succeeded');
    const reread = new Store(decodeFile(readFileSync(fixed.saved.path), fixed.saved.path).doc);
    const savedCircle = reread.page.objects.find(obj => obj.def.k === 'circle-seg')!;
    const savedShape = reread.results.get(savedCircle.id)?.shape;
    assert(savedShape?.k === 'circle' && Math.abs(savedShape.c.r - 384) < 1e-8);
    assert.deepEqual(reread.doc.pages[1].objects.map(object => object.def), [{ k: 'free', x: 50, y: 9 }]);
    assert.equal(call('object', { document: multi, page: second, ref: failure.exports.P }).definition.x, 50);
    assert(Math.abs(call('object', { document: multi, ref: fixed.exports.C }).value.r - 384) < 1e-8);
    const legacyRadius = call('execute', { ...grant, id: '距离半径旧拼法', exports: ['C'], groups: [
      { steps: [{ tool: 'circle_by_radius', as: 'C', args: { center: fixed.exports.A, segment: fixed.exports.D } }] },
    ] });
    assert(Math.abs(call('object', { document: multi, ref: legacyRadius.exports.C }).value.r - 192) < 1e-8);
    assert.deepEqual(call('resume', retry), fixed);

    const [, end] = call('objects', { document: multi, kind: 'free' }).items;
    const mark = (objects: string[]) => [{ steps: [{ tool: 'mark', args: { kind: 'vector', objects } }] }];
    assert.equal(call('execute', { ...grant, id: '标记向量', groups: mark([fixed.exports.A, end.ref]) }).state, 'succeeded');
    const invalidMark = await mcpCall('gsp_execute', 'execute', { ...grant, id: '缺少向量终点', groups: mark([fixed.exports.A]) }, true);
    assert.equal(invalidMark.error.code, 'invalid_geometry');
    const missingPath = join(dir, '不存在的目录', '课件.ngsp');
    assert.equal((await mcpCall('gsp_execute', 'open', { path: missingPath }, true)).error.code, 'open_failed');
    const cannotSave = stopped('execute', { ...grant, id: '不存在的保存目录', groups: [{ steps: [{ tool: 'save', args: { path: missingPath } }] }] });
    assert.equal(cannotSave.error.code, 'save_failed');

    const pageHistory = call('execute', { ...grant, id: '跨页重做选区', groups: [
      { page: second, steps: [point(70, 15)] },
      { steps: [{ tool: 'undo' }] },
      { steps: [{ tool: 'page_select', args: { page: first } }] },
      { steps: [{ tool: 'redo' }] },
    ] });
    assert.equal(pageHistory.state, 'succeeded');
    assert.equal(call('summary', { document: multi }).page, second);
    assert.deepEqual(call('objects', { document: multi }).items.filter((item: { selected: boolean }) => item.selected)
      .map((item: { value: object }) => item.value), [{ x: 70, y: 15 }]);

    const pathDoc = new Store(newDoc('定长路径点'));
    const from = pathDoc.add({ k: 'free', x: 0, y: 0 });
    const to = pathDoc.add({ k: 'free', x: 100, y: 0 });
    const path = pathDoc.add({ k: 'line', a: from.id, b: to.id });
    const slider = pathDoc.add({ k: 'onpath', path: path.id, abs: true, t: 30 });
    const pathFile = join(dir, '定长路径点.ngsp');
    writeFileSync(pathFile, encodeNgsp(pathDoc.doc));
    const pathID = call('open', { path: pathFile }).document;
    const pathLease = call('acquire', { document: pathID }).lease;
    const sliderRef = call('objects', { document: pathID, id: slider.id }).items[0].ref;
    const toRef = call('objects', { document: pathID, id: to.id }).items[0].ref;
    assert.equal(call('execute', { document: pathID, lease: pathLease, id: '重新投影已有路径点', groups: [
      { steps: [{ tool: 'move_point', args: { point: sliderRef, x: 50, y: 20 } }, { tool: 'move_point', args: { point: toRef, x: 200, y: 0 } }] },
      { steps: [{ tool: 'save' }] },
    ] }).state, 'succeeded');
    const pathReading = new Store(decodeFile(readFileSync(pathFile), pathFile).doc);
    assert.deepEqual(pathReading.get(slider.id)?.def, { k: 'onpath', path: path.id, abs: true, t: 50 });
    assert.deepEqual(pathReading.results.get(slider.id)?.shape, { k: 'pt', p: { x: 50, y: 0 } });
    assert(call('release', { document: pathID, lease: pathLease }).released);
    console.log('通过 MCP 超长行后的下一次请求、跨页失败回滚与重做选区、标记与开存错误码、定长路径点写回和读回。');

    const otherDoc = call('new').document;
    const otherGrant = { document: otherDoc, lease: call('acquire', { document: otherDoc, ttl: 300 }).lease };
    const oldest = { ...otherGrant, id: '首个加点', groups: [{ steps: [point(10, 20)] }] };
    const original = call('execute', oldest);
    for (let i = 0; i < 130; i++) {
      const receipt = call('execute', { ...grant, id: `清空选区-${i}`, groups: [{ steps: [{ tool: 'select', args: { objects: [] } }] }] });
      assert.equal(receipt.state, 'succeeded');
    }
    assert.deepEqual(call('job', oldest), original);
    assert.deepEqual(call('execute', oldest), original);
    assert.deepEqual((await mcpCall('gsp_execute', 'execute', oldest)).result, original);
    assert.equal((await mcpCall('gsp_read', 'summary', { document: otherDoc })).result.objectCount, 1);
    const conflict = { ...oldest, groups: [{ steps: [point(90, 20)] }] };
    assert.equal((await mcpCall('gsp_execute', 'execute', conflict, true)).error.code, 'job_conflict');
    assert.deepEqual(call('resume', fixedPlan), fixed);
    assert.deepEqual(call('resume', retry), fixed);
    await mcpCall('gsp_session', 'release', otherGrant);
    assert.equal(response(['call', instance!, 'execute'], oldest).error.code, 'lease_expired');
    call('release', grant);
    console.log('通过 CLI 与 MCP 的跨页引用、暂停与取消回执、动态半径、跨课件 130 次请求后的去重及续跑重试。');

    const target = call('new').document, { lease } = call('acquire', { document: target });
    const groups = builtInFixture();
    const receipt = call('execute', { document: target, lease, id: '内置命令覆盖', exports: ['E', 'iterImage', 'last'], groups });
    assert.equal(receipt.state, 'succeeded', JSON.stringify(receipt));
    assert.equal(receipt.completed, groups.length);
    const pages = call('pages', { document: target }).items;
    assert.equal(pages.length, 2);
    assert.equal(call('object', { document: target, page: pages[0].page, ref: receipt.exports.E }).hidden, true);
    const iteration = call('generated', { document: target, ref: receipt.exports.iterImage, depth: 8, fields: ['depth', 'value'] });
    assert.equal(iteration.items.length, 1);
    assert.equal(iteration.items[0].depth, 8);
    assert.deepEqual(call('object', { document: target, ref: receipt.exports.last }).value, iteration.items[0].value);
    const actions = new Set(groups.flatMap(group => group.steps.map(step => step.tool)));
    const apply = (tool: string, args: object = {}) => {
      const result = call('execute', { document: target, lease, id: `独立操作-${tool}`, groups: [{ steps: [{ tool, args }] }] });
      assert.equal(result.state, 'succeeded', JSON.stringify(result));
      actions.add(tool);
    };
    apply('page_rename', { page: pages[1].page, name: '新的页名' });
    apply('undo');
    assert.equal(call('pages', { document: target }).items[1].name, '迭代');
    apply('redo');
    assert.equal(call('pages', { document: target }).items[1].name, '新的页名');
    apply('page_select', { page: pages[0].page });
    assert(call('pages', { document: target }).items[0].active);
    apply('page_delete', { page: pages[1].page });
    assert.equal(call('pages', { document: target }).items.length, 1);
    actions.add('save'); // 前面的格式与另存夹具已执行并读回。
    actions.add('paste');
    const advertised = call('tools', { document: target, limit: 100 });
    assert.equal(advertised.next, undefined);
    const catalog = advertised.items.filter((item: { source: string }) => item.source === 'built_in');
    for (const item of catalog) {
      const detail = call('tool', { document: target, id: item.id });
      assert.equal(detail.id, item.id);
      assert.equal(detail.inputSchema.type, 'object');
      assert.equal(typeof detail.singleStep, 'boolean');
    }
    const rotation = (await mcpCall('gsp_tools', 'tool', { document: target, id: 'rotate' })).result;
    assert.deepEqual(rotation.inputSchema.oneOf.map((entry: { required: string[] }) => entry.required), [['degrees'], ['angle'], ['anglePoints']]);
    assert.equal(rotation.inputSchema.properties.degrees.type, 'number');
    assert.equal(call('tool', { document: target, id: 'save' }).singleStep, true);
    apply('close', { discard: true });
    const missing = catalog.filter((item: { id: string }) => !actions.has(item.id)).map((item: { id: string }) => item.id);
    assert.deepEqual(missing, []);
    console.log(`已运行 ${actions.size} 类内置命令，并核对按钮、迭代、分页和求值结果。`);
    const exampleOut = join(dir, '外接圆示例.ngsp');
    const example = spawnSync('pwsh.exe', ['-NoProfile', '-File', resolve('tools/agent-triangle.ps1'), '-Cli', cli, '-OutputPath', exampleOut], {
      env, windowsHide: true, encoding: 'utf8', timeout: 60_000,
    });
    assert.equal(example.status, 0, `${example.error ?? ''} ${example.stderr}`);
    const exampleDoc = new Store(decodeFile(readFileSync(exampleOut), exampleOut).doc);
    const circle = exampleDoc.page.objects.find(obj => obj.def.k === 'circle')!;
    const checkCircumcircle = () => {
      const result = exampleDoc.results.get(circle.id)?.shape;
      assert(result?.k === 'circle');
      for (let i = 1; i <= 3; i++) {
        const point = exampleDoc.results.get(i)?.shape;
        assert(point?.k === 'pt');
        assert(Math.abs(dist(point.p, result.c.c) - result.c.r) < 1e-8);
      }
    };
    checkCircumcircle();
    exampleDoc.moveFree(1, 125, 200);
    checkCircumcircle();
    console.log('已执行交付 PowerShell 示例，外接圆在移动顶点后仍经过三点。');
  }

  if (process.argv.includes('--bench')) {
    const steps = Array.from({ length: 24 }, (_, index) => ({ tool: 'point', args: { x: 25 + index * 11, y: 40 + index * 3 } }));
    const run = (batched: boolean) => {
      const target = call('new').document;
      const { lease } = call('acquire', { document: target });
      const iterations = batched ? [{ steps }] : steps.map(step => ({ steps: [step] }));
      const start = performance.now();
      let replyBytes = 0;
      for (const [i, group] of iterations.entries()) {
        const response = call('execute', { document: target, lease, id: `bench-${target}-${i}`, groups: [group] });
        assert.equal(response.state, 'succeeded');
        replyBytes += Buffer.byteLength(JSON.stringify({ ok: true, result: response }));
      }
      const ms = Math.round(performance.now() - start);
      const created = call('objects', { document: target, limit: 100 }).items.map((item: { value: object }) => item.value);
      return { created, calls: iterations.length, ms, replyBytes };
    };
    const separate = run(false), batch = run(true);
    assert.deepEqual(separate.created, batch.created);
    console.log(`相同的 ${batch.created.length} 个点：逐条 ${separate.calls} 次、${separate.ms} ms、${separate.replyBytes} 字节；批量 ${batch.calls} 次、${batch.ms} ms、${batch.replyBytes} 字节。`);
  }

  if (process.argv.includes('--heavy')) {
    const heavy = resolve('../sketchpad5/Samples/分形艺术/IFS-4_circles_limit_set__4.gsp');
    const opened = call('open', { path: heavy });
    const summary = call('summary', { document: opened.document });
    assert(summary.objectCount < 500);
    assert(summary.generated.evaluatedShapes > 100_000);
    assert(Buffer.byteLength(JSON.stringify(summary)) < 3000);
    const viaMcp = await rpc('tools/call', { name: 'gsp_read', arguments: { instance, method: 'summary', params: { document: opened.document } } });
    assert.equal(viaMcp.isError, false);
    const mcpText = viaMcp.content[0].text;
    assert(Buffer.byteLength(mcpText) < 3000);
    assert.deepEqual(JSON.parse(mcpText).result.generated, summary.generated);
    const candidates = call('objects', { document: opened.document, kind: 'iterimg', limit: 100 }).items;
    const image = candidates.sort((a: { value?: { items?: number } }, b: { value?: { items?: number } }) => (b.value?.items ?? 0) - (a.value?.items ?? 0))[0];
    assert(image.value.items > 1000);
    const subset = call('generated', { document: opened.document, ref: image.ref, limit: 8 });
    assert.equal(subset.items.length, 8);
    assert.equal(subset.next, 8);
    const next = call('generated', { document: opened.document, ref: image.ref, limit: 8, offset: subset.next });
    assert.notDeepEqual(next.items[0], subset.items[0]);
    assert(Number.isInteger(subset.items[0].depth));
    const chosenDepth = subset.items[0].depth;
    const layer = call('generated', { document: opened.document, ref: image.ref, depth: chosenDepth, limit: 16 });
    assert(layer.items.length > 0 && layer.items.every((item: { depth: number }) => item.depth === chosenDepth));
    const iteration = call('objects', { document: opened.document, kind: 'iterate', limit: 5 }).items[0].ref;
    const lease = call('acquire', { document: opened.document }).lease;
    const edit = call('execute', { document: opened.document, lease, id: '重型编辑', groups: [
      { steps: [{ tool: 'set_iteration_depth', args: { iteration, depth: 3 } }] },
    ] });
    assert.equal(edit.state, 'succeeded', JSON.stringify(edit));
    assert(Buffer.byteLength(JSON.stringify(edit)) < 2048);
    const undo = call('execute', { document: opened.document, lease, id: '重型撤销', groups: [{ steps: [{ tool: 'undo' }] }] });
    assert.equal(undo.state, 'succeeded', JSON.stringify(undo));
    assert.deepEqual(call('summary', { document: opened.document }).generated, summary.generated);
    assert(call('release', { document: opened.document, lease }).released);
    const capture = call('screenshot', { document: opened.document, maxSize: 320 });
    assert.equal(capture.document, opened.document);
    assert.equal(call('documents').items.find((item: { active: boolean }) => item.active).document, document);
    console.log(`通过重型迭代查询：${summary.generated.evaluatedShapes} 个图形，摘要 ${Buffer.byteLength(JSON.stringify(summary))} 字节。`);
  }

  if (checkUi) {
    const window = await desktopWindow();
    const scene = () => window.locator('.docwin.active canvas').last().boundingBox();
    const start = await scene();
    assert(start);
    await window.mouse.move(start.x + 120, start.y + 140);
    await window.mouse.down();
    await window.mouse.move(start.x + 152, start.y + 125, { steps: 8 });
    await window.mouse.up();
    assert.deepEqual(call('object', { document, ref }).value, { x: 152, y: 125 });
    assert(call('summary', { document }).dirty);
    const control = call('acquire', { document }).lease;
    const duplicate = response(['call', instance, 'acquire'], { document });
    assert.equal(duplicate.error.code, 'already_controlled');
    await window.getByRole('button', { name: 'Agent 正在编辑 · 接管' }).waitFor();
    await window.locator('.tool[data-group="point"]').click();
    await window.mouse.click(start.x + 380, start.y + 240);
    assert.equal(call('summary', { document }).objectCount, 5);
    await window.keyboard.press('Control+n');
    const other = call('documents').items.find((item: { active: boolean }) => item.active).document;
    assert.notEqual(other, document);
    const target = await scene();
    assert(target);
    await window.locator('.tool[data-group="point"]').click();
    await window.mouse.click(target.x + 380, target.y + 240);
    assert.equal(call('summary', { document: other }).objectCount, 1);
    const remote = call('execute', { document, lease: control, id: 'ui-background', groups: [{ steps: [{ tool: 'point', args: { x: 330, y: 125 } }] }] });
    assert.equal(remote.state, 'succeeded');
    await window.keyboard.press('Control+z');
    assert.equal(call('summary', { document: other }).objectCount, 0);
    assert.equal(call('summary', { document }).objectCount, 6);
    const a = call('screenshot', { document, maxSize: 320 }), b = call('screenshot', { document: other, maxSize: 320 });
    assert.notEqual(a.image.data, b.image.data, '同一窗口中 A 与 B 的截图应对应各自画布');
    await window.evaluate(document => {
      const app = (window as unknown as { __app: import('../../src/app').App }).__app;
      app.focusDoc(app.docs.find(view => view.agentId === document)!);
    }, document);
    await window.getByRole('button', { name: 'Agent 正在编辑 · 接管' }).click();
    assert.equal(response(['call', instance, 'renew'], { document, lease: control }).error.code, 'lease_expired');
    const abandoned = call('acquire', { document, ttl: 10 }).lease;
    await window.getByRole('button', { name: 'Agent 正在编辑 · 接管' }).waitFor({ state: 'hidden', timeout: 18000 });
    assert.equal(response(['call', instance, 'renew'], { document, lease: abandoned }).error.code, 'lease_expired');
    await window.getByRole('button', { name: 'Agent 控制已开启' }).click();
    await window.getByRole('button', { name: 'Agent 控制已关闭' }).waitFor();
    assert(!command(['instances']).items.some((entry: { instance: string }) => entry.instance === instance));
    await window.evaluate(async () => {
      await (globalThis as unknown as { __TAURI_INTERNALS__: { invoke: (method: string) => Promise<void> } }).__TAURI_INTERNALS__.invoke('exit_app');
    }).catch(() => undefined);
    for (let i = 0; i < 60 && app.exitCode === null; i++) await delay(100);
    assert.notEqual(app.exitCode, null, '测试实例迟迟没有退出');
    app = launch();
    const reopened = await desktopWindow();
    await reopened.getByRole('button', { name: 'Agent 控制已关闭' }).waitFor();
    assert.equal(command(['instances']).items.length, 0);
    // 强制退出的测试实例可能留下定时恢复快照。这里只处理本次临时课件。
    const recovery = reopened.getByRole('dialog').filter({ hasText: '上次新版没有正常关闭' });
    await recovery.waitFor({ state: 'visible', timeout: 1500 }).catch(() => undefined);
    if (await recovery.isVisible()) await recovery.getByRole('button', { name: '取消', exact: true }).click();
    await reopened.getByRole('button', { name: 'Agent 控制已关闭' }).click();
    await reopened.getByRole('button', { name: 'Agent 控制已开启' }).waitFor();
    assert.notEqual(command(['instances']).items[0].instance, instance);
    console.log('通过桌面实测：未保存坐标、编辑隔离、另一课件撤销、接管、会话到期和关闭状态持久化。');
  }
} finally {
  mcp.stdin.end();
  if (app.pid && app.exitCode === null) spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  const verified = resolve(dir);
  if (dirname(verified) === resolve(tmpdir()) && verified.includes('new-gsp-agent-smoke-')) {
    await rm(verified, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }).catch(error => {
      console.error('测试目录仍被 Windows 占用：', verified, String(error));
    });
  }
}
