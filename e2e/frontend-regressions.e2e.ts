import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__app?.active);
});

test('自定义工具切页后重新拾取前提，变换标记只作用于原页面', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app, v = app.active, st = v.store;
    st.run('准备两页', () => {
      const first = st.add({ k: 'free', x: 110, y: 120 });
      st.addPage(false);
      st.add({ k: 'free', x: 150, y: 160 });
      v.switchPage(0);
      v.markCenter(first.id);
      app.customTool = {
        name: '连接两点', inputs: [{ index: 101, kind: 'point' }, { index: 102, kind: 'point' }],
        objects: [
          { ...first, id: 101 }, { ...first, id: 102 },
          { id: 103, def: { k: 'seg', a: 101, b: 102 }, style: first.style, hidden: false, labelShown: false },
        ],
      };
    });
    app.setTool('custom');
    app.refresh();
  });
  const canvas = page.locator('.docwin .cv').last();
  await canvas.click({ position: { x: 110, y: 120 } });
  await page.locator('#pagebar button').nth(1).click();
  await expect.poll(() => page.evaluate(() => window.__app.active.marks.center)).toBeUndefined();
  await canvas.click({ position: { x: 350, y: 200 } });
  expect(await page.evaluate(() => window.__app.active.store.page.objects.map((o: any) => o.def.k))).toEqual(['free', 'free']);
  await canvas.click({ position: { x: 550, y: 280 } });
  expect(await page.evaluate(() => window.__app.active.store.page.objects.at(-1).def)).toEqual({ k: 'seg', a: 2, b: 3 });
  await page.locator('#pagebar button').first().click();
  expect(await page.evaluate(() => window.__app.active.marks.center)).toBe(1);
});

test('撤消重建页面后仍保留另一页的选区', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app, v = app.active, st = v.store;
    st.run('准备两页', () => {
      const point = st.add({ k: 'free', x: 100, y: 100 });
      v.setSel([point.id]);
      const selection = v.sel.slice();
      st.addPage(false);
      v.switchPage(0);
      v.setSel(selection);
    });
    app.refresh();
  });
  await page.locator('#pagebar button').nth(1).click();
  await page.evaluate(() => {
    const v = window.__app.active;
    v.store.run('添加第二页的点', () => v.store.add({ k: 'free', x: 200, y: 200 }));
    window.__app.refresh();
  });
  await page.keyboard.press('Control+z');
  expect(await page.evaluate(() => window.__app.active.store.page.objects.length)).toBe(0);
  await page.locator('#pagebar button').first().click();
  expect(await page.evaluate(() => window.__app.active.sel)).toEqual([1]);
});

test('只读课件仍可选点，鼠标工具和参数快捷键不会修改页面或报错', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.evaluate(() => {
    const app = window.__app, v = app.active, st = v.store;
    st.run('准备只读内容', () => {
      st.add({ k: 'free', x: 100, y: 100 });
      st.add({ k: 'param', name: 't', value: 3, unit: 'none', showEdit: true }, { at: { x: 120, y: 230 } });
    });
    st.protectedReason = '测试用只读课件';
    app.refresh();
  });
  const canvas = page.locator('.docwin .cv').last();
  await canvas.click({ position: { x: 100, y: 100 } });
  expect(await page.evaluate(() => window.__app.active.sel)).toEqual([1]);
  expect(await page.evaluate(() => {
    const app = window.__app;
    return [36878, 36879, 36881, 36873].map(id => app.queryMenu(id).enabled);
  })).toEqual([false, true, false, true]);
  await page.keyboard.press('Control+x');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const { x, y } = (await canvas.boundingBox())!;
  await page.mouse.move(x + 100, y + 100);
  await page.mouse.down();
  await page.mouse.move(x + 180, y + 160, { steps: 3 });
  await page.mouse.up();
  await page.evaluate(() => window.__app.setTool('point'));
  await canvas.click({ position: { x: 280, y: 140 } });
  await page.evaluate(() => {
    const app = window.__app;
    app.setTool('move');
    app.active.setSel([2]);
  });
  await page.keyboard.press('+');
  expect(await page.evaluate(() => window.__app.active.store.page.objects.map((o: any) => o.def))).toEqual([
    { k: 'free', x: 100, y: 100 }, { k: 'param', name: 't', value: 3, unit: 'none', showEdit: true },
  ]);
  expect(errors).toEqual([]);
});

test('打印预览期间键盘不编辑画板，Esc 关闭后恢复操作', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app, v = app.active;
    const point = v.store.run('构造点', () => v.store.add({ k: 'free', x: 120, y: 140 }));
    v.setSel([point.id]);
    app.printPreview(v);
  });
  const preview = page.locator('#printpreview');
  await expect(preview).toBeVisible();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Alt+t');
  expect(await page.evaluate(() => window.__app.active.store.page.objects.length)).toBe(1);
  await expect(page.locator('#menubar .top.open')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await page.keyboard.press('Delete');
  expect(await page.evaluate(() => window.__app.active.store.page.objects.length)).toBe(0);
});

test('图片导出包含移出原图边界的点标签', async ({ page }) => {
  const chart = await page.evaluate(async () => {
    const { renderPageImage } = await import('/src/ui/print.ts');
    const v = window.__app.active;
    v.store.run('远移标签', () => v.store.add({ k: 'free', x: 40, y: 50 }, { label: '远处文本', labelShown: true, labelDx: 240, labelDy: 110 }));
    return renderPageImage(v);
  });
  expect(chart.w).toBeGreaterThan(300);
  expect(chart.h).toBeGreaterThan(150);
});

test('取消文档选项时关闭增加页菜单，重新打开后可正常增页', async ({ page }) => {
  const openOptions = () => page.evaluate(() => { void window.__app.exec(36871); });
  const add = page.getByRole('button', { name: '增加页(A)' });
  const menu = page.locator('.popup-menu');
  await openOptions();
  await add.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(menu).toHaveCount(0);
  expect(await page.evaluate(() => window.__app.active.store.doc.pages.length)).toBe(1);
  await openOptions();
  await add.click();
  await menu.getByText('空白页面', { exact: true }).click();
  await page.getByRole('button', { name: '确定', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__app.active.store.doc.pages.length)).toBe(2);
});

test('另存后的标题和保存基线随撤消、重做保持一致', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const app = window.__app, v = app.active, st = v.store;
    const point = st.run('放点', () => st.add({ k: 'free', x: 100, y: 100 }));
    v.setSel([point.id]);
    (window as any).showSaveFilePicker = async () => ({
      name: '课堂练习.gsp', createWritable: async () => ({ write: async () => undefined, close: async () => undefined }),
    });
    const ok = await app.save(v, true);
    const state = () => ({ name: st.doc.name, dirty: st.dirty, count: st.page.objects.length });
    const saved = state();
    await app.exec(36876);
    const undone = state();
    await app.exec(36877);
    return { ok, saved, undone, redone: state() };
  });
  expect(result).toEqual({
    ok: true,
    saved: { name: '课堂练习', dirty: false, count: 1 },
    undone: { name: '课堂练习', dirty: true, count: 0 },
    redone: { name: '课堂练习', dirty: false, count: 1 },
  });
});

test('撤消到已保存状态后清除旧的恢复快照', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const app = window.__app, v = app.active, st = v.store;
    const key = `newgsp.recovery.${v.rid}`;
    st.run('放点', () => st.add({ k: 'free', x: 100, y: 100 }));
    app.checkpointRecovery();
    const hadSnapshot = localStorage.getItem(key) !== null;
    await app.exec(36876);
    return { hadSnapshot, dirty: st.dirty, hasSnapshot: localStorage.getItem(key) !== null };
  });
  expect(result).toEqual({ hadSnapshot: true, dirty: false, hasSnapshot: false });
});

test('关闭确认期间重复关闭或退出只保留一次询问', async ({ page }) => {
  const rid = await page.evaluate(() => {
    const app = window.__app, v = app.active;
    v.store.run('放点', () => v.store.add({ k: 'free', x: 100, y: 100 }));
    void app.closeDocument(v);
    return v.rid;
  });
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.evaluate(async () => {
    const app = window.__app;
    void app.closeDocument(app.active);
    void app.quit();
    await Promise.resolve();
  });
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__app.active.rid)).toBe(rid);
  await page.evaluate(() => { void window.__app.closeDocument(window.__app.active); });
  await page.getByRole('button', { name: '不保存', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__app.active.rid)).not.toBe(rid);
});

test('只读课件的移动按钮可演示并保留保存前的点定义', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.evaluate(() => {
    const app = window.__app, v = app.active, st = v.store;
    st.run('准备移动按钮', () => {
      const a = st.add({ k: 'free', x: 100, y: 100 });
      const b = st.add({ k: 'free', x: 280, y: 100 });
      st.add({ k: 'button', text: '演示移动', at: { x: 100, y: 200 }, w: 90, h: 25, action: { type: 'move', from: a.id, to: b.id, speed: 'high' } });
    });
    st.markSaved();
    st.protectedReason = '测试用只读课件';
    app.refresh();
  });
  await page.locator('.docwin .cv').last().click({ position: { x: 126, y: 212 } });
  await expect.poll(() => page.evaluate(() => window.__app.active.store.results.get(1)?.shape?.p?.x), { timeout: 1000 }).toBe(280);
  expect(await page.evaluate(() => {
    const st = window.__app.active.store;
    return { def: st.get(1).def, dirty: st.dirty };
  })).toEqual({ def: { k: 'free', x: 100, y: 100 }, dirty: false });
  expect(errors).toEqual([]);
});

test('剪贴板读取结束时不会把粘贴合并进正在进行的拖动事务', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const app = window.__app, v = app.active, st = v.store;
    const a = st.run('放置点', () => st.add({ k: 'free', x: 100, y: 100 }));
    v.setSel([a.id]);
    Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async () => undefined });
    let resolveRead!: (items: ClipboardItem[]) => void;
    let reading!: () => void;
    const started = new Promise<void>(resolve => { reading = resolve; });
    Object.defineProperty(navigator.clipboard, 'read', {
      configurable: true,
      value: () => new Promise(resolve => { resolveRead = resolve; reading(); }),
    });
    app.copy(v);
    const done = app.paste(v);
    await started;
    st.begin('移动点');
    st.moveFree(a.id, 200, 100);
    resolveRead([]);
    await done;
    st.commit();
    return st.page.objects.map((o: import('../src/core/model').Obj) => o.def);
  });
  expect(result).toEqual([{ k: 'free', x: 200, y: 100 }]);
});

test('撤消和重做清理已消失的中心标记与未完成线段的起点', async ({ page }) => {
  await page.evaluate(() => window.__app.setTool('segment'));
  const canvas = page.locator('.docwin .cv').last();
  await canvas.click({ position: { x: 120, y: 120 } });
  await page.evaluate(() => window.__app.active.markCenter(1));
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+r');
  await canvas.click({ position: { x: 280, y: 120 } });
  expect(await page.evaluate(() => {
    const v = window.__app.active;
    return { center: v.marks.center, defs: v.store.page.objects.map((o: import('../src/core/model').Obj) => o.def) };
  })).toEqual({ center: undefined, defs: [{ k: 'free', x: 120, y: 120 }, { k: 'free', x: 280, y: 120 }] });
});

test('从另一页重做后按目标页选中恢复的对象', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app, st = app.active.store;
    st.run('准备两页', () => {
      st.add({ k: 'free', x: 100, y: 100 });
      st.addPage(false);
    });
    st.run('第二页放点', () => st.add({ k: 'free', x: 200, y: 200 }));
    app.refresh();
  });
  await page.keyboard.press('Control+z');
  await page.locator('#pagebar button').first().click();
  await page.keyboard.press('Control+r');
  expect(await page.evaluate(() => {
    const v = window.__app.active;
    return { current: v.store.doc.current, sel: v.sel, def: v.store.get(1)?.def };
  })).toEqual({ current: 1, sel: [1], def: { k: 'free', x: 200, y: 200 } });
});

test('线段的平移象仍可构造路径点，圆的平移象仍可度量半径', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const app = window.__app, v = app.active, st = v.store;
    const [line, circle] = st.run('准备平移象', () => {
      const a = st.add({ k: 'free', x: 100, y: 100 });
      const b = st.add({ k: 'free', x: 180, y: 100 });
      const by = { mode: 'rect' as const, dx: 1, dy: 0 };
      const seg = st.add({ k: 'seg', a: a.id, b: b.id });
      const circ = st.add({ k: 'circle', c: a.id, p: b.id });
      return [seg.id, circ.id].map(src => st.add({ k: 'translate', src, by }).id);
    });
    v.setSel([line]);
    const menu = app.queryMenu(36924);
    await app.exec(36924);
    const point = st.get(v.sel[0])?.def;
    v.setSel([circle]);
    await app.exec(36961);
    const measurement = st.results.get(v.sel[0])?.shape;
    return { menu, pointOnLine: point?.k === 'onpath' && point.path === line, radius: measurement?.k === 'num' ? measurement.q.v : undefined };
  });
  expect(result.menu).toMatchObject({ enabled: true, name: '线段上的点' });
  expect(result.pointOnLine).toBe(true);
  expect(result.radius).toBeCloseTo(80 * 2.54 / 96);
});
