import { expect, test, type Page } from '@playwright/test';

declare global { interface Window { __app: any } }

test.use({ deviceScaleFactor: 1.5 });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__app);
  await page.evaluate(() => {
    const view = window.__app.active, st = view.store;
    st.run('准备画板拾取场景', () => {
      const a = st.add({ k: 'free', x: 110, y: 155 }, { label: 'A' });
      const b = st.add({ k: 'free', x: 250, y: 155 }, { label: 'B' });
      const seg = st.add({ k: 'seg', a: a.id, b: b.id });
      st.add({ k: 'mid', seg: seg.id });
      st.add({ k: 'param', name: 'alpha', value: 50, unit: 'angle', showEdit: true }, { at: { x: 28, y: 22 } });
      st.add({ k: 'param', name: 'n', value: 2, unit: 'none', showEdit: true }, { at: { x: 28, y: 65 } });
      st.add({ k: 'func', name: 'f', expr: { t: 'x' }, param: 'x' }, { at: { x: 28, y: 242 } });
    });
    view.setSel([1, 2]);
  });
});

type Location = [x: number, y: number];
type Feedback = 'hover' | 'flash' | 'active';

async function screenPoint(page: Page, [x, y]: Location) {
  return page.evaluate(([x, y]) => {
    const v = window.__app.active, r = v.canvas.getBoundingClientRect();
    return { x: r.left + x - v.scroll.x, y: r.top + y - v.scroll.y };
  }, [x, y]);
}

async function move(page: Page, at: Location) {
  const p = await screenPoint(page, at);
  await page.mouse.move(p.x, p.y);
}

async function click(page: Page, at: Location) {
  const p = await screenPoint(page, at);
  await page.mouse.click(p.x, p.y);
}

function feedback(page: Page, [x, y]: Location, kind: Feedback) {
  return page.evaluate(({ x, y, kind }) => {
    const v = window.__app.active;
    const canvas = kind === 'active' ? v.canvas : v.overlay;
    const r = 20 * v.dpr;
    const pixels = canvas.getContext('2d').getImageData(
      (x - v.scroll.x) * v.dpr - r, (y - v.scroll.y) * v.dpr - r, r * 2, r * 2,
    ).data;
    for (let i = 0; i < pixels.length; i += 4) {
      const red = pixels[i], green = pixels[i + 1], blue = pixels[i + 2], alpha = pixels[i + 3];
      if (red < 175 || green > 70 || alpha < 75) continue;
      if (kind === 'hover' ? blue < 40 : kind === 'flash' ? blue > 80 && blue < 170 : blue >= 175) return true;
    }
    return false;
  }, { x, y, kind });
}

function expectFeedback(page: Page, at: Location, kind: Feedback, visible = true) {
  return expect.poll(() => feedback(page, at, kind), { intervals: [20, 40, 80] }).toBe(visible);
}

async function openDialog(page: Page, id: number, title: string) {
  await page.evaluate(i => { void window.__app.exec(i); }, id);
  await expect(page.getByRole('dialog').locator('.dlg-title')).toHaveText(title);
}

const angle: Location = [42, 31], scalar: Location = [40, 73], fn: Location = [42, 250];
const a: Location = [110, 155], b: Location = [250, 155], mid: Location = [180, 155], segment: Location = [215, 155];

for (const { id, title, name, valid, invalid } of [
  { id: 36946, title: '旋转', name: '角度参数', valid: angle, invalid: scalar },
  { id: 36945, title: '平移', name: '向量端点', valid: a, invalid: scalar },
  { id: 36947, title: '缩放', name: '线段比的第一条线段', valid: segment, invalid: angle },
  { id: 36971, title: '新建计算', name: '数值引用', valid: scalar, invalid: a },
  { id: 36991, title: '绘制曲线', name: '函数槽', valid: fn, invalid: scalar },
]) {
  test(`${title}的${name}有悬停轮廓和点选脉冲`, async ({ page }) => {
    await openDialog(page, id, title);
    await move(page, invalid);
    await expectFeedback(page, invalid, 'hover', false);
    await move(page, valid);
    await expectFeedback(page, valid, 'hover');
    await page.getByRole('dialog').locator('.dlg-title').hover();
    await expectFeedback(page, valid, 'hover', false);
    await move(page, valid);
    await expectFeedback(page, valid, 'hover');
    await click(page, valid);
    await expectFeedback(page, valid, 'flash');
    if (id === 36946) await expect(page.locator('input[name=rmode][value=marked]')).toBeChecked();
    if (id === 36971) await expect(page.locator('input.expr')).toHaveValue('n');
    if (id === 36991) await expect(page.locator('.pbox').first()).toHaveText('f(t)');
    await expectFeedback(page, valid, 'flash', false);
    // 没有第二次移动鼠标，仍合法的对象继续高亮；刚点过的首端点和首线段已消耗。
    if (id === 36946 || id === 36971 || id === 36991) await expectFeedback(page, valid, 'hover');
    else await expectFeedback(page, valid, 'hover', false);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectFeedback(page, valid, 'hover', false);
    expect(await page.evaluate(() => window.__app.active.sel)).toEqual([1, 2]);
  });
}

test('迭代在画板标出当前原象，填入初象或切换映射时立即更新', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app;
    app.active.setSel([2, 1]);
    app.setTool('point');
  });
  await openDialog(page, 36949, '迭代');
  const slots = page.locator('.iter-img');
  await expect(slots.nth(0)).toHaveClass(/active/);
  await expectFeedback(page, b, 'active');
  await expectFeedback(page, a, 'active', false);
  await move(page, scalar);
  await expectFeedback(page, scalar, 'hover', false);
  await click(page, scalar);
  await expect(slots.nth(0)).toBeEmpty();

  await move(page, mid);
  await expectFeedback(page, mid, 'hover');
  await click(page, mid);
  await expectFeedback(page, mid, 'flash');
  await expect(slots.nth(1)).toHaveClass(/active/);
  await expectFeedback(page, a, 'active');
  await expectFeedback(page, b, 'active', false);
  await click(page, b);
  await expect(page.getByRole('button', { name: '迭代', exact: true })).toBeEnabled();
  await expectFeedback(page, a, 'active', false);
  await expectFeedback(page, b, 'active', false);
  await move(page, mid);
  await expectFeedback(page, mid, 'hover', false);

  await page.keyboard.press('Control+a');
  await expect(slots.nth(0)).toHaveClass(/active/);
  await expectFeedback(page, b, 'active');
  await page.getByRole('button', { name: '◀' }).click();
  await expect(page.locator('.iter-img.active')).toHaveCount(0);
  await expectFeedback(page, b, 'active', false);
  await slots.nth(1).click();
  await expectFeedback(page, a, 'active');

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectFeedback(page, a, 'active');
  await expectFeedback(page, b, 'active');
  expect(await page.evaluate(() => {
    const v = window.__app.active;
    return { tool: v.tool, count: v.store.page.objects.length, selection: v.sel };
  })).toEqual({ tool: 'point', count: 7, selection: [2, 1] });
});

test('计算器点选函数时插入调用，并为函数式显示点选反馈', async ({ page }) => {
  await openDialog(page, 36971, '新建计算');
  await move(page, fn);
  await expectFeedback(page, fn, 'hover');
  await click(page, fn);
  await expect(page.locator('input.expr')).toHaveValue('f(');
  await expectFeedback(page, fn, 'flash');
  await page.keyboard.type('3)');
  await expect(page.locator('.expr-preview')).toHaveText('f(3) = 3.00');
});

test('绘制点可点选画板数值，提交后坐标随参数更新', async ({ page }) => {
  await openDialog(page, 36988, '绘制点');
  const coordinates = page.locator('.dlg input[type=text]');
  await coordinates.nth(1).click();
  await move(page, scalar);
  await expectFeedback(page, scalar, 'hover');
  await click(page, scalar);
  await expect(coordinates.nth(1)).toHaveValue('n');
  await expectFeedback(page, scalar, 'flash');
  await page.getByRole('button', { name: '绘制(T)', exact: true }).click();
  const r = await page.evaluate(() => {
    const st = window.__app.active.store, point = st.page.objects.at(-1);
    const before = st.results.get(point.id).shape.p;
    st.run('修改参数', () => { st.update(6, { ...st.get(6).def, value: 4 }); });
    return { def: point.def, before, after: st.results.get(point.id).shape.p };
  });
  expect(r.def).toMatchObject({ k: 'plotxy', y: 6 });
  expect(r.after.x).toBe(r.before.x);
  expect(r.after.y).toBeLessThan(r.before.y);
});

test('变换通过动态文本引用隐藏参数时，只高亮可点击的文字片段', async ({ page }) => {
  await page.evaluate(() => {
    const st = window.__app.active.store;
    st.run('放置动态文本', () => {
      st.get(5).hidden = true;
      st.add({ k: 'text', text: '角度  0       其它文字', refs: [5], at: { x: 85, y: 280 }, w: 195, h: 35,
        font: { name: 'Arial', size: 18, color: '#000000', bold: false, italic: false, underline: false } });
    });
  });
  await openDialog(page, 36946, '旋转');
  const link: Location = [143, 292];
  await move(page, [220, 292]);
  await expectFeedback(page, link, 'hover', false);
  await move(page, link);
  await expectFeedback(page, link, 'hover');
  await click(page, link);
  await expect(page.locator('input[name=rmode][value=marked]')).toBeChecked();
  await expectFeedback(page, link, 'flash');
});
