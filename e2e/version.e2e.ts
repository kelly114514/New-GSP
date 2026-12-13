import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('关于窗口显示当前发布版本', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__app);
  await page.evaluate(() => { void window.__app.exec(-1); });
  await expect(page.locator('.dlg .dlg-text')).toContainText('新版 ' + version);
  await page.locator('.dlg button.primary').click();
});
