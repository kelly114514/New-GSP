import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__app?.active);
});

test('编辑计算保留原参数，同名参数可从列表分别选择', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app, v = app.active, st = v.store;
    st.run('放置同名参数和计算', () => {
      const param = (value: number) => st.add({ k: 'param', name: 'a', value, unit: 'none', showEdit: false });
      param(2);
      const target = param(7);
      const calc = st.add({ k: 'calc', expr: { t: 'ref', id: target.id }, unit: 'none' });
      st.markSaved();
      v.setSel([calc.id]);
    });
    void app.exec(36894);
  });
  const input = page.locator('input.expr'), ok = page.getByRole('button', { name: '确定', exact: true });
  await expect(input).toHaveValue('〔a·2〕');
  await expect(page.locator('.expr-preview')).toContainText('7.00');
  await ok.click();
  expect(await page.evaluate(() => window.__app.active.store.dirty)).toBe(false);
  await page.evaluate(() => { void window.__app.exec(36894); });
  await input.fill('a+1');
  await expect(ok).toBeDisabled();
  await expect(page.locator('.expr-preview')).toContainText('重名');
  await input.fill('〔a·2〕+1');
  await expect(page.locator('.expr-preview')).toContainText('8.00');
  await ok.click();
  expect(await page.evaluate(() => window.__app.active.store.get(3).def.expr.a.id)).toBe(2);
  await page.evaluate(() => { void window.__app.exec(36971); });
  await page.locator('.calc-menus select').first().selectOption({ label: '〔a·1〕 = 2.00' });
  await expect(input).toHaveValue('〔a·1〕');
  await ok.click();
  expect(await page.evaluate(() => window.__app.active.store.get(4).def.expr.id)).toBe(1);
});

test('计算与函数编辑阻止直接或传递的循环依赖', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app, v = app.active, st = v.store;
    st.run('放置计算和函数', () => {
      const a = st.add({ k: 'calc', expr: { t: 'num', v: 2 }, unit: 'none' }, { label: 'A' });
      st.add({ k: 'calc', expr: { t: 'ref', id: a.id }, unit: 'none' }, { label: 'B' });
      const f = st.add({ k: 'func', name: 'f', expr: { t: 'x' }, param: 'x' });
      st.add({ k: 'func', name: 'g', expr: { t: 'call', func: f.id, a: { t: 'x' } }, param: 'x' });
      v.setSel([a.id]);
    });
    void app.exec(36894);
  });
  const input = page.locator('input.expr'), ok = page.getByRole('button', { name: '确定', exact: true });
  for (const invalid of ['A', 'B']) {
    await input.fill(invalid);
    await expect(page.locator('.expr-preview')).toContainText('循环依赖');
    await expect(ok).toBeDisabled();
  }
  await input.fill('4');
  await ok.click();
  expect(await page.evaluate(() => window.__app.active.store.results.get(2).shape.q.v)).toBe(4);
  await page.evaluate(() => {
    const app = window.__app;
    app.active.setSel([3]);
    void app.exec(36894);
  });
  for (const invalid of ['f(x)', 'g(x)']) {
    await input.fill(invalid);
    await expect(page.locator('.expr-preview')).toContainText('循环依赖');
    await expect(ok).toBeDisabled();
  }
  await page.getByRole('button', { name: '取消', exact: true }).click();
  expect(await page.evaluate(() => window.__app.active.store.get(3).def.expr.t)).toBe('x');
});

test('撤消插页及重做后，样式仍跟随原有的页', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app, v = app.active, st = v.store;
    st.run('准备两页', () => {
      st.addPage(false); st.page.name = '原第 2 页';
      st.add({ k: 'free', x: 100, y: 100 });
      v.switchPage(0);
    });
    void app.exec(36871);
  });
  await page.getByRole('button', { name: /增加页/ }).click();
  await page.getByText('空白页面', { exact: true }).click();
  await page.getByRole('button', { name: '确定', exact: true }).click();
  expect(await page.evaluate(async () => {
    const app = window.__app, v = app.active, st = v.store;
    st.run('放点', () => st.add({ k: 'free', x: 200, y: 100 }));
    v.setSel([1]);
    await app.exec(36900);
    await app.exec(36876); await app.exec(36876);
    const original = st.doc.pages[1].objects[0].style.pointSize;
    await app.exec(36877); await app.exec(36877);
    return { original, inserted: st.doc.pages[1].objects[0].style.pointSize, originalAfterRedo: st.doc.pages[2].objects[0].style.pointSize };
  })).toEqual({ original: 2, inserted: 3, originalAfterRedo: 2 });
});

test('恢复只读取已提交的页面编辑', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app, st = app.active.store;
    st.run('放点', () => st.add({ k: 'free', x: 100, y: 100 }));
    void app.exec(36871);
  });
  await page.getByRole('button', { name: /增加页/ }).click();
  await page.getByText('空白页面', { exact: true }).click();
  expect(await page.evaluate(() => window.__app.active.store.doc.pages.length)).toBe(2);
  await page.evaluate(() => window.__app.checkpointRecovery());
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('dialog')).toContainText('恢复内容');
  await page.getByRole('button', { name: '确定', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__app.docs.length)).toBe(2);
  expect(await page.evaluate(() => window.__app.active.store.doc.pages.map((p: any) => p.objects.length))).toEqual([1]);
});

test('多页高的表格在打印预览和直接打印都包含末行', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const app = window.__app, st = app.active.store;
    st.run('制表', () => {
      const c = st.add({ k: 'param', name: 'X', value: 1, unit: 'none', showEdit: false }, { hidden: true });
      st.add({ k: 'table', cols: [c.id], rows: Array.from({ length: 500 }, (_, i) => [i + 1]) }, { at: { x: 50, y: 100 } });
    });
    const outputs: boolean[] = [];
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    for (const command of [36873, 36874]) {
      let sawLast = false;
      CanvasRenderingContext2D.prototype.fillText = function (value, x, y, ...rest) {
        if (value === '500.00') {
          const m = this.getTransform();
          sawLast ||= y * m.d + m.f < this.canvas.height;
        }
        fillText.call(this, value, x, y, ...rest);
      };
      window.print = () => undefined;
      try { await app.exec(command); }
      finally { CanvasRenderingContext2D.prototype.fillText = fillText; }
      outputs.push(sawLast);
    }
    return outputs;
  })).toEqual([true, true]);
});

test('复制的链接按原目标页粘贴，并跟随删除及撤消', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const app = window.__app, v = app.active, st = v.store;
    st.run('准备目标页', () => { st.addPage(false); st.page.name = '原目标'; });
    v.switchPage(0);
    app.makeButton(v, { type: 'link', page: 2 });
    await app.exec(36879);
    st.run('插入页', () => st.addPage(false));
    v.switchPage(0);
    await app.exec(36880);
    app.pressButton(v, st.get(2));
    const afterInsert = st.page.name;
    st.run('删除目标页', () => st.removePage(2));
    v.switchPage(0);
    await app.exec(36880);
    const afterDelete = st.get(3).def.action.page;
    await app.exec(36876); await app.exec(36876);
    v.switchPage(0);
    await app.exec(36880);
    app.pressButton(v, st.get(3));
    const afterUndo = st.page.name;
    app.newDocument();
    const other = app.active;
    other.store.run('准备其他文档的页', () => { other.store.addPage(false); other.store.addPage(false); });
    other.switchPage(0);
    await app.exec(36880);
    return { afterInsert, afterDelete, afterUndo, crossDocument: other.store.get(1).def.action.page };
  })).toEqual({ afterInsert: '原目标', afterDelete: 0, afterUndo: '原目标', crossDocument: 0 });
});

test('计算预览和数值列表使用所属文档的单位', async ({ page }) => {
  await page.evaluate(async () => {
    const { applyDisplay } = await import('/src/ui/render.ts');
    const app = window.__app, v = app.active, st = v.store;
    st.doc.settings.display.distUnit = 'cm';
    st.run('新建距离参数', () => st.add({ k: 'param', name: 'a', value: 2.54, unit: 'distance', showEdit: false }));
    app.newDocument();
    const other = app.active;
    other.store.doc.settings.display.distUnit = 'in';
    app.focusDoc(v);
    app.mdi.arrange('tile');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    applyDisplay(other.store.doc.settings.display);
    void app.exec(36971);
  });
  await page.locator('input.expr').fill('a');
  await expect(page.locator('.expr-preview')).toHaveText('a = 2.54厘米');
  await expect(page.locator('.calc-menus option').filter({ hasText: /^a =/ })).toHaveText('a = 2.54厘米');
});

test('取消未改动的文档选项后动画继续运动', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app, v = app.active, st = v.store;
    const param = st.run('放置参数', () => st.add({ k: 'param', name: 't', value: 0, unit: 'none', showEdit: false }));
    app.anim.toggle(v, [param]);
    void app.exec(36871);
  });
  await expect(page.getByRole('dialog')).toContainText('文档选项');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  const current = await page.evaluate(() => window.__app.active.store.results.get(1).shape.q.v);
  await expect.poll(() => page.evaluate(() => window.__app.active.store.results.get(1).shape.q.v)).toBeGreaterThan(current);
  expect(await page.evaluate(() => window.__app.anim.targets.length)).toBe(1);
});

test('窗口菜单逐字显示打开的文件名', async ({ page }) => {
  const bytes = await page.evaluate(async () => {
    const { newDoc } = await import('/src/core/model.ts');
    const { encodeNgsp } = await import('/src/gsp/codec.ts');
    return Array.from(encodeNgsp(newDoc()));
  });
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.evaluate(() => { void window.__app.exec(36865); }),
  ]);
  await chooser.setFiles({ name: 'R&D &copy;.ngsp', mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  await expect(page.locator('.docitem .nm').last()).toHaveText('2 R&D &copy;');
});

test('保存期间新增的点保持未保存，并保留恢复快照', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { decodeFile } = await import('/src/gsp/codec.ts');
    const app = window.__app, view = app.active, st = view.store;
    st.run('放点', () => st.add({ k: 'free', x: 100, y: 100 }));
    const key = `newgsp.recovery.${view.rid}`;
    localStorage.setItem(key, JSON.stringify(st.doc));
    let finish!: () => void;
    let bytes!: Uint8Array;
    (window as any).showSaveFilePicker = async () => ({
      name: '两个点.gsp',
      createWritable: async () => ({
        write: async (data: Uint8Array) => { bytes = data; await new Promise<void>(resolve => { finish = resolve; }); },
        close: async () => undefined,
      }),
    });
    const saved = app.save(view, true);
    while (!finish) await new Promise(resolve => setTimeout(resolve, 0));
    st.run('放第二个点', () => st.add({ k: 'free', x: 200, y: 100 }));
    finish();
    return { saved: await saved, disk: decodeFile(bytes, '两个点.gsp').doc.pages[0].objects.length,
      live: st.page.objects.length, dirty: st.dirty, recovery: localStorage.getItem(key) !== null };
  });
  expect(result).toEqual({ saved: true, disk: 1, live: 2, dirty: true, recovery: true });
  await page.evaluate(() => { void window.__app.closeDocument(window.__app.active); });
  await expect(page.getByRole('dialog')).toContainText('要保存');
  await page.getByRole('button', { name: '取消', exact: true }).click();
});

test('恢复后再次崩溃，仍能找到同一份课件', async ({ page }) => {
  const key = await page.evaluate(() => {
    const { active: view } = window.__app;
    view.store.run('放点', () => view.store.add({ k: 'free', x: 100, y: 100 }));
    const recoveryKey = `newgsp.recovery.${view.rid}`;
    localStorage.setItem(recoveryKey, JSON.stringify(view.store.doc));
    return recoveryKey;
  });
  page.on('dialog', dialog => { void dialog.accept(); });
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.reload();
    await expect(page.getByRole('dialog')).toContainText('恢复内容');
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__app.docs.length)).toBe(2);
    expect(await page.evaluate(k => {
      const view = window.__app.active;
      return { key: `newgsp.recovery.${view.rid}`, dirty: view.store.dirty, points: view.store.page.objects.length,
        suffixes: view.store.doc.name.split('（恢复）').length - 1, snapshot: localStorage.getItem(k) !== null };
    }, key)).toEqual({ key, dirty: true, points: 1, suffixes: 1, snapshot: true });
  }
  await page.evaluate(() => { void window.__app.closeDocument(window.__app.active); });
  await page.getByRole('button', { name: '不保存', exact: true }).click();
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toBe(null);
});

test('退出确认期间合并重复退出请求，取消后仍可正常编辑', async ({ page }) => {
  const repeated = await page.evaluate(async () => {
    const app = window.__app, view = app.active;
    view.store.run('放点', () => view.store.add({ k: 'free', x: 100, y: 100 }));
    void app.quit();
    return app.quit();
  });
  expect(repeated).toBe(false);
  await expect(page.getByRole('dialog')).toContainText('要保存');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__app.agentBusy(window.__app.active))).toBe(false);
  expect(await page.evaluate(() => window.__app.active.store.dirty)).toBe(true);
});

test('计时器尚未执行时到期的 Agent 租约也可重新取得', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { AgentService } = await import('/src/agent/service.ts');
    const app = window.__app, document = app.active.agentId;
    const agent = new AgentService(app, true);
    const first = await agent.dispatch('acquire', { document, ttl: 10 }) as any;
    const actualNow = Date.now;
    try {
      Date.now = () => first.result.expiresAt + 1;
      const second = await agent.dispatch('acquire', { document, ttl: 10 }) as any;
      const old = await agent.dispatch('renew', { document, lease: first.result.lease }) as any;
      return { acquired: second.ok, renewedOld: old.ok, locked: app.active.agentLocked };
    } finally {
      Date.now = actualNow;
      agent.leases.revokeAll();
    }
  });
  expect(result).toEqual({ acquired: true, renewedOld: false, locked: true });
});

test('撤消删除后的中点随端点拖动，并随父对象清除', async ({ page }) => {
  const ids = await page.evaluate(async () => {
    const app = window.__app, view = app.active, st = view.store;
    const ids = st.run('构造线段及中点', () => {
      const left = st.add({ k: 'free', x: 100, y: 100 }).id;
      const right = st.add({ k: 'free', x: 300, y: 100 }).id;
      const segment = st.add({ k: 'seg', a: left, b: right }).id;
      const midpoint = st.add({ k: 'mid', seg: segment }).id;
      return { left, right, segment, midpoint };
    });
    view.setSel([ids.midpoint, ids.right]);
    await app.exec(36881);
    await app.exec(36876);
    const order = st.page.objects.map((object: any) => object.id);
    view.clearSel();
    return { ...ids, order };
  });
  expect(ids.order).toEqual([ids.left, ids.midpoint, ids.right, ids.segment]);
  const canvas = (await page.locator('.docwin canvas').last().boundingBox())!;
  await page.mouse.move(canvas.x + 100, canvas.y + 100);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 200, canvas.y + 100, { steps: 5 });
  await page.mouse.up();
  expect(await page.evaluate(id => window.__app.active.store.results.get(id).shape.p.x, ids.midpoint)).toBe(250);
  expect(await page.evaluate(async id => {
    const app = window.__app;
    app.active.setSel([id]);
    await app.exec(36881);
    return app.active.store.page.objects.map((object: any) => object.id);
  }, ids.left)).toEqual([ids.right]);
});

test('编辑和原版格式保存都保留乘方底数的括号', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app, view = app.active, st = view.store;
    const calc = st.run('新建计算', () => st.add({ k: 'calc', expr: app.parseText(view, '(2^3)^2'), unit: 'none' }, { at: { x: 25, y: 40 } }));
    view.setSel([calc.id]);
    void app.exec(36894);
  });
  await expect(page.locator('input.expr')).toHaveValue('(2^3)^2');
  await page.getByRole('button', { name: '确定', exact: true }).click();
  expect(await page.evaluate(async () => {
    const { encodeFile, decodeGsp } = await import('/src/gsp/codec.ts');
    const { evaluatePage } = await import('/src/core/engine.ts');
    const st = window.__app.active.store, object = st.page.objects[0];
    const file = encodeFile(st.doc, undefined);
    if (!file.ok) throw new Error(file.reason);
    const reopened = decodeGsp(file.bytes).doc.pages[0];
    const shape = evaluatePage(reopened).get(reopened.objects[0].id)?.shape;
    return { live: st.results.get(object.id).shape.q.v, reopened: shape?.k === 'num' ? shape.q.v : null };
  })).toEqual({ live: 64, reopened: 64 });
});

test('增删页面后链接仍打开原目标，目标删除后不跳到别页', async ({ page }) => {
  const id = await page.evaluate(() => {
    const app = window.__app, v = app.active, st = v.store;
    st.run('增加页', () => { st.addPage(false); st.page.name = '目标'; });
    v.switchPage(0);
    app.makeButton(v, { type: 'link', page: 2 });
    const id = st.page.objects[0].id;
    void app.exec(36871);
    return id;
  });
  await page.getByRole('button', { name: /增加页/ }).click();
  await page.getByText('空白页面', { exact: true }).click();
  await page.getByRole('button', { name: '确定', exact: true }).click();
  expect(await page.evaluate(async id => {
    const { decodeGsp, encodeFile } = await import('/src/gsp/codec.ts');
    const app = window.__app, v = app.active, st = v.store;
    const press = () => { v.switchPage(0); app.pressButton(v, st.get(id)); return st.page.name; };
    const file = encodeFile(st.doc, undefined);
    if (!file.ok) throw new Error(file.reason);
    const saved = decodeGsp(file.bytes).doc.pages[0].objects[0].def;
    const afterInsert = press();
    st.run('删除中间页', () => st.removePage(1));
    const afterRemoveMiddle = press();
    st.run('删除目标页', () => st.removePage(1));
    return { afterInsert, afterRemoveMiddle, afterRemoveTarget: press(), target: st.get(id).def.action.page,
      savedTarget: saved.k === 'button' && saved.action.type === 'link' ? saved.action.page : null };
  }, id)).toEqual({ afterInsert: '目标', afterRemoveMiddle: '目标', afterRemoveTarget: '1', target: 0, savedTarget: 3 });
  await expect(page.locator('#status')).toHaveText('链接的目标页不存在');
});

test('粘贴保留参数精度，并按新编号连接前向引用和着色参数', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { desktop } = await import('/src/desktop.ts');
    desktop.writeClipboardText = async () => undefined;
    desktop.readClipboardImage = async () => undefined;
    const app = window.__app, view = app.active, st = view.store;
    const ids = st.run('构造线段、中点及着色参数', () => {
      const left = st.add({ k: 'free', x: 100, y: 100 }).id;
      const right = st.add({ k: 'free', x: 300, y: 100 }).id;
      const segment = st.add({ k: 'seg', a: left, b: right }).id;
      const param = st.add({ k: 'param', name: 't', value: 2, unit: 'none', showEdit: true }, { decimals: 4 }).id;
      const midpoint = st.add({ k: 'mid', seg: segment }, { label: 'M', labelShown: true, labelDx: 5, trace: true,
        colorBy: { param, from: 0, to: 10, mode: 'color', cycle: 'none' } }).id;
      return { left, right, segment, midpoint, param };
    });
    view.setSel([ids.midpoint, ids.right]);
    await app.exec(36881);
    await app.exec(36876);
    const start = st.page.nextId;
    view.setSel([ids.midpoint, ids.param]);
    await app.exec(36879);
    await app.exec(36880);
    const copies = st.page.objects.filter((o: any) => o.id >= start);
    const mid = copies.find((o: any) => o.def.k === 'mid'), param = copies.find((o: any) => o.def.k === 'param');
    const segment = copies.find((o: any) => o.def.k === 'seg');
    st.run('删除原图', () => st.remove([ids.left, ids.param]));
    return { decimals: param.decimals, connects: mid.def.seg === segment.id && mid.colorBy.param === param.id,
      label: mid.label, distance: mid.labelDx, trace: mid.trace, point: st.results.get(mid.id).shape.p };
  })).toEqual({ decimals: 4, connects: true, label: 'M', distance: 5, trace: true, point: { x: 220, y: 120 } });
});

test('新版复制后仍读取系统图片，粘贴替换保留对象和位置', async ({ page }) => {
  expect(await page.evaluate(async () => {
    const { desktop } = await import('/src/desktop.ts');
    desktop.writeClipboardText = async () => undefined;
    const app = window.__app, v = app.active, st = v.store;
    const png = (color: string) => {
      const cv = document.createElement('canvas'); cv.width = 8; cv.height = 6;
      const c = cv.getContext('2d')!; c.fillStyle = color; c.fillRect(0, 0, 8, 6);
      return cv.toDataURL().split(',')[1];
    };
    const red = png('red'), blue = png('blue');
    await app.pasteImage(v, red, 'image/png');
    const image = st.get(v.sel[0]);
    const point = st.run('放点', () => st.add({ k: 'free', x: 50, y: 100 }));
    v.setSel([point.id]);
    await app.exec(36879);
    let reads = 0;
    desktop.readClipboardImage = async () => { reads++; return { data: blue, mime: 'image/png' }; };
    window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    v.setSel([image.id]);
    const name = app.queryMenu(36880).name;
    await app.exec(36880);
    return { reads, name, count: st.page.objects.length, selection: v.sel, image: image.id,
      changed: st.get(image.id).def.data === blue, position: st.get(image.id).def.at };
  })).toEqual({ reads: 2, name: '粘贴替换图片', count: 2, selection: [1], image: 1, changed: true, position: { x: 14, y: 9 } });
});

test('手动点击隐藏按钮后可保存，并可撤消', async ({ page }) => {
  await page.evaluate(() => {
    const app = window.__app, v = app.active, st = v.store;
    const p = st.run('放点', () => st.add({ k: 'free', x: 120, y: 120 }));
    app.makeButton(v, { type: 'hideshow', targets: [p.id], mode: 'toggle', first: 'hide' });
    st.markSaved();
    v.clearSel();
  });
  const canvas = (await page.locator('.docwin canvas').last().boundingBox())!;
  await page.mouse.click(canvas.x + 40, canvas.y + 32);
  expect(await page.evaluate(async () => {
    const { decodeGsp, encodeFile } = await import('/src/gsp/codec.ts');
    const app = window.__app, v = app.active, st = v.store;
    const file = encodeFile(st.doc, undefined);
    if (!file.ok) throw new Error(file.reason);
    const saved = decodeGsp(file.bytes).doc.pages[0].objects;
    const enabled = app.queryMenu(36868).enabled;
    await app.exec(36876);
    if (saved[1].def.k !== 'button' || saved[1].def.action.type !== 'hideshow') throw Error('隐藏按钮未保存');
    return { enabled, savedHidden: saved[0].hidden, savedFirst: saved[1].def.action.first, undone: st.page.objects[0].hidden };
  })).toEqual({ enabled: true, savedHidden: true, savedFirst: 'show', undone: false });
});

test('打印预览使用待打印文档的单位', async ({ page }) => {
  const text = await page.evaluate(async () => {
    const { applyDisplay } = await import('/src/ui/render.ts');
    const app = window.__app, target = app.active, st = target.store;
    st.doc.settings.display.distUnit = 'cm';
    st.run('添加距离参数', () => st.add({ k: 'param', name: 'z', value: 2.54, unit: 'distance', showEdit: true }, { at: { x: 25, y: 40 }, decimals: 2 }));
    app.newDocument();
    const other = app.active;
    other.store.doc.settings.display.distUnit = 'in';
    app.focusDoc(target);
    applyDisplay(other.store.doc.settings.display);
    const labels: string[] = [];
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...coordinates) { labels.push(text); fillText.call(this, text, ...coordinates); };
    try { app.printPreview(target); }
    finally { CanvasRenderingContext2D.prototype.fillText = fillText; }
    return labels;
  });
  await expect(page.locator('#printpreview img')).toHaveCount(1);
  expect(text).toContain('2.54厘米');
  expect(text).not.toContain('1.00英寸');
});

test('计算框拒绝溢出的常量，无穷运算结果仍可保存重开', async ({ page }) => {
  await page.evaluate(() => { void window.__app.exec(36971); });
  const input = page.locator('input.expr'), ok = page.getByRole('button', { name: '确定', exact: true });
  await input.fill('1e309');
  await expect(page.locator('.expr-preview')).toContainText('数字超出可表示的范围');
  await expect(ok).toBeDisabled();
  await input.fill('1/0');
  await expect(ok).toBeEnabled();
  await ok.click();
  expect(await page.evaluate(async () => {
    const { decodeFile, encodeNgsp } = await import('/src/gsp/codec.ts');
    const { evaluatePage } = await import('/src/core/engine.ts');
    const doc = window.__app.active.store.doc;
    const reload = decodeFile(encodeNgsp(doc), '计算.ngsp').doc.pages[0];
    const shape = evaluatePage(reload).get(reload.objects[0].id)?.shape;
    return shape?.k === 'num' && shape.q.v === Infinity;
  })).toBe(true);
});

test('反向只作用于运动控制台所选文档的动画', async ({ page }) => {
  const objectIds = await page.evaluate(() => {
    const app = window.__app;
    for (const label of ['参数一', '参数二']) {
      const v = app.active, st = v.store;
      const o = st.run('新建参数', () => st.add({ k: 'param', name: label, value: 10, unit: 'none', showEdit: false }, { label }));
      app.anim.toggle(v, [o], 'slow', 'forward');
      if (label === '参数一') app.newDocument();
    }
    return app.anim.targets.map((target: any) => target.id);
  });
  expect(objectIds).toEqual([1, 1]);
  const selector = page.locator('.mo-target');
  const values = await selector.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
  expect(new Set(values).size).toBe(3);
  await selector.selectOption(values[1]);
  const reverse = page.locator('.motion button[title="反向"]');
  await reverse.click();
  expect(await page.evaluate(() => window.__app.anim['runs'].map(run => run.sign))).toEqual([-1, 1]);
  await selector.selectOption('');
  await reverse.click();
  expect(await page.evaluate(() => window.__app.anim['runs'].map(run => run.sign))).toEqual([1, -1]);
});
