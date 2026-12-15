import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!window.__app);
});

test('恢复快照按已提交版本去重，失败可重试，保存后撤消能重新入队', async ({ page }) => {
  const records = await page.evaluate(async () => {
    const path = '/src/desktop.ts';
    const { desktop } = await import(/* @vite-ignore */ path);
    const app = window.__app, st = app.active.store;
    const calls: number[] = [];
    const write = desktop.writeRecovery;
    let fail!: () => void;
    desktop.writeRecovery = (_name: string, json: string) => {
      calls.push(JSON.parse(json).pages[0].objects[0].def.x);
      if (calls.length === 1) return Promise.reject(new Error('模拟写入失败'));
      if (calls.length === 2) return new Promise<void>((_, reject) => { fail = () => reject(new Error('旧请求失败')); });
      return Promise.resolve();
    };
    try {
      const id = st.run('点', () => st.add({ k: 'free', x: 10, y: 20 })).id;
      app.checkpointRecovery();
      await Promise.resolve();
      st.begin('拖动'); st.moveFree(id, 30, 40);
      app.checkpointRecovery(); app.checkpointRecovery();
      st.commit(); app.checkpointRecovery();
      fail(); await Promise.resolve();
      app.checkpointRecovery();
      st.markSaved(); app.checkpointRecovery();
      st.doUndo(); app.checkpointRecovery(); app.checkpointRecovery();
      return calls;
    } finally { desktop.writeRecovery = write; }
  });
  expect(records).toEqual([10, 10, 30, 10]);
});

test('最大化时隐藏窗口延迟重画，后台截图和重新激活可获得最新选区', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const app = window.__app, back = app.active, st = back.store;
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const id = st.run('点', () => st.add({ k: 'free', x: 100, y: 100 })).id;
    await frame();
    const pixels = () => back.canvas.toDataURL();
    const before = pixels();
    app.newDocument(); await frame(); await frame();
    back.sel = [id]; app.refresh(); await frame();
    const deferred = pixels() === before;
    const captured = !!back.captureCanvas(1200);
    const selected = pixels() !== before;
    back.sel = []; app.focusDoc(back); await frame(); await frame();
    return { deferred, captured, selected, restored: pixels() === before };
  });
  expect(result).toEqual({ deferred: true, captured: true, selected: true, restored: true });
});

test('仅预览缩放沿用原图，改打印比例才重新生成', async ({ page }) => {
  const result = await page.evaluate(() => {
    const app = window.__app, st = app.active.store;
    st.run('点', () => st.add({ k: 'free', x: 100, y: 100 }));
    app.printPreview(app.active);
    const image = document.querySelector<HTMLImageElement>('.pvsheet img')!;
    const width = image.width;
    document.querySelector<HTMLButtonElement>('button[title="放大预览"]')!.click();
    const same = image.isConnected && image.width > width;
    const scale = document.querySelector<HTMLInputElement>('.pvscale input')!;
    scale.value = '200'; scale.dispatchEvent(new Event('change'));
    return { same, replaced: !image.isConnected };
  });
  expect(result).toEqual({ same: true, replaced: true });
});

test('大型迭代页重复刷新保留主画布，选择和重算后重新绘制', async ({ page }) => {
  const counts = await page.evaluate(async () => {
    const app = window.__app, v = app.active, st = v.store;
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const id = st.run('迭代', () => {
      const a = st.add({ k: 'free', x: 80, y: 60 }).id;
      const iter = st.add({ k: 'iterate', pre: [a], maps: [[a]], body: [a], depth: { fixed: 5000 } }).id;
      st.add({ k: 'iterimg', src: a, iter });
      return a;
    });
    const g = v.canvas.getContext('2d')!, clear = g.clearRect.bind(g);
    let cleared = 0;
    g.clearRect = (...args) => { cleared++; clear(...args); };
    v.invalidate(); await frame();
    const stats = [cleared];
    app.refresh(); await frame(); stats.push(cleared);
    v.setSel([id]); await frame(); stats.push(cleared);
    st.run('移动', () => st.moveFree(id, 90, 100)); await frame(); stats.push(cleared);
    return stats;
  });
  expect(counts).toEqual([1, 1, 2, 3]);
});
