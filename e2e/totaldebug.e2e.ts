import type { Obj, TextRun } from '../src/core/model';
import { expect, test, type Page } from '@playwright/test';
import { objectColor } from '../src/core/color';
import { labelAnchor, valueText } from '../src/ui/render';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__app);
});

async function openMenu(page: Page, name: string) {
  await page.locator('#menubar .toplabel').filter({ hasText: new RegExp(`^${name}\\(`) }).click();
}

function menuItem(page: Page, name: string) {
  return page.locator('#menubar .top.open .item:visible').filter({
    has: page.locator('.nm', { hasText: new RegExp(`^${name}\\(`) }),
  }).last();
}

async function canvasPoint(page: Page, x: number, y: number) {
  return page.evaluate(([x, y]) => {
    const view = window.__app.active, r = view.overlay.getBoundingClientRect();
    return { x: r.left + x - view.scroll.x, y: r.top + y - view.scroll.y };
  }, [x, y]);
}

async function clickCanvas(page: Page, x: number, y: number) {
  const point = await canvasPoint(page, x, y);
  await page.mouse.click(point.x, point.y);
}

test('参数着色可以先下命令再拾取数值，Esc 取消并清除选择', async ({ page }) => {
  await page.evaluate(() => {
    const v = window.__app.active, st = v.store;
    st.add({ k: 'free', x: 260, y: 180 });
    st.add({ k: 'param', name: 't', value: 0.2, unit: 'none' }, { at: { x: 28, y: 22 } });
  });
  const start = async () => {
    await openMenu(page, '显示');
    await menuItem(page, '颜色').hover();
    await menuItem(page, '参数').click();
  };
  await clickCanvas(page, 260, 180);
  await start();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('#status')).toContainText('单击画板上的参数');
  await expect.poll(() => page.evaluate(() => document.activeElement === window.__app.active.overlay)).toBe(true);
  await expect(page.locator('.cvbox canvas').last()).toHaveCSS('cursor', 'crosshair');
  await clickCanvas(page, 380, 250);
  await expect(page.locator('#status')).toContainText('单击画板上的参数');
  await page.keyboard.press('Escape');
  await expect(page.locator('#status')).not.toContainText('单击画板上的参数');
  expect(await page.evaluate(() => window.__app.active.sel)).toEqual([]);

  await clickCanvas(page, 260, 180);
  await start();
  await clickCanvas(page, 42, 31);
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.dlg-title')).toHaveText('颜色参数');
  await expect(dialog.locator('input[type=text]').first()).toBeFocused();
  await dialog.getByRole('button', { name: '确定' }).click();
  const colors = await page.evaluate(() => {
    const st = window.__app.active.store, point = st.get(1), param = st.get(2);
    const before = st.results.get(param.id), def = param.def;
    st.update(param.id, { ...def, value: 0.8 });
    return { point, values: [before, st.results.get(param.id)] };
  });
  expect(colors.point.colorBy).toMatchObject({ param: 2, from: 0, to: 1 });
  const [first, second] = colors.values.map(result => objectColor(colors.point, new Map([[2, result]])));
  expect(first).not.toBe(second);
});

test('擦除追踪踪迹只在画板有踪迹时可用', async ({ page }) => {
  const pointId = await page.evaluate(() => {
    const st = window.__app.active.store;
    const a = st.add({ k: 'free', x: 300, y: 250 }).id, b = st.add({ k: 'free', x: 420, y: 420 }).id;
    const path = st.add({ k: 'seg', a, b }).id;
    return st.add({ k: 'onpath', path, t: 0.5 }).id;
  });
  const erase = menuItem(page, '擦除追踪踪迹');
  await clickCanvas(page, 360, 335);
  await openMenu(page, '显示');
  await menuItem(page, '追踪').click();
  await openMenu(page, '显示');
  await expect(erase).toHaveClass(/disabled/);
  await expect(menuItem(page, '取消追踪').locator('.ck')).toHaveText('✓');
  await menuItem(page, '生成点的动画').click();
  await openMenu(page, '显示');
  await expect(erase).not.toHaveClass(/disabled/);
  await menuItem(page, '停止动画').click();
  await openMenu(page, '显示');
  await erase.click();
  await openMenu(page, '显示');
  await expect(erase).toHaveClass(/disabled/);
  const state = await page.evaluate(id => {
    const view = window.__app.active, c = view.trace;
    const pixels: Uint8ClampedArray = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    return { tracked: view.store.get(id).trace, pixels: pixels.some((value, i) => i % 4 === 3 && value !== 0) };
  }, pointId);
  expect(state).toEqual({ tracked: true, pixels: false });
});

test('单列长度表能打开绘图设置，取消不修改文档，确认能绘制点', async ({ page }) => {
  await page.evaluate(() => {
    const v = window.__app.active, st = v.store;
    const a = st.add({ k: 'free', x: 280, y: 200 }).id, b = st.add({ k: 'free', x: 430, y: 200 }).id;
    const length = st.add({ k: 'measure', m: 'distance', refs: [a, b] }, { at: { x: 30, y: 30 } });
    v.setSel([length.id]);
  });
  await openMenu(page, '数据');
  await menuItem(page, '制表').click();
  const start = async () => {
    await openMenu(page, '绘图');
    await menuItem(page, '绘制表中数据').click();
    await expect(page.getByRole('dialog').locator('.dlg-title')).toHaveText('绘制表中数据');
  };
  await start();
  const dialog = page.getByRole('dialog'), plot = dialog.getByRole('button', { name: '绘制' });
  await expect(dialog.getByLabel('横坐标 x').locator('option')).toHaveCount(1);
  await expect(dialog.getByLabel('纵坐标 y').locator('option')).toHaveCount(1);
  await expect(plot).toBeEnabled();
  await dialog.getByText('极坐标系', { exact: true }).click();
  await expect(dialog.getByLabel('半径 r')).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__app.active.store.page.objects.map((o: Obj) => o.def.k))).toEqual(['free', 'free', 'measure', 'table']);
  await start();
  await plot.click();
  const output = await page.evaluate(() => {
    const v = window.__app.active, st = v.store, point = st.get(v.sel[0]).def;
    return { point: point.k, x: st.get(point.x).def.value, y: st.get(point.y).def.value, row: st.get(4).def.rows[0][0] };
  });
  expect(output).toEqual({ point: 'plotxy', x: output.row, y: output.row, row: output.row });
});

test('混合表格可交换数值列，使用角度列在极坐标中绘点', async ({ page }) => {
  await page.evaluate(() => {
    const v = window.__app.active, st = v.store;
    const point = st.add({ k: 'free', x: 250, y: 160 });
    const coords = st.add({ k: 'measure', m: 'coords', refs: [point.id] });
    const angle = st.add({ k: 'param', name: '角度值', value: 90, unit: 'angle' });
    const radius = st.add({ k: 'param', name: '半径值', value: 2, unit: 'none' });
    const table = st.add({ k: 'table', cols: [coords.id, angle.id, radius.id], rows: [[[1, 2], 90, 2], [[2, 3], 'undefined', 3]] });
    v.setSel([table.id]);
  });
  await openMenu(page, '绘图');
  await menuItem(page, '绘制表中数据').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('极坐标系', { exact: true }).click();
  const radius = dialog.getByLabel('半径 r'), angle = dialog.getByLabel('极角 θ');
  await expect(radius.locator('option')).toHaveCount(2);
  await radius.selectOption('2');
  await angle.selectOption('1');
  await dialog.getByRole('button', { name: '绘制' }).click();
  const result = await page.evaluate(() => {
    const v = window.__app.active, st = v.store, id = v.sel[0], point = st.get(id).def;
    const sys = st.results.get(point.sys).shape, p = st.results.get(id).shape.p;
    return { count: v.sel.length, polar: point.polar, grid: st.get(point.sys).def.grid, p, expected: { x: sys.origin.x, y: sys.origin.y + 2 * sys.uy.y } };
  });
  expect(result).toMatchObject({ count: 1, polar: true, grid: 'polar' });
  expect(result.p.x).toBeCloseTo(result.expected.x);
  expect(result.p.y).toBeCloseTo(result.expected.y);
});

test('文本格式菜单保持编辑及选区，快捷键也应用于选中的字形', async ({ page }) => {
  await page.locator('.tool[data-group=text]').click();
  const from = await canvasPoint(page, 150, 170), to = await canvasPoint(page, 440, 240);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  const editor = page.locator('textarea.textedit');
  await expect(editor).toBeFocused();
  await page.keyboard.type('Abc Def');
  await page.keyboard.press('Control+a');
  await openMenu(page, '显示');
  await menuItem(page, '文本').hover();
  await menuItem(page, '粗体').click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveCSS('font-weight', '700');
  expect(await editor.evaluate((e: HTMLTextAreaElement) => [e.selectionStart, e.selectionEnd])).toEqual([0, 7]);
  await page.keyboard.press('Control+i');
  await expect(editor).toHaveCSS('font-style', 'italic');
  await openMenu(page, '显示');
  await menuItem(page, '隐藏文本工具栏').click();
  await expect(page.locator('#textbar')).toBeHidden();
  await expect(editor).toBeFocused();
  await editor.evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(4, 7));
  await openMenu(page, '显示');
  await menuItem(page, '文本').hover();
  await menuItem(page, '下划线').click();
  const preview = page.locator('.textedit-preview');
  await expect(editor).toBeFocused();
  await expect(preview.getByText('Def', { exact: true })).toHaveCSS('text-decoration-line', 'underline');
  await expect(preview.getByText('Abc', { exact: true })).toHaveCSS('text-decoration-line', 'none');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__app.active.store.page.objects[0].def.runs.map((r: TextRun) => [r.text, r.font.bold, r.font.italic, r.font.underline])))
    .toEqual([['Abc ', true, true, false], ['Def', true, true, true]]);
});

test('工具栏和控制台菜单显示下一步操作，包括动画自动打开控制台', async ({ page }) => {
  for (const [name, selector] of [['文本工具栏', '#textbar'], ['运动控制台', '.motion']]) {
    await openMenu(page, '显示');
    await menuItem(page, `显示${name}`).click();
    await expect(page.locator(selector)).toBeVisible();
    await openMenu(page, '显示');
    await menuItem(page, `隐藏${name}`).click();
    await expect(page.locator(selector)).toBeHidden();
  }
  await page.evaluate(() => {
    const v = window.__app.active, st = v.store;
    const a = st.add({ k: 'free', x: 300, y: 300 }).id, b = st.add({ k: 'free', x: 500, y: 300 }).id;
    const path = st.add({ k: 'seg', a, b }).id;
    v.setSel([st.add({ k: 'onpath', path, t: 0.5 }).id]);
  });
  await openMenu(page, '显示');
  await menuItem(page, '生成点的动画').click();
  await expect(page.locator('.motion')).toBeVisible();
  await openMenu(page, '显示');
  await menuItem(page, '隐藏运动控制台').click();
  await expect(page.locator('.motion')).toBeHidden();
  await openMenu(page, '显示');
  await expect(menuItem(page, '显示运动控制台')).toBeVisible();
});

async function command(page: Page, menu: string, name: string) {
  await openMenu(page, menu);
  await menuItem(page, name).click();
}

async function tool(page: Page, group: string) {
  await page.locator(`.tool[data-group=${group}]`).click();
}

async function dragCanvas(page: Page, from: [number, number], to: [number, number]) {
  const [a, b] = await Promise.all([canvasPoint(page, ...from), canvasPoint(page, ...to)]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
}

const selection = (page: Page) => page.evaluate(() => window.__app.active.sel);
const objects = (page: Page): Promise<Obj[]> => page.evaluate(() => window.__app.active.store.page.objects);

async function lineFixture(page: Page) {
  return page.evaluate(() => {
    const st = window.__app.active.store;
    const a = st.add({ k: 'free', x: 220, y: 210 }).id, b = st.add({ k: 'free', x: 420, y: 210 }).id;
    const seg = st.add({ k: 'seg', a, b }).id;
    return { a, b, seg };
  });
}

test('Tab 从中点切到左端点，混合选区保持不变，两种全选顺序分配相同标签', async ({ page }) => {
  for (const tabFirst of [false, true]) {
    if (tabFirst) { await page.reload(); await page.waitForFunction(() => !!window.__app); }
    const { a, b, seg } = await lineFixture(page);
    await clickCanvas(page, 320, 210);
    await page.keyboard.press('Control+m');
    const mid = (await objects(page)).find(o => o.def.k === 'mid')!.id;
    await page.keyboard.press('Escape');
    if (tabFirst) {
      await clickCanvas(page, 320, 210);
      await page.keyboard.press('Tab');
      expect(await selection(page)).toEqual([a]);
    }
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+k');
    const labels = new Map((await objects(page)).map(o => [o.id, o.label]));
    expect([a, b, mid, seg].map(id => labels.get(id))).toEqual(['A', 'B', 'C', 'j']);
    await page.keyboard.press('Escape');
    await clickCanvas(page, 320, 210);
    await page.keyboard.press('Tab');
    expect(await selection(page)).toEqual([a]);
    await page.keyboard.press('Control+k');
    expect((await objects(page)).find(o => o.id === a)?.labelShown).toBe(false);
    await clickCanvas(page, 280, 210);
    await page.keyboard.press('Tab');
    expect(await selection(page)).toEqual([a, seg]);
  }
});

test('状态栏跟随箭头指向对象和选择，取消菜单时保留选择并清空状态', async ({ page }) => {
  const { seg } = await lineFixture(page);
  await clickCanvas(page, 320, 210);
  await page.keyboard.press('Control+m');
  await expect(page.locator('#status')).toHaveText(/拖动.*取消选择.*点/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#status')).toHaveText(/拖动.*单击可选择此点/);
  await clickCanvas(page, 280, 210);
  await expect(page.locator('#status')).toHaveText(/拖动.*取消选择.*线段/);
  await openMenu(page, '显示');
  await page.keyboard.press('Escape');
  expect(await selection(page)).toEqual([seg]);
  await expect(page.locator('#status')).toHaveText('');
  await openMenu(page, '显示');
  await expect(menuItem(page, '隐藏线段')).not.toHaveClass(/disabled/);
});

test('路径点直接启动动画，选父对象暂停，选回子点继续，停止后可重播', async ({ page }) => {
  const { seg } = await lineFixture(page);
  const point = await page.evaluate(seg => window.__app.active.store.add({ k: 'onpath', path: seg, t: 0.5 }).id, seg);
  await clickCanvas(page, 320, 210);
  await command(page, '显示', '生成点的动画');
  const t = () => page.evaluate(id => window.__app.active.store.ctx.tOverride?.get(id), point);
  await expect.poll(t).not.toBeUndefined();
  const target = page.locator('.mo-target option:checked');
  await expect(target).toHaveText('线上的点');
  await page.keyboard.press('Alt+ArrowUp');
  expect(await selection(page)).toEqual([seg]);
  await expect(target).toHaveText('线段');
  const stopped = await t();
  await expect.poll(() => page.evaluate(() => window.__app.anim.running)).toBe(false);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await t()).toBe(stopped);
  await page.keyboard.press('Alt+ArrowDown');
  expect(await selection(page)).toContain(point);
  await expect.poll(t).not.toBe(stopped);
  await page.locator('.motion button[data-k=stop]').click();
  await expect(target).toHaveText('线上的点');
  await page.locator('.motion button[data-k=play]').click();
  await expect.poll(() => page.evaluate(() => window.__app.anim.running)).toBe(true);
});

test('线段标签显示在下方并跨撤消重做保留，右键 T 切换追踪', async ({ page }) => {
  const { a, b, seg } = await lineFixture(page);
  await page.evaluate(({ a, b, seg }) => {
    const st = window.__app.active.store;
    st.remove([seg]);
    st.run('构造线段', () => st.add({ k: 'seg', a, b }));
  }, { a, b, seg });
  await clickCanvas(page, 320, 210);
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Control+z');
  expect((await objects(page)).map(o => o.def.k)).toEqual(['free', 'free']);
  await page.keyboard.press('Control+r');
  const state = await page.evaluate(() => {
    const st = window.__app.active.store;
    const o = st.page.objects.find((o: Obj) => o.def.k === 'seg')!;
    return { o, shape: st.results.get(o.id)?.shape };
  });
  expect(state.o).toMatchObject({ label: 'j', labelShown: true });
  expect(labelAnchor(state.o, state.shape)!.y).toBeGreaterThan(210);
  const at = await canvasPoint(page, 320, 210);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect(page.locator('.ctxmenu .nm', { hasText: '追踪线段(T)' })).toBeVisible();
  await page.keyboard.press('t');
  expect((await objects(page)).find(o => o.def.k === 'seg')?.trace).toBe(true);
});

test('点工具在相交线段上创建交点，保留其几何依赖', async ({ page }) => {
  const { seg } = await lineFixture(page);
  const crossing = await page.evaluate(() => {
    const st = window.__app.active.store;
    const a = st.add({ k: 'free', x: 320, y: 100 }).id, b = st.add({ k: 'free', x: 320, y: 310 }).id;
    return st.add({ k: 'seg', a, b }).id;
  });
  await tool(page, 'point');
  await clickCanvas(page, 320, 210);
  const point = (await objects(page)).at(-1)!;
  expect(point.def.k).toBe('inter');
  if (point.def.k === 'inter') expect(new Set([point.def.a, point.def.b])).toEqual(new Set([seg, crossing]));
  expect(await selection(page)).toEqual([point.id]);
});

test('线上点和母线同时选中时可分离，线上点的隐藏命令称为点', async ({ page }) => {
  const { seg } = await lineFixture(page);
  await page.evaluate(() => window.__app.active.store.add({ k: 'free', x: 320, y: 320 }));
  await clickCanvas(page, 320, 320);
  await clickCanvas(page, 280, 210);
  await command(page, '编辑', '合并点到线段');
  await page.keyboard.press('Escape');
  await clickCanvas(page, 320, 210);
  await openMenu(page, '显示');
  await expect(menuItem(page, '隐藏点')).not.toHaveClass(/disabled/);
  await page.keyboard.press('Escape');
  await clickCanvas(page, 280, 210);
  await command(page, '编辑', '从线段分离点');
  expect((await objects(page)).at(-1)?.def).toEqual({ k: 'free', x: 320, y: 210 });
  expect(await selection(page)).toContain(seg);
});

test('已有坐标系时双选长度值可定义单位长度，新坐标系按选择顺序确定横纵比例', async ({ page }) => {
  await command(page, '绘图', '定义坐标系');
  const { seg } = await lineFixture(page);
  const distances = await page.evaluate(seg => {
    const v = window.__app.active, st = v.store;
    const a = st.add({ k: 'free', x: 220, y: 360 }).id, b = st.add({ k: 'free', x: 320, y: 360 }).id;
    const second = st.add({ k: 'seg', a, b }).id;
    const x = st.add({ k: 'measure', m: 'length', refs: [seg] }, { at: { x: 60, y: 40 } }).id;
    const y = st.add({ k: 'measure', m: 'length', refs: [second] }, { at: { x: 60, y: 100 } }).id;
    window.__app.refresh();
    return [x, y];
  }, seg);
  await page.keyboard.press('Escape');
  await clickCanvas(page, 68, 47);
  await clickCanvas(page, 68, 107);
  expect(await selection(page)).toEqual(distances);
  await command(page, '绘图', '定义单位长度');
  const result = await page.evaluate(() => {
    const st = window.__app.active.store, sys = st.coordinateSystem!;
    return { count: st.page.objects.filter((o: Obj) => o.def.k === 'sys').length, def: sys.def, shape: st.results.get(sys.id)?.shape };
  });
  expect(result.count).toBe(2);
  expect(result.def).toMatchObject({ k: 'sys', grid: 'rect', unitX: distances[0], unitY: distances[1] });
  expect(result.shape).toMatchObject({ k: 'sys', ux: { x: 200, y: 0 }, uy: { x: 0, y: -100 } });
});

test('多边形撤消及重做包含工具新建的顶点，保留已有点', async ({ page }) => {
  const original = await page.evaluate(() => window.__app.active.store.add({ k: 'free', x: 220, y: 210 }).id);
  await tool(page, 'poly');
  for (const p of [[220, 210], [420, 210], [320, 310], [220, 210]]) await clickCanvas(page, p[0], p[1]);
  const made = (await objects(page)).map(o => o.def.k);
  expect(made.slice(0, 4)).toEqual(['free', 'free', 'free', 'poly']);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  expect((await objects(page)).map(o => o.id)).toEqual([original]);
  await page.keyboard.press('Control+r');
  expect((await objects(page)).map(o => o.def.k)).toEqual(made);
});

test('信息工具的中点沿用点序号，第二次 Esc 才离开', async ({ page }) => {
  const { seg } = await lineFixture(page);
  await clickCanvas(page, 320, 210);
  await page.keyboard.press('Control+m');
  const [mid] = await selection(page);
  await tool(page, 'info');
  await clickCanvas(page, 320, 210);
  const desc = await page.evaluate(({ mid, seg }) => {
    const app = window.__app;
    return [app.describeForInfo(app.active, mid), app.describeForInfo(app.active, seg)];
  }, { mid, seg });
  expect(desc[0]).toMatch(/^中点 #3/);
  expect(desc[1]).toMatch(/^线段 #1/);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__app.active.tool)).toBe('info');
  expect(await selection(page)).toEqual([mid]);
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__app.active.tool)).toBe('move');
});

test('从端点开始拖动替换线段选区，距离度量保留可见', async ({ page }) => {
  await tool(page, 'point');
  await clickCanvas(page, 220, 210);
  await clickCanvas(page, 420, 210);
  await tool(page, 'ruler');
  await clickCanvas(page, 220, 210);
  await clickCanvas(page, 420, 210);
  await tool(page, 'arrow');
  await dragCanvas(page, [420, 210], [480, 250]);
  const [a, b] = await objects(page);
  expect(a.def).toEqual({ k: 'free', x: 220, y: 210 });
  expect(b.def).toEqual({ k: 'free', x: 480, y: 250 });
  expect(await selection(page)).toEqual([b.id]);
  await page.keyboard.press('Escape');
  await clickCanvas(page, 220, 210);
  await clickCanvas(page, 480, 250);
  await command(page, '度量', '距离');
  await dragCanvas(page, [480, 250], [520, 290]);
  expect(await selection(page)).toEqual([b.id]);
  await command(page, '显示', '隐藏点');
  const after = await objects(page);
  expect(after.find(o => o.id === b.id)?.hidden).toBe(true);
  expect(after.find(o => o.def.k === 'measure')?.hidden).toBe(false);
});

test('已有线上点选中时拖线段，两端和线上点同量平移', async ({ page }) => {
  const { seg } = await lineFixture(page);
  const point = await page.evaluate(seg => window.__app.active.store.add({ k: 'onpath', path: seg, t: 0.5 }).id, seg);
  await clickCanvas(page, 320, 210);
  expect(await selection(page)).toEqual([point]);
  await dragCanvas(page, [270, 210], [310, 250]);
  const [a, b, , p] = await objects(page);
  expect(a.def).toEqual({ k: 'free', x: 260, y: 250 });
  expect(b.def).toEqual({ k: 'free', x: 460, y: 250 });
  expect(p.def).toEqual({ k: 'onpath', path: seg, t: 0.5 });
});

test('圆和三角形度量显示定义点名称、实际测量数值及面积单位', async ({ page }) => {
  const { a, b } = await page.evaluate(() => {
    const st = window.__app.active.store;
    const a = st.add({ k: 'free', x: 260, y: 240 }).id;
    const b = st.add({ k: 'free', x: 360, y: 240 }).id;
    st.add({ k: 'circle', c: a, p: b });
    return { a, b };
  });
  await clickCanvas(page, 260, 140);
  await command(page, '度量', '半径');
  await page.keyboard.press('Escape');
  await clickCanvas(page, 260, 140);
  await command(page, '度量', '圆周长');
  await page.keyboard.press('Escape');
  await page.evaluate(({ a, b }) => {
    const st = window.__app.active.store;
    const c = st.add({ k: 'free', x: 260, y: 340 }).id;
    st.add({ k: 'poly', pts: [a, b, c] });
  }, { a, b });
  await clickCanvas(page, 285, 270);
  await command(page, '度量', '面积');
  await page.keyboard.press('Escape');
  await clickCanvas(page, 285, 270);
  await command(page, '度量', '周长');
  const result = await page.evaluate(() => {
    const st: import('../src/core/store').Store = window.__app.active.store;
    return { page: st.page, results: [...st.results] };
  });
  const values = result.page.objects.filter(o => o.def.k === 'measure').map(o => valueText(result.page, new Map(result.results), o));
  expect(values).toEqual(['⊙AB的半径 = 2.65厘米', '⊙AB的周长 = 16.62厘米', '△ABC的面积 = 3.50厘米²', '△ABC的周长 = 9.03厘米']);
});

test('点的颜色和点型不额外占撤消步骤，重做恢复蓝色最大点', async ({ page }) => {
  await tool(page, 'point');
  await clickCanvas(page, 280, 240);
  await tool(page, 'arrow');
  await openMenu(page, '显示');
  await menuItem(page, '颜色').hover();
  await page.locator('#menubar .top.open .sw').nth(6).click();
  await openMenu(page, '显示');
  await menuItem(page, '点型').hover();
  await menuItem(page, '最大').click();
  expect((await objects(page))[0].style).toMatchObject({ color: '#0000ff', pointSize: 3 });
  await page.keyboard.press('Control+z');
  expect(await objects(page)).toEqual([]);
  await page.keyboard.press('Control+r');
  expect((await objects(page))[0].style).toMatchObject({ color: '#0000ff', pointSize: 3 });
});

test('可用已有线段直接反射，标记角度没有成功提示且旋转参数显示角名', async ({ page }) => {
  const { a } = await lineFixture(page);
  const target = await page.evaluate(() => window.__app.active.store.add({ k: 'free', x: 320, y: 310 }).id);
  await clickCanvas(page, 320, 310);
  await command(page, '变换', '反射');
  const result = await page.evaluate(() => {
    const st = window.__app.active.store;
    return st.results.get(st.page.objects.at(-1)!.id)?.shape;
  });
  expect(result).toEqual({ k: 'pt', p: { x: 320, y: 110 } });
  await page.keyboard.press('Escape');
  await clickCanvas(page, 420, 210);
  await clickCanvas(page, 220, 210);
  await clickCanvas(page, 320, 310);
  await command(page, '变换', '标记角度');
  await expect(page.locator('#status')).toHaveText('');
  await page.evaluate(id => window.__app.active.setSel([id]), a);
  await command(page, '变换', '标记中心');
  await page.evaluate(id => window.__app.active.setSel([id]), target);
  await command(page, '变换', '旋转');
  await expect(page.locator('.dlg')).toContainText('∠BAC');
  await page.keyboard.press('Escape');
});

async function createCaption(page: Page) {
  await page.evaluate(() => { window.__app.settings.font.size = 14; });
  await tool(page, 'text');
  await expect(page.locator('#status')).toHaveText('');
  const at = await canvasPoint(page, 220, 210);
  await page.mouse.move(at.x, at.y);
  await expect(page.locator('#status')).toHaveText(/拖动创建文字说明/);
  await page.mouse.dblclick(at.x, at.y);
  await page.locator('.textedit').fill('AB');
  await clickCanvas(page, 510, 285);
  await tool(page, 'arrow');
  await page.keyboard.press('Escape');
  return at;
}

test('双击文本后输入会替换所点的词', async ({ page }) => {
  const at = await createCaption(page);
  await page.mouse.dblclick(at.x + 8, at.y + 7);
  await page.keyboard.type('C');
  await clickCanvas(page, 510, 285);
  expect((await objects(page)).find(o => o.def.k === 'text')?.def).toMatchObject({ text: 'C' });
});

for (const action of ['粗体', '斜体', '增大尺寸', '减小尺寸'] as const) {
  test(`文本${action}后一次撤消移除文本，重做带回格式及字号`, async ({ page }) => {
    const at = await createCaption(page);
    await page.mouse.click(at.x + 8, at.y + 7);
    await expect(page.locator('#textbar select').nth(1)).toBeEnabled();
    await openMenu(page, '显示');
    await menuItem(page, '文本').hover();
    await menuItem(page, action).click();
    const saved = (await objects(page))[0].def;
    expect(saved).toMatchObject({ text: 'AB', font: {
      bold: action === '粗体', italic: action === '斜体', size: action === '增大尺寸' ? 16 : action === '减小尺寸' ? 12 : 14,
    } });
    await page.keyboard.press('Control+z');
    expect(await objects(page)).toEqual([]);
    await expect(page.locator('#textbar select').nth(1)).toBeDisabled();
    await page.keyboard.press('Control+r');
    expect((await objects(page))[0].def).toEqual(saved);
    await expect(page.locator('#textbar select').nth(1)).toBeEnabled();
  });
}

test('取消选择后，新文本沿用最后应用的 14 磅和下划线', async ({ page }) => {
  const at = await createCaption(page);
  await page.mouse.click(at.x + 8, at.y + 7);
  await openMenu(page, '显示');
  await menuItem(page, '文本').hover();
  await menuItem(page, '增大尺寸').click();
  await page.keyboard.press('Control+u');
  await clickCanvas(page, 510, 285);
  await page.mouse.click(at.x + 8, at.y + 7);
  await openMenu(page, '显示');
  await menuItem(page, '文本').hover();
  await menuItem(page, '减小尺寸').click();
  await clickCanvas(page, 510, 285);
  await tool(page, 'text');
  const next = await canvasPoint(page, 420, 340);
  await page.mouse.dblclick(next.x, next.y);
  const font = await page.evaluate(() => window.__app.active.textEditFont());
  expect(font).toMatchObject({ name: 'Times New Roman', size: 14, underline: true });
});
