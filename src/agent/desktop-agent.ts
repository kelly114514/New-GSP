import { Channel, invoke } from '@tauri-apps/api/core';
import type { App } from '../app';
import { desktop } from '../desktop';
import { AgentService } from './service';
import { AgentError, failure } from './response';

interface Request { instance: string; ticket: string; method: string; params: unknown }

export function startDesktopAgent(app: App, background: boolean) {
  if (!desktop.native) return;
  const service = new AgentService(app, background);
  if (background) {
    const channel = new Channel<Request>(async request => {
      const reply = await service.dispatch(request.method, request.params);
      await invoke('agent_reply', { ticket: request.ticket, reply }).catch(() => undefined);
    });
    void invoke('agent_attach', { channel }).catch(() => desktop.exit());
    return;
  }
  const control = document.createElement('button');
  control.className = 'agent-control';
  const takeover = document.createElement('button');
  takeover.textContent = 'Agent 正在编辑 · 接管';
  const bar = document.createElement('div');
  bar.className = 'agent-bar';
  app.status.after(bar);
  bar.append(app.status, takeover, control);
  const showControl = () => { takeover.hidden = !app.active?.agentLocked; };
  service.leases.onChange = showControl;
  const observer = new MutationObserver(showControl);
  observer.observe(app.root.querySelector('.docarea')!, { attributes: true, subtree: true, attributeFilter: ['class'] });
  takeover.addEventListener('click', () => { if (app.active) service.leases.revoke(app.active); showControl(); });
  showControl();
  let enabled = localStorage.getItem('newgsp.agent.enabled') !== 'false';
  let instance: string | undefined;
  let change = Promise.resolve();
  let revision = 0;
  const channel = new Channel<Request>(async request => {
    const result = enabled && instance === request.instance
      ? await service.dispatch(request.method, request.params)
      : failure(new AgentError('disabled', '该窗口的 Agent 控制已关闭'));
    showControl();
    await invoke('agent_reply', { ticket: request.ticket, reply: result }).catch(() => undefined);
  });

  function update() {
    const desired = enabled;
    const turn = ++revision;
    control.disabled = true;
    if (!desired) { instance = undefined; service.leases.revokeAll(); }
    change = change.then(async () => {
      try {
        if (desired) instance = await invoke<string>('agent_attach', { channel });
        else await invoke('agent_detach');
        if (turn === revision) {
          control.textContent = enabled ? 'Agent 控制已开启' : 'Agent 控制已关闭';
          control.title = '';
        }
      } catch (e) {
        if (turn === revision) {
          enabled = false;
          instance = undefined;
          control.textContent = 'Agent 控制不可用';
          control.title = String(e);
        }
      } finally { if (turn === revision) control.disabled = false; }
    });
  }

  control.addEventListener('click', () => {
    enabled = !enabled;
    localStorage.setItem('newgsp.agent.enabled', String(enabled));
    void update();
  });
  window.addEventListener('storage', event => {
    if (event.key !== 'newgsp.agent.enabled') return;
    const next = event.newValue !== 'false';
    if (next === enabled) return;
    enabled = next;
    void update();
  });
  void update();
}
