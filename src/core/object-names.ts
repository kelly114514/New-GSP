/** 写出、选择分析和画布共用的命名规则，不依赖字体测量或绘图环境。 */
import { classOf } from './construct';
import { mathName } from './math';
import { exprToText, type Expr } from './expr';
import { functionExpression, type Results } from './engine';
import { baseGeometryDef, byId, defaultValueDisplay, type Obj, type Page, type Id } from './model';

/** 函数表达式左边的写法：f(x)、y、x、r、θ。 */
export function funcHead(d: { name: string; param: string; form?: string; symbol?: boolean }): string {
  if (d.form === 'x=f(y)') return d.symbol ? 'x' : `${d.name}(y)`;
  if (d.form === 'r=f(t)') return d.symbol ? 'r' : `${d.name}(θ)`;
  if (d.form === 't=f(r)') return d.symbol ? 'θ' : `${d.name}(r)`;
  return d.symbol ? 'y' : `${d.name}(${d.param || 'x'})`;
}

export function measureName(page: Page, _results: Results, o: Obj): string {
  return measureNameInner(page, _results, o, { remaining: 128, active: new Set() });
}

function userLabel(o: Obj): string | undefined {
  if (o.def.k !== 'calc' && o.def.k !== 'measure') return o.label;
  return (o.valueDisplay ?? defaultValueDisplay(o)) === 'expression' ? undefined : o.label;
}
/** 旧新版文档没有数值显示方式，保留其自动命名规则。 */
export function displayLabel(page: Page, o: Obj): string | undefined {
  const own = userLabel(o);
  if (o.valueDisplay !== undefined || own || o.def.k !== 'calc' || !o.label) return own;
  const unnameable = (e: Expr, depth: number): boolean => {
    switch (e.t) {
      case 'ref': {
        const p = byId(page, e.id);
        if (!p || (p.def.k !== 'calc' && p.def.k !== 'measure') || userLabel(p)) return false;
        if (p.hidden) return !p.label;   // 被隐藏又没有任何名字的度量/计算（1156、1192 的原版画面）
        return p.def.k === 'calc' && depth < 8 && unnameable(p.def.expr, depth + 1);
      }
      case 'neg': case 'fn': case 'call': return unnameable(e.a, depth);
      case 'bin': return unnameable(e.a, depth) || unnameable(e.b, depth);
      default: return false;
    }
  };
  if (unnameable(o.def.expr, 0)) return o.label;
  return undefined;
}

function measureNameInner(page: Page, _results: Results, o: Obj, state: { remaining: number; active: Set<Id> }): string {
  { const own = displayLabel(page, o); if (own) return own; }
  const d = o.def;
  const nm = (id: Id) => { const p = byId(page, id); return p?.label ?? (p ? defaultName(p, page) : '?'); };
  if (d.k === 'param') return d.name;
  if (d.k === 'func') return funcHead(d);
  if (d.k === 'calc') {
    if (state.remaining-- <= 0 || state.active.has(o.id)) return `计算${o.id}`;
    state.active.add(o.id);
    const text = exprToText(functionExpression(page, o.id) ?? d.expr, id => { const p = byId(page, id); return !p ? '?' : p.def.k === 'param' ? p.def.name : p.def.k === 'func' ? p.def.name : measureNameInner(page, _results, p, state); });
    state.active.delete(o.id);
    return text.length > 512 ? text.slice(0, 511) + '…' : text;
  }
  if (d.k !== 'measure') return '';
  const r = d.refs;
  const source = byId(page, r[0]);
  const geometry = source?.def;
  const subject = () => {
    if (source?.label) return source.label;
    if (geometry?.k === 'circle') {
      const c = byId(page, geometry.c)?.label, p = byId(page, geometry.p)?.label;
      if (c && p) return `⊙${c}${p}`;
    }
    if (geometry?.k === 'poly' && geometry.pts.length === 3) {
      const names = geometry.pts.map(id => byId(page, id)?.label);
      if (names.every(Boolean)) return `△${names.join('')}`;
    }
    return nm(r[0]);
  };
  switch (d.m) {
    case 'length': { const s = byId(page, r[0]); const dd = s?.def; return dd && 'a' in dd && 'b' in dd ? `${nm(dd.a as Id)}${nm(dd.b as Id)}` : `m${nm(r[0])}`; }
    case 'distance': {
      if (r.length !== 2) return '距离';
      const a = byId(page, r[0]), b = byId(page, r[1]);
      return a?.label && b?.label && classOf(b, page) === 'point' ? `${a.label}${b.label}` : `${nm(r[0])}到${nm(r[1])}的距离`;
    }
    case 'angle': return `∠${nm(r[0])}${nm(r[1])}${nm(r[2])}`;
    case 'markedangle': {
      const mark = byId(page, r[0])?.def;
      return mark?.k === 'angle-mark' ? `∠${nm(mark.a)}${nm(mark.v)}${nm(mark.b)}` : '角度';
    }
    case 'perimeter': case 'circumference': return `${subject()}的周长`;
    case 'area': return `${subject()}的面积`;
    case 'arcangle': return `m${nm(r[0])}`;
    case 'arclength': return `${nm(r[0])}的弧长`;
    case 'radius': return `${subject()}的半径`;
    case 'ratio': return r.length === 3 ? `${nm(r[0])}${nm(r[2])}/${nm(r[0])}${nm(r[1])}` : `${nm(r[0])}/${nm(r[1])}`;
    case 'pointvalue': return r.length === 2 ? `${nm(r[0])}在${nm(r[1])}上` : `${nm(r[0])}的值`;
    case 'abscissa': return `x[${nm(r[0])}]`;   // 原版把点名写成下标：x_D、y_C
    case 'ordinate': return `y[${nm(r[0])}]`;
    case 'coords': return nm(r[0]);
    case 'coorddist': return `${nm(r[0])}${nm(r[1])}`;
    case 'coordradius': return `r[${nm(r[0])}]`;
    case 'coordangle': return `θ[${nm(r[0])}]`;
    case 'slope': return `m${nm(r[0])}`;
    case 'equation': {   // 原版：过 A、B 的直线叫 AB，圆心 A、圆上点 B 的圆也叫 AB；自己有标签时用标签
      const pth = byId(page, r[0]), pd = pth?.def;
      if (pth?.label) return pth.label;
      if (pd && 'a' in pd && 'b' in pd) return `${nm(pd.a as Id)}${nm(pd.b as Id)}`;
      if (pd && 'c' in pd && 'p' in pd) return `${nm(pd.c as Id)}${nm(pd.p as Id)}`;
      return nm(r[0]);
    }
  }
}
export function defaultName(o: Obj, page?: Page): string {
  switch (classOf(o, page)) { case 'point': return '点'; case 'straight': return '线'; case 'circle': return '圆'; default: return '对象'; }
}


/** 用于信息工具、状态栏的对象类型名（短命令名，不抄原文）。 */
export function typeName(o: Obj, page?: Page): string {
  const d = page ? baseGeometryDef(page, o.def) : o.def;
  if (d !== o.def && classOf(o, page) === 'point') return '点';
  if (d.k === 'segment-mark') return '线段标记';
  if (d.k === 'angle-mark') return '角标';
  switch (d.k) {
    case 'free': return '点'; case 'onpath': return '线上的点'; case 'mid': return '中点'; case 'inter': return '交点';
    case 'translate': case 'rotate': case 'dilate': case 'reflect': return '点';
    case 'seg': return '线段'; case 'ray': return '射线'; case 'line': case 'parallel': case 'perp': case 'axis-line': return '直线';
    case 'bisect': return '射线';
    case 'circle': case 'circle-seg': return '圆'; case 'arc-circle': case 'arc3': case 'arc-center': return '弧';
    case 'poly': return d.pts.length === 3 ? '三角形内部' : d.pts.length === 4 ? '四边形内部' : '多边形内部';
    case 'circle-int': return '圆内部'; case 'arc-int': return '扇形内部';
    case 'locus': return '轨迹'; case 'plot': return '函数图像'; case 'pcurve': return '参数曲线';
    case 'measure': return '度量值'; case 'param': return '参数'; case 'calc': return '计算结果'; case 'func': return '函数';
    case 'picfunc': return '数据函数'; case 'itertable': return '表格'; case 'iterimg': return '迭代象'; case 'iterate': return '迭代';
    case 'math': return mathName(d.math);
    case 'table': return '表格'; case 'sys': return '坐标系'; case 'text': return '说明'; case 'button': return '操作类按钮'; case 'image': return d.drawing ? '绘图' : '图片'; case 'image-clip': case 'custom-image': return '图片'; case 'stroke': return '绘图';
    default: return '对象';
  }
}
