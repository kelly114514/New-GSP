/** 安装包验收：静默安装到临时目录 → 扫描发布内容 → 桌面冒烟 → 静默卸载并确认清除。
 * 用法：npx tsx tools/release/installer-check.ts <安装包.exe> <样本.gsp> */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const [setup, sample] = [process.argv[2], process.argv[3]];
const agent = process.argv.includes('--agent');
const previousFlag = process.argv.indexOf('--previous');
const previous = previousFlag < 0 ? undefined : process.argv[previousFlag + 1];
const dir = join(tmpdir(), `新版-安装测试-${process.pid}`);
const results: [string, boolean, string?][] = [];
const check = (n: string, ok: boolean, note?: string) => { results.push([n, ok, note]); console.log(ok ? '通过' : '失败', n, note ?? ''); };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
function* walk(d: string): Generator<string> { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) yield* walk(p); else yield p; } }

mkdirSync(dir, { recursive: true });
if (previous) {
  const baseline = spawnSync(previous, ['/S', `/D=${dir}`], { timeout: 120000 });
  check('已安装上一轮作为升级起点', baseline.status === 0 && existsSync(join(dir, 'new-gsp.exe')) && !existsSync(join(dir, 'new-gsp-agent.exe')), String(baseline.status));
}
const inst = spawnSync(setup, ['/S', `/D=${dir}`], { timeout: 120000 });
check('静默安装退出码 0', inst.status === 0, String(inst.status));
const exe = join(dir, 'new-gsp.exe');
for (let i = 0; i < 20 && !existsSync(exe); i++) await wait(500);
check('安装后有主程序', existsSync(exe));
check('安装后有卸载程序', existsSync(join(dir, 'uninstall.exe')));
if (agent) check('安装后有 Agent 命令行与 MCP 端点程序', existsSync(join(dir, 'new-gsp-agent.exe')));

// 发布内容扫描：不得出现原版程序、PDF、采集截图、原始资源、开发样例库
const files = [...walk(dir)].map(f => f.slice(dir.length + 1));
const forbidden = files.filter(f => /GSP5|sketchpad|\.pdf$|\.gsp$|\.npg$|fixtures|screenshot|shots|reference|\.upx|raw[\\/]/i.test(f));
check('发布目录不含原版程序/PDF/截图/原始资源/样例库', forbidden.length === 0, forbidden.join('，'));
console.log('安装内容：', files.join('、'), `（${files.reduce((s, f) => s + statSync(join(dir, f)).size, 0)} 字节）`);

let openByAssociation = false;
if (agent) {
  // 查明 Windows 实际选择的程序再尝试 ShellExecute，测试不会误启动其他文件处理程序。
  const query = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition 'using System.Text; using System.Runtime.InteropServices; public static class NewGspAssocQuery { [DllImport("shlwapi.dll", CharSet=CharSet.Unicode)] public static extern int AssocQueryString(uint flags, uint kind, string association, string action, StringBuilder buffer, ref uint size); }'
foreach ($ext in @('.gsp', '.ngsp')) {
  [uint32]$size = 32768
  $buffer = [Text.StringBuilder]::new([int]$size)
  $result = [NewGspAssocQuery]::AssocQueryString(0, 2, $ext, 'open', $buffer, [ref]$size)
  if ($result -ne 0 -or !$buffer.ToString().Equals($env:NEW_GSP_TEST_INSTALLED_EXE, [StringComparison]::OrdinalIgnoreCase)) { exit 2 }
}`;
  const resolved = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(query, 'utf16le').toString('base64')], {
    env: { ...process.env, NEW_GSP_TEST_INSTALLED_EXE: exe }, timeout: 10000, windowsHide: true,
  });
  openByAssociation = resolved.status === 0;
  check('两种课件的 Windows 打开目标均指向临时安装程序', openByAssociation, String(resolved.status));
}
const smokeArgs = agent ? ['tools/release/desktop-save-smoke.ts', exe, ...(openByAssociation ? ['--shell'] : [])] : ['tools/release/desktop-smoke.ts', exe, sample];
const smoke = spawnSync(process.execPath, ['--import', 'tsx', ...smokeArgs], { stdio: 'inherit', timeout: 180000 });
check('安装后的程序通过桌面冒烟', smoke.status === 0, String(smoke.status));

if (agent) {
  const agentSmoke = spawnSync(process.execPath, ['--import', 'tsx', 'tools/release/desktop-agent-smoke.ts', exe, '--heavy', '--bench', '--coverage'], { stdio: 'inherit', timeout: 180000 });
  check('安装后正常启动通过 Agent 协议与重型课件验收', agentSmoke.status === 0, String(agentSmoke.status));
  const agentUi = spawnSync(process.execPath, ['--import', 'tsx', 'tools/release/desktop-agent-smoke.ts', exe, '--ui'], { stdio: 'inherit', timeout: 180000 });
  check('安装后的编辑权与接管通过桌面交互验收', agentUi.status === 0, String(agentUi.status));
}

const un = spawnSync(join(dir, 'uninstall.exe'), ['/S', `_?=${dir}`], { timeout: 120000 });
check('静默卸载退出码 0', un.status === 0, String(un.status));
await wait(1500);
rmSync(join(dir, 'uninstall.exe'), { force: true });
const left = existsSync(dir) ? [...walk(dir)].map(f => f.slice(dir.length + 1)) : [];
check('卸载后程序文件已清除', !left.some(f => /new-gsp(?:-agent)?\.exe$/i.test(f)), left.join('，'));
const verified = resolve(dir);
if (dirname(verified) === resolve(tmpdir()) && basename(verified) === `新版-安装测试-${process.pid}`) {
  rmSync(verified, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}
const failed = results.filter(r => !r[1]);
console.log(`安装包验收：${results.length - failed.length}/${results.length} 项通过`);
process.exit(failed.length ? 1 : 0);
