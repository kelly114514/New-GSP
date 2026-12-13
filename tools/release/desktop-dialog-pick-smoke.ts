/** 用真实 WebView2 从菜单进入旋转和迭代，并检查合成后的画面。参数为被测主程序路径。 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium, expect, type Page } from '@playwright/test';
import { defaultStyle, newDoc, type Def } from '../../src/core/model';
import { encodeGsp, encodeNgsp } from '../../src/gsp/codec';

const exe = resolve(process.argv[2] ?? 'src-tauri/target/release/new-gsp.exe');
const compareOld = process.argv.includes('--old');
const legacy = process.argv.includes('--gsp');
const temp = resolve(tmpdir());
const dir = mkdtempSync(join(temp, 'gsp-dialog-pick-'));
const port = 9470 + process.pid % 100;
const file = join(dir, `角度参数与迭代.${legacy ? 'gsp' : 'ngsp'}`);
const doc = newDoc('角度参数与迭代');
const sketch = doc.pages[0];
const add = (def: Def) => sketch.objects.push({ id: sketch.nextId++, def, style: defaultStyle(def), hidden: false, labelShown: false });
add({ k: 'free', x: 140, y: 180 });
add({ k: 'free', x: 345, y: 180 });
add({ k: 'seg', a: 1, b: 2 });
add({ k: 'mid', seg: 3 });
add({ k: 'param', name: 't₁', value: 50, unit: 'angle', showEdit: true });
sketch.objects[4].at = { x: 18, y: 12 };
writeFileSync(file, legacy ? encodeGsp(doc) : encodeNgsp(doc));

const child = spawn(exe, [file], { stdio: 'ignore', windowsHide: true, env: { ...process.env,
  NEW_GSP_TEST_RECOVERY_DIR: join(dir, 'recovery'), WEBVIEW2_USER_DATA_FOLDER: join(dir, 'webview'),
  NEW_GSP_TEST_UI: '1',
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
} });

const screen = (page: Page, x: number, y: number) => page.evaluate(({ x, y }) => {
  const v = (window as any).__app.active, r = v.canvas.getBoundingClientRect();
  return { x: r.left + x - v.scroll.x, y: r.top + y - v.scroll.y };
}, { x, y });

async function menu(page: Page, name: string) {
  await page.locator('.toplabel').getByText('变换(T)', { exact: true }).click();
  await page.locator('.top.open .nm').getByText(name, { exact: true }).click();
}

/** 读取 WebView2 合成画面中的像素，包括对话框所处的层。 */
async function colors(page: Page, x: number, y: number, w: number, h: number) {
  const png = await page.screenshot();
  return page.evaluate(async ({ data, x, y, w, h }) => {
    const img = new Image(); img.src = `data:image/png;base64,${data}`; await img.decode();
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    const dpr = devicePixelRatio;
    const ctx = canvas.getContext('2d')!; ctx.drawImage(img, x * dpr, y * dpr, w * dpr, h * dpr, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h).data;
    let red = 0, magenta = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > 175 && pixels[i + 1] < 90 && pixels[i + 2] < 65) red++;
      if (pixels[i] > 175 && pixels[i + 1] < 115 && pixels[i + 2] - pixels[i + 1] > 50) magenta++;
    }
    return { red, magenta };
  }, { data: png.toString('base64'), x, y, w, h });
}

try {
  let browser;
  for (let i = 0; i < 45 && !browser && child.exitCode === null; i++) {
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1000 }); }
    catch { await new Promise(r => setTimeout(r, 350)); }
  }
  if (!browser) throw Error('无法连接被测 Windows 程序');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForFunction(() => (window as any).__TAURI_INTERNALS__ && (window as any).__app?.active?.store.page.objects.length === 5);
  const a = await screen(page, 140, 180), b = await screen(page, 345, 180), mid = await screen(page, 242.5, 180);
  const angle = await screen(page, 32, 23), roi = await screen(page, 10, 5);
  const parameter = () => colors(page, roi.x, roi.y, 115, 48);
  await page.mouse.click(a.x, a.y);
  await menu(page, '旋转(R)…');
  const rotate = page.getByRole('dialog').filter({ hasText: '旋转参数' });
  await expect(rotate).toBeVisible();
  const baseline = await parameter();
  await page.mouse.move(angle.x, angle.y);
  if (!compareOld) await expect.poll(async () => (await parameter()).red).toBeGreaterThan(baseline.red + 100);
  const hover = await parameter();
  console.log('旋转参数区域的红色像素', JSON.stringify({ dpr: await page.evaluate(() => devicePixelRatio), baseline: baseline.red, hover: hover.red }));
  if (compareOld) {
    expect(hover.red).toBe(baseline.red);
  } else {
    const screenshot = process.argv.find(arg => arg.startsWith('--image='))?.slice('--image='.length);
    if (screenshot) await page.screenshot({ path: screenshot, scale: 'css' });
    await page.mouse.click(angle.x, angle.y);
    await expect(rotate.locator('input[name=rmode][value=marked]')).toBeChecked();
    await expect.poll(async () => (await parameter()).magenta).toBeGreaterThan(30);
    await expect.poll(async () => (await parameter()).magenta).toBe(0);
    await expect.poll(async () => (await parameter()).red).toBeGreaterThan(baseline.red + 100);
    await page.getByRole('dialog').locator('.dlg-title').hover();
    await expect.poll(async () => (await parameter()).red).toBe(baseline.red);
    await page.mouse.move(angle.x, angle.y);
    await expect.poll(async () => (await parameter()).red).toBeGreaterThan(baseline.red + 100);
    await page.keyboard.press('Escape');

    await page.mouse.click(b.x, b.y);
    await menu(page, '迭代(I)…');
    const slots = page.locator('.iter-img');
    await expect(slots.first()).toHaveClass(/active/);
    const pointRing = async (p: typeof a) => (await colors(page, p.x - 13, p.y - 13, 26, 26)).magenta;
    await expect.poll(() => pointRing(a)).toBeGreaterThan(20);
    await expect.poll(() => pointRing(b)).toBe(0);
    const before = await colors(page, mid.x - 14, mid.y - 14, 28, 28);
    await page.mouse.move(mid.x, mid.y);
    await expect.poll(async () => (await colors(page, mid.x - 14, mid.y - 14, 28, 28)).red).toBeGreaterThan(before.red + 25);
    await page.mouse.click(mid.x, mid.y);
    await expect(slots.nth(1)).toHaveClass(/active/);
    await expect.poll(() => pointRing(b)).toBeGreaterThan(20);
    await expect.poll(() => pointRing(a)).toBe(0);
    console.log('通过旋转红框、点击动画、移开消隐及多点迭代原象切换');

    if (process.argv.includes('--menu-keys')) {
      await page.keyboard.press('Escape');
      for (const [key, title] of [['d', '缩放'], ['r', '旋转']]) {
        await page.keyboard.down('Alt');
        try {
          await page.keyboard.press('t');
          await expect(page.locator('.top.open .toplabel')).toHaveText('变换(T)');
          await page.keyboard.press(key);
          await expect(page.locator('.dlg-title')).toHaveText(title);
        } finally { await page.keyboard.up('Alt'); }
        await page.keyboard.press('Escape');
      }
      await page.keyboard.press('Alt+d');
      await expect(page.locator('.top.open .toplabel')).toHaveText('显示(D)');
      await page.keyboard.press('Escape');
      console.log('通过 Alt 连按 T、D 或 T、R，以及单独 Alt+D');
    }
  }
  await page.evaluate(() => (window as any).__TAURI_INTERNALS__.invoke('exit_app')).catch(() => undefined);
} finally {
  if (child.exitCode === null && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  // 清理本脚本创建的临时配置与样本。
  if (dirname(resolve(dir)) === temp) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
    catch (e) { console.error('临时配置清理失败', dir, String(e)); }
  }
}
