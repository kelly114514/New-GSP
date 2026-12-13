import { chromium } from '@playwright/test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
const dir = process.argv[2];
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
for (const kind of process.argv.slice(3)) {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:5173/'); await page.waitForFunction(() => !!(window as any).__app?.active);
  const chooser = page.waitForEvent('filechooser');
  await page.evaluate(() => { void (window as any).__app.openFile(); });
  await (await chooser).setFiles(join(dir, `${process.env.PREFIX ?? 'random-range'}-${kind}.gsp`));
  await page.waitForTimeout(1200);
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.waitForTimeout(800);
  const box = (await page.locator('.docwin canvas').last().boundingBox())!;
  const png = await page.screenshot({ clip: box });
  writeFileSync(join(dir, `new-${process.env.PREFIX ?? 'random-range'}-${kind}.png`), png);
  const r = box;
  console.log(kind, JSON.stringify(r));
  await page.close();
}
await browser.close();
