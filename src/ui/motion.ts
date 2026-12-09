/** 运动控制台：带标题和关闭按钮的浮动小面板。目标、播放、停止、反向、暂停、速度。动画开始时自动出现。 */
import type { App } from '../app';
import { byId, type Id } from '../core/model';
import type { DocView } from './docview';
import { typeName } from './render';

export class Motion {
  visible = false;
  el = document.createElement('div');
  private target = document.createElement('select');
  private speed = document.createElement('input');
  private btns: Record<string, HTMLButtonElement> = {};
  private lastTarget?: { view: DocView; page: number; id: Id };
  private selectionKey?: string;
  constructor(private app: App) {
    this.el.className = 'motion'; this.el.hidden = true;
    const head = document.createElement('div'); head.className = 'mo-title';
    const title = document.createElement('span'); title.textContent = '运动控制台';
    const close = document.createElement('button'); close.type = 'button'; close.textContent = '✕'; close.title = '关闭'; close.onclick = () => this.toggle();
    head.append(title, close);
    this.dragBy(head);
    const mk = (k: string, t: string, tip: string, fn: () => void) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.title = tip; b.dataset.k = k; b.onclick = fn; this.btns[k] = b; return b; };
    const row = document.createElement('div'); row.className = 'mo-row';
    row.append(mk('play', '▶', '播放', () => this.play()), mk('stop', '■', '停止', () => app.anim.stopAll()), mk('rev', '⇄', '反向', () => app.anim.reverse(this.target.value ? Number(this.target.value) : undefined)), mk('pause', '❚❚', '暂停', () => app.anim.setPaused(!app.anim.paused)));
    this.speed.type = 'text'; this.speed.value = '1.0'; this.speed.className = 'mo-speed';
    this.speed.onchange = () => { const v = Number(this.speed.value); if (Number.isFinite(v) && v > 0) app.anim.setFactor(v); this.refresh(); };
    const sp = document.createElement('label'); sp.className = 'mo-row'; sp.append('速度', this.speed);
    this.target.className = 'mo-target';
    this.el.append(head, this.target, row, sp);
    document.body.append(this.el);
    this.refresh();
  }
  toggle() { this.visible = !this.visible; this.el.hidden = !this.visible; this.refresh(); }
  show() { if (!this.visible) this.toggle(); }
  private dragBy(head: HTMLElement) {
    head.addEventListener('pointerdown', e => {
      if ((e.target as HTMLElement).tagName === 'BUTTON') return;
      const r = this.el.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      const move = (m: PointerEvent) => { Object.assign(this.el.style, { left: `${m.clientX - dx}px`, top: `${m.clientY - dy}px`, right: 'auto', bottom: 'auto' }); };
      const up = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); };
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
    });
  }
  private play() {
    const a = this.app.anim;
    const v = this.app.active, last = this.lastTarget;
    if (v.agentLocked) return;
    if (a.paused) { a.setPaused(false); return; }
    if (a.running) return;
    const target = last?.view === v && last.page === v.store.pageKey(v.store.page) ? v.store.get(last.id) : undefined;
    if (target && this.target.value === 'selection') { a.toggle(v, [target]); return; }
    const sel = v.sel.map(id => v.store.get(id)).filter((o): o is NonNullable<typeof o> => !!o && (o.def.k === 'onpath' || o.def.k === 'param'));
    const all = v.store.page.objects.filter(o => o.def.k === 'onpath' && !o.hidden);
    a.toggle(v, sel.length ? sel : all);
  }
  refresh() {
    if (!this.visible) return;
    const a = this.app.anim, list = a.targets.filter(target => !target.view.agentLocked);
    const v = this.app.active, page = v.store.pageKey(v.store.page);
    const selected = v.sel.length === 1 ? v.store.get(v.sel[0]) : undefined;
    const lastRun = list.filter(t => t.view === v && t.page === v.store.page).at(-1);
    if (selected) this.lastTarget = { view: v, page, id: selected.id };
    else if (lastRun) this.lastTarget = { view: v, page, id: lastRun.id };
    else if (this.lastTarget?.view !== v || this.lastTarget.page !== page) this.lastTarget = undefined;
    const last = this.lastTarget && v.store.get(this.lastTarget.id);
    const multiplePages = new Set(list.map(t => t.page)).size > 1;
    const options = list.map(t => {
      const o = byId(t.page, t.id), name = o ? (o.label ?? typeName(o)) : '对象';
      return { value: String(t.key), text: multiplePages ? `${name}（${t.view.store.doc.name} · ${t.page.name}）` : name };
    });
    const activeTarget = last && list.find(t => t.view === v && t.page === v.store.page && t.id === last.id);
    const value = activeTarget ? String(activeTarget.key) : last ? 'selection' : '';
    if (last && !activeTarget) options.push({ value: 'selection', text: last.label ?? typeName(last) });
    const selection = last && `${page}:${last.id}:${value}`;
    const choose = this.selectionKey !== selection;
    this.selectionKey = selection;
    const key = JSON.stringify(options);
    if (this.target.dataset.key !== key || !this.target.options.length) {
      this.target.dataset.key = key;
      const keep = this.target.value;
      this.target.replaceChildren(new Option(options.length ? '所有目标' : '无目标', ''), ...options.map(o => new Option(o.text, o.value)));
      this.target.value = options.some(o => o.value === keep) ? keep : value;
    }
    if (choose) this.target.value = value;
    this.target.disabled = !options.length;
    this.btns.stop.disabled = !a.running; this.btns.rev.disabled = !list.length; this.btns.pause.disabled = !a.running;
    this.btns.play.disabled = !!v.agentLocked;
    this.btns.pause.classList.toggle('on', a.paused);
    if (document.activeElement !== this.speed) this.speed.value = a.factor.toFixed(1);
  }
}
