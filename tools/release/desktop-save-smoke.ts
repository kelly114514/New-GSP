/** 本轮桌面保存冒烟：自制临时课件、独立恢复目录及 WebView2 配置；不操作原版、系统输入或剪贴板。
 * npx tsx tools/release/desktop-save-smoke.ts <release.exe> [--shell]
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { chromium } from '@playwright/test';
import { newDoc, defaultStyle } from '../../src/core/model';
import { decodeFile, encodeNgsp, encodeGsp } from '../../src/gsp/codec';

const exe = resolve(process.argv[2] ?? 'src-tauri/target/release/new-gsp.exe');
const shell = process.argv.includes('--shell');
const dir = mkdtempSync(join(tmpdir(), 'new-gsp-save-'));
const ngsp = join(dir, '中文启动.NGSP'), gsp = join(dir, '保留元数据.gsp'), dest = join(dir, '转存.ngsp');
const doc = newDoc('桌面保存');
const def = { k: 'free', x: 100, y: 100 } as const;
doc.pages[0].objects.push({ id: 1, def, style: defaultStyle(def), hidden: false, label: 'A', labelShown: true });
doc.pages[0].nextId = 2;
writeFileSync(ngsp, encodeNgsp(doc));
const plain = encodeGsp(doc), record = new Uint8Array(12), rv = new DataView(record.buffer);
rv.setUint32(0, 4, true); rv.setUint32(4, 9008, true); rv.setUint32(8, 42, true);
const original = Buffer.concat([plain.subarray(0, plain.length - 8), record, plain.subarray(plain.length - 8)]);
writeFileSync(gsp, original);
const port = 9700 + process.pid % 200;
const checks: string[] = [];
function check(name: string, ok: boolean) { if (!ok) throw Error(name); checks.push(name); console.log('通过：', name); }

function launch(file: string, profile: string) {
  const env = { ...process.env, NEW_GSP_TEST_UI: '1', NEW_GSP_TEST_RECOVERY_DIR: join(dir, `recovery-${profile}`),
    WEBVIEW2_USER_DATA_FOLDER: join(dir, `profile-${profile}`), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` };
  if (!shell) return spawn(exe, [file], { windowsHide: true, stdio: 'ignore', env });
  // 使用 Windows 的默认文件关联。测试安装器先确认两种扩展名均指向它的临时注册项。
  const command = `
$ErrorActionPreference = 'Stop'
$info = [Diagnostics.ProcessStartInfo]::new($env:NEW_GSP_SMOKE_DOCUMENT)
$info.UseShellExecute = $true
$info.Verb = 'open'
$opened = [Diagnostics.Process]::Start($info)
if (!$opened -or $opened.MainModule.FileName -ne $env:NEW_GSP_SMOKE_EXECUTABLE) { throw '文件关联没有启动临时安装的新版' }
$opened.WaitForExit()`;
  return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
    windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'], env: { ...env, NEW_GSP_SMOKE_DOCUMENT: file, NEW_GSP_SMOKE_EXECUTABLE: exe },
  });
}

async function connect(child: ReturnType<typeof launch>) {
  let browser;
  for (let i = 0; i < 60 && !browser && child.exitCode === null; i++) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); }
    catch { await new Promise(r => setTimeout(r, 500)); }
  }
  if (!browser) throw Error('桌面连接失败');
  return browser.contexts()[0].pages()[0];
}

function stop(child: ReturnType<typeof launch>) {
  if (child.exitCode !== null || !child.pid) return;
  // 只清理本测试启动的进程树及浏览器子进程。
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
}

try {
  if (shell) {
    const gspProcess = launch(gsp, 'gsp');
    try {
      const page = await connect(gspProcess);
      await page.waitForFunction(() => (window as any).__app?.active?.path?.endsWith('.gsp'), undefined, { timeout: 20000 });
      check('Windows 文件关联打开 .gsp', await page.evaluate(() => (window as any).__app.active.store.doc.name === '保留元数据'));
      await page.evaluate(() => (window as any).__TAURI_INTERNALS__.invoke('exit_app')).catch(() => undefined);
    } finally { stop(gspProcess); }
  }

  const child = launch(ngsp, 'ngsp');
  try {
    const page = await connect(child);
    await page.waitForFunction(() => (window as any).__app?.active?.path?.endsWith('.NGSP'), undefined, { timeout: 20000 });
    check(shell ? 'Windows 文件关联打开中文 .NGSP' : '中文 .NGSP 启动参数打开且名称不带扩展名', await page.evaluate(() => (window as any).__app.active.store.doc.name === '中文启动'));
    check('真实 Tauri / 隔离恢复目录', await page.evaluate(async () => !!(window as any).__TAURI_INTERNALS__ && (await (window as any).__TAURI_INTERNALS__.invoke('recovery_list')).length === 0));
    check('桌面恢复快照写入后由当前会话持有', await page.evaluate(async () => {
      const native = (window as any).__TAURI_INTERNALS__;
      const name = 'smoke-snapshot', text = '{"smoke":true}';
      await native.invoke('recovery_write', { name, text });
      const hiddenFromRecoveryList = (await native.invoke('recovery_list')).length === 0;
      const owned = await native.invoke('recovery_read', { name }) === text;
      await native.invoke('recovery_delete', { name });
      return hiddenFromRecoveryList && owned && await native.invoke('recovery_read', { name }) === null;
    }));
    check('同一路径及大小写变体复用已编辑的窗口', await page.evaluate(async file => {
      const app = (window as any).__app, original = app.active;
      original.store.run('新增点', () => original.store.add({ k: 'free', x: 200, y: 100 }));
      await Promise.all([app.openFile(file), app.openFile(file.toUpperCase())]);
      return app.docs.length === 1 && app.active === original && original.store.dirty && original.store.page.objects.length === 2;
    }, ngsp));
    const outside = structuredClone(doc);
    outside.pages[0].objects[0].def = { k: 'free', x: 300, y: 100 };
    const outsideBytes = Buffer.from(encodeNgsp(outside));
    writeFileSync(ngsp, outsideBytes);
    const refused = await page.evaluate(async () => {
      const app = (window as any).__app;
      return !(await app.save(app.active, false)) && app.active.store.dirty;
    });
    check('外部修改后的课件禁止覆盖，窗口仍有未保存标记', refused && outsideBytes.equals(readFileSync(ngsp)) &&
      (await page.getByRole('dialog').innerText()).includes('磁盘上的课件已更改'));
    await page.getByRole('dialog').getByRole('button', { name: '确定', exact: true }).click();
    await page.evaluate(async file => { await (window as any).__app.openFile(file); }, gsp);
    check('未修改原版格式原样保存', await page.evaluate(() => { const a = (window as any).__app; return a.save(a.active, false); }) && original.equals(readFileSync(gsp)));
    const saveAsRefused = await page.evaluate(async file => {
      const app = (window as any).__app, original = app.active;
      app.newDocument(); const draft = app.active;
      draft.store.run('新增点', () => draft.store.add({ k: 'free', x: 400, y: 100 }));
      // 预置文件选择器返回的目标，复验通用保存路径的占用校验。
      draft.path = file;
      try { return !(await app.save(draft, false)) && draft.store.dirty; }
      finally { app.focusDoc(original); }
    }, gsp);
    check('目标路径已在另一个窗口打开时拒绝覆盖', saveAsRefused && original.equals(readFileSync(gsp)) &&
      (await page.getByRole('dialog').innerText()).includes('另一个窗口'));
    await page.getByRole('dialog').getByRole('button', { name: '确定', exact: true }).click();
    await page.evaluate(() => { const st = (window as any).__app.active.store; st.run('拖动自由点', () => st.moveFree(1, 140, 160)); });
    check('拖动自由点保留源格式写回', await page.evaluate(() => { const a = (window as any).__app; return a.save(a.active, false); }));
    const moved = readFileSync(gsp);
    check('源记录保留且自由点位置正确', moved.subarray(-20, -8).equals(Buffer.from(record)) && JSON.stringify(decodeFile(new Uint8Array(moved), gsp).doc.pages[0].objects[0].def) === JSON.stringify({ k: 'free', x: 140, y: 160 }));
    await page.evaluate(() => { const st = (window as any).__app.active.store; st.run('移动标签', () => { st.page.objects[0].labelDx = 80; }); });
    check('标签偏移写回原版格式并保留来源记录', await page.evaluate(() => { const a = (window as any).__app; return a.save(a.active, false); }) &&
      readFileSync(gsp).subarray(-20, -8).equals(Buffer.from(record)) && decodeFile(readFileSync(gsp), gsp).doc.pages[0].objects[0].labelDx === 80);
    const stable = readFileSync(gsp);
    await page.evaluate(() => { const st = (window as any).__app.active.store; st.run('重命名标签', () => { st.page.objects[0].label = '新版标签'; }); });
    await page.evaluate(() => { const a = (window as any).__app; (window as any).__saveResult = a.save(a.active, false); });
    await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
    check('取消转存保留未保存状态', await page.evaluate(async () => !(await (window as any).__saveResult) && (window as any).__app.active.store.dirty));
    check('取消后原课件字节不变', stable.equals(readFileSync(gsp)));
    // 预置临时目标路径，跳过系统选文件框；实际走 App.save 的转存和原子写入。
    await page.evaluate(file => { const a = (window as any).__app; a.active.path = file; (window as any).__saveResult = a.save(a.active, false); }, dest);
    await page.getByRole('dialog').getByRole('button', { name: '确定', exact: true }).click();
    check('转存完成且清除未保存标记', await page.evaluate(async () => (await (window as any).__saveResult) && !(window as any).__app.active.store.dirty));
    const label = decodeFile(readFileSync(dest), dest).doc.pages[0].objects[0];
    check('转存读回保留标签名称和偏移且原课件不变', label.label === '新版标签' && label.labelDx === 80 && stable.equals(readFileSync(gsp)));
    check('无原子保存临时文件残留', !readdirSync(dir).some(f => f.startsWith('.new-gsp-')));
    console.log(JSON.stringify({ passed: checks.length, checks }));
    await page.evaluate(() => (window as any).__TAURI_INTERNALS__.invoke('exit_app')).catch(() => undefined);
  } finally { stop(child); }
} finally {
  // 只清理本脚本 mkdtemp 创建的目录，验证绝对路径在系统临时目录内。
  if (!resolve(dir).startsWith(resolve(tmpdir()) + sep)) throw Error('拒绝清理临时目录之外的路径');
  // Windows 的 WebView2 子进程可能在主程序退出后仍短暂持有配置目录。
  await rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 }).catch(error => {
    console.error('Windows 暂时占用测试目录：', dir, String(error));
  });
}
