/** 工具箱：竖排 9 个图标；有小三角的三组按住约 1 秒弹出横向弹出条。图标全部自绘（SVG）。 */
import { resolveTool, type ToolGroup } from '../toolkit';
import type { Tool } from '../core/tooling';
import type { App } from '../app';
import type { ToolId } from './docview';
import { parentsOf } from '../core/model';
import { typeName } from './render';

interface Group { id: string; tools: ToolId[]; names: Record<string, string>; current: ToolId }
const arrow = `<path d="M10 7 21 15 17 16 21 23 19 24 15 17 11 20Z" stroke="currentColor" stroke-linejoin="round"/>
  <path d="M12 10 18 14 13 15Z" fill="#8586a2"/>`;
const polygon = 'M13 3 27 11 24 27 8 28 2 14Z';
const vertices = [[13,3], [27,11], [24,27], [8,28], [2,14]]
  .map(([x,y]) => `<circle cx="${x}" cy="${y}" r="1.9"/>`).join('');
const shaft = '<path d="M5 27 27 5" stroke="currentColor" stroke-width="1.2"/>';
const endpoint = '<circle cx="5" cy="27" r="1.6"/>';
const tip = '<path d="M23 3H29V9Z"/>';
const ICONS: Record<ToolId, string> = {
  move: `<g style="filter:drop-shadow(-1px 2px 1.5px #10102366)">${arrow}</g>`,
  rotate: `${arrow}<path d="M20 6A10 10 0 0 1 28 15" stroke="currentColor" stroke-width="1.6" fill="none"/><path d="M24 13 28 19 31 12Z"/>`,
  scale: `${arrow}<path d="M19 11 27 3M20 3H27V10" fill="none" stroke="currentColor" stroke-width="2"/>`,
  point: '<circle cx="16" cy="16" r="3"/>',
  circle: '<circle cx="16" cy="16" r="12.7" fill="none" stroke="#111" stroke-width="1.6"/><path d="M16 12.5V19.5M12.5 16H19.5" stroke="#469ede"/>',
  segment: shaft + endpoint + '<circle cx="27" cy="5" r="1.6"/>',
  ray: shaft + endpoint + tip,
  line: shaft + tip + '<path d="M3 23V29H9Z"/>',
  'poly-fill': `<path d="${polygon}" fill="#56a9e0"/>`,
  'poly-both': `<path d="${polygon}" fill="#56a9e0" stroke="#398ed0"/>
    <path d="M12 6 25 13" stroke="white" stroke-width="3" opacity=".8" style="filter:blur(1.5px)"/>${vertices}`,
  'poly-edges': `<path d="${polygon}" fill="none" stroke="currentColor" stroke-width="1.3"/>${vertices}`,
  text: '<text x="16" y="27" text-anchor="middle" font-family="Times New Roman,serif" font-weight="bold" font-size="34" fill="#000">A</text>',
  marker: `<path d="M3 27 6 24M10 27Q23 28 28 25" fill="none" stroke="#489fd9" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M10 15 23 2 27 6 14 19ZM9 16 13 20 9 24 4 25 5 20Z"/>
    <path d="M12 15 23 4M6 21 9 18" stroke="#8586a2"/>`,
  info: `<path d="M10 3H16Q24 3 24 11V16L30 22H23Q21 29 15 29H10Q2 29 2 21V11Q2 3 10 3Z" stroke="#4998d1" stroke-width="2.6" stroke-linejoin="round" fill="#dcebfc"/>
    <circle cx="13" cy="10" r="2"/><path d="M9 15 15 13V23H17V24H9V23H11V16H9Z"/>`,
  custom: '<path d="M5 5 17 16 5 27ZM23 5H27V9H23ZM23 14H27V18H23ZM23 23H27V27H23Z"/><path d="M6 8 15 16 6 12Z" fill="#82829c"/>',
};
const NAMES: Record<ToolId, string> = {
  move: '移动箭头工具', rotate: '旋转箭头工具', scale: '缩放箭头工具', point: '点工具', circle: '圆工具', segment: '线段直尺工具', ray: '射线直尺工具', line: '直线直尺工具',
  'poly-fill': '多边形工具（内部）', 'poly-both': '多边形工具', 'poly-edges': '多边形工具（边）', text: '文本工具', marker: '标记工具', info: '信息工具', custom: '自定义工具',
};
const svg = (t: ToolId) => `<svg viewBox="0 0 32 32" width="32" height="32" fill="currentColor" aria-hidden="true">${ICONS[t]}</svg>`;

export class Toolbox {
  el = document.createElement('aside');
  current: ToolId = 'move';
  private groups: Group[] = [
    { id: 'arrow', tools: ['move', 'rotate', 'scale'], names: NAMES, current: 'move' },
    { id: 'point', tools: ['point'], names: NAMES, current: 'point' },
    { id: 'circle', tools: ['circle'], names: NAMES, current: 'circle' },
    { id: 'ruler', tools: ['segment', 'ray', 'line'], names: NAMES, current: 'segment' },
    { id: 'poly', tools: ['poly-fill', 'poly-both', 'poly-edges'], names: NAMES, current: 'poly-both' },
    { id: 'text', tools: ['text'], names: NAMES, current: 'text' },
    { id: 'marker', tools: ['marker'], names: NAMES, current: 'marker' },
    { id: 'info', tools: ['info'], names: NAMES, current: 'info' },
    { id: 'custom', tools: ['custom'], names: NAMES, current: 'custom' },
  ];
  private buttons = new Map<string, HTMLButtonElement>();
  private flyout?: HTMLElement;

  constructor(private app: App) {
    this.el.className = 'toolbox';
    for (const g of this.groups) this.el.append(this.makeButton(g));
    document.addEventListener('pointerup', () => this.closeFlyout(), true);
  }

  private makeButton(g: Group): HTMLButtonElement {
    const b = document.createElement('button');
    b.className = 'tool'; b.type = 'button'; b.dataset.group = g.id;
    const render = () => { b.innerHTML = svg(g.current) + (g.tools.length > 1 ? '<i class="tri"></i>' : ''); b.title = NAMES[g.current]; b.classList.toggle('active', g.tools.includes(this.current)); };
    (b as unknown as { render: () => void }).render = render;
    render();
    this.buttons.set(g.id, b);
    let timer = 0, opened = false;
    b.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      opened = false;
      if (g.id === 'custom') { this.customMenu(b, e.shiftKey); return; }
      if (g.tools.length > 1 && !g.tools.includes(this.current)) {
        timer = window.setTimeout(() => { opened = true; this.openFlyout(g, b); }, 1000);
      }
      // 已选中本组时按住不弹出
    });
    b.addEventListener('pointerup', () => {
      window.clearTimeout(timer);
      if (opened) return;
      if (g.id === 'custom') return;
      this.select(g, g.current);
    });
    b.addEventListener('pointerleave', () => window.clearTimeout(timer));
    return b;
  }

  private select(g: Group, t: ToolId) { g.current = t; this.app.setTool(t); (this.buttons.get(g.id) as unknown as { render: () => void }).render(); }

  setTool(t: ToolId) {
    this.current = t;
    for (const g of this.groups) { if (g.tools.includes(t)) g.current = t; (this.buttons.get(g.id) as unknown as { render: () => void }).render(); }
  }

  cycle(direction: number): boolean {
    const group = this.groups.find(g => g.tools.length > 1 && g.tools.includes(this.current));
    if (!group) return false;
    const { tools } = group, index = tools.indexOf(this.current);
    this.app.setTool(tools[(index + direction + tools.length) % tools.length]);
    return true;
  }

  private openFlyout(g: Group, anchor: HTMLElement) {
    this.closeFlyout();
    const fly = document.createElement('div'); fly.className = 'flyout';
    const ordered = [g.current, ...g.tools];
    ordered.forEach((t, i) => {
      const c = document.createElement('div'); c.className = i === 0 ? 'cell hot' : 'cell'; c.innerHTML = svg(t); c.title = NAMES[t]; c.dataset.tool = t; c.dataset.idx = String(i);
      c.addEventListener('pointerup', () => { if (i === 0) return; this.select(g, t); });
      fly.append(c);
    });
    const r = anchor.getBoundingClientRect();
    fly.style.left = `${r.left}px`; fly.style.top = `${r.top}px`;
    document.body.append(fly);
    this.flyout = fly;
    const move = (e: PointerEvent) => { const el = document.elementFromPoint(e.clientX, e.clientY); fly.querySelectorAll('.cell').forEach(c => c.classList.toggle('hot', c === el || c.contains(el))); };
    document.addEventListener('pointermove', move);
    fly.addEventListener('remove', () => document.removeEventListener('pointermove', move));
    (fly as unknown as { stop: () => void }).stop = () => document.removeEventListener('pointermove', move);
  }
  private closeFlyout() {
    if (!this.flyout) return;
    const f = this.flyout; this.flyout = undefined;
    setTimeout(() => { (f as unknown as { stop?: () => void }).stop?.(); f.remove(); }, 0);
  }
  /** 自定义工具菜单：创建/选项/脚本视图，文档里的工具，工具文件夹里按文件分组的工具，选择工具文件夹。 */
  private customMenu(anchor: HTMLElement, shift = false) {
    const old = document.querySelector('.toolmenu'); old?.remove();
    const m = document.createElement('div'); m.className = 'dropdown toolmenu';
    const app = this.app, v = app.active;
    const item = (text: string, opts: { disabled?: boolean; title?: string; check?: boolean; run?: () => void } = {}) => {
      const it = document.createElement('div'); it.className = opts.disabled ? 'item disabled' : 'item'; if (opts.title) it.title = opts.title;
      it.innerHTML = `<span class="ck">${opts.check ? '✓' : ''}</span><span class="nm"></span>`; (it.querySelector('.nm') as HTMLElement).textContent = text;
      if (opts.run && !opts.disabled) it.onclick = opts.run;
      return it;
    };
    const sep = () => document.createElement('hr');
    m.append(
      item('创建新工具…', { disabled: !v || !v.sel.length, title: !v || !v.sel.length ? '先选中要做成工具的对象' : '', run: () => void app.createToolFromSelection() }),
      item('工具选项…', { disabled: !app.docTools().length, title: app.docTools().length ? '' : '这个文档里还没有工具', run: () => { if (v) void app.dlg.docOptions(v, 'tools'); } }),
      ...(app.customTool ? [item('匹配选中对象并使用工具', { disabled: !v?.sel.length, run: () => v?.matchSelectedToolInputs() })] : []),
      item('显示脚本视图', { disabled: !app.customTool, title: app.customTool ? '查看当前工具的构造步骤' : '先选择一个工具', run: () => {
        const tool = app.customTool; if (!tool) return;
        const inputs = new Map(tool.inputs.map((input, i) => [input.index, i + 1]));
        const name = (id: number) => { const o = tool.objects.find(x => x.id === id); return o ? `${typeName(o)}${o.label ? ` ${o.label}` : ` ${id}`}` : `对象 ${id}`; };
        const lines = tool.objects.map(o => {
          const input = inputs.get(o.id), refs = parentsOf(o.def);
          return input ? `前提 ${input}：${name(o.id)}` : `构造 ${name(o.id)}${refs.length ? `（依赖 ${refs.map(name).join('、')}）` : ''}${o.hidden ? '（隐藏）' : ''}`;
        });
        void app.dlg.message(`${tool.name}\n\n${lines.join('\n')}`);
      } }),
      sep());
    const toolItem = (t: () => Tool, name: string) => {
      let tool: Tool | undefined; try { tool = t(); } catch { /* 解析失败当不可用 */ }
      return item(name, { disabled: !tool || !!tool.blocked, title: !tool ? '工具文件解析失败' : tool.blocked ?? (tool.comment ?? ''), check: !!tool && app.customTool?.name === tool.name && app.customTool.group === tool.group, run: () => { if (tool) app.useTool(tool); } });
    };
    const docTools = app.docTools();
    docTools.forEach(t => m.append(toolItem(() => t, t.name)));
    if (docTools.length) m.append(sep());
    const submenu = (parent: HTMLElement, name: string, fill: (sub: HTMLElement) => void) => {
      const gi = item(name); gi.classList.add('sub');
      gi.insertAdjacentHTML('beforeend', '<span class="arrow">▶</span>');
      const sub = document.createElement('div'); sub.className = 'dropdown'; sub.style.maxHeight = '70vh'; sub.style.overflowY = 'auto';
      let filled = false;
      gi.onpointerenter = () => {
        if (!filled) { filled = true; fill(sub); }
        // 只关闭同级分支，保留上级菜单。固定定位避免被滚动区域裁切。
        parent.querySelectorAll('.dropdown.show').forEach(x => x.classList.remove('show'));
        sub.style.position = 'fixed'; sub.style.width = 'max-content';
        sub.classList.add('show');
        const r = gi.getBoundingClientRect(), box = sub.getBoundingClientRect();
        const left = r.right + box.width <= innerWidth ? r.right : Math.max(0, r.left - box.width);
        sub.style.left = `${left}px`;
        sub.style.top = `${Math.max(0, Math.min(r.top, innerHeight - box.height - 4))}px`;
      };
      gi.append(sub); parent.append(gi);
    };
    const group = (parent: HTMLElement, g: ToolGroup) =>
      submenu(parent, g.name, sub => g.tools.forEach(r => {
        const entry = toolItem(() => resolveTool(r), r.inputLabels ? r.name.split('（')[0] : r.name);
        if (r.inputLabels) {
          const guide = document.createElement('span');
          guide.className = 'sc';
          guide.textContent = r.inputLabels.join(' → ');
          entry.append(guide);
        }
        sub.append(entry);
      }));
    const groups = app.availableToolGroups;
    const current = groups.filter(g => !g.original);
    const original = groups.filter(g => g.original);
    current.forEach(g => group(m, g));
    if (current.length) m.append(sep());
    m.append(shift ? item('忽略工具文件夹', { run: () => void app.chooseToolFolder(true) }) : item('选择工具文件夹…', { run: () => void app.chooseToolFolder() }));
    if (original.length) submenu(m, '旧工具', sub => original.forEach(g => group(sub, g)));
    m.style.maxHeight = '85vh'; m.style.overflowY = 'auto';
    const r = anchor.getBoundingClientRect(); m.style.left = `${r.right}px`; m.style.top = `${r.top}px`; m.style.position = 'fixed';
    document.body.append(m);
    m.style.top = `${Math.max(0, Math.min(r.top, window.innerHeight - m.getBoundingClientRect().height - 4))}px`;
    const off = (e?: Event) => { if (e && m.contains(e.target as Node)) return; m.remove(); document.removeEventListener('pointerdown', off, true); document.removeEventListener('click', late, true); };
    const late = (e: Event) => {
      if (m.contains(e.target as Node) && !(e.target as Element).closest('.item')?.classList.contains('sub')) window.setTimeout(() => off(), 0);
    };
    document.addEventListener('click', late, true);
    setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
  }
}
