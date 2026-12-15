/** 轨迹取样、驱动依赖和同一次页面求值内的结果复用。 */
import * as G from '../geom';
import { q } from '../expr';
import type { Pt } from '../geom';
import { baseGeometryDef, byId, descendants, type Def, type Id, type Obj, type Page } from '../model';
import type { Evaluation } from './context';
import { evalLastIterPoint, evalSingleMapLastIterPoint } from './iteration';
import { pathPointAt } from './path';
import { dependsChain, evalPcurvePoint, viewParamRange } from './plot';
import { isPt, MISSING, OK, parentsMemo, sh, UNDEF, type Get, type Result, type Results, type Shape } from './values';

/** 这些对象求值时要读整张结果表（复制后再替换），不能用轨迹共享表。 */
const TABLE_KINDS = new Set<Def['k']>(['iterate', 'iterimg', 'itertable', 'locus', 'custom-point']);

/** 外层轨迹只读取一条内层点轨迹的首末点时，可直接算相应端点。
 * 仅限弧驱动的常规点构造。若端点和相邻样本没有组成连续的一段，就求完整轨迹。 */
function sampledLocusEndpoint(o: Obj, driven: Set<Id>, get: Get, results: Results, page: Page, ctx: Evaluation): Result | undefined {
  const d = o.def;
  if (d.k !== 'onpath' || (d.t !== 0 && d.t !== 1) || d.edge !== undefined || ctx.tOverride?.has(o.id) ||
      ctx.posOverride?.has(o.id) || !driven.has(d.path) || results.has(d.path) || ctx.posOverride?.has(d.path)) return undefined;
  const locus = byId(page, d.path)?.def;
  if (locus?.k !== 'locus' || locus.parameter || locus.path !== undefined || locus.colored) return undefined;
  const driver = byId(page, locus.driver)?.def;
  const path = driver?.k === 'onpath' ? sh(get, driver.path) : undefined;
  if (path?.k !== 'arc') return undefined;

  const moves = descendants(page, [locus.driver]), needed = dependsChain(page, locus.out);
  for (const id of needed) {
    if (id === locus.driver) continue;
    if (!moves.has(id)) {
      const r = get(id);
      if (r.status === 'missing' || r.status === 'unsupported') return undefined;
      continue;
    }
    const kind = byId(page, id)?.def.k;
    // 这些构造只在父对象缺失时返回 missing，且在整个取样过程中保持图形类型。
    if (kind !== 'seg' && kind !== 'parallel' && kind !== 'perp' && kind !== 'inter' && kind !== 'dilate' && kind !== 'mid') return undefined;
  }
  const count = Math.max(40, Math.min(5000, Number.isFinite(locus.samples) ? Math.round(locus.samples) : 500));
  const sample = (t: number) => {
    const p = pathPointAt(path, t);
    if (!p || !G.finite(p)) return undefined;
    const memo: Results = new Map([[locus.driver, OK({ k: 'pt', p })]]);
    const sampleGet: Get = id => {
      const cached = memo.get(id); if (cached) return cached;
      if (!moves.has(id)) return get(id);
      const obj = byId(page, id); if (!obj) return MISSING;
      memo.set(id, UNDEF);
      const r = ctx.compute(obj, sampleGet, page, ctx, memo);
      memo.set(id, r);
      return r;
    };
    const r = sampleGet(locus.out);
    return r.shape?.k === 'pt' && G.finite(r.shape.p) ? r.shape : undefined;
  };
  const edge = sample(d.t), next = sample(d.t === 0 ? 1 / count : (count - 1) / count);
  if (!edge || !next || Math.max(Math.abs(edge.p.x - next.p.x), Math.abs(edge.p.y - next.p.y)) > 26) return undefined;
  return OK(edge);
}

export function evalLocus(d: Extract<Def, { k: 'locus' }>, o: Obj, page: Page, get: Get, results: Results, ctx: Evaluation): Result {
  const drv = byId(page, d.driver), out = byId(page, d.out);
  if (!drv || !out) return MISSING;
  const parameter = d.parameter;
  if (parameter && drv.def.k !== 'param') return UNDEF;
  const pathId = d.path ?? (drv.def.k === 'onpath' ? drv.def.path : undefined);
  const pathResult = pathId === undefined ? undefined : get(pathId), path = pathResult?.shape;
  if (!parameter && !path) return pathResult?.status === 'missing' || pathResult?.status === 'unsupported' ? MISSING : UNDEF;
  const pathDef = pathId === undefined ? undefined : byId(page, pathId)?.def;
  const continuous = pathDef?.k === 'pcurve' || (pathDef?.k === 'locus' && pathDef.colored === true);
  // 被驱动点依赖的对象链（按创建顺序）
  const driven = descendants(page, [d.driver]), needed = dependsChain(page, d.out);
  const chain = page.objects.filter(x => x.id === d.driver || (driven.has(x.id) && x.id !== o.id && needed.has(x.id)));
  const circleLike = path?.k === 'circle' || path?.k === 'disk';
  const image = !parameter && !d.colored && baseGeometryDef(page, out.def).k === 'image';
  const total = Math.max(parameter ? 2 : image ? 5 : 40, Math.min(5000, Number.isFinite(d.samples) ? Math.round(d.samples) : 500));
  // 原版图片轨迹在开放路径上包含两个端点，完整圆周只取起点一次。
  const intervals = image && !circleLike ? total - 1 : total;
  const lastIndex = image ? total - 1 : total;
  let lo = path?.k === 'line' && path.s.ext === 'line' ? -3 : 0;
  let hi = path?.k === 'line' && path.s.ext !== 'segment' ? 3 : 1;
  // 直线、射线上的驱动点取遍当前视图（四周各留半个视图）：原版 蚶线.gsp 的轨迹画满窗口，按 ±3 个单位只画出一段
  if (d.pathRange && (d.rangeFraction || path?.k === 'line' && path.s.ext !== 'segment')) [lo, hi] = d.pathRange;
  else if (path?.k === 'line' && path.s.ext !== 'segment') {
    if (ctx.view) {
      const range = viewParamRange(path.s, ctx.view);
      if (range) { lo = path.s.ext === 'ray' ? Math.max(0, range[0]) : range[0]; hi = Math.max(lo + 1e-9, range[1]); }
    }
  }
  const paths: Pt[][] = [[]], colors: (string | undefined)[][] = [[]], positions: number[][] = [[]];
  const items: Shape[] = [], itemColors: (string | undefined)[] = [];
  // 常见的线段—中点链可预先绑定依赖，采样时不必反复分配结果映射。
  // 只接受严格按依赖顺序排列、输入均为有效点的链；其他构造继续走通用求值。
  type FastValue = Pt | [Pt, Pt];
  const slots = new Map<Id, number>([[d.driver, 0]]), initial: FastValue[] = [{ x: 0, y: 0 }];
  const kinds: ('point' | 'segment')[] = ['point'];
  const steps: ({ kind: 'seg'; a: number; b: number } | { kind: 'mid'; seg: number })[] = [];
  const pointSlot = (id: Id): number | undefined => {
    const known = slots.get(id); if (known !== undefined) return kinds[known] === 'point' ? known : undefined;
    const r = get(id); if (r.status !== 'ok' || r.shape?.k !== 'pt' || !G.finite(r.shape.p) || driven.has(id)) return undefined;
    const slot = initial.length; initial.push(r.shape.p); kinds.push('point'); slots.set(id, slot); return slot;
  };
  let fast = true;
  for (const x of chain) {
    if (x.id === d.driver) continue;
    if (x.def.k === 'seg') {
      const a = pointSlot(x.def.a), b = pointSlot(x.def.b);
      if (a === undefined || b === undefined) { fast = false; break; }
      slots.set(x.id, initial.length); initial.push([{ x: 0, y: 0 }, { x: 0, y: 0 }]); kinds.push('segment'); steps.push({ kind: 'seg', a, b });
    } else if (x.def.k === 'mid') {
      const seg = slots.get(x.def.seg);
      if (seg === undefined || kinds[seg] !== 'segment') { fast = false; break; }
      slots.set(x.id, initial.length); initial.push({ x: 0, y: 0 }); kinds.push('point'); steps.push({ kind: 'mid', seg });
    } else { fast = false; break; }
  }
  const outSlot = slots.get(d.out);
  if (!parameter && !continuous && fast && outSlot !== undefined && !Array.isArray(initial[outSlot])) {
    const values = initial.slice();
    for (let i = 0; i <= total; i++) {
      const u = i / total, t = (lo + (hi - lo) * u) * (circleLike ? G.TAU : 1);
      const p = pathPointAt(path, t); if (!p) continue;
      if (!G.finite(p)) { fast = false; break; }
      values[0] = p;
      let pos = 1;
      // 常量槽与步骤槽交错排列，直接按预绑定索引写回。
      for (const x of chain) {
        if (x.id === d.driver) continue;
        const step = steps[pos++ - 1], target = slots.get(x.id)!;
        if (step.kind === 'seg') {
          const a = values[step.a] as Pt, b = values[step.b] as Pt;
          if (!G.finite(a) || !G.finite(b)) { fast = false; break; }
          values[target] = [a, b];
        }
        else { const s = values[step.seg] as [Pt, Pt]; values[target] = G.mid(s[0], s[1]); }
      }
      if (!fast) break;
      paths[0].push(values[outSlot] as Pt);
    }
    if (fast) return paths[0].length > 1 ? OK({ k: 'paths', paths }) : UNDEF;
    paths[0] = [];
  }
  // 通用路径。被驱动对象的结果按“对象 × 样本”存表，同一次求值里驱动点、路径、样本数都相同的轨迹共用这张表
  // （课件里一组轨迹常常共用驱动点和大半依赖链）；不依赖驱动点的对象直接取现成结果，不再每个样本复制结果表。
  // 链里有迭代、嵌套轨迹这类要读整张结果表的对象时，走逐样本重建表的慢路径。
  const needsTable = page.objects.some(x => needed.has(x.id) && driven.has(x.id) && TABLE_KINDS.has(x.def.k));
  let local: Results = results, written: Id[] = [];
  const shareKey = `${d.driver}:${pathId}:${intervals}:${lo}:${hi}:${parameter?.range.join(',') ?? ''}`;
  const pool = get === ctx.topGet ? ctx.locusShare : undefined;
  let share = needsTable ? undefined : pool?.get(shareKey);
  if (!needsTable && !share) { const flags: boolean[] = []; flags[d.driver] = true; for (const id of driven) flags[id] = true; share = { table: [], fixed: [], driven: flags }; pool?.set(shareKey, share); }
  const visiting = new Set<Id>(), busy: boolean[] = [];
  // 迭代只被迭代象读取、迭代象又只被迭代点读取时，缓存里只需保留末状态（各迭代象的末点都在末状态上核对过）。
  const lastOnlySrcs = new Map<Id, Id[] | undefined>();
  const lastOnlyFor = (iterId: Id): Id[] | undefined => {
    if (lastOnlySrcs.has(iterId)) return lastOnlySrcs.get(iterId);
    const images = chain.filter(x => x.def.k === 'iterimg' && x.def.iter === iterId);
    const only = chain.every(x => {
      const parents = parentsMemo(x.def);
      if (parents.includes(iterId)) return x.def.k === 'iterimg';
      return !images.some(im => parents.includes(im.id)) || x.def.k === 'iterpt';
    });
    const srcs = only ? images.map(im => (im.def as Extract<Def, { k: 'iterimg' }>).src) : undefined;
    lastOnlySrcs.set(iterId, srcs);
    return srcs;
  };
  const lastPoint = (image: Extract<Def, { k: 'iterimg' }>, getter: Get, values: Results): Result => {
    const iter = byId(page, image.iter);
    if (iter?.def.k === 'iterate' && iter.def.maps.length === 1 && !iter.def.random && driven.has(iter.id) &&
      !values.has(iter.id) && !ctx.posOverride?.has(iter.id)) {
      const only = lastOnlyFor(iter.id);
      return evalSingleMapLastIterPoint(image, iter.def, getter, page, ctx, values, r => {
        values.set(iter.id, r);
        if (values === local) written.push(iter.id);
      }, only && [...new Set([image.src, ...only])]);
    }
    return evalLastIterPoint(image, getter, page, ctx, values);
  };
  // 内层会重新遍历同一驱动点的完整路径，不受外层采样位置影响。
  // 迭代上下文、参数、临时覆盖及尚未算出的内层仍走原来的局部求值。
  const fixedLocus = (x: Obj) => get === ctx.topGet && !parameter && !ctx.posOverride?.size &&
    x.id !== o.id && x.def.k === 'locus' && x.def.driver === d.driver && !x.def.parameter &&
    x.def.path === undefined && results.get(x.id)?.shape?.k === 'paths';
  let sample = 0;
  const lget: Get = share ? id => {
    const moving = share!.driven[id];
    if (moving) { const r = share!.table[id]?.[sample]; if (r) return r; }
    // 不随驱动点变化的对象取外层的值：在迭代状态下求轨迹时外层是该状态的取值，不能直接读顶层结果（保形映射1.gsp 的迭代象）
    else { const r = share!.fixed[id] ?? (get === ctx.topGet ? results.get(id) : get(id)); if (r) { share!.fixed[id] = r; return r; } }
    const obj = byId(page, id); if (!obj) return MISSING;
    if (busy[id]) return UNDEF;
    busy[id] = true;
    const r = ctx.compute(obj, lget, page, ctx, results);
    busy[id] = false;
    if (moving) (share!.table[id] ??= [])[sample] = r; else share!.fixed[id] = r;
    return r;
  } : id => {
    const have = local.get(id);
    if (have) return have;
    if (get !== ctx.topGet && id !== d.driver && !driven.has(id)) { const r = get(id); local.set(id, r); return r; }   // 迭代状态下不随驱动点变化的对象
    const obj = byId(page, id); if (!obj) return MISSING;
    if (fixedLocus(obj)) return get(id);
    if (visiting.has(id)) return UNDEF;
    visiting.add(id);
    const image = obj.def.k === 'iterpt' ? byId(page, obj.def.img) : undefined;
    const r = image?.def.k === 'iterimg' && driven.has(image.id) && !local.has(image.id) && !ctx.posOverride?.has(image.id)
      ? lastPoint(image.def, lget, local)
      : sampledLocusEndpoint(obj, driven, lget, local, page, ctx) ?? ctx.compute(obj, lget, page, ctx, local);
    visiting.delete(id);
    local.set(id, r); written.push(id);
    return r;
  };
  if (!share) { local = get === ctx.topGet ? new Map(results) : new Map(); for (const x of chain) local.delete(x.id); }
  for (let i = 0; i <= lastIndex; i++) {
    const u = i / intervals;
    const t = (lo + (hi - lo) * u) * (circleLike ? G.TAU : 1);
    sample = i;
    if (!share) { for (let w = written.length - 1; w >= 0; w--) local.delete(written[w]); written = []; }
    let driverValue: Result;
    if (parameter && drv.def.k === 'param') {
      const [start, end] = parameter.range;
      const value = start + (end - start) * u;
      const unit = drv.def.unit;
      driverValue = Number.isFinite(value) ? OK({ k: 'num', q: q(unit === 'angle' ? value * 180 / Math.PI : value, unit) }) : UNDEF;
    } else {
      const override = pathDef?.k === 'pcurve' ? evalPcurvePoint(pathDef, get, page, t) : pathPointAt(path, t, continuous);
      if (!override) {
        if (!share) local.delete(d.driver);
        if (continuous && paths[paths.length - 1].length) { paths.push([]); colors.push([]); positions.push([]); }
        continue;
      }
      driverValue = OK({ k: 'pt', p: override });
    }
    if (share) (share.table[d.driver] ??= [])[i] ??= driverValue;
    else local.set(d.driver, driverValue);
    const r = lget(d.out);
    const shape = r.shape;
    if (isPt(shape)) { paths[paths.length - 1].push(shape.p); colors[colors.length - 1].push(r.color); positions[positions.length - 1].push(u); }
    // 轨迹的轨迹（轨迹旋转A.gsp：以轨迹为“被驱动对象”画出一族曲线）也逐个保留
    else if (shape && (shape.k === 'line' || shape.k === 'circle' || shape.k === 'arc' || shape.k === 'poly' || shape.k === 'disk' || shape.k === 'sector' || shape.k === 'paths' || shape.k === 'multi' || (shape.k === 'box' && shape.image))) {   // 图片的轨迹：每个样本位置各画一张（图片也能构造轨迹.gsp）
      items.push(shape);
      itemColors.push(r.color);
    }
    else if (paths[paths.length - 1].length) { paths.push([]); colors.push([]); positions.push([]); }
    if (r.status === 'missing' || r.status === 'unsupported') return MISSING;
  }
  if (items.length) return OK({ k: 'multi', items, ...(itemColors.some(Boolean) ? { colors: itemColors } : {}) });
  // 两个相邻样本之间若发生跳变，直接连线会穿过本不存在的轨迹。先找相对两侧
  // 突然变长的线段，再二分求值：连续的陡曲线最终会缩短，真正的跳变不会。
  // 原版自制夹具在横、纵方向每轴约 26 页面像素处断开；小跳变仍连接。
  const axisDistance = (a: Pt, b: Pt) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  const probe = (u: number): { p: Pt; color?: string } | undefined => {
    let driverValue: Result;
    if (parameter && drv.def.k === 'param') {
      const value = parameter.range[0] + (parameter.range[1] - parameter.range[0]) * u;
      driverValue = Number.isFinite(value) ? OK({ k: 'num', q: q(drv.def.unit === 'angle' ? value * 180 / Math.PI : value, drv.def.unit) }) : UNDEF;
    } else {
      const t = (lo + (hi - lo) * u) * (circleLike ? G.TAU : 1);
      const p = pathDef?.k === 'pcurve' ? evalPcurvePoint(pathDef, get, page, t) : pathPointAt(path, t, continuous);
      driverValue = p ? OK({ k: 'pt', p }) : UNDEF;
    }
    if (driverValue.status !== 'ok') return undefined;
    const values: Results = get === ctx.topGet ? new Map(results) : new Map();
    for (const x of chain) values.delete(x.id);
    values.set(d.driver, driverValue);
    const active = new Set<Id>();
    const probeGet: Get = id => {
      const cached = values.get(id); if (cached) return cached;
      if (get !== ctx.topGet && !driven.has(id)) { const r = get(id); values.set(id, r); return r; }
      const obj = byId(page, id); if (!obj) return MISSING;
      if (fixedLocus(obj)) return get(id);
      if (active.has(id)) return UNDEF;
      active.add(id);
      const image = obj.def.k === 'iterpt' ? byId(page, obj.def.img) : undefined;
      const r = image?.def.k === 'iterimg' && driven.has(image.id) && !values.has(image.id) && !ctx.posOverride?.has(image.id)
        ? lastPoint(image.def, probeGet, values)
        : sampledLocusEndpoint(obj, driven, probeGet, values, page, ctx) ?? ctx.compute(obj, probeGet, page, ctx, values);
      active.delete(id); values.set(id, r); return r;
    };
    const result = probeGet(d.out), shape = result.shape;
    return isPt(shape) && G.finite(shape.p) ? { p: shape.p, color: result.color } : undefined;
  };
  // 原版即使只存少量样本，也会把有定义的轨迹延伸到无定义区间的边界。
  // 对相邻的“有效/无定义”样本做二分，避免相切处出现明显缺口。
  let boundaryBudget = 64;
  for (let k = 0; k < paths.length && boundaryBudget; k++) {
    const path = paths[k], at = positions[k], c = colors[k];
    if (!path.length) continue;
    for (const start of [true, false]) {
      const end = start ? 0 : at.length - 1, inside = at[end];
      let outside = (Math.round(inside * total) + (start ? -1 : 1)) / total;
      if (outside < 0 || outside > 1 || probe(outside)) continue;
      boundaryBudget--;
      let valid = inside;
      for (let depth = 0; depth < 8; depth++) {
        const middle = (valid + outside) / 2, sample = probe(middle);
        if (!sample) { outside = middle; continue; }
        valid = middle;
        if (start) { path.unshift(sample.p); at.unshift(middle); c.unshift(sample.color); }
        else { path.push(sample.p); at.push(middle); c.push(sample.color); }
      }
      if (!boundaryBudget) break;
    }
  }
  for (let k = paths.length - 1; k >= 0; k--) {
    const path = paths[k], at = positions[k], c = colors[k], cuts: number[] = [];
    for (let i = 1; i < path.length; i++) {
      const gap = axisDistance(path[i - 1], path[i]);
      const before = i > 1 ? axisDistance(path[i - 2], path[i - 1]) : 0, after = i + 1 < path.length ? axisDistance(path[i], path[i + 1]) : 0;
      if (gap <= 26 || gap <= 3 * Math.max(before, after)) continue;
      let a = path[i - 1], b = path[i], ua = at[i - 1], ub = at[i], broken = false;
      for (let depth = 0; depth < 8; depth++) {
        const um = (ua + ub) / 2, m = probe(um)?.p;
        if (!m) { broken = true; break; }
        const left = axisDistance(a, m), right = axisDistance(m, b);
        if (Math.max(left, right) <= 26) break;
        if (left >= right) { b = m; ub = um; } else { a = m; ua = um; }
        if (depth === 7) broken = true;
      }
      if (broken) cuts.push(i);
    }
    for (let j = cuts.length - 1; j >= 0; j--) {
      const i = cuts[j];
      paths.splice(k + 1, 0, path.splice(i));
      colors.splice(k + 1, 0, c.splice(i));
    }
  }
  return paths.some(p => p.length > 1) ? OK({ k: 'paths', paths, ...(colors.some(p => p.some(Boolean)) ? { colors } : {}) }) : UNDEF;
}
