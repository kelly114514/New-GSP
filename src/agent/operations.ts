import { ANALYSIS_NAMES, mathClass, type MathDef, type Analysis } from '../core/math';
import { addFunction, addSegmentLike, applyCustomTransform, classOf, clipImageToPolygon, constructArcOnCircle, constructBisector, constructInterior, constructIntersections, constructLocus, constructMidpoints, constructOnce, constructParallelPerp, constructPointOnPath, createSystem, customChain, dilateBy, dragSysUnit, findSys, functionPlotSystem, isCircleRadius, reflectBy, rotateBy, setGridStyle, translateBy } from '../core/construct';
import { functionExpression, evaluateExpression, initialPlotDomain, projectOnPath, tableCellOf } from '../core/engine';
import { canBePreimage, constructIteration, isNumericObj } from '../core/iterate';
import { derive, parseExpr } from '../core/expr';
import { pageDisplay, VALUE_DISPLAYS, type AngleBy, type FontSpec, type FuncForm, type MeasureKind, type Obj, type RatioBy, type Style, type TranslateBy } from '../core/model';
import type { Store } from '../core/store';
import { AgentError, dict, invalid, number, string, type Parameters } from './response';
import { addButton, choice } from './buttons';
import { markerDrawing } from '../ui/bitmap-function';
import { imagePixelSize } from '../core/image';
import { moveGeometry } from './move-geometry';
import * as s from './tool-schema';

type Resolve = (reference: unknown) => Obj;
type Operation = (store: Store, args: Parameters, resolve: Resolve) => StepResult;
export interface StepResult { objects: Obj[]; affected?: number }
interface ToolInfo { name: string; inputSchema: ReturnType<typeof s.args>; run: Operation }

function point(store: Store, resolve: Resolve, ref: unknown): Obj {
  const obj = resolve(ref);
  if (store.results.get(obj.id)?.shape?.k !== 'pt') throw new AgentError('invalid_geometry', '需要一个已定义的点');
  return obj;
}

function line(store: Store, resolve: Resolve, ref: unknown, segment = false): Obj {
  const obj = resolve(ref), shape = store.results.get(obj.id)?.shape;
  if (shape?.k !== 'line' || (segment && shape.s.ext !== 'segment')) throw new AgentError('invalid_geometry', segment ? '需要一个线段' : '需要一个直线、射线或线段');
  return obj;
}

export function createFreePoint(st: Store, args: Parameters, recompute = true) {
  return st.add({ k: 'free', ...xy(args) }, {}, recompute);
}
const xy = (a: Parameters) => ({ x: number(a.x, 'x', -1e9, 1e9), y: number(a.y, 'y', -1e9, 1e9) });
const real = (value: unknown, field: string) => number(value, field, -1e12, 1e12);

function ids(value: unknown, resolve: Resolve, field: string, min = 1, max = 1000) {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid(field, `应包含 ${min}–${max} 个对象引用`);
  return value.map(reference => resolve(reference).id);
}

function numeric(resolve: Resolve, value: unknown, field: string) {
  const obj = resolve(value);
  if (!isNumericObj(obj)) invalid(field, '应引用参数、度量或计算');
  return obj.id;
}

function system(st: Store, ref: Resolve, value: unknown) {
  if (value === undefined) return findSys(st) ?? createSystem(st);
  const obj = ref(value);
  if (obj.def.k !== 'sys') invalid('system', '应引用坐标系');
  return obj;
}

function expression(a: Parameters, ref: Resolve, variable?: string, secondary = false) {
  const bindings = dict(a.bindings ?? {}, 'bindings');
  const entries = Object.entries(bindings).map(([name, value]) => [name, ref(value)] as const);
  const numbers = new Map(entries.filter(([, obj]) => isNumericObj(obj)).map(([name, obj]) => [name, obj.id]));
  const functions = new Map(entries.filter(([, obj]) => obj.def.k === 'func' || obj.def.k === 'picfunc').map(([name, obj]) => [name, obj.id]));
  if (entries.length !== numbers.size + functions.size) invalid('bindings', '只能绑定参数、度量、计算或函数');
  return parseExpr(string(a.expression, 'expression', 1500), { names: [...numbers.keys(), ...functions.keys()], variable, secondary,
    resolve: name => numbers.get(name), funcs: name => functions.get(name) });
}

function textPosition(st: Store, args: Parameters) {
  if (args.x !== undefined || args.y !== undefined) return xy(args);
  const count = st.page.objects.filter(o => o.at && ['measure', 'param', 'calc', 'table', 'func', 'picfunc'].includes(o.def.k)).length;
  return { x: (st.ctx.view?.x0 ?? 0) + 24, y: (st.ctx.view?.y0 ?? 0) + 24 + 24 * count };
}
function defined(store: Store, objects: Obj[]): StepResult {
  if (!objects.length || objects.some(obj => store.results.get(obj.id)?.status !== 'ok')) {
    throw new AgentError('undefined_geometry', '所给对象无法完成该构造');
  }
  return { objects };
}

function movePoint(st: Store, a: Parameters, ref: Resolve): StepResult {
  const obj = ref(a.point), { x, y } = xy(a);
  const axes = st.page.objects.find(candidate => candidate.def.k === 'sys' && (candidate.def.unitX === obj.id || candidate.def.unitY === obj.id));
  if (axes && dragSysUnit(st, axes, obj.id, { x, y })) st.recompute();
  else if (obj.def.k === 'free') st.moveFree(obj.id, x, y);
  else if (obj.def.k === 'onpath') {
    const projected = projectOnPath(st.page, st.results, obj.def.path, { x, y }, !!obj.def.abs);
    if (!projected) throw new AgentError('undefined_geometry', '不能投影到此路径');
    st.update(obj.id, { ...obj.def, t: projected.t, ...(obj.def.edge !== undefined ? projected.side : undefined) });
  } else throw new AgentError('invalid_geometry', '该点由其他对象构造，请移动它的前提对象');
  return defined(st, [obj]);
}

function objectSet(st: Store, args: Parameters, resolve: Resolve) {
  if (Array.isArray(args.objects)) return [...new Set(args.objects.map(resolve))];
  const where = dict(args.where, 'where');
  const kind = where.kind === undefined ? undefined : string(where.kind, 'where.kind', 60);
  const label = where.label === undefined ? undefined : string(where.label, 'where.label', 256);
  if (!kind && !label && where.all !== true) invalid('where', '应包含 kind、label 或 all: true');
  return st.page.objects.filter(obj => (!kind || obj.def.k === kind) && (!label || obj.label === label));
}

function style(value: unknown): Partial<Style> {
  const data = dict(value, 'style'), patch: Partial<Style> = {};
  if (data.color !== undefined) {
    const color = string(data.color, 'style.color', 7);
    if (!/^#[\da-f]{6}$/i.test(color)) invalid('style.color', '应为 #rrggbb');
    patch.color = color;
  }
  if (data.pointSize !== undefined) patch.pointSize = number(data.pointSize, 'style.pointSize', 1, 4, true);
  if (data.width !== undefined) patch.width = number(data.width, 'style.width', 1, 4, true);
  if (data.fillAlpha !== undefined) patch.fillAlpha = number(data.fillAlpha, 'style.fillAlpha', 0, 1);
  if (data.dash !== undefined) {
    if (data.dash !== 'solid' && data.dash !== 'dash' && data.dash !== 'dot') invalid('style.dash', '应为 solid、dash 或 dot');
    patch.dash = data.dash;
  }
  if (!Object.keys(patch).length) invalid('style', '应指定至少一个样式字段');
  return patch;
}

function font(value: unknown, base: FontSpec): FontSpec {
  const data = dict(value, 'font');
  return {
    name: data.name === undefined ? base.name : string(data.name, 'font.name', 120),
    size: data.size === undefined ? base.size : number(data.size, 'font.size', 1, 400),
    color: data.color === undefined ? base.color : style({ color: data.color }).color!,
    bold: typeof data.bold === 'boolean' ? data.bold : base.bold,
    italic: typeof data.italic === 'boolean' ? data.italic : base.italic,
    underline: typeof data.underline === 'boolean' ? data.underline : base.underline,
  };
}

const defaultFont: FontSpec = { name: 'Times New Roman', size: 16, bold: false, italic: false, underline: false, color: '#000000' };
const measureKinds: MeasureKind[] = ['length', 'distance', 'perimeter', 'circumference', 'angle', 'markedangle', 'area', 'arcangle', 'arclength', 'radius', 'ratio', 'pointvalue', 'coords', 'abscissa', 'ordinate', 'coorddist', 'coordradius', 'coordangle', 'slope', 'equation'];

const range = (lo: unknown, hi: unknown, from = 'lo', to = 'hi'): [number, number] => {
  const a = real(lo, from), b = real(hi, to);
  if (a >= b) invalid(to, '区间终点必须大于起点');
  return [a, b];
};
const rangeFields = { lo: s.num, hi: s.num };
const functionRef = (ref: Resolve, value: unknown) => {
  const o = ref(value);
  if (o.def.k !== 'func' && o.def.k !== 'picfunc') invalid('function', '请选择函数');
  return o.id;
};
function mathResult(st: Store, d: MathDef): StepResult {
  const type = mathClass(d), text = type === 'measure' || type === 'table';
  return defined(st, [st.add({ k: 'math', math: d }, {
    ...(text ? { at: textPosition(st, {}) } : {}),
    ...(type === 'measure' ? { label: 'm' + st.page.nextId } : {}),
  })]);
}

export const tools = new Map<string, ToolInfo>([
  ['math_analyze', { name: '函数零点、极值及积分', inputSchema: s.args({
    function: s.ref('函数'), method: s.choices(...Object.keys(ANALYSIS_NAMES)), ...rangeFields,
  }, { other: s.ref('第二个函数'), tolerance: s.num, target: s.num, branch: s.integer }), run: (st, a, ref) => {
    const method = choice(a.method, 'method', Object.keys(ANALYSIS_NAMES) as Analysis[]);
    const sources = [functionRef(ref, a.function), ...(a.other === undefined ? [] : [functionRef(ref, a.other)])];
    const tolerance = number(a.tolerance ?? 1e-8, 'tolerance', 1e-12, .01);
    const branch = a.branch === undefined ? undefined : number(a.branch, 'branch', 1, 5000, true) - 1;
    const target = a.target === undefined ? undefined : { t: 'num' as const, v: real(a.target, 'target') };
    return mathResult(st, { op: 'analysis', method, sources, range: range(a.lo, a.hi), tolerance, branch, target });
  } }],
  ['math_curve', { name: '隐式曲线与不等式区域', inputSchema: s.args({
    expression: s.text, xmin: s.num, xmax: s.num, ymin: s.num, ymax: s.num,
  }, { bindings: s.bindings, region: s.bool, resolution: s.integer, system: s.ref('坐标系') }), run: (st, a, ref) => {
    let e = expression(a, ref, 'x', true);
    const region = a.region === true;
    if (!region && e.t === 'relation' && e.op === '=') e = { t: 'bin', op: '-', a: e.a, b: e.b };
    else if (region !== (e.t === 'relation')) invalid('expression', region ? '需要不等式' : '需要等式或表达式');
    const bounds = [...range(a.xmin, a.xmax, 'xmin', 'xmax'), ...range(a.ymin, a.ymax, 'ymin', 'ymax')] as [number, number, number, number];
    return mathResult(st, { op: region ? 'inequality' : 'implicit', expression: e, bounds, resolution: number(a.resolution ?? 100, 'resolution', 12, 220, true), sys: system(st, ref, a.system).id });
  } }],
  ['math_tangent', { name: '函数的切线或法线', inputSchema: s.args({ function: s.ref('函数'), at: s.numberOrRef },
    { system: s.ref('坐标系'), normal: s.bool }), run: (st, a, ref) => {
    const atX = typeof a.at === 'number' ? { t: 'num' as const, v: real(a.at, 'at') } : { t: 'ref' as const, id: numeric(ref, a.at, 'at') };
    return mathResult(st, { op: a.normal === true ? 'normal' : 'tangent', source: functionRef(ref, a.function), sys: system(st, ref, a.system).id, atX });
  } }],
  ['math_sample', { name: '动态函数值表', inputSchema: s.args({ function: s.ref('函数'), ...rangeFields, count: s.integer }),
    run: (st, a, ref) => mathResult(st, { op: 'sample', names: ['x', 'f(x)'],
      expressions: [{ t: 'call', func: functionRef(ref, a.function), a: { t: 'x' } }],
      range: range(a.lo, a.hi), count: number(a.count, 'count', 2, 5000, true) }) }],
  ['math_scatter', { name: '动态散点与表中点', inputSchema: s.args({ table: s.ref('表格'), xColumn: s.integer, yColumn: s.integer },
    { system: s.ref('坐标系'), row: s.integer }), run: (st, a, ref) => {
    const source = ref(a.table).id, result = st.results.get(source)?.shape;
    if (result?.k !== 'table' || !result.cols.length) invalid('table', '请选择含数值列的表格');
    const xColumn = number(a.xColumn, 'xColumn', 0, result.cols.length - 1, true), yColumn = number(a.yColumn, 'yColumn', 0, result.cols.length - 1, true);
    const row = a.row === undefined ? undefined : number(a.row, 'row', 0, result.rows.length - 1, true);
    return mathResult(st, { op: 'scatter', source, sys: system(st, ref, a.system).id, xColumn, yColumn, row });
  } }],
  ['point', { name: '自由点', inputSchema: s.args(s.xy), run: (st, a) => ({ objects: [createFreePoint(st, a)] }) }],
  ['points', { name: '批量创建自由点', inputSchema: s.args({ points: s.coordinates }), run: (st, a) => {
    if (!Array.isArray(a.points) || !a.points.length || a.points.length > 20000) invalid('points', '应为 1–20000 个坐标');
    const positions = a.points.map((position, index) => xy(dict(position, `points[${index}]`)));
    const objects = positions.map(position => st.add({ k: 'free', ...position }, {}, false));
    st.recompute(objects.map(object => object.id));
    return { objects };
  } }],
  ['move_point', { name: '移动点', inputSchema: s.args({ point: s.ref('点'), ...s.xy }), run: movePoint }],
  ['move_geometry', { name: '箭头移动、转动或缩放已有图形', inputSchema: s.args({ mode: s.choices('move', 'rotate', 'scale'), objects: s.refs() }, { dx: s.num, dy: s.num, center: s.ref('点'), degrees: s.num, factor: s.num }, { oneOf: [
    { properties: { mode: { const: 'move' } }, required: ['dx', 'dy'] }, { properties: { mode: { const: 'rotate' } }, required: ['center', 'degrees'] },
    { properties: { mode: { const: 'scale' } }, required: ['center', 'factor'] }] }), run: moveGeometry }],
  ['point_on_path', { name: '路径上的点', inputSchema: s.args({ path: s.ref('路径') }, s.xy, s.bothCoordinates), run: (st, a, ref) => {
    const object = constructPointOnPath(st, ref(a.path).id, a.x === undefined && a.y === undefined ? undefined : xy(a));
    return defined(st, object ? [object] : []);
  } }],
  ...(['seg', 'ray', 'line'] as const).map((kind, i): [string, ToolInfo] => [kind, { name: ['线段', '射线', '直线'][i], inputSchema: s.args({ a: s.ref('点'), b: s.ref('点') }),
    run: (st, a, ref) => defined(st, [addSegmentLike(st, kind, point(st, ref, a.a).id, point(st, ref, a.b).id)]) }]),
  ['circle', { name: '圆心与圆上一点作圆', inputSchema: s.args({ center: s.ref('点'), point: s.ref('点') }), run: (st, a, ref) => defined(st,
    [constructOnce(st, { k: 'circle', c: point(st, ref, a.center).id, p: point(st, ref, a.point).id })]) }],
  ['circle_by_radius', { name: '以圆心和半径绘圆', inputSchema: s.args({ center: s.ref('点') }, { radius: s.radius, segment: s.radius }, s.alternatives(['radius'], ['segment'])), run: (st, a, ref) => {
    if ((a.radius === undefined) === (a.segment === undefined)) invalid('radius/segment', '须指定一个半径引用');
    const radius = ref(a.radius ?? a.segment), shape = st.results.get(radius.id)?.shape;
    if (!isCircleRadius(st, radius) && !(shape?.k === 'line' && shape.s.ext === 'segment')) {
      throw new AgentError('invalid_geometry', '半径须为线段或非负且有限的长度值');
    }
    return defined(st, [constructOnce(st, { k: 'circle-seg', c: point(st, ref, a.center).id, seg: radius.id })]);
  } }],
  ['arc_through', { name: '过三点作弧', inputSchema: s.args({ a: s.ref('点'), b: s.ref('点'), c: s.ref('点') }), run: (st, a, ref) => defined(st,
    [constructOnce(st, { k: 'arc3', a: point(st, ref, a.a).id, b: point(st, ref, a.b).id, c: point(st, ref, a.c).id })]) }],
  ['arc_on_circle', { name: '圆上的弧', inputSchema: s.args({ circle: s.ref('圆'), a: s.ref('点'), b: s.ref('点') }), run: (st, a, ref) => defined(st,
    [constructArcOnCircle(st, ref(a.circle).id, point(st, ref, a.a).id, point(st, ref, a.b).id)]) }],
  ['bisect', { name: '角平分线', inputSchema: s.args({ a: s.ref('点'), vertex: s.ref('点'), b: s.ref('点') }), run: (st, a, ref) => defined(st,
    [constructBisector(st, point(st, ref, a.a).id, point(st, ref, a.vertex).id, point(st, ref, a.b).id)]) }],
  ['angle_marker', { name: '角标记', inputSchema: s.args({ a: s.ref('点'), vertex: s.ref('点'), b: s.ref('点') }, { count: s.integer, mode: s.choices('minor', 'reflex', 'ccw', 'cw') }), run: (st, a, ref) => defined(st, [st.add({
    k: 'angle-mark', a: point(st, ref, a.a).id, v: point(st, ref, a.vertex).id, b: point(st, ref, a.b).id,
    count: a.count === undefined ? 1 : number(a.count, 'count', 1, 4, true),
    mode: choice(a.mode ?? 'minor', 'mode', ['minor', 'reflex', 'ccw', 'cw'] as const),
  })]) }],
  ['segment_marker', { name: '线段标记', inputSchema: s.args({ segment: s.ref('线段') }, { position: s.num, count: s.integer, mode: s.choices('tick', 'arrow', 'filled') }), run: (st, a, ref) => defined(st, [st.add({
    k: 'segment-mark', seg: line(st, ref, a.segment, true).id, t: a.position === undefined ? 0.5 : number(a.position, 'position', 0, 1),
    count: a.count === undefined ? 1 : number(a.count, 'count', 1, 4, true),
    mode: choice(a.mode ?? 'tick', 'mode', ['tick', 'arrow', 'filled'] as const),
  })]) }],
  ['locus', { name: '轨迹', inputSchema: s.args({ driver: s.ref(), output: s.ref() }), run: (st, a, ref) => defined(st, [constructLocus(st, ref(a.driver).id, ref(a.output).id)]) }],
  ['interior', { name: '内部、扇形或圆弓形', inputSchema: s.args({ objects: s.refs() }, { mode: s.choices('sector', 'segment') }), run: (st, a, ref) => {
    const objects = ids(a.objects, ref, 'objects').map(id => st.get(id)!);
    if (a.mode === 'sector' || a.mode === 'segment') {
      if (objects.length !== 1 || st.results.get(objects[0].id)?.shape?.k !== 'arc') invalid('objects', '需要一个圆弧');
      return defined(st, [st.add({ k: 'arc-int', arc: objects[0].id, mode: a.mode })]);
    }
    return defined(st, constructInterior(st, objects));
  } }],
  ['midpoint', { name: '中点', inputSchema: s.args({ segment: s.ref('线段') }), run: (st, a, ref) => defined(st, constructMidpoints(st, [line(st, ref, a.segment, true).id])) }],
  ['intersection', { name: '交点', inputSchema: s.args({ a: s.ref('路径'), b: s.ref('路径') }), run: (st, a, ref) => defined(st, constructIntersections(st, ref(a.a).id, ref(a.b).id)) }],
  ...(['parallel', 'perp'] as const).map((kind, i): [string, ToolInfo] => [kind, { name: ['平行线', '垂线'][i], inputSchema: s.args({ point: s.ref('点'), line: s.ref('线') }),
    run: (st, a, ref) => defined(st, [constructParallelPerp(st, kind, point(st, ref, a.point).id, line(st, ref, a.line).id)]) }]),
  ['rotate', { name: '旋转', inputSchema: s.args({ objects: s.refs(), center: s.ref('点') },
    { degrees: s.num, angle: s.ref('角标记或数值'), anglePoints: { ...s.refs('点'), minItems: 3, maxItems: 3 } }, s.alternatives(['degrees'], ['angle'], ['anglePoints'])), run: (st, a, ref) => {
    let angle: AngleBy;
    if (a.anglePoints !== undefined) {
      const [first, vertex, last] = ids(a.anglePoints, ref, 'anglePoints', 3, 3);
      angle = { mode: 'marked', a: first, v: vertex, b: last };
    } else if (a.angle === undefined) angle = { mode: 'fixed', deg: real(a.degrees, 'degrees') };
    else if (ref(a.angle).def.k === 'angle-mark') angle = { mode: 'mark', m: ref(a.angle).id };
    else angle = { mode: 'value', m: numeric(ref, a.angle, 'angle') };
    return defined(st, rotateBy(st, ids(a.objects, ref, 'objects'), point(st, ref, a.center).id, angle));
  } }],
  ['dilate', { name: '缩放', inputSchema: s.args({ objects: s.refs(), center: s.ref('点') }, { ratio: s.ref('数值'), factor: s.num, denominator: s.num, ratioPoints: s.refs('点') }, s.alternatives(['ratio'], ['factor'], ['ratioPoints'])), run: (st, a, ref) => {
    let ratio: RatioBy;
    if (a.ratioPoints !== undefined) {
      const [first, second, third] = ids(a.ratioPoints, ref, 'ratioPoints', 2, 3);
      ratio = { mode: 'marked', a: first, b: second, c: third };
    } else if (a.ratio !== undefined) ratio = { mode: 'value', m: numeric(ref, a.ratio, 'ratio') };
    else ratio = { mode: 'fixed', num: real(a.factor, 'factor'), den: a.denominator === undefined ? 1 : real(a.denominator, 'denominator') };
    return defined(st, dilateBy(st, ids(a.objects, ref, 'objects'), point(st, ref, a.center).id, ratio));
  } }],
  ['reflect', { name: '反射', inputSchema: s.args({ objects: s.refs(), mirror: s.ref('线') }), run: (st, a, ref) => defined(st,
    reflectBy(st, ids(a.objects, ref, 'objects'), line(st, ref, a.mirror).id)) }],
  ['translate', { name: '平移', inputSchema: s.args({ objects: s.refs() }, { from: s.ref('点'), to: s.ref('点'), dx: s.numberOrRef, dy: s.numberOrRef,
    distance: s.numberOrRef, degrees: s.num, angle: s.ref('数值或角标记') }, s.alternatives(['from', 'to'], ['dx', 'dy'], ['distance', 'degrees'], ['distance', 'angle'])), run: (st, a, ref) => {
    let offset: TranslateBy;
    if (a.from !== undefined || a.to !== undefined) offset = { mode: 'vector', from: point(st, ref, a.from).id, to: point(st, ref, a.to).id };
    else if (a.distance !== undefined) {
      const dist = typeof a.distance === 'number' ? { fixed: real(a.distance, 'distance') } : { m: numeric(ref, a.distance, 'distance') };
      const angle = a.angle === undefined ? { fixed: real(a.degrees, 'degrees') } : ref(a.angle).def.k === 'angle-mark'
        ? { m: ref(a.angle).id, marker: true as const } : { m: numeric(ref, a.angle, 'angle') };
      offset = { mode: 'polar', dist, angle };
    } else offset = { mode: 'rect', dx: 0, dy: 0,
      ...(typeof a.dx === 'number' ? { dxPx: real(a.dx, 'dx') } : { dxBy: numeric(ref, a.dx, 'dx') }),
      ...(typeof a.dy === 'number' ? { dyPx: real(a.dy, 'dy') } : { dyBy: numeric(ref, a.dy, 'dy') }),
    };
    return defined(st, translateBy(st, ids(a.objects, ref, 'objects'), offset));
  } }],
  ['custom_transform', { name: '使用自定义变换', inputSchema: s.args({ objects: s.refs() }, { preimage: s.ref('点'), image: s.ref(), name: s.text }, s.alternatives(['preimage', 'image'], ['name'])), run: (st, a, ref) => {
    const selected = a.name === undefined ? { src: point(st, ref, a.preimage).id, img: ref(a.image).id }
      : st.page.transforms?.find(transform => transform.name === a.name);
    if (!selected || !customChain(st, selected)) invalid('image/name', '应指定由原象构造的变换结果');
    return defined(st, applyCustomTransform(st, selected, ids(a.objects, ref, 'objects')));
  } }],
  ['define_transform', { name: '创建、重命名或删除自定义变换', inputSchema: s.args({ mode: s.choices('create', 'rename', 'remove'), name: s.text },
    { preimage: s.ref('点'), image: s.ref(), newName: s.text }, { oneOf: [{ properties: { mode: { const: 'create' } }, required: ['preimage', 'image'] },
      { properties: { mode: { const: 'rename' } }, required: ['newName'] }, { properties: { mode: { const: 'remove' } } }] }), run: (st, a, ref) => {
    const mode = choice(a.mode, 'mode', ['create', 'rename', 'remove'] as const), name = string(a.name, 'name', 120);
    const transforms = st.page.transforms ?? [], existing = transforms.findIndex(transform => transform.name === name);
    if (mode === 'create') {
      if (existing >= 0) invalid('name', '已有同名变换');
      const item = { name, src: point(st, ref, a.preimage).id, img: ref(a.image).id };
      if (!customChain(st, item)) invalid('image', '应引用由原象构造的变换结果');
      (st.page.transforms ??= []).push(item);
    } else {
      if (existing < 0) invalid('name', '未找到变换');
      if (mode === 'remove') transforms.splice(existing, 1);
      else {
        const newName = string(a.newName, 'newName', 120);
        if (newName !== name && transforms.some(transform => transform.name === newName)) invalid('newName', '已有同名变换');
        transforms[existing].name = newName;
      }
    }
    return { objects: [], affected: 1 };
  } }],
  ['polygon', { name: '多边形内部与边', inputSchema: s.args({ points: s.refs('点') }, { mode: s.choices('fill', 'both', 'edges') }), run: (st, a, ref) => {
    const points = ids(a.points, ref, 'points', 3);
    if (new Set(points).size !== points.length || points.some(id => st.results.get(id)?.shape?.k !== 'pt')) invalid('points', '应为互不重复的有效点');
    const mode = a.mode ?? 'fill';
    if (mode !== 'fill' && mode !== 'both' && mode !== 'edges') invalid('mode', '应为 fill、both 或 edges');
    const made = mode === 'edges' ? [] : [st.add({ k: 'poly', pts: points })];
    if (mode !== 'fill') points.forEach((id, index) => made.push(addSegmentLike(st, 'seg', id, points[(index + 1) % points.length])));
    return defined(st, made);
  } }],
  ['measure', { name: '创建动态度量', inputSchema: s.args({ kind: s.choices(...measureKinds), objects: s.refs() }), run: (st, a, ref) => {
    const kind = string(a.kind, 'kind', 40) as MeasureKind;
    if (!measureKinds.includes(kind)) invalid('kind', '不是新版支持的度量类型');
    const refs = ids(a.objects, ref, 'objects', 1, 3);
    return defined(st, [st.add({ k: 'measure', m: kind, refs }, { at: { x: 12, y: 40 }, style: { color: '#000000', dash: 'solid', pointSize: 2, width: 2 } })]);
  } }],
  ['parameter', { name: '新建参数', inputSchema: s.args({ name: s.text, value: s.num }, { unit: s.choices('none', 'angle', 'distance'), showEdit: s.bool, ...s.xy }, s.bothCoordinates), run: (st, a) => {
    const unit = a.unit ?? 'none';
    if (unit !== 'none' && unit !== 'angle' && unit !== 'distance') invalid('unit', '应为 none、angle 或 distance');
    return defined(st, [st.add({ k: 'param', name: string(a.name, 'name', 160), value: real(a.value, 'value'), unit, showEdit: a.showEdit === true }, { at: textPosition(st, a) })]);
  } }],
  ['set_parameter', { name: '设置参数值', inputSchema: s.args({ parameter: s.ref('参数'), value: s.num }), run: (st, a, ref) => {
    const obj = ref(a.parameter);
    if (obj.def.k !== 'param') invalid('parameter', '应引用参数');
    st.update(obj.id, { ...obj.def, value: real(a.value, 'value') });
    return defined(st, [obj]);
  } }],
  ['calculate', { name: '计算表达式', inputSchema: s.args({ expression: s.text }, { bindings: s.bindings, ...s.xy }, s.bothCoordinates), run: (st, a, ref) => {
    const expr = expression(a, ref);
    const unit = evaluateExpression(st.page, st.results, expr, st.ctx.angleUnit)?.u ?? 'none';
    return defined(st, [st.add({ k: 'calc', expr, unit }, { at: textPosition(st, a) })]);
  } }],
  ['function', { name: '新建函数', inputSchema: s.args({ name: s.text, variable: s.text, expression: s.text }, { bindings: s.bindings, form: s.choices('y=f(x)', 'x=f(y)', 'r=f(t)', 't=f(r)'), ...s.xy }, s.bothCoordinates), run: (st, a, ref) => {
    const name = string(a.name, 'name', 80), param = string(a.variable, 'variable', 10);
    const form = (a.form ?? 'y=f(x)') as FuncForm;
    if (!['y=f(x)', 'x=f(y)', 'r=f(t)', 't=f(r)'].includes(form)) invalid('form', '函数形式无效');
    return defined(st, [addFunction(st, { k: 'func', name, param, form, expr: expression(a, ref, param) }, { label: name, at: textPosition(st, a) })]);
  } }],
  ['derivative', { name: '函数求导', inputSchema: s.args({ function: s.ref('函数') }, s.xy, s.bothCoordinates), run: (st, a, ref) => {
    const obj = ref(a.function);
    const source = functionExpression(st.page, obj.id);
    const expr = source && derive(source, true);
    if (!expr || obj.def.k !== 'func') throw new AgentError('invalid_geometry', '该函数暂时无法求导');
    const name = `${obj.def.name}′`;
    return defined(st, [st.add({ ...obj.def, name, expr, derivativeOf: obj.id }, { label: name, at: textPosition(st, a) })]);
  } }],
  ['coordinate_system', { name: '建立坐标系', inputSchema: s.args({}, { origin: s.ref('点'), unitX: s.ref(), unitY: s.ref() }), run: (st, a, ref) => defined(st, [createSystem(st, undefined, {
    originId: a.origin === undefined ? undefined : point(st, ref, a.origin).id,
    unit: a.unitX === undefined ? undefined : ref(a.unitX).id,
    unitY: a.unitY === undefined ? undefined : ref(a.unitY).id,
  })]) }],
  ['grid', { name: '设置网格和坐标轴显示', inputSchema: s.args({ kind: s.choices('square', 'rect', 'polar', 'tri') }, { system: s.ref('坐标系'), show: s.bool, showAxes: s.bool }), run: (st, a, ref) => {
    const obj = system(st, ref, a.system), kind = a.kind;
    if (kind !== 'square' && kind !== 'rect' && kind !== 'polar' && kind !== 'tri') invalid('kind', '网格类型无效');
    setGridStyle(st, obj, kind);
    if (obj.def.k === 'sys') {
      if (typeof a.show === 'boolean') st.update(obj.id, { ...obj.def, showGrid: a.show });
      if (typeof a.showAxes === 'boolean') st.setHidden([obj.def.axisX, obj.def.axisY], !a.showAxes);
    }
    return defined(st, [obj]);
  } }],
  ['plot_point', { name: '按坐标绘制点', inputSchema: s.args({ x: s.numberOrRef, y: s.numberOrRef }, { system: s.ref('坐标系'), polar: s.bool },
    { oneOf: [{ properties: s.xy }, { properties: { x: s.ref('数值'), y: s.ref('数值') } }] }), run: (st, a, ref) => {
    const sys = system(st, ref, a.system).id;
    if (typeof a.x === 'number' && typeof a.y === 'number') return defined(st, [st.add({ k: 'plotfix', sys, ...xy(a) })]);
    return defined(st, [st.add({ k: 'plotxy', sys, x: numeric(ref, a.x, 'x'), y: numeric(ref, a.y, 'y'), ...(a.polar === true ? { polar: true } : {}) })]);
  } }],
  ['point_by_value', { name: '在轴或路径上按数值绘点', inputSchema: s.args({ value: s.numberOrRef }, { path: s.ref('路径'), axis: s.choices('x', 'y'), system: s.ref('坐标系') }, s.alternatives(['path'], ['axis'])), run: (st, a, ref) => {
    if (a.path !== undefined) {
      const path = ref(a.path).id;
      return defined(st, [st.add(typeof a.value === 'number' ? { k: 'pointval', path, fixed: real(a.value, 'value') }
        : { k: 'pointval', path, value: numeric(ref, a.value, 'value') })]);
    }
    const axis = choice(a.axis, 'axis', ['x', 'y'] as const), sys = system(st, ref, a.system).id;
    if (typeof a.value !== 'number') return defined(st, [st.add({ k: 'axispt', axis, sys, value: numeric(ref, a.value, 'value') })]);
    const n = real(a.value, 'value');
    return defined(st, [st.add({ k: 'plotfix', sys, x: axis === 'x' ? n : 0, y: axis === 'y' ? n : 0 })]);
  } }],
  ['plot', { name: '绘制函数图像', inputSchema: s.args({ function: s.ref('函数') }, { system: s.ref('坐标系'), lo: s.num, hi: s.num, samples: s.integer }), run: (st, a, ref) => {
    const obj = ref(a.function);
    if (obj.def.k !== 'func' && obj.def.k !== 'picfunc') invalid('function', '应引用函数');
    const sys = (a.system === undefined ? functionPlotSystem(st) : system(st, ref, a.system)).id;
    const form = obj.def.k === 'func' ? obj.def.form : undefined;
    const domain = form === 'r=f(t)' || form === 't=f(r)' ? undefined : initialPlotDomain(st.results.get(sys)?.shape, st.ctx.view, form === 'x=f(y)');
    const lo = a.lo === undefined ? domain?.lo : real(a.lo, 'lo'), hi = a.hi === undefined ? domain?.hi : real(a.hi, 'hi');
    const samples = a.samples === undefined ? 750 : number(a.samples, 'samples', 20, 4000, true);
    return defined(st, [st.add({ k: 'plot', func: obj.id, sys, lo, hi, samples })]);
  } }],
  ['parametric_curve', { name: '绘制参数曲线', inputSchema: s.args({ xFunction: s.ref('函数'), yFunction: s.ref('函数'), lo: s.num, hi: s.num }, { polar: s.bool, system: s.ref('坐标系'), samples: s.integer }), run: (st, a, ref) => {
    const getFunction = (value: unknown, name: string) => {
      const obj = ref(value);
      if (obj.def.k !== 'func') invalid(name, '应引用函数');
      return obj.id;
    };
    const fx = getFunction(a.xFunction, 'xFunction'), fy = getFunction(a.yFunction, 'yFunction');
    const lo = real(a.lo, 'lo'), hi = real(a.hi, 'hi');
    if (lo >= hi) invalid('hi', '应大于 lo');
    const sys = system(st, ref, a.system).id;
    const samples = a.samples === undefined ? 750 : number(a.samples, 'samples', 20, 4000, true);
    return defined(st, [st.add({ k: 'pcurve', fx, fy, sys, lo, hi, polar: a.polar === true, samples })]);
  } }],
  ['table', { name: '制表', inputSchema: s.args({ columns: s.refs() }, s.xy, s.bothCoordinates), run: (st, a, ref) => {
    const cols = ids(a.columns, ref, 'columns'), precision = pageDisplay(st.doc, st.page).otherPrec;
    const row = cols.map(id => tableCellOf(st.results.get(id)?.shape, precision));
    return defined(st, [st.add({ k: 'table', cols, rows: [row] }, { at: textPosition(st, a) })]);
  } }],
  ['table_rows', { name: '添加或删除表格行', inputSchema: s.args({ table: s.ref('表格') }, { append: s.integer, remove: s.array(s.integer) }, { not: { required: ['append', 'remove'] } }), run: (st, a, ref) => {
    const obj = ref(a.table), def = obj.def;
    if (def.k !== 'table') invalid('table', '应引用可编辑表格');
    if (Array.isArray(a.remove)) {
      if (!def.rows.length || !a.remove.length) invalid('remove', '需要指定至少一行');
      const removed = new Set(a.remove.map(row => number(row, 'remove', 0, def.rows.length - 1, true)));
      st.update(obj.id, { ...def, rows: def.rows.filter((_, index) => !removed.has(index)) });
    } else {
      const n = a.append === undefined ? 1 : number(a.append, 'append', 1, 500, true);
      const precision = pageDisplay(st.doc, st.page).otherPrec;
      const row = def.cols.map(id => tableCellOf(st.results.get(id)?.shape, precision));
      st.update(obj.id, { ...def, rows: [...def.rows, ...Array.from({ length: n }, () => row.slice())] });
    }
    return { objects: [obj] };
  } }],
  ['plot_table', { name: '绘制表中数据', inputSchema: s.args({ table: s.ref('表格'), xColumn: s.integer, yColumn: s.integer }, { system: s.ref('坐标系'), polar: s.bool }), run: (st, a, ref) => {
    const def = ref(a.table).def;
    if (def.k !== 'table' || !def.cols.length) invalid('table', '应引用含数据列的普通表格');
    const xColumn = number(a.xColumn, 'xColumn', 0, def.cols.length - 1, true);
    const yColumn = number(a.yColumn, 'yColumn', 0, def.cols.length - 1, true);
    const sys = system(st, ref, a.system).id, polar = a.polar === true;
    const yShape = st.results.get(def.cols[yColumn])?.shape;
    const unit = polar && yShape?.k === 'num' && yShape.q.u === 'angle' ? 'angle' : 'none';
    const all: Obj[] = [], plotted: Obj[] = [];
    for (const [index, row] of def.rows.entries()) {
      const x = row[xColumn], y = row[yColumn];
      if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) continue;
      const horizontal = st.add({ k: 'param', name: `x${index + 1}`, value: x, unit: 'none', showEdit: false }, { hidden: true }, false);
      const vertical = st.add({ k: 'param', name: `y${index + 1}`, value: y, unit, showEdit: false }, { hidden: true }, false);
      const point = st.add({ k: 'plotxy', sys, x: horizontal.id, y: vertical.id, polar }, {}, false);
      all.push(horizontal, vertical, point);
      plotted.push(point);
    }
    if (all.length) st.recompute(all.map(obj => obj.id));
    return defined(st, plotted);
  } }],
  ['text', { name: '新建文本', inputSchema: s.args({ text: s.text }, { ...s.xy, width: s.num, height: s.num, font: s.font }, s.bothCoordinates), run: (st, a) => {
    const text = string(a.text, 'text', 100000), at = textPosition(st, a);
    const w = a.width === undefined ? 240 : number(a.width, 'width', 1, 100000);
    const h = a.height === undefined ? 32 : number(a.height, 'height', 1, 100000);
    return defined(st, [st.add({ k: 'text', text, at, w, h, font: font(a.font ?? {}, defaultFont) })]);
  } }],
  ['stroke', { name: '标记笔自由绘图', inputSchema: s.args({ points: s.coordinates }, { color: s.text, thick: s.bool }), run: (st, a) => {
    if (!Array.isArray(a.points) || a.points.length < 2 || a.points.length > 20000) invalid('points', '应为 2–20000 个坐标');
    const pts = a.points.map((position, index) => xy(dict(position, `points[${index}]`)));
    const color = a.color === undefined ? '#ff0000' : style({ color: a.color }).color!;
    const thick = a.thick === true;
    const drawing = markerDrawing(pts, color, thick ? 4 : 2);
    return { objects: [drawing ? st.add(drawing) : st.add({ k: 'stroke', pts }, { style: { color, pointSize: 2, width: thick ? 3 : 1, dash: 'solid' } })] };
  } }],
  ['image', { name: '导入 PNG 图片', inputSchema: s.args({ data: s.text }, { ...s.xy, width: s.num, height: s.num }, s.bothCoordinates), run: (st, a) => {
    const data = string(a.data, 'data', 780000);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) invalid('data', '应为 PNG 的 Base64 数据');
    const size = imagePixelSize(data, 'image/png');
    if (!size?.w || !size.h) invalid('data', '无法读取 PNG 尺寸');
    const sc = Math.min(1, 800 / Math.max(size.w, size.h));
    const at = a.x === undefined && a.y === undefined ? { x: 14, y: 9 } : xy(a);
    const w = a.width === undefined ? Math.max(1, Math.round(size.w * sc)) : number(a.width, 'width', 1, 100000);
    const h = a.height === undefined ? Math.max(1, Math.round(size.h * sc)) : number(a.height, 'height', 1, 100000);
    return defined(st, [st.add({ k: 'image', data, mime: 'image/png', at, w, h })]);
  } }],
  ['clip_image', { name: '剪裁图片到多边形', inputSchema: s.args({ image: s.ref('图片'), polygon: s.ref('多边形') }), run: (st, a, ref) => {
    const image = ref(a.image), polygon = ref(a.polygon), source = st.results.get(image.id)?.shape;
    if (source?.k !== 'box' || !source.image || polygon.def.k !== 'poly') invalid('image/polygon', '应引用已定义的图片与多边形内部');
    return defined(st, [clipImageToPolygon(st, image, polygon)]);
  } }],
  ['edit_definition', { name: '编辑定义', inputSchema: s.args({ object: s.ref('文本、参数、计算或函数') }, { expression: s.text, text: s.text, value: s.num, bindings: s.bindings, name: s.text }), run: (st, a, ref) => {
    const obj = ref(a.object), def = obj.def;
    if (def.k === 'text') {
      if (typeof a.text !== 'string' || a.text.length > 100000) invalid('text', '应为长度不超过 100000 的字符串');
      st.update(obj.id, { ...def, text: a.text, math: undefined, mathText: undefined, runs: undefined });
    } else if (def.k === 'param') {
      const name = a.name === undefined ? def.name : string(a.name, 'name', 160);
      st.update(obj.id, { ...def, name, value: a.value === undefined ? def.value : real(a.value, 'value') });
    } else if (def.k === 'calc' || def.k === 'func') {
      const checked: Resolve = reference => {
        const resolved = ref(reference);
        const pending = [resolved.id], seen = new Set<number>();
        while (pending.length) {
          const id = pending.pop()!;
          if (id === obj.id) invalid('bindings', '定义不能依赖自身或其后代');
          if (!seen.has(id)) { seen.add(id); pending.push(...st.parents(id)); }
        }
        return resolved;
      };
      if (def.k === 'calc') {
        const expr = expression(a, checked);
        const unit = evaluateExpression(st.page, st.results, expr, st.ctx.angleUnit)?.u ?? def.unit;
        st.update(obj.id, { ...def, expr, unit });
      } else st.update(obj.id, { ...def, expr: expression(a, checked, def.param), name: a.name === undefined ? def.name : string(a.name, 'name', 80) });
    } else invalid('object', '应引用文本、参数、计算或函数');
    return defined(st, [obj]);
  } }],
  ['button', { name: '创建动作按钮', inputSchema: s.args({ action: s.buttonAction }, { text: s.text, ...s.xy }), run: (st, a, ref) => defined(st, [addButton(st, a, ref)]) }],
  ['iterate', { name: '迭代及迭代象', inputSchema: s.args({ pre: s.refs(), maps: s.array(s.refs()) },
    { depth: s.integer, parameter: s.ref('数值'), finalOnly: s.bool, random: s.bool, nonPointOnly: s.bool, table: s.bool }, s.alternatives(['depth'], ['parameter'])), run: (st, a, ref) => {
    const pre = ids(a.pre, ref, 'pre');
    if (new Set(pre).size !== pre.length || pre.some(id => !canBePreimage(st.get(id)!))) invalid('pre', '应为互不重复、可作为原象的点或数值');
    if (!Array.isArray(a.maps) || a.maps.length === 0 || a.maps.length > 100) invalid('maps', '应包含 1–100 组映射');
    const maps = a.maps.map((map, index) => ids(map, ref, `maps[${index}]`, pre.length, pre.length));
    const depth = a.parameter === undefined ? { fixed: number(a.depth, 'depth', 0, 1e6, true) } : { param: numeric(ref, a.parameter, 'parameter') };
    const { iter, images } = constructIteration(st, { pre, maps, depth, finalOnly: a.finalOnly === true, random: a.random === true,
      nonPointOnly: a.nonPointOnly === true, table: a.table === true });
    if (st.results.get(iter.id)?.status !== 'ok') throw new AgentError('undefined_geometry', '无法求值该迭代');
    return { objects: [iter, ...images] };
  } }],
  ['last_iteration_point', { name: '提取点型迭代象的末层点', inputSchema: s.args({ image: s.ref('点型迭代象') }), run: (st, a, ref) => {
    const image = ref(a.image);
    const source = image.def.k === 'iterimg' ? st.get(image.def.src) : undefined;
    if (!source || classOf(source, st.page) !== 'point') invalid('image', '应引用点型迭代象');
    return { objects: [st.add({ k: 'iterpt', img: image.id })] };
  } }],
  ['set_iteration_depth', { name: '设置迭代次数', inputSchema: s.args({ iteration: s.ref('迭代'), depth: s.integer }), run: (st, a, ref) => {
    const obj = ref(a.iteration), depth = number(a.depth, 'depth', 0, 1e6, true);
    if (obj.def.k !== 'iterate') invalid('iteration', '应引用迭代定义');
    if ('param' in obj.def.depth) {
      const param = st.get(obj.def.depth.param);
      if (param?.def.k !== 'param') throw new AgentError('invalid_geometry', '迭代次数由计算结果决定，请修改计算前提');
      st.update(param.id, { ...param.def, value: depth });
    } else st.update(obj.id, { ...obj.def, depth: { fixed: depth } });
    return defined(st, [obj]);
  } }],
  ['label', { name: '设置标签及偏移', inputSchema: s.args({ object: s.ref() }, { label: s.text, show: s.bool, dx: s.num, dy: s.num }), run: (st, a, ref) => {
    const obj = ref(a.object);
    if (a.label !== undefined) obj.label = string(a.label, 'label', 1024);
    if (a.show !== undefined || a.label !== undefined) st.showLabel(obj.id, a.show !== false);
    if (a.dx !== undefined) obj.labelDx = real(a.dx, 'dx');
    if (a.dy !== undefined) obj.labelDy = real(a.dy, 'dy');
    return { objects: [obj] };
  } }],
  ['style', { name: '批量样式', inputSchema: s.args({ style: s.style }, s.selection, s.bySelection), run: (st, a, ref) => {
    const objects = objectSet(st, a, ref);
    st.setStyle(objects.map(o => o.id), style(a.style));
    return { objects: [], affected: objects.length };
  } }],
  ['attributes', { name: '对象属性、字体和追踪', inputSchema: s.args({}, { ...s.selection, unselectable: s.bool, trace: s.bool, font: s.font, decimals: s.integer, valueDisplay: s.choices(...VALUE_DISPLAYS) }, s.bySelection), run: (st, a, ref) => {
    const objects = objectSet(st, a, ref);
    for (const obj of objects) {
      if (typeof a.unselectable === 'boolean') obj.unselectable = a.unselectable;
      if (typeof a.trace === 'boolean') obj.trace = a.trace;
      if (a.decimals !== undefined) obj.decimals = number(a.decimals, 'decimals', 0, 15, true);
      if (a.valueDisplay !== undefined) obj.valueDisplay = choice(a.valueDisplay, 'valueDisplay', VALUE_DISPLAYS);
      if (a.font !== undefined) {
        if (obj.def.k === 'text') {
          const def = obj.def;
          st.update(obj.id, { ...def, font: font(a.font, def.font), runs: def.runs?.map(run => ({ ...run, font: font(a.font, run.font) })) }, false);
        } else obj.font = font(a.font, obj.font ?? defaultFont);
      }
    }
    return { objects: [], affected: objects.length };
  } }],
  ['color_by_parameter', { name: '按参数着色', inputSchema: s.args({ parameter: s.ref('数值'), from: s.num, to: s.num }, { ...s.selection, mode: s.choices('color', 'gray'), cycle: s.choices('none', 'one', 'two') }, s.bySelection), run: (st, a, ref) => {
    const objects = objectSet(st, a, ref), param = numeric(ref, a.parameter, 'parameter');
    const mode = choice(a.mode ?? 'color', 'mode', ['color', 'gray'] as const);
    const cycle = choice(a.cycle ?? 'none', 'cycle', ['none', 'one', 'two'] as const);
    const from = real(a.from, 'from'), to = real(a.to, 'to');
    for (const obj of objects) obj.colorBy = { param, from, to, mode, cycle };
    return { objects: [], affected: objects.length };
  } }],
  ['hide', { name: '显示或隐藏对象', inputSchema: s.args({ hidden: s.bool }, s.selection, s.bySelection), run: (st, a, ref) => {
    if (typeof a.hidden !== 'boolean') invalid('hidden', '应为布尔值');
    const objects = objectSet(st, a, ref);
    st.setHidden(objects.map(o => o.id), a.hidden);
    return { objects: [], affected: objects.length };
  } }],
  ['remove', { name: '删除对象和依赖产物', inputSchema: s.args({}, s.selection, s.bySelection), run: (st, a, ref) => {
    const objects = objectSet(st, a, ref);
    return { objects: [], affected: st.remove(objects.map(o => o.id)).size };
  } }],
]);
