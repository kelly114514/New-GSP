import type { App } from '../app';
import { classOf, createSystem, findSys, constructOnce, constructPointOnPath, ptOf } from '../core/construct';
import { evalFunction } from '../core/engine';
import { CM, derive, exprToText, type Expr } from '../core/expr';
import { ANALYSIS_NAMES, mathClass, mathName, type Analysis, type Bounds, type MathDef, type Range } from '../core/math';
import { remapDef } from '../core/remap';
import { descendants, ancestors, formatTableCell, parentsOf, type Id, type Obj } from '../core/model';
import { h } from './dialogs';
import type { DocView } from './docview';
import { measureName, typeName } from './render';

const tasks = {
  function: '函数与定义域', inverse: '按单调分支创建反函数', parametric: '参数曲线', implicit: '隐式方程', inequality: '不等式区域',
  analysis: '零点、极值、积分和弧长', tangent: '切线与法线', sample: '动态函数值表与参数扫描',
  dataset: '粘贴数据', scatter: '表格散点与单行绘点', fit: '数据拟合与残差',
  ellipse: '两焦点构造椭圆', geometry: '常用几何构造', vector: '向量运算', region: '区域交、并、差',
  constraints: '固定长度、角度与等长约束', boundary: '提取区域边界',
  sequence: '迭代序列与收敛', family: '曲线族与数值包络', locus: '轨迹及采样区间', optimum: '区域顶点最值',
} as const;
type Task = keyof typeof tasks;

const pointMethods = {
  foot: '点到直线的垂足', bisector: '中垂线', circle: '三点圆', circumcenter: '外心', orthocenter: '垂心',
  centroid: '重心', incenter: '内心', 'tangent-circle': '过点作圆的切线', ratio: '定比分点',
  'rotate-offset': '以两点定长度与角度', polygon: '正多边形', common: '两圆的公切线',
} as const;

const xVar: Expr = { t: 'x' };
const namedCall = (func: Id): Expr => ({ t: 'call', func, a: xVar });
const field = (name: string, node: HTMLElement) => h('label', { class: 'gsp-math-field' }, h('span', {}, name), node);
const readText = (input: HTMLInputElement, label: string) => {
  const value = input.value.trim();
  if (!value) throw new Error('请填写' + label);
  return value;
};
function finite(raw: string, label: string) {
  if (!raw.trim()) throw new Error('请填写' + label);
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(label + '需要是有限数');
  return n;
}
function select<T extends string>(choices: Record<T, string>, value?: T) {
  const node = h('select', {}, ...Object.entries(choices).map(([key, text]) => h('option', { value: key }, String(text))));
  if (value) node.value = value;
  return node;
}

export async function openMathTools(app: App, view: DocView, initial: Task = 'function') {
  const st = view.store, page = st.page;
  const selected = new Set(view.sel);
  const objects = st.page.objects.filter(o => !o.hidden || selected.has(o.id));
  const label = (o: Obj) => o.label || measureName(st.page, st.results, o) || typeName(o, page);
  const choose = (accepts: (o: Obj) => boolean, index = 0, optional = false) => {
    const choices = objects.filter(accepts);
    const node = h('select', {}, h('option', { value: '' }, optional ? '无' : '请选择'), ...choices.map(o => h('option', { value: o.id }, label(o) + ' · ' + o.id)));
    const chosen = choices.filter(o => selected.has(o.id))[index] ?? (optional ? undefined : choices[index]);
    if (chosen) node.value = String(chosen.id);
    return node;
  };
  const isFunction = (o: Obj) => classOf(o, page) === 'func';
  const isPoint = (o: Obj) => classOf(o, page) === 'point';
  const isTable = (o: Obj) => st.results.get(o.id)?.shape?.k === 'table';
  const id = (node: HTMLSelectElement) => {
    const value = Number(node.value);
    if (!value || !st.get(value)) throw new Error('请选择所需对象');
    return value;
  };
  const task = select(tasks, initial), section = h('div', { class: 'gsp-math-fields' });
  const term = (node: HTMLInputElement, variable = 'x', secondary = false) => app.parseText(view, readText(node, '表达式'), variable, undefined, secondary);
  const expression = (value = '') => h('input', { type: 'text', value, spellcheck: false });
  const number = (value: number) => h('input', { type: 'number', value: String(value), step: 'any' });
  const range = (name: string, a = -5, b = 5) => {
    const lo = number(a), hi = number(b);
    section.append(field(name + '起点', lo), field(name + '终点', hi));
    return (): Range => {
      const result: Range = [finite(lo.value, '起点'), finite(hi.value, '终点')];
      if (result[0] >= result[1]) throw new Error('起点需要小于终点');
      return result;
    };
  };
  const count = (name: string, start: number, min: number, max: number) => {
    const input = number(start);
    section.append(field(name, input));
    return () => {
      const n = finite(input.value, name);
      if (!Number.isInteger(n) || n < min || n > max) throw new Error(name + '需为 ' + min + ' 至 ' + max + ' 的整数');
      return n;
    };
  };
  const system = () => (findSys(st) ?? createSystem(st)).id;
  const addMath = (d: MathDef, hidden = false) => {
    const classification = mathClass(d);
    const at = classification === 'table' || classification === 'measure' ? app.nextTextPos(view) : undefined;
    return st.add({ k: 'math', math: d }, { hidden, at,
      ...(classification === 'measure' ? { label: 'm' + st.page.nextId } : {}),
      ...(classification === 'interior' ? { style: { color: '#386fa4', pointSize: 2, width: 2, dash: 'solid', fillAlpha: .22 } } : {}),
    });
  };
  const createFunction = (name: string, expr: Expr, hidden = false, param = 'x') => {
    if (st.page.objects.some(o => o.def.k === 'func' && o.def.name === name)) throw new Error('函数名称已使用，请换一个名称');
    return st.add({ k: 'func', name, expr, param }, { hidden, label: name, at: app.nextTextPos(view) });
  };
  const plot = (func: Id, r: Range, openLo = false, openHi = false) =>
    st.add({ k: 'plot', func, sys: system(), lo: r[0], hi: r[1], samples: 750, ...(openLo ? { openLo: true } : {}), ...(openHi ? { openHi: true } : {}) });
  const bounds = () => {
    const x = range('横坐标'), y = range('纵坐标'), n = count('每轴网格数', 100, 12, 220);
    return () => ({ bounds: [...x(), ...y()] as Bounds, resolution: n() });
  };
  const columns = () => {
    const x = count('横坐标列号', 1, 1, 100), y = count('纵坐标列号', 2, 1, 100);
    return () => ({ xColumn: x() - 1, yColumn: y() - 1 });
  };
  type Action = () => Obj[];
  let gather: () => Action;
  const render = () => {
    section.replaceChildren();
    const current = task.value as Task;
    switch (current) {
      case 'function': {
        const name = expression(nextFunctionName(st.page.objects)), body = expression('x^2'), shownDerivative = h('input', { type: 'checkbox' });
        section.append(field('函数名称', name), field('f(x) 的表达式', body));
        const limits = range('定义域');
        const openLo = h('input', { type: 'checkbox' }), openHi = h('input', { type: 'checkbox' });
        section.append(field('左端点不包含', openLo), field('右端点不包含', openHi), field('同时绘制导函数', shownDerivative),
          h('small', {}, '支持 if(x<0, -x, x)、min(x,1) 和画板上的函数及参数。'));
        gather = () => {
          const n = readText(name, '名称'), e = term(body), r = limits(), d = shownDerivative.checked ? derive(e, true) : undefined;
          if (shownDerivative.checked && !d) throw new Error('当前表达式无法生成导函数');
          return () => {
            const f = createFunction(n, e), result = [plot(f.id, r, openLo.checked, openHi.checked)];
            if (d) {
              const label = n + '′';
              const diff = st.add({ k: 'func', expr: d, name: label, param: 'x', derivativeOf: f.id }, { at: app.nextTextPos(view), label });
              result.push(plot(diff.id, r, openLo.checked, openHi.checked));
            }
            return result;
          };
        };
        break;
      }
      case 'inverse': {
        const a = choose(isFunction);
        section.append(field('原函数', a));
        const interval = range('原函数的单调区间', 0, 5);
        gather = () => {
          const func = id(a), [lo, hi] = interval();
          const samples = Array.from({ length: 129 }, (_, i) => evalFunction(page, st.results, func, lo + (hi - lo) * i / 128, st.ctx.angleUnit));
          if (samples.some(x => x === undefined)) throw new Error('该区间内存在无定义的取值');
          const endpoints = [samples[0]!, samples.at(-1)!] as Range;
          const direction = Math.sign(endpoints[1] - endpoints[0]);
          if (!direction || samples.slice(1).some((x, i) => Math.sign(x! - samples[i]!) !== direction)) throw new Error('请缩小到一个严格单调的分支');
          return () => {
            const f = createFunction(nextFunctionName(page.objects), { t: 'inverse', func, a: xVar, lo, hi });
            return [f, plot(f.id, direction > 0 ? endpoints : [endpoints[1], endpoints[0]])];
          };
        };
        break;
      }
      case 'parametric': {
        const a = expression('cos(t)'), b = expression('sin(t)'), mode = select({ xy: '直角坐标', polar: '极坐标' });
        const af = field('x(t)', a), bf = field('y(t)', b);
        section.append(field('坐标表示', mode), af, bf);
        mode.onchange = () => {
          af.firstChild!.textContent = mode.value === 'polar' ? 'r(t)' : 'x(t)';
          bf.firstChild!.textContent = mode.value === 'polar' ? '角度表达式（无单位时按弧度）' : 'y(t)';
        };
        const limits = range('参数 t', 0, 360);
        gather = () => {
          const x = term(a, 't'), y = term(b, 't'), [lo, hi] = limits();
          return () => {
            const fx = createFunction(nextFunctionName(page.objects), x, true, 't').id, fy = createFunction(nextFunctionName(page.objects), y, true, 't').id;
            return [st.add({ k: 'pcurve', fx, fy, sys: system(), lo, hi, samples: 750, polar: mode.value === 'polar' })];
          };
        };
        break;
      }
      case 'implicit': case 'inequality': {
        const body = expression(current === 'implicit' ? 'x^2+y^2=1' : 'x^2+y^2<=4 && y>=x');
        section.append(field(current === 'implicit' ? '两变量方程' : '不等式或不等式组', body));
        const config = bounds();
        gather = () => {
          let expr = term(body, 'x', true);
          if (current === 'implicit' && expr.t === 'relation' && expr.op === '=') expr = { t: 'bin', op: '-', a: expr.a, b: expr.b };
          else if (current === 'implicit' && expr.t === 'relation') throw new Error('请提交等式，或提交要取零的表达式');
          if (current === 'inequality' && expr.t !== 'relation') throw new Error('请输入不等式条件');
          const settings = config();
          return () => [addMath({ op: current, expression: expr, sys: system(), ...settings })];
        };
        break;
      }
      case 'analysis': {
        const method = select(ANALYSIS_NAMES), a = choose(isFunction), b = choose(isFunction, 1, true);
        section.append(field('分析', method), field('函数', a), field('第二函数', b));
        const limits = range('分析区间'), target = expression('0'), precision = number(1e-8);
        const includePoints = h('input', { type: 'checkbox', checked: true });
        const output = field('在画板显示随参数变化的解集', includePoints);
        const targetField = field('目标函数值', target), branch = number(1), branchField = field('反求分支序号', branch);
        const update = () => {
          const useSecond = ['roots', 'between'].includes(method.value);
          b.disabled = !useSecond;
          output.hidden = !['roots', 'extrema'].includes(method.value);
          targetField.hidden = branchField.hidden = method.value !== 'inverse';
        };
        method.onchange = update; update();
        section.append(field('容差', precision), targetField, branchField, output);
        gather = () => {
          const m = method.value as Analysis, first = id(a), r = limits(), tolerance = finite(precision.value, '容差');
          if (tolerance < 1e-12 || tolerance > 0.01) throw new Error('容差范围为 1e−12 至 0.01');
          const sources = !b.disabled && b.value ? [first, id(b)] : [first];
          const targetValue = m === 'inverse' ? term(target, '\u0000') : undefined;
          const index = targetValue ? finite(branch.value, '分支序号') : 1;
          if (!Number.isInteger(index) || index < 1) throw new Error('请选择正整数分支序号');
          const config = { op: 'analysis' as const, method: m, sources, range: r, tolerance, ...(targetValue ? { target: targetValue, branch: index - 1 } : {}) };
          return () => {
            const result = addMath(config), s = st.results.get(result.id)?.shape;
            if (m === 'between') return [result, addMath({ op: 'band', source: result.id, sys: system(), count: 750 })];
            if (output.hidden || !includePoints.checked || s?.k !== 'table') return [result];
            return [result, addMath({ op: 'solutions', sources: [result.id, first], sys: system() })];
          };
        };
        break;
      }
      case 'tangent': {
        const op = select({ tangent: '切线', normal: '法线', ellipse: '椭圆上一点的切线', implicit: '隐式曲线的切线' }), fn = choose(isFunction), at = expression('0');
        const ellipse = choose(o => o.def.k === 'math' && o.def.math.op === 'ellipse'), implicit = choose(o => o.def.k === 'math' && o.def.math.op === 'implicit'), point = choose(isPoint);
        const fields = [field('函数', fn), field('横坐标或参数表达式', at), field('椭圆', ellipse), field('曲线上的点', point), field('隐式曲线', implicit)];
        section.append(field('作线', op), ...fields);
        op.onchange = () => {
          const active = op.value === 'ellipse' ? [2, 3] : op.value === 'implicit' ? [3, 4] : [0, 1];
          fields.forEach((f, i) => { f.hidden = !active.includes(i); });
        };
        op.dispatchEvent(new Event('change'));
        gather = () => {
          if (op.value === 'ellipse' || op.value === 'implicit') {
            const isEllipse = op.value === 'ellipse', sources: [Id, Id] = [id(isEllipse ? ellipse : implicit), id(point)];
            return () => [addMath({ op: isEllipse ? 'ellipse-tangent' : 'implicit-tangent', sources })];
          }
          const source = id(fn), atX = term(at, '\u0000'), kind = op.value as 'tangent' | 'normal';
          return () => [addMath({ op: kind, source, sys: system(), atX })];
        };
        break;
      }
      case 'sample': {
        const f = choose(isFunction, 0, true), input = expression('x^2');
        section.append(field('已有函数', f), field('列公式，用分号分隔', input));
        if (f.value) input.value = '';
        const r = range('自变量 x'), n = count('行数', 21, 2, 5000);
        gather = () => {
          const formulas = input.value.split(/[;；]/).map(s => s.trim()).filter(Boolean);
          const expressions = [...(f.value ? [namedCall(id(f))] : []), ...formulas.map(s => app.parseText(view, s, 'x'))];
          if (!expressions.length || expressions.length > 10) throw new Error('请设置 1 至 10 列公式');
          const nameOf = (id: Id) => { const o = st.get(id); return o ? label(o) : '?'; };
          const config = { expressions, names: ['x', ...expressions.map(e => exprToText(e, nameOf))], range: r(), count: n() };
          return () => [addMath({ op: 'sample', ...config })];
        };
        break;
      }
      case 'dataset': {
        const input = h('textarea', { rows: 6, placeholder: '例如\n0,1\n1,4\n2,9' });
        section.append(field('每行两列数值，支持逗号或制表符', input));
        gather = () => {
          const rows = parseDataset(input.value);
          return () => [addMath({ op: 'dataset', rows, names: ['x', 'y'] })];
        };
        break;
      }
      case 'scatter': case 'fit': {
        const input = choose(isTable), degree = select({ '1': '线性', '2': '二次' }), row = number(0);
        section.append(field('数据表', input));
        const readColumns = columns();
        if (current === 'fit') section.append(field('模型', degree));
        else section.append(field('行号，0 表示全部', row));
        gather = () => {
          const source = id(input), cols = readColumns(), data = st.results.get(source)?.shape;
          if (data?.k !== 'table' || Math.max(cols.xColumn, cols.yColumn) >= data.cols.length) throw new Error('列号超出表格范围');
          if (current === 'scatter') {
            const n = finite(row.value, '行号');
            if (!Number.isInteger(n) || n < 0 || n > data.rows.length) throw new Error('行号超出表格范围');
            const definition = st.get(source)?.def;
            if (definition?.k === 'math' && definition.math.op === 'analysis' && ['roots', 'extrema'].includes(definition.math.method)) {
              const func = definition.math.sources[0];
              return () => [addMath({ op: 'solutions', sources: [source, func], sys: system(), ...(n ? { row: n - 1 } : {}) })];
            }
            return () => [addMath({ op: 'scatter', source, sys: system(), ...cols, ...(n ? { row: n - 1 } : {}) })];
          }
          const order = Number(degree.value) as 1 | 2;
          const xs = data.rows.map(r => r[cols.xColumn]).filter((v): v is number => typeof v === 'number');
          if (new Set(xs).size <= order) throw new Error('有效且互异的横坐标太少');
          return () => {
            const coeffs = Array.from({ length: order + 1 }, (_, index) => addMath({ op: 'coefficient', source, degree: order, index, ...cols }, true));
            let expr: Expr = { t: 'ref', id: coeffs[order].id };
            for (let i = order - 1; i >= 0; i--) expr = { t: 'bin', op: '+', a: { t: 'bin', op: '*', a: expr, b: xVar }, b: { t: 'ref', id: coeffs[i].id } };
            const fn = createFunction(nextFunctionName(page.objects), expr);
            return [plot(fn.id, [Math.min(...xs), Math.max(...xs)]), addMath({ op: 'residual', sources: [source, fn.id], ...cols })];
          };
        };
        break;
      }
      case 'ellipse': {
        const a = choose(isPoint), b = choose(isPoint, 1), length = expression('200');
        section.append(field('第一焦点', a), field('第二焦点', b), field('到两焦点的距离和（页面像素）', length));
        gather = () => {
          const sources: [Id, Id] = [id(a), id(b)], expr = term(length, '\u0000');
          return () => {
            const ellipse = addMath({ op: 'ellipse', sources, length: expr });
            return [ellipse, addMath({ op: 'conic-equation', source: ellipse.id, sys: system() })];
          };
        };
        break;
      }
      case 'geometry': {
        const method = select(pointMethods), a = choose(isPoint), b = choose(isPoint, 1), c = choose(isPoint, 2);
        const line = choose(o => classOf(o, page) === 'straight'), circle = choose(o => classOf(o, page) === 'circle'), secondCircle = choose(o => classOf(o, page) === 'circle', 1);
        const amount = expression('0.5');
        const fields = [field('点 A', a), field('点 B', b), field('点 C', c), field('基准线', line), field('圆', circle), field('另一个圆', secondCircle), field('比例、角度或边数', amount)];
        const update = () => {
          const op = method.value;
          const three = ['circle', 'circumcenter', 'centroid', 'incenter', 'orthocenter'].includes(op);
          const active = [op !== 'common', !['foot', 'tangent-circle', 'common'].includes(op), three, op === 'foot', op === 'tangent-circle' || op === 'common', op === 'common', ['ratio', 'rotate-offset', 'polygon'].includes(op)];
          fields.forEach((f, i) => { f.hidden = !active[i]; });
        };
        method.onchange = update; update();
        section.append(field('构造', method), ...fields);
        gather = () => {
          const op = method.value as keyof typeof pointMethods;
          if (op === 'common') {
            const first = id(circle), second = id(secondCircle);
            if (first === second) throw new Error('请选择两个不同的圆');
            return () => [0, 1, 2, 3].map(branch => addMath({ op: 'common-tangent', sources: [first, second], branch })).filter(o => st.results.get(o.id)?.status === 'ok');
          }
          const p = id(a), q = !fields[1].hidden ? id(b) : undefined, r = !fields[2].hidden ? id(c) : undefined;
          if (op === 'bisector') return () => {
            const seg = constructOnce(st, { k: 'seg', a: p, b: q! });
            const mid = constructOnce(st, { k: 'mid', seg: seg.id });
            return [constructOnce(st, { k: 'perp', pt: mid.id, line: seg.id })];
          };
          if (op === 'circle') return () => {
            const center = addMath({ op: 'point', method: 'circumcenter', sources: [p, q!, r!] }, true);
            return [constructOnce(st, { k: 'circle', c: center.id, p })];
          };
          if (op === 'polygon') {
            const n = finite(amount.value, '边数');
            if (!Number.isInteger(n) || n < 3 || n > 64) throw new Error('正多边形边数应为 3 至 64');
            return () => {
              const pts = [p, q!];
              for (let i = 2; i < n; i++) pts.push(st.add({ k: 'rotate', src: pts[i - 2], center: pts[i - 1], angle: { mode: 'fixed', deg: 180 - 360 / n } }).id);
              return [st.add({ k: 'poly', pts })];
            };
          }
          if (op === 'tangent-circle') {
            const src = id(circle);
            return () => [0, 1].map(branch => {
              const pt = addMath({ op: 'point', method: op, sources: [p, src], branch }, true);
              return constructOnce(st, { k: 'line', a: p, b: pt.id });
            });
          }
          const sources = op === 'foot' ? [p, id(line)] : [p, q!, ...(r === undefined ? [] : [r])];
          const t = fields[6].hidden ? undefined : term(amount, '\u0000');
          return () => [addMath({ op: 'point', method: op, sources, ...(t ? { amount: t } : {}) })];
        };
        break;
      }
      case 'vector': {
        const modes = { sum: '向量和', difference: '向量差', dot: '点积', project: '投影', x: '横分量', y: '纵分量' } as const;
        const mode = select(modes), asVector = (o: Obj) => { const s = st.results.get(o.id)?.shape; return s?.k === 'line' && s.s.ext === 'segment'; };
        const a = choose(asVector), b = choose(asVector, 1);
        const last = field('第二条有向线段', b);
        mode.onchange = () => { last.hidden = mode.value === 'x' || mode.value === 'y'; };
        section.append(field('操作', mode), field('第一条有向线段', a), last);
        gather = () => {
          const method = mode.value as keyof typeof modes, sources = [id(a), ...(last.hidden ? [] : [id(b)])];
          return () => [addMath({ op: 'vector', method, sources, sys: system() })];
        };
        break;
      }
      case 'region': {
        const test = (o: Obj) => ['circle', 'interior'].includes(classOf(o, page));
        const a = choose(test), b = choose(test, 1), op = select({ intersection: '交集', union: '并集', difference: '差集 A − B' });
        section.append(field('区域 A', a), field('区域 B', b), field('操作', op));
        const config = bounds();
        gather = () => {
          const sources = [id(a), id(b)], settings = config(), mode = op.value as 'union' | 'intersection' | 'difference';
          return () => {
            const region = addMath({ op: 'region', mode, sources, sys: system(), ...settings });
            return [region, addMath({ op: 'area', source: region.id })];
          };
        };
        break;
      }
      case 'boundary': {
        const a = choose(o => { const s = st.results.get(o.id)?.shape; return s?.k === 'region' || s?.k === 'poly'; });
        section.append(field('区域', a));
        gather = () => { const source = id(a); return () => [addMath({ op: 'boundary', source })]; };
        break;
      }
      case 'constraints': {
        const kind = select({ length: '固定长度', angle: '固定角度', equal: '与另一线段等长' });
        const a = choose(isPoint), b = choose(isPoint, 1, true);
        const base = choose(o => o.def.k === 'seg');
        const f = expression('2'), valueField = field('长度（厘米）或角度（度）', f), segmentField = field('长度来源', base);
        const update = () => {
          valueField.hidden = kind.value === 'equal'; segmentField.hidden = kind.value !== 'equal';
          f.value = kind.value === 'angle' ? '45' : '2';
        };
        section.append(field('约束', kind), field('固定端点', a), field('方向点或拖动起始位置', b), valueField, segmentField);
        kind.onchange = update; update();
        gather = () => {
          const center = id(a), guide = b.value ? id(b) : undefined, mode = kind.value;
          if (mode === 'angle' && (!guide || guide === center)) throw new Error('固定角度需要一个不同的方向点');
          const amount = mode === 'equal' ? undefined : finite(f.value, '约束值');
          if (mode === 'length' && !(amount! > 0)) throw new Error('固定长度需要大于零');
          const seg = mode === 'equal' ? id(base) : undefined;
          return () => {
            const start = guide === undefined ? undefined : ptOf(st, guide);
            let path: Obj;
            if (mode === 'angle') {
              const end = st.add({ k: 'rotate', src: guide!, center, angle: { mode: 'fixed', deg: amount! } }, { hidden: true });
              path = st.add({ k: 'ray', a: center, b: end.id }, { hidden: true });
            } else if (mode === 'equal') path = st.add({ k: 'circle-seg', c: center, seg: seg! }, { hidden: true });
            else {
              const end = st.add({ k: 'translate', src: center, by: { mode: 'rect', dx: amount!, dy: 0, dxPx: amount! * CM } }, { hidden: true });
              path = st.add({ k: 'circle', c: center, p: end.id }, { hidden: true });
            }
            const movable = constructPointOnPath(st, path.id, mode === 'angle' ? undefined : start);
            if (!movable) throw new Error('无法建立约束点，请检查输入');
            return [movable, st.add({ k: 'seg', a: center, b: movable.id })];
          };
        };
        break;
      }
      case 'family': {
        const expr = expression('x^2+y*x'), mode = select({ curves: '曲线族', upper: '上包络', lower: '下包络' });
        section.append(field('表达式，x 为独立变量，y 为族参数', expr), field('输出', mode));
        const x = range('横坐标'), t = range('族参数', -2, 2), n = count('参数采样数', 31, 2, 160);
        gather = () => {
          const expression = term(expr, 'x', true), bounds = [...x(), ...t()] as Bounds, count = n();
          const output = mode.value as 'curves' | 'upper' | 'lower';
          return () => [addMath({ op: 'family', expression, sys: system(), bounds, count, mode: output })];
        };
        break;
      }
      case 'optimum': {
        const region = choose(o => st.results.get(o.id)?.shape?.k === 'region' || st.results.get(o.id)?.shape?.k === 'poly');
        const objective = expression('x+y'), mode = select({ max: '最大值', min: '最小值' });
        section.append(field('可行区域', region), field('线性目标式', objective), field('目标', mode),
          h('small', {}, '比较区域顶点。网格区域的结果随采样精度变化。'));
        gather = () => {
          const source = id(region), expression = term(objective, 'x', true), maximum = mode.value === 'max';
          return () => [addMath({ op: 'region-extremum', source, expression, maximum, sys: system() })];
        };
        break;
      }
      case 'locus': {
        const driver = choose(o => o.def.k === 'onpath' || o.def.k === 'param');
        const output = choose(o => isPoint(o) || ['straight', 'plot', 'circle', 'arc'].includes(classOf(o, page)));
        section.append(field('驱动点或参数', driver), field('输出对象', output));
        const r = range('驱动区间', 0, 1), n = count('样本数', 500, 20, 4000);
        gather = () => {
          const d = id(driver), out = id(output), bounds = r(), samples = n(), kind = st.get(d)?.def.k;
          if (!ancestors(page, [out]).has(d)) throw new Error('输出对象需要依赖驱动对象');
          if (kind === 'onpath' && (bounds[0] < 0 || bounds[1] > 1)) throw new Error('此处路径区间按 0 至 1 的比例填写');
          return () => [st.add({ k: 'locus', driver: d, out, samples, ...(kind === 'param' ? { parameter: { range: bounds, shapes: true } } : { pathRange: bounds, rangeFraction: true }) })];
        };
        break;
      }
      case 'sequence': {
        const fn = choose(isFunction), start = expression('0'), tolerance = number(1e-8);
        section.append(field('迭代函数 f', fn), field('初值', start), field('变化量停止阈值', tolerance));
        const countLimit = count('最大迭代次数', 100, 1, 10000);
        gather = () => {
          const source = id(fn), expr = term(start, '\u0000'), count = countLimit(), eps = finite(tolerance.value, '阈值');
          if (eps < 0) throw new Error('阈值需要大于或等于零');
          return () => [addMath({ op: 'sequence', source, start: expr, count, tolerance: eps })];
        };
        break;
      }
    }
  };
  task.onchange = render; render();
  const result = await app.dlg.modal('二维数学', h('div', { class: 'gsp-math-fields' }, field('任务', task), section),
    () => { try { return { ok: gather() }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; } },
    '创建', { width: 530, noHelp: true });
  if (!result || view.store.page !== page || st.protectedReason || view.agentLocked) return;
  const made = st.run(tasks[task.value as Task], result);
  view.setSel(made.map(o => o.id));
  const undefinedCount = made.filter(o => st.results.get(o.id)?.status !== 'ok').length;
  if (undefinedCount) app.flashStatus('当前有 ' + undefinedCount + ' 个结果无定义，可调整输入后继续计算');
}

function nextFunctionName(objects: Obj[]) {
  let i = 0, name = 'f';
  while (objects.some(o => o.def.k === 'func' && o.def.name === name)) name = 'f' + ++i;
  return name;
}

export async function inspectConstruction(app: App, view: DocView) {
  const page = view.store.page, store = view.store, selected = [...view.sel];
  const filter = h('input', { type: 'search', placeholder: '按名称、类型或编号查找' });
  const scope = h('input', { type: 'checkbox', checked: selected.length > 0 });
  const list = h('div', { class: 'gsp-math-steps' });
  const entries = new Set([...selected, ...ancestors(page, selected)]);
  const name = (o: Obj) => (o.label ?? typeName(o, page)) + ' · ' + o.id + (o.group ? ' · ' + o.group : '');
  const details = h('section', { class: 'gsp-math-details' });
  const group = h('input', { type: 'text', placeholder: '分组名称', 'aria-label': '分组名称' });
  let focused: Id[] = [];
  const canEdit = () => view.store.page === page && !view.agentLocked && !store.protectedReason;
  const focus = (obj: Obj) => {
    const parents = parentsOf(obj.def).map(id => store.get(id)).filter((o): o is Obj => !!o);
    focused = [obj.id, ...parents.map(o => o.id)];
    if (view.store.page === page) view.setSel(focused);
    const status = store.results.get(obj.id)?.status;
    const d = obj.def;
    const shape = store.results.get(obj.id)?.shape;
    const describe = () => {
      if (d.k === 'math') {
        const m = d.math;
        const spec = 'range' in m ? '，区间 [' + m.range.join(', ') + ']' : 'bounds' in m ? '，范围 ' + m.bounds.join(', ') : '';
        return mathName(m) + spec + ('tolerance' in m ? '，容差 ' + m.tolerance : '');
      }
      if (d.k === 'inter') return '交点分支 ' + (d.branch + 1) + (d.curve ? '，解析或数值搜索' : '');
      return typeName(obj, page);
    };
    const replaceFrom = h('select', { 'aria-label': '要替换的输入' }, ...parents.map(p => h('option', { value: p.id }, name(p))));
    const replaceTo = h('select', { 'aria-label': '替换成' });
    const blocked = descendants(page, [obj.id]); blocked.add(obj.id);
    const showReplacement = () => {
      const from = store.get(Number(replaceFrom.value));
      const c = from && classOf(from, page);
      const shape = from && store.results.get(from.id)?.shape;
      const matches = page.objects.filter(o => !blocked.has(o.id) && o.id !== from?.id && classOf(o, page) === c
        && shape?.k === store.results.get(o.id)?.shape?.k);
      replaceTo.replaceChildren(...matches.map(o => h('option', { value: o.id }, name(o))));
    };
    replaceFrom.onchange = showReplacement; showReplacement();
    const replace = h('button', { type: 'button', onclick: () => {
      if (!canEdit() || !replaceTo.value || !replaceFrom.value) return;
      const map = new Map([[Number(replaceFrom.value), Number(replaceTo.value)]]);
      store.run('替换构造输入', () => store.update(obj.id, remapDef(obj.def, map)));
      focus(obj);
    } }, '替换输入');
    const pickGroup = h('button', { type: 'button', disabled: !obj.group, onclick: () => {
      if (store.page !== page || !obj.group) return;
      focused = page.objects.filter(o => o.group === obj.group).map(o => o.id);
      view.setSel(focused);
    } }, '选中同组对象');
    const visibility = h('button', { type: 'button', onclick: () => {
      if (!canEdit()) return;
      store.run(obj.hidden ? '显示这一步' : '隐藏这一步', () => store.setHidden([obj.id], !obj.hidden));
      render(); focus(obj);
    } }, obj.hidden ? '显示这一步' : '隐藏这一步');
    details.replaceChildren(h('strong', {}, name(obj)), h('p', {}, describe()), h('p', {}, status === 'ok' ? '当前已求值' : '当前结果无定义。请检查输入对象及成立条件。'),
      h('p', {}, parents.length ? '前提对象 ' + parents.map(name).join('、') : '独立对象'),
      pickGroup, ...(canEdit() ? [visibility, ...(parents.length ? [h('div', { class: 'row' }, replaceFrom, replaceTo, replace)] : [])] : []),
      ...(shape?.k === 'table' ? [h('pre', {}, [shape.cols.map(c => c.name).join('\t'), ...shape.rows.slice(0, 30).map(row => row.map(c => formatTableCell(c, String)).join('\t'))].join('\n'))] : []));
  };
  let shown: Obj[] = [], step = -1;
  const next = h('button', { type: 'button' }, '下一步');
  const previous = h('button', { type: 'button' }, '上一步');
  const render = () => {
    const query = filter.value.trim().toLowerCase();
    shown = page.objects.filter(o => (!scope.checked || entries.has(o.id)) && (!query || (name(o) + typeName(o, page)).toLowerCase().includes(query)));
    list.replaceChildren(...shown.map((o, index) => h('button', { type: 'button', onclick: () => { step = index; focus(o); } }, name(o) + (o.hidden ? '（隐藏）' : ''))));
    step = -1;
  };
  const go = (delta: number) => { if (!shown.length) return; step = Math.max(0, Math.min(shown.length - 1, step + delta)); focus(shown[step]); };
  next.onclick = () => go(1); previous.onclick = () => go(-1);
  filter.oninput = render; scope.onchange = render; render();
  if (selected.length) { const o = store.get(selected.at(-1)!); if (o) focus(o); }
  const saveGroup = h('button', { type: 'button', disabled: !selected.length, onclick: () => {
    if (!canEdit()) return;
    const name = group.value.trim().slice(0, 80);
    store.run(name ? '分组' : '取消分组', () => {
      for (const id of selected) {
        const o = store.get(id);
        if (o) { if (name) o.group = name; else delete o.group; }
      }
    });
    render();
  } }, '给打开时所选对象分组');
  const keep = await app.dlg.modal('对象与构造过程',
    h('div', { class: 'gsp-math-fields' }, filter, field('仅查看所选对象及其上游', scope), list,
      canEdit() && h('div', { class: 'row' }, group, saveGroup), h('div', { class: 'row' }, previous, next), details),
    () => ({ ok: true }), '保留选择', { width: 560, noHelp: true });
  if (view.store.page === page) view.setSel(keep && focused.length ? focused : selected);
}

export async function parameterSlider(app: App, view: DocView) {
  const store = view.store, page = store.page;
  const params = page.objects.filter(o => o.def.k === 'param' && !o.hidden);
  if (!params.length) { await app.dlg.message('请先新建一个参数'); return; }
  const existing = document.querySelector<HTMLDivElement>('.gsp-slider-panel');
  const choices = h('select', { 'aria-label': '参数' }, ...params.map(o => h('option', { value: o.id }, o.def.k === 'param' ? o.def.name : '')));
  choices.value = String(params.find(o => view.sel.includes(o.id))?.id ?? params[0].id);
  const low = h('input', { type: 'number', step: 'any', 'aria-label': '最小值' }), high = h('input', { type: 'number', step: 'any', 'aria-label': '最大值' });
  const slider = h('input', { type: 'range', step: 'any', 'aria-label': '调整参数' }), value = h('output', {});
  const sync = (reset: boolean) => {
    const o = store.get(Number(choices.value));
    if (o?.def.k !== 'param') return;
    const x = o.def.value;
    if (reset) { low.value = String(o.def.slider?.[0] ?? Math.min(-5, x)); high.value = String(o.def.slider?.[1] ?? Math.max(5, x)); }
    slider.min = low.value; slider.max = high.value; slider.value = String(x);
    value.textContent = String(x);
    slider.disabled = !(Number(high.value) > Number(low.value));
  };
  const original = () => store.get(Number(choices.value));
  let previewId: Id | undefined;
  const clearPreview = () => {
    if (previewId !== undefined) { store.ctx.valOverride?.delete(previewId); store.recompute([previewId]); view.invalidate(); }
    previewId = undefined;
  };
  const close = () => { clearPreview(); panel.remove(); };
  const panel = h('div', { class: 'gsp-slider-panel', role: 'region', 'aria-label': '参数滑块' },
    h('div', { class: 'row' }, choices, h('button', { type: 'button', onclick: close }, '关闭')),
    h('div', { class: 'row' }, field('最小值', low), field('最大值', high)),
    h('div', { class: 'row' }, slider, value));
  existing?.dispatchEvent(new Event('close'));
  panel.addEventListener('close', close);
  const valid = () => app.active === view && store.page === page && !store.protectedReason && !view.agentLocked;
  choices.onchange = () => { clearPreview(); sync(true); };
  low.onchange = high.onchange = () => {
    if (!valid()) { close(); return; }
    const obj = original(), a = low.valueAsNumber, b = high.valueAsNumber;
    if (obj?.def.k === 'param' && Number.isFinite(a) && Number.isFinite(b) && a < b) {
      const def = { ...obj.def, slider: [a, b] as Range };
      store.run('设置滑块范围', () => store.update(obj.id, def));
    }
    sync(false);
  };
  slider.oninput = () => {
    if (!valid()) { close(); return; }
    const obj = original();
    if (obj?.def.k !== 'param') { close(); return; }
    previewId = obj.id;
    (store.ctx.valOverride ??= new Map()).set(obj.id, Number(slider.value));
    store.recompute([obj.id]); view.invalidate(); value.textContent = Number(slider.value).toPrecision(6);
  };
  slider.onchange = () => {
    if (!valid()) { close(); return; }
    const obj = original(), x = Number(slider.value);
    clearPreview();
    if (obj?.def.k === 'param' && Number.isFinite(x) && x !== obj.def.value) {
      const def = { ...obj.def, value: x, slider: [Number(slider.min), Number(slider.max)] as Range };
      store.run('调整参数', () => store.update(obj.id, def));
    }
    sync(false);
  };
  slider.onblur = () => { clearPreview(); sync(false); };
  document.body.append(panel); sync(true);
}

export async function editMathObject(app: App, view: DocView, object: Obj) {
  const store = view.store, page = store.page, def = object.def;
  const body = h('div', { class: 'gsp-math-fields' });
  const limits = (first: number, last: number) => {
    const a = h('input', { type: 'number', step: 'any', value: String(first) });
    const b = h('input', { type: 'number', step: 'any', value: String(last) });
    body.append(field('起点', a), field('终点', b));
    return (): Range => {
      const lo = finite(a.value, '起点'), hi = finite(b.value, '终点');
      if (!(hi > lo)) throw new Error('终点需要大于起点');
      return [lo, hi];
    };
  };
  let read: () => typeof def;
  if (def.k === 'plot' || def.k === 'pcurve') {
    const range = limits(def.lo ?? -10, def.hi ?? 10);
    const a = h('input', { type: 'checkbox', checked: def.k === 'plot' && !!def.openLo });
    const b = h('input', { type: 'checkbox', checked: def.k === 'plot' && !!def.openHi });
    if (def.k === 'plot') body.append(field('左端点不包含', a), field('右端点不包含', b));
    read = () => {
      const [lo, hi] = range();
      if (def.k === 'pcurve') return { ...def, lo, hi };
      const { openLo: _a, openHi: _b, ...rest } = def;
      return { ...rest, lo, hi, ...(a.checked ? { openLo: true } : {}), ...(b.checked ? { openHi: true } : {}) };
    };
  } else if (def.k === 'math' && def.math.op === 'dataset') {
    const math = def.math;
    const text = h('textarea', { rows: 8, value: math.rows.map(row => row.join('\t')).join('\n') });
    body.append(field('每行两列数据', text));
    read = () => ({ ...def, math: { ...math, rows: parseDataset(text.value) } });
  } else if (def.k === 'math' && (def.math.op === 'sample' || def.math.op === 'analysis')) {
    const math = def.math, range = limits(...math.range);
    read = () => ({ ...def, math: { ...math, range: range() } });
  } else { await inspectConstruction(app, view); return; }
  const result = await app.dlg.modal('编辑数学对象', body, () => {
    try { return { ok: read() }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
  }, '应用', { width: 440, noHelp: true });
  if (result && store.page === page && store.get(object.id) === object && !view.agentLocked && !store.protectedReason)
    store.run('编辑数学对象', () => store.update(object.id, result));
}

function parseDataset(text: string): number[][] {
  const rows = text.trim().split(/\r?\n/).filter(s => s.trim()).map((row, i) => {
    const parts = row.trim().split(/[,，\t ]+/);
    if (parts.length !== 2) throw new Error('第 ' + (i + 1) + ' 行需要两个数值');
    return parts.map(s => finite(s, '数据'));
  });
  if (!rows.length || rows.length > 5000) throw new Error('请粘贴 1 至 5000 行');
  return rows;
}
