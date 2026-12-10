import type { App } from '../app';
import type { DocView } from '../ui/docview';
import { AgentError, number, string } from './response';

interface Lease {
  token: string;
  expires: number;
  timer: number;
  revoked: boolean;
  operations: number;
}

export class AgentLeases {
  private readonly leases = new Map<DocView, Lease>();
  onChange?: () => void;
  onEnd?: (token: string) => void;

  constructor(private readonly app: App) {}

  acquire(view: DocView, ttl: unknown) {
    if (this.leases.has(view)) throw new AgentError('already_controlled', '该课件已有独占编辑会话');
    if (this.app.agentBusy(view)) throw new AgentError('busy', '请等待当前拖动、输入或文件操作结束');
    const lease: Lease = { token: crypto.randomUUID(), expires: 0, timer: 0, revoked: false, operations: 0 };
    this.extend(view, lease, ttl);
    this.app.anim.stopView(view);
    view.agentControlEpoch++;
    view.agentLocked = true;
    this.leases.set(view, lease);
    this.app.refresh();
    this.onChange?.();
    return { lease: lease.token, expiresAt: lease.expires };
  }

  renew(view: DocView, token: unknown, ttl: unknown) {
    const lease = this.require(view, token);
    this.extend(view, lease, ttl);
    return { expiresAt: lease.expires };
  }

  private extend(view: DocView, lease: Lease, requested: unknown) {
    const ttl = requested === undefined ? 90 : number(requested, 'ttl', 10, 300, true);
    window.clearTimeout(lease.timer);
    lease.expires = Date.now() + ttl * 1000;
    lease.timer = window.setTimeout(() => this.revoke(view), ttl * 1000);
  }

  require(view: DocView, token: unknown): Lease {
    const lease = this.leases.get(view);
    if (!lease || lease.revoked || lease.token !== string(token, 'lease', 80) || Date.now() >= lease.expires) {
      throw new AgentError('lease_expired', '编辑会话已失效，请重新取得控制权');
    }
    return lease;
  }

  hold(view: DocView, token: unknown): () => void {
    const lease = this.require(view, token);
    lease.operations++;
    return () => { lease.operations--; this.unlockIfIdle(view, lease); };
  }

  revoke(view: DocView) {
    const lease = this.leases.get(view);
    if (!lease) return;
    lease.revoked = true;
    window.clearTimeout(lease.timer);
    this.unlockIfIdle(view, lease);
  }

  private unlockIfIdle(view: DocView, lease: Lease) {
    if (!lease.revoked || lease.operations !== 0) return;
    this.leases.delete(view);
    this.onEnd?.(lease.token);
    this.app.anim.stopView(view);
    view.agentControlEpoch++;
    view.agentLocked = false;
    this.app.refresh();
    this.onChange?.();
  }

  revokeAll() { for (const view of this.leases.keys()) this.revoke(view); }

  expire() {
    const now = Date.now();
    for (const [view, lease] of this.leases) {
      if (!lease.revoked && now >= lease.expires) this.revoke(view);
    }
  }

  canWrite(view: DocView, token: unknown) {
    const lease = this.leases.get(view);
    return !!lease && !lease.revoked && lease.token === token && Date.now() < lease.expires;
  }

  contains(document: string, token: unknown) {
    for (const view of this.leases.keys()) if (view.agentId === document) return this.canWrite(view, token);
    return false;
  }
}
