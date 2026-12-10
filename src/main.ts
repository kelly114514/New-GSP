/// <reference types="vite/client" />
import './style.css';
import { App } from './app';
import { desktop } from './desktop';
import { Store } from './core/store';
import { decodeDocumentJson } from './gsp/codec';
import { startDesktopAgent } from './agent/desktop-agent';

const root = document.querySelector<HTMLDivElement>('#app')!;
const app = new App(root);
// 桌面验收必须在测试进程启动时显式开启该夹具。
const exposeTestFixture = () => { (window as unknown as { __app: App }).__app = app; };
if (import.meta.env.DEV) exposeTestFixture();
else void desktop.uiTestFixtureEnabled().then(enabled => { if (enabled) exposeTestFixture(); }).catch(() => undefined);

// 命令行传入的 .gsp 文件
const initialFiles = desktop.launchFiles().then(async files => {
  if (!files.length) return;
  const blank = app.docs[0];
  for (const f of files) await app.openFile(f);
  // 带文件启动时不保留那个空白的“未命名”文档
  if (blank && !blank.store.dirty && blank.store.page.objects.length === 0 && app.docs.length > 1) app.removeDocument(blank);
});

async function recoverDocuments() {
  const names = await desktop.listRecovery();
  if (!names.length) return;
  const ok = await app.dlg.confirm('上次新版没有正常关闭，找到了未保存的恢复内容。要打开它们吗？');
  for (const name of names) {
    try {
      if (!ok) { await desktop.deleteRecovery(name); continue; }
      const text = await desktop.readRecovery(name);
      if (!text) continue;
      const doc = decodeDocumentJson(text);
      if (!doc.name.endsWith('（恢复）')) doc.name += '（恢复）';
      // 沿用快照名，保存或放弃前一直保留一份可恢复的落盘内容。
      app.addView(new Store(doc, { unsaved: true }), undefined, name);
    } catch {
      void app.dlg.message('有一份恢复内容无法处理。');
    }
  }
}
void desktop.agentBackground().then(background => {
  if (!background) {
    // 共享恢复目录留给桌面会话处理，后台实例的文件由 Agent 显式保存。
    setInterval(() => app.checkpointRecovery(), 20000);
    void recoverDocuments().catch(() => { void app.dlg.message('无法读取恢复快照。'); });
  }
  return initialFiles.finally(() => startDesktopAgent(app, background));
}).catch(() => undefined);
