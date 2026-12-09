import { buttonSize } from '../core/button';
import { isExternalActionUrl } from '../core/link';
import type { ButtonAction, Obj } from '../core/model';
import type { Store } from '../core/store';
import { dict, invalid, number, string, type Parameters } from './response';

type Resolve = (ref: unknown) => Obj;

export function choice<T extends string>(value: unknown, field: string, values: readonly T[]): T {
  const selected = values.find(item => item === value);
  if (!selected) invalid(field, `可选值为 ${values.join('、')}`);
  return selected;
}

export function targets(value: unknown, field: string, resolve: Resolve, kind?: 'func' | 'button') {
  if (!Array.isArray(value) || !value.length || value.length > 1000) invalid(field, '应为 1–1000 个对象引用');
  return value.map(ref => {
    const obj = resolve(ref);
    if (kind && obj.def.k !== kind) invalid(field, `应引用 ${kind} 类型的对象`);
    return obj.id;
  });
}

const moveSpeed = ['slow', 'medium', 'fast', 'high'] as const;
const animationSpeed = ['slow', 'medium', 'fast'] as const;

function action(st: Store, params: Parameters, ref: Resolve): ButtonAction {
  switch (params.type) {
    case 'hideshow': return { type: 'hideshow', targets: targets(params.targets, 'targets', ref),
      mode: choice(params.mode ?? 'toggle', 'mode', ['toggle', 'show', 'hide'] as const), select: params.select !== false };
    case 'animate': return { type: 'animate', targets: targets(params.targets, 'targets', ref),
      speed: typeof params.speed === 'number' ? number(params.speed, 'speed', 0.001, 1000) : choice(params.speed ?? 'medium', 'speed', animationSpeed),
      direction: choice(params.direction ?? 'forward', 'direction', ['forward', 'backward', 'bounce', 'random'] as const), once: params.once === true };
    case 'move': return { type: 'move', from: ref(params.from).id, to: ref(params.to).id,
      speed: choice(params.speed ?? 'medium', 'speed', moveSpeed), toInitial: params.toInitial === true };
    case 'link': {
      if (params.url === undefined) {
        const key = number(params.page, 'page', 1, Number.MAX_SAFE_INTEGER, true), page = st.pageNumber(key);
        if (!page) invalid('page', '目标页不存在');
        return { type: 'link', page };
      }
      const url = string(params.url, 'url', 2048);
      if (!isExternalActionUrl(url)) invalid('url', '应为网页或有效的邮件链接');
      return { type: 'link', page: 0, url };
    }
    case 'scroll': return { type: 'scroll', point: ref(params.point).id, where: choice(params.where ?? 'center', 'where', ['center', 'topleft'] as const) };
    case 'sound': return { type: 'sound', funcs: targets(params.functions, 'functions', ref, 'func') };
    case 'series': return { type: 'series', buttons: targets(params.buttons, 'buttons', ref, 'button'),
      mode: choice(params.mode ?? 'seq', 'mode', ['together', 'seq'] as const),
      after: choice(params.after ?? 'last', 'after', ['last', 'first', 'duration'] as const),
      seconds: params.seconds === undefined ? 0 : number(params.seconds, 'seconds', 0, 3600),
      deselect: params.deselect === true, stopAnim: params.stopAnim === true, clearTraces: params.clearTraces === true };
    default: invalid('action.type', '未知的按钮类型');
  }
}

export function addButton(st: Store, args: Parameters, resolve: Resolve) {
  const definition = action(st, dict(args.action, 'action'), resolve);
  const labels: Record<ButtonAction['type'], string> = { hideshow: '显示或隐藏', animate: '动画', move: '移动', link: '链接', scroll: '滚动', sound: '播放函数', series: '系列动作' };
  const text = args.text === undefined ? labels[definition.type] : string(args.text, 'text', 1024);
  const n = st.page.objects.filter(o => o.def.k === 'button').length;
  const at = {
    x: args.x === undefined ? (st.ctx.view?.x0 ?? 0) + 24 : number(args.x, 'x', -1e9, 1e9),
    y: args.y === undefined ? (st.ctx.view?.y0 ?? 0) + 24 + n * 36 : number(args.y, 'y', -1e9, 1e9),
  };
  return st.add({ k: 'button', action: definition, text, at, ...buttonSize(text) });
}
