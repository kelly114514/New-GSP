import type { DocView } from '../ui/docview';
import type { AgentLeases } from './leases';
import { AgentError, dict, failure, invalid, number, string, type Parameters } from './response';

export interface Group { label: string; page?: number; steps: Parameters[] }
interface Job {
  document: string;
  lease: unknown;
  signature: string;
  groups: Group[];
  total: number;
  completed: number;
  affected: number;
  state: 'running' | 'succeeded' | 'paused' | 'cancelled';
  cancel: boolean;
  error?: ReturnType<typeof failure>['error'];
  aliases: Map<string, string>;
  exports: string[];
  saved?: GroupOutcome['saved'];
  pausedRevision?: number;
  resumes: Map<string, string>;
}

async function signature(value: unknown) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value) ?? 'undefined'));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export interface GroupOutcome { affected: number; saved?: { path?: string; revision?: string; dirty: boolean } }
type RunGroup = (view: DocView, group: Group, aliases: Map<string, string>, lease: unknown) => GroupOutcome | Promise<GroupOutcome>;

function groups(value: unknown): Group[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) invalid('groups', '应为 1–100 个执行组');
  let total = 0;
  return value.map((value, index) => {
    const group = dict(value, `groups[${index}]`);
    const steps = group.steps;
    if (!Array.isArray(steps) || !steps.length || (total += steps.length) > 1000) invalid('steps', '所有执行组合计须为 1–1000 个步骤');
    return { label: group.label === undefined ? `第 ${index + 1} 组` : string(group.label, 'label', 60),
      page: group.page === undefined ? undefined : number(group.page, 'page', 1, Number.MAX_SAFE_INTEGER, true),
      steps: steps.map((step, i) => dict(step, `steps[${i}]`)) };
  });
}

function receipt(id: string, job: Job) {
  const exports = Object.fromEntries(job.exports.flatMap(name => job.aliases.has(name) ? [[name, job.aliases.get(name)]] : []));
  return { id, state: job.state, groups: job.total, completed: job.completed, affected: job.affected,
    error: job.error, exports, saved: job.saved, resume: job.state === 'paused' ? id : undefined };
}

export class AgentJobs {
  private readonly jobs = new Map<string, Job>();
  private readonly retained = new Map<string, Job>();

  constructor(private readonly leases: AgentLeases, private readonly group: RunGroup) {
    leases.onEnd = token => {
      for (const [id, job] of this.retained) if (job.lease === token) this.retained.delete(id);
    };
  }

  lookup(document: string, params: Parameters) {
    const id = string(params.id, 'id', 120), token = string(params.lease, 'lease', 80);
    const job = this.jobs.get(id) ?? this.retained.get(id);
    if (!job || job.document !== document || job.lease !== token) throw new AgentError('job_not_found', '没有找到此编辑会话的请求');
    return receipt(id, job);
  }

  async handle(view: DocView, method: string, params: Parameters): Promise<unknown> {
    const id = string(params.id, 'id', 120);
    this.leases.require(view, params.lease);
    const requested = method === 'execute' ? await signature([params.groups, params.exports]) : method === 'resume' ? await signature(params.groups) : '';
    this.leases.require(view, params.lease);
    const current = this.jobs.get(id) ?? this.retained.get(id);
    if (current && (current.document !== view.agentId || current.lease !== params.lease)) {
      throw new AgentError('job_conflict', '这个请求标识属于另一个编辑会话');
    }
    if (method === 'execute') {
      if (current) {
        if (current.signature !== requested) throw new AgentError('job_conflict', '同一请求标识已经用于其他步骤');
        return receipt(id, current);
      }
      this.ensureIdle(view);
      const planned = groups(params.groups);
      const names = params.exports ?? [];
      if (!Array.isArray(names) || names.length > 40) invalid('exports', '最多导出 40 个步骤别名');
      const exports = names.map(name => string(name, 'exports', 60));
      const job: Job = { document: view.agentId, lease: params.lease, signature: requested, groups: planned, total: planned.length, completed: 0, affected: 0,
        state: 'running', cancel: false, aliases: new Map(), resumes: new Map(), exports };
      this.prune();
      this.jobs.set(id, job);
      return this.start(view, id, job, params.wait !== false);
    }
    if (!current) throw new AgentError('job_not_found', '没有找到此请求');
    if (method === 'cancel') {
      current.cancel = true;
      if (current.state === 'paused') { current.state = 'cancelled'; current.error = undefined; current.groups = []; }
    }
    if (method === 'resume') {
      const resumeId = string(params.resumeId, 'resumeId', 120);
      if (current.resumes.has(resumeId)) {
        if (current.resumes.get(resumeId) !== requested) throw new AgentError('job_conflict', '此续跑标识已用于其他步骤');
        return receipt(id, current);
      }
      if (current.state !== 'paused') throw new AgentError('job_conflict', '此请求没有暂停');
      if (current.pausedRevision !== view.store.revision) throw new AgentError('document_changed', '课件在暂停后已被修改，请重新查询对象并建立新请求');
      this.ensureIdle(view);
      if (params.groups !== undefined) current.groups = [...current.groups.slice(0, current.completed), ...groups(params.groups)];
      current.total = current.groups.length;
      current.resumes.set(resumeId, requested);
      return this.start(view, id, current, params.wait !== false);
    }
    return receipt(id, current);
  }

  private ensureIdle(view: DocView) {
    if ([...this.jobs.values()].some(job => job.document === view.agentId && job.state === 'running')) {
      throw new AgentError('busy', '该课件有执行中的请求');
    }
  }

  private prune() {
    if (this.jobs.size < 128) return;
    for (const [id, job] of this.jobs) {
      if (this.jobs.size < 128) break;
      if (job.state === 'running') continue;
      if (this.leases.contains(job.document, job.lease)) {
        if (job.state === 'paused') continue;
        // 已结束任务仅保留重试所需的签名、回执及导出引用，直到租约结束。
        for (const alias of job.aliases.keys()) if (!job.exports.includes(alias)) job.aliases.delete(alias);
        this.retained.set(id, job);
      }
      this.jobs.delete(id);
    }
    if (this.jobs.size >= 128) throw new AgentError('busy', '已有太多未结束的请求');
  }

  private start(view: DocView, id: string, job: Job, wait: boolean) {
    job.state = 'running';
    job.error = undefined;
    if (wait) return this.run(view, id, job);
    window.setTimeout(() => { void this.run(view, id, job); }, 0);
    return receipt(id, job);
  }

  private async run(view: DocView, id: string, job: Job) {
    while (job.completed < job.groups.length) {
      if (job.cancel) { job.state = 'cancelled'; job.groups = []; return receipt(id, job); }
      let finish: (() => void) | undefined;
      try {
        finish = this.leases.hold(view, job.lease);
        const outcome = await this.group(view, job.groups[job.completed], job.aliases, job.lease);
        job.affected += outcome.affected;
        if (outcome.saved) job.saved = outcome.saved;
        job.completed++;
      } catch (error) {
        const reason = failure(error).error;
        job.error = { ...reason, detail: { group: job.completed + 1,
          ...(finish && job.groups[job.completed].steps.length === 1 ? { step: 1 } : {}), ...reason.detail } };
        job.state = job.error.code === 'lease_expired' ? 'cancelled' : 'paused';
        job.pausedRevision = view.store.revision;
        if (job.state === 'cancelled') job.groups = [];
        return receipt(id, job);
      } finally { finish?.(); }
      if (job.completed < job.groups.length) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
    }
    job.state = 'succeeded';
    job.groups = [];
    return receipt(id, job);
  }
}
