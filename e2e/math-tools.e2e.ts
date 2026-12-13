import { expect, test } from '@playwright/test';


test('函数值表使用当前参数，函数菜单和构造过程均可打开', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__app);
  await page.keyboard.press('Alt+g');
  await page.locator('.top.open .item').getByText('二维数学…', { exact: true }).click();
  await page.getByLabel('f(x) 的表达式', { exact: true }).fill('if(x<0, -x, x)');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect(page.locator('.dlg')).toHaveCount(0);
  await page.evaluate(() => {
    const v = window.__app.active;
    v.setSel([v.store.page.objects.find((o: import('../src/core/model').Obj) => o.def.k === 'func')!.id]);
  });
  await page.keyboard.press('Alt+n');
  await page.locator('.top.open .item').getByText('制表', { exact: false }).first().click();
  await expect(page.getByLabel('已有函数')).toHaveValue(/^[1-9]\d*$/);
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const { store, sel } = window.__app.active;
    const result = store.results.get(sel[0])?.shape;
    return result?.k === 'table' ? result.rows.at(-1) : null;
  })).toEqual([5, 5]);
  await page.keyboard.press('Alt+e');
  await page.locator('.top.open .item').getByText('对象与构造过程…', { exact: true }).click();
  await expect(page.getByText('仅查看所选对象及其上游')).toBeVisible();
  await expect(page.getByText('前提对象', { exact: false })).toBeVisible();
});

test('参数滑块改变源参数并能一次撤销', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__app);
  await page.evaluate(() => {
    const v = window.__app.active;
    const o = v.store.add({ k: 'param', name: 'a', value: 0, unit: 'none', showEdit: true });
    v.setSel([o.id]);
  });
  await page.keyboard.press('Alt+n');
  await page.locator('.top.open .item').getByText('参数滑块…', { exact: true }).click();
  const slider = page.getByRole('slider', { name: '调整参数' });
  await expect(slider).toBeVisible();
  await slider.focus();
  await slider.press('End');
  await expect.poll(() => page.evaluate(() => window.__app.active.store.get(1)?.def)).toMatchObject({ value: 5, slider: [-5, 5] });
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => window.__app.active.store.get(1)?.def)).toMatchObject({ value: 0 });
});
