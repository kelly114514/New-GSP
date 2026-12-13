import { expect, test, type Page } from '@playwright/test';

test.use({ deviceScaleFactor: 1.5 });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__app?.active);
  await page.evaluate(() => {
    const v = window.__app.active as import('../src/ui/docview').DocView;
    v.store.run('准备交互测试画板', () => {
      const a = v.store.add({ k: 'free', x: 130, y: 160 });
      const b = v.store.add({ k: 'free', x: 300, y: 160 });
      v.store.add({ k: 'free', x: 210, y: 300 });
      v.store.add({ k: 'seg', a: a.id, b: b.id });
    });
  });
});

async function at(page: Page, x: number, y: number) {
  return page.evaluate(({ x, y }) => {
    const v = window.__app.active, r = v.canvas.getBoundingClientRect();
    return { x: r.left + x - v.scroll.x, y: r.top + y - v.scroll.y };
  }, { x, y });
}

async function click(page: Page, x: number, y: number, count: 1 | 2 = 1) {
  const p = await at(page, x, y);
  if (count === 2) await page.mouse.dblclick(p.x, p.y);
  else await page.mouse.click(p.x, p.y);
}

function state(page: Page) {
  return page.evaluate(() => ({ marks: window.__app.active.marks, sel: window.__app.active.sel }));
}

test('双击保留已有选择，菜单标记移出最近选中的点或镜面', async ({ page }) => {
  await page.evaluate(() => window.__app.active.setSel([2, 3]));
  await click(page, 210, 300, 2);
  expect(await state(page)).toMatchObject({ marks: { center: 3 }, sel: [2, 3] });
  await click(page, 130, 160, 2);
  expect(await state(page)).toMatchObject({ marks: { center: 1 }, sel: [2, 3] });

  await page.keyboard.press('Control+Shift+f');
  expect(await state(page)).toMatchObject({ marks: { center: 3 }, sel: [2] });
  await page.evaluate(() => {
    const v = window.__app.active;
    v.store.run('构造另一条线', () => v.store.add({ k: 'ray', a: 2, b: 3 }));
    v.setSel([4, 2, 5]);
  });
  await page.evaluate(() => window.__app.exec(36940));
  expect(await state(page)).toMatchObject({ marks: { center: 3, mirror: 5 }, sel: [4, 2] });
  await click(page, 215, 160, 2);
  expect(await state(page)).toMatchObject({ marks: { center: 3, mirror: 4 }, sel: [2, 4] });
});

test('中心提示先闪烁，再出现双圈，最后清除预览层', async ({ page }) => {
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 50);
  await click(page, 210, 300, 2);
  const phase = () => page.evaluate(() => {
    const v = window.__app.active, ctx = v.overlay.getContext('2d')!;
    const x = Math.round((210 - v.scroll.x) * v.dpr), y = Math.round((300 - v.scroll.y) * v.dpr);
    const ink = (dx: number) => [...ctx.getImageData(x + Math.round(dx * v.dpr), y, 1, 1).data] as number[];
    return [ink(0), ink(10), ink(18)];
  });
  await page.clock.runFor(25);
  let [center, inner, outer] = await phase();
  expect(center[1]).toBeGreaterThan(120);
  expect(inner[3] + outer[3]).toBe(0);
  await page.clock.runFor(245);
  [center, inner, outer] = await phase();
  expect(inner[3]).toBeGreaterThan(150);
  expect(outer[3]).toBeGreaterThan(150);
  await page.clock.runFor(350);
  expect((await phase()).map(sample => sample[3])).toEqual([0, 0, 0]);

  await page.evaluate(() => window.__app.active.setSel([3]));
  await page.evaluate(() => window.__app.exec(36939));
  await page.clock.runFor(25);
  expect((await phase())[0][1]).toBeGreaterThan(120);
});

test('空白处双击取消选定只在启用时生效，点和镜面的标记仍可用', async ({ page }) => {
  await page.evaluate(() => {
    window.__app.settings.doubleClickDeselect = true;
    window.__app.active.setSel([2, 3]);
  });
  await click(page, 430, 300);
  expect((await state(page)).sel).toEqual([2, 3]);
  await click(page, 210, 300, 2);
  expect(await state(page)).toMatchObject({ marks: { center: 3 }, sel: [2, 3] });
  await click(page, 430, 300, 2);
  expect(await state(page)).toMatchObject({ marks: { center: 3 }, sel: [] });
  await page.evaluate(() => { window.__app.settings.doubleClickDeselect = false; window.__app.active.setSel([2]); });
  await click(page, 430, 300);
  expect((await state(page)).sel).toEqual([]);
});

test('切换箭头子工具，未标记时从视图附近选出中心', async ({ page }) => {
  await page.evaluate(() => {
    const v = window.__app.active, r = v.viewRect();
    v.store.run('把 B 移到视图中心', () => v.store.moveFree(2, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2));
  });
  await page.keyboard.press('Shift+ArrowRight');
  expect(await page.evaluate(() => window.__app.active.tool)).toBe('rotate');
  const a = await at(page, 130, 160);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move(a.x + 20, a.y - 50, { steps: 5 }); await page.mouse.up();
  expect((await state(page)).marks).toMatchObject({ center: 2 });
  await page.keyboard.press('Shift+ArrowRight');
  expect(await page.evaluate(() => window.__app.active.tool)).toBe('scale');
  await click(page, 210, 300, 2);
  expect((await state(page)).marks).toMatchObject({ center: 3 });
});

test('文本工具点击点切换标签，拖动标签不改变点坐标，双击标签打开编辑', async ({ page }) => {
  await page.evaluate(() => window.__app.setTool('text'));
  await click(page, 130, 160);
  const point = () => page.evaluate(() => window.__app.active.store.get(1));
  expect(await point()).toMatchObject({ label: 'A', labelShown: true });
  expect(await page.locator('textarea.textedit').count()).toBe(0);

  const label = await at(page, 143, 174);
  await page.mouse.move(label.x, label.y); await page.mouse.down();
  await page.mouse.move(label.x + 45, label.y + 30, { steps: 5 }); await page.mouse.up();
  expect(await point()).toMatchObject({ def: { x: 130, y: 160 }, labelDx: 51, labelDy: 36 });
  await click(page, 188, 204, 2);
  await expect(page.getByRole('dialog').locator('.dlg-title')).toHaveText('标签');
  await page.keyboard.press('Escape');
  await click(page, 130, 160);
  expect(await point()).toMatchObject({ labelShown: false });

  await click(page, 420, 350);
  expect(await page.locator('textarea.textedit').count()).toBe(0);
  await click(page, 420, 350, 2);
  await expect(page.locator('textarea.textedit')).toBeVisible();
});

test('双击计算和函数进入对应编辑器，表格双击加行、Shift 双击删末行', async ({ page }) => {
  await page.evaluate(() => {
    const v = window.__app.active as import('../src/ui/docview').DocView;
    v.store.run('准备计算、函数与表格', () => {
      const q = v.store.add({ k: 'calc', unit: 'none', expr: { t: 'num', v: 8, u: 'none' } }, { at: { x: 90, y: 65 } });
      v.store.add({ k: 'func', name: 'f', param: 'x', expr: { t: 'x' } }, { at: { x: 90, y: 105 } });
      v.store.add({ k: 'table', cols: [q.id], rows: [[3]] }, { at: { x: 380, y: 60 } });
    });
  });
  await click(page, 97, 72, 2);
  await expect(page.getByRole('dialog').locator('.dlg-title')).toHaveText('编辑计算');
  await page.keyboard.press('Escape');
  await click(page, 97, 114, 2);
  await expect(page.getByRole('dialog').locator('.dlg-title')).toHaveText('编辑函数');
  await page.keyboard.press('Escape');
  const rows = () => page.evaluate(() => window.__app.active.store.get(7).def.rows);
  await click(page, 390, 70, 2);
  expect(await rows()).toEqual([[3], [8]]);
  await page.keyboard.down('Shift'); await click(page, 390, 70, 2); await page.keyboard.up('Shift');
  expect(await rows()).toEqual([[3]]);
});

test('回车以及旋转和缩放箭头都能执行操作按钮', async ({ page }) => {
  await page.evaluate(() => {
    const v = window.__app.active;
    v.store.run('准备显示隐藏按钮', () => v.store.add({ k: 'button', action: { type: 'hideshow', targets: [3], mode: 'toggle', first: 'hide' }, text: '切换', at: { x: 380, y: 70 }, w: 75, h: 28 }));
    v.setSel([5]);
  });
  const hidden = () => page.evaluate(() => window.__app.active.store.get(3).hidden);
  await page.keyboard.press('Enter');
  expect(await hidden()).toBe(true);
  await page.keyboard.press('Shift+ArrowRight');
  await click(page, 393, 79);
  expect(await hidden()).toBe(false);
  await page.keyboard.press('Shift+ArrowRight');
  await click(page, 393, 79);
  expect(await hidden()).toBe(true);
});

test('Shift+Tab 加选下一同类对象，轨迹的加减键复用分辨率命令', async ({ page }) => {
  await page.evaluate(() => window.__app.active.setSel([3]));
  await page.keyboard.press('Tab');
  const next = (await state(page)).sel;
  await page.evaluate(() => window.__app.active.setSel([3]));
  await page.keyboard.press('Shift+Tab');
  expect((await state(page)).sel).toEqual([3, ...next]);
  await page.keyboard.press('Shift+Tab');
  expect((await state(page)).sel).toHaveLength(3);

  await page.evaluate(() => {
    const v = window.__app.active as import('../src/ui/docview').DocView, st = v.store;
    const locus = st.run('准备轨迹', () => {
      const driver = st.add({ k: 'onpath', path: 4, t: .5 });
      const seg = st.add({ k: 'seg', a: driver.id, b: 3 });
      const out = st.add({ k: 'mid', seg: seg.id });
      return st.add({ k: 'locus', driver: driver.id, out: out.id, samples: 100 });
    });
    v.setSel([locus.id]);
  });
  const samples = () => page.evaluate(() => window.__app.active.store.page.objects.at(-1).def.samples);
  await page.keyboard.press('+');
  expect(await samples()).toBeGreaterThan(100);
  await page.keyboard.press('-');
  expect(await samples()).toBe(100);
});
