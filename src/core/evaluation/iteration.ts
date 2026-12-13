/** 迭代、随机映射、迭代象和迭代表，含末点快速求值。 */
import * as G from '../geom';
import {
  compileIterBody,
  iterFast,
  prepareFast,
  programValid,
  runFast,
  runFastPointInto,
  runFastStep,
  type FastProgram,
} from '../iterfast';
import { byId, type Def, type Id, type Page } from '../model';
import type { Evaluation, IterCache, IterDef, IterState } from './context';
import { pathPointAt } from './path';
import { MISSING, OK, plainOf, sh, UNDEF, type Get, type Result, type Results, type Shape } from './values';

/** 迭代的次数上限和状态总数上限：防止深度很大时卡死（原版也有上限，具体数值未知）。 */
// 原版样例 example-36.gsp 以参数 n=120 迭代 119 次，原版绘图区画出全部 119 个矩形，所以次数不能只到 20。
// 单映射层数上限与多映射状态总数上限分开配置；当前都取 10 万。层数上限 10 万（1261/1262 要求 95000、100000 层）；状态总数上限 10 万。第十七轮用整库截图对照定的：
// 1203（5 映射 7 层，共 97,656 个状态）原版画全，旧上限 6 万只画出 58% 的墨量（0.59 → 0.998）；1130（4 映射 8 层，87,381 个）也画全；
// 1135（5 映射 10 层）原版必有上限：6 万墨量 17004、10 万 17494、25 万 18802，原版 18100。放宽到 25 万会让 1135 的求值从 1.3 秒涨到 7 秒，所以取 10 万。
// 此前说的“放宽会栈溢出”出在 shown.push(...states) 的参数展开，已改成逐个追加。
export const ITER_MAX_DEPTH = 100000;
export const ITER_MAX_MULTI_STATES = 100000;

/** 原版在超限时显示最后一个完整层，不画下一层的一部分。 */
function iterationDepth(requested: number, branches: number): number {
  const depth = Math.max(0, Math.min(ITER_MAX_DEPTH, Math.floor(requested + 1e-9)));
  if (branches <= 1) return depth;
  let size = 1, total = 0;
  for (let level = 0; level < depth; level++) {
    size *= branches;
    total += size;
    if (total > ITER_MAX_MULTI_STATES) return level;
  }
  return depth;
}

function sameIterationValue(a: Result, b: Result): boolean {
  if (a === b) return true;
  if (a.status !== b.status || a.color !== b.color) return false;
  const x = a.shape, y = b.shape;
  if (x?.k === 'pt' && y?.k === 'pt') return Object.is(x.p.x, y.p.x) && Object.is(x.p.y, y.p.y);
  return x?.k === 'num' && y?.k === 'num' && x.q.u === y.q.u && Object.is(x.q.v, y.q.v);
}

/** 在某个状态（前像的取值）下求任意对象的值：前像用状态里的值，body 里的对象重新算，其余对象沿用原值。 */
export function underState(d: IterDef, state: IterState, get: Get, page: Page, ctx: Evaluation, results: Results): Get {
  const cached = ctx.iterCache.getters.get(state);
  if (cached) return cached;
  let plan = ctx.iterCache.plans.get(d);
  if (!plan) {
    plan = { body: new Set(d.body), pre: new Map(d.pre.map((id, i) => [id, i])) };
    // 普通课件的 ID 很密集；过大、负数或非整数 ID 继续使用 Map，避免为稀疏 ID 分配大数组。
    let maxId = -1, compact = true;
    for (const id of [...d.pre, ...d.body]) {
      if (!Number.isSafeInteger(id) || id < 0) { compact = false; break; }
      maxId = Math.max(maxId, id);
    }
    if (compact && maxId <= Math.max(1024, (d.pre.length + d.body.length) * 16) && maxId <= 100000) {
      const pre = new Int32Array(maxId + 1).fill(-1), body = new Int32Array(maxId + 1).fill(-1);
      d.pre.forEach((id, i) => { pre[id] = i; });
      d.body.forEach((id, i) => { body[id] = i; });
      plan.dense = { pre, body };
    }
    ctx.iterCache.plans.set(d, plan);
  }
  const { body, pre } = plan;
  const dense = plan.dense, memo = dense ? undefined : new Map<Id, Result>(), slots: Result[] = [];
  const evaluate: Get = dense ? id => {
    const i = dense.pre[id];
    if (i >= 0 && state[i]) return state[i];
    const slot = dense.body[id];
    if (!(slot >= 0)) return get(id);
    const m = slots[slot]; if (m) return m;
    const ob = byId(page, id); if (!ob) return MISSING;
    slots[slot] = UNDEF;
    const r = ctx.compute(ob, g, page, ctx, results);
    slots[slot] = r;
    return r;
  } : id => {
    const i = pre.get(id);
    if (i !== undefined && state[i]) return state[i];
    if (!body.has(id)) return get(id);
    const m = memo!.get(id); if (m) return m;
    const ob = byId(page, id); if (!ob) return MISSING;
    // 暂存无定义以打断循环依赖。
    memo!.set(id, UNDEF);
    const r = ctx.compute(ob, g, page, ctx, results);
    memo!.set(id, r);
    return r;
  };
  const samples = state.randomPoints;
  const sampled = samples && new Map<Id, Result>();
  const g: Get = samples && sampled ? id => {
    const u = samples.get(id);
    if (u === undefined) return evaluate(id);
    const prior = sampled.get(id);
    if (prior) return prior;
    sampled.set(id, UNDEF);
    const point = byId(page, id)?.def;
    const r = point?.k === 'onpath' ? randomPathPoint(sh(g, point.path), u) : UNDEF;
    sampled.set(id, r);
    return r;
  } : evaluate;
  ctx.iterCache.getters.set(state, g);
  return g;
}

/** 随机取点的参数范围：圆取整圈，直线取 [-3,3]、射线/线段取 [0,3]/[0,1]。 */
function randomPathPoint(path: Shape | undefined, u: number): Result {
  if (!path) return UNDEF;
  const circle = path.k === 'circle' || path.k === 'disk';
  // 原版实测（第四十轮，300 层随机迭代的截图）：线段 [0,1]，射线 [0,2]，直线 [-1,2]（以定义两点为 0 和 1）
  const lo = path.k === 'line' && path.s.ext === 'line' ? -1 : 0;
  const hi = path.k === 'line' && path.s.ext !== 'segment' ? 2 : 1;
  const p = pathPointAt(path, circle ? u * G.TAU : lo + (hi - lo) * u);
  return p ? OK({ k: 'pt', p }) : UNDEF;
}

/** 原版先求上一层的映射值，再为当前层的目标对象分配路径参数。 */
function evalRandomIteration(d: IterDef, pre: Result[], depth: number, get: Get, page: Page, ctx: Evaluation, results: Results): Result {
  const targets = d.maps.flat().filter(id => byId(page, id)?.def.k === 'onpath');
  let seed = (d.salt ?? 0x2f5f5538) >>> 0;
  const rnd = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return ((seed >>> 16) & 32767) / 32767;
  };
  const nextState = (map: Id[], prev: Get): IterState | undefined => {
    const state: IterState = map.map(prev);
    if (targets.length) {
      // 即使同一个目标出现在多个映射，每次出现也会消耗一个随机数。
      const samples = new Map(targets.map(id => [id, rnd()]));
      state.randomPoints = samples;
      const evaluate = underState(d, state, get, page, ctx, results);
      d.pre.forEach((id, i) => { if (samples.has(id)) state[i] = evaluate(id); });
    }
    return state.every(r => r.status === 'ok' && r.shape) ? state : undefined;
  };
  const states: Result[][] = [];
  if (d.maps.length === 1) {
    const chain = [pre];
    for (let level = 1; level <= depth; level++) {
      const previous = underState(d, chain[chain.length - 1], get, page, ctx, results);
      const s = nextState(d.maps[0], previous);
      if (!s) break;
      chain.push(s);
      if (!d.finalOnly || level === depth) states.push(s);
    }
    return OK({ k: 'iter', states, chain, layers: { first: d.finalOnly ? depth : 1 }, ...(depth === 0 ? { zeroDepth: true as const } : {}) });
  }
  // 多映射在开始下一条分支前先展开本分支。完整层数上限也限制了这里的递归深度。
  const levels = Array.from({ length: depth }, (): Result[][] => []);
  const visit = (prev: IterState, level: number) => {
    if (level >= depth) return;
    const g = underState(d, prev, get, page, ctx, results);
    for (const map of d.maps) {
      const s = nextState(map, g);
      if (!s) continue;
      if (!d.finalOnly || level + 1 === depth) levels[level].push(s);
      visit(s, level + 1);
    }
  };
  visit(pre, 0);
  const starts: { depth: number; index: number }[] = [];
  let index = 0;
  levels.forEach((row, level) => { if (row.length) starts.push({ depth: level + 1, index }); index += row.length; });
  return OK({ k: 'iter', states: levels.flat(), layers: { starts }, ...(depth === 0 ? { zeroDepth: true as const } : {}) });
}

/** 求值 iterate：逐层把前像换成映射的初象，记下要显示的各层状态；每个迭代象再在这些状态下求自己的原象。 */
export function evalIterate(d: IterDef, get: Get, page: Page, ctx: Evaluation, results: Results): Result {
  const dv = 'param' in d.depth ? plainOf(get, d.depth.param) : d.depth.fixed;
  if (dv === undefined || !Number.isFinite(dv)) return UNDEF;
  const depth = iterationDepth(dv, d.maps.length);
  const pre = d.pre.map(id => get(id));
  const bad = pre.find(r => r.status !== 'ok' || !r.shape);
  if (bad) return bad.status === 'missing' || bad.status === 'unsupported' ? MISSING : UNDEF;
  if (d.random && !d.legacyRandom) return evalRandomIteration(d, pre, depth, get, page, ctx, results);

  // 多映射的点型迭代也可按数组槽位执行映射，避免每个状态都建立通用 Get 闭包和临时 Map。
  // 仅在完整映射程序均可编译、所有外部依赖有效时启用；任一步不适用就从初始状态回退下方通用实现。
  if (d.maps.length > 1 && !d.random && iterFast.enabled && !ctx.posOverride?.size) {
    const program = fastProgramOf(d, page, ctx.iterCache);
    if (program?.multi?.length === d.maps.length) {
      const bases = program.multi.map(p => prepareFast(p, get));
      if (bases.every((b): b is Float64Array => !!b)) {
        const starts: { depth: number; index: number }[] = [];
        // 最常见的几何 IFS：单个点前像、各映射都产生一个点。状态展开只存平坦坐标，
        // 避免每个候选状态都创建 Result[] 和 Result；仅对最终需要展示的层建立对象。
        if (pre.length === 1 && pre[0].shape?.k === 'pt' && program.multi.every(p => p.pre.length === 1 && p.pre[0].kind === 'pt')) {
          let coords = new Float64Array([pre[0].shape.p.x, pre[0].shape.p.y]), total = 0, capped = false, supported = true;
          const shown: Result[][] = [];
          for (let level = 0; level <= depth && coords.length; level++) {
            const shouldShow = level >= 1 && (!d.finalOnly || level === depth || capped);
            if (shouldShow) {
              starts.push({ depth: level, index: shown.length });
              for (let i = 0; i < coords.length; i += 2)
                shown.push([{ shape: { k: 'pt', p: { x: coords[i], y: coords[i + 1] } }, status: 'ok' } as Result]);
            }
            if (level === depth || capped) break;
            const capacity = Math.min(coords.length / 2 * program.multi.length, ITER_MAX_MULTI_STATES - total);
            const next = new Float64Array(capacity * 2); let written = 0;
            outer: for (let i = 0; i < coords.length; i += 2) for (let m = 0; m < program.multi.length; m++) {
              if (!runFastPointInto(program.multi[m], bases[m], coords[i], coords[i + 1], next, written * 2)) { supported = false; break outer; }
              written++; if (++total >= ITER_MAX_MULTI_STATES) { capped = true; break outer; }
            }
            if (!supported) break;
            coords = written === capacity ? next : next.slice(0, written * 2);
          }
          if (supported) return OK({ k: 'iter', states: shown, layers: { starts }, ...(depth === 0 ? { zeroDepth: true as const } : {}) });
        }
        starts.length = 0;
        let states: Result[][] = [pre], total = 0, capped = false;
        const shown: Result[][] = [];
        let supported = true;
        for (let level = 0; level <= depth && states.length; level++) {
          if (level >= 1 && (!d.finalOnly || level === depth || capped)) {
            starts.push({ depth: level, index: shown.length });
            for (const st of states) shown.push(st);
          }
          if (level === depth || capped) break;
          const next: Result[][] = [];
          outer: for (const st of states) for (let m = 0; m < program.multi.length; m++) {
            const ns = runFastStep(program.multi[m], bases[m], st);
            if (!ns) { supported = false; break outer; }
            next.push(ns);
            if (++total >= ITER_MAX_MULTI_STATES) { capped = true; break outer; }
          }
          if (!supported) break;
          states = next;
        }
        if (supported) return OK({ k: 'iter', states: shown, layers: { starts }, ...(depth === 0 ? { zeroDepth: true as const } : {}) });
      }
    }
  }

  let states: Result[][] = [pre], total = 0, capped = false;
  const shown: Result[][] = [], chain: Result[][] = [], starts: { depth: number; index: number }[] = [];
  // 已用原版核验的独立初象先取给定位置，后续每条映射在自己的路径上选点（单原象与多原象均成立）。
  const independentImages = d.random && d.pre.length >= 1 && d.maps.every(map => map.length === d.pre.length && map.every(id => {
    const def = byId(page, id)?.def;
    return !d.pre.includes(id) && !d.body.includes(id) && (def?.k === 'onpath' || def?.k === 'free');
  }));
  const randomPaths = independentImages ? new Map(d.maps.map(map => [map, map.map(id => {
    const def = byId(page, id)?.def;
    return def?.k === 'onpath' ? def.path : undefined;
  })])) : undefined;
  // 多原象、依赖型和自映射保留随状态移动原象的行为，覆盖投针及已有随机分形课件。
  const sourcePaths = d.random && !independentImages ? d.pre.map((id, i) => {
    const pre = byId(page, id)?.def, first = byId(page, d.maps[0]?.[i])?.def;
    const pathId = pre?.k === 'onpath' ? pre.path : first?.k === 'onpath' ? first.path : undefined;
    if (pathId === undefined) return undefined;
    const path = sh(get, pathId);
    return path ? { pathId, path, live: d.pre.includes(pathId) || d.body.includes(pathId) } : undefined;
  }) : undefined;
  let seed = (d.salt ?? 0x2f5f5538) >>> 0;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let level = 0; level <= depth && states.length; level++) {
    if (d.maps.length === 1 && states.length === 1) chain.push(states[0]);
    // 逐个追加：一层的状态可达数万个，参数展开会让调用栈溢出（1135 放宽状态上限时的栈溢出就出在这里）。
    if (level >= 1 && (!d.finalOnly || level === depth || capped)) {
      if (d.maps.length !== 1 || d.finalOnly) starts.push({ depth: level, index: shown.length });
      for (const st of states) shown.push(st);
    }
    if (level === depth || capped) break;
    const next: Result[][] = [];
    outer: for (const st of states) {
      const g = underState(d, st, get, page, ctx, results);
      for (const mp of d.maps) {
        const ns: Result[] = [];
        for (let i = 0; i < mp.length; i++) {
          const pathId = level > 0 ? randomPaths?.get(mp)?.[i] : undefined;
          const source = sourcePaths?.[i];
          if (pathId === undefined && !source) { ns.push(g(mp[i])); continue; }
          let path = pathId !== undefined ? sh(g, pathId) : source?.path;
          if (source?.live) {
            const partial = st.map((r, j) => j < i && sourcePaths?.[j] ? ns[j] : r);
            path = sh(underState(d, partial, get, page, ctx, results), source.pathId) ?? path;
          }
          if (!path) { ns.push(UNDEF); continue; }
          ns.push(randomPathPoint(path, rnd()));
        }
        if (ns.every(r => r.status === 'ok' && r.shape)) { next.push(ns); if (++total >= ITER_MAX_MULTI_STATES) { capped = true; break outer; } }
      }
    }
    const current = states[0];
    if (!d.random && d.maps.length === 1 && next.length === 1 && current.length === next[0].length
        && next[0].every((value, i) => sameIterationValue(value, current[i]))) {
      // 确定性的映射已到不动点。共用本层求值，但每个序号仍须出现在状态链和数据表中。
      for (let i = level + 1; i <= depth; i++) {
        chain.push(current);
        if (!d.finalOnly || i === depth) {
          if (d.finalOnly) starts.push({ depth: i, index: shown.length });
          shown.push(current);
        }
      }
      break;
    }
    states = next;
  }
  const layers = d.maps.length === 1 && !d.finalOnly ? { first: 1 } : { starts };
  return OK({ k: 'iter', states: shown, layers, ...(d.maps.length === 1 ? { chain } : {}), ...(depth === 0 ? { zeroDepth: true as const } : {}) });
}

/** 迭代数据表：每一层状态一行，[序号, 各数值初象的值]。 */
export function evalIterTable(d: Extract<Def, { k: 'itertable' }>, get: Get, page: Page, ctx: Evaluation, results: Results): Result {
  const it = get(d.iter), s = it.shape, io = byId(page, d.iter);
  if (s?.k !== 'iter' || !s.chain || io?.def.k !== 'iterate') return it.status === 'missing' ? MISSING : UNDEF;
  const rows = s.chain.map((st, k) => { const g = underState(io.def as IterDef, st, get, page, ctx, results); return [k, ...d.cols.map(c => { const r = g(c).shape; return r?.k === 'num' ? r.q.v : NaN; })]; });
  return OK({ k: 'table', cols: [{ name: '', unit: 'none' }, ...d.cols.map(() => ({ name: '', unit: 'none' }))], rows, intFirst: true });
}

/** 迭代象：迭代 iter 的每个显示状态下，src 的值。 */
export function evalIterImage(d: Extract<Def, { k: 'iterimg' }>, get: Get, page: Page, ctx: Evaluation, results: Results): Result {
  const it = get(d.iter), s = it.shape, io = byId(page, d.iter);
  if (s?.k !== 'iter' || io?.def.k !== 'iterate') return it.status === 'missing' ? MISSING : UNDEF;
  const source = byId(page, d.src)?.def, items: Shape[] = [], colors: (string | undefined)[] = [];
  const iter = io.def;
  // 同一批状态经常还要计算数个点型迭代象。复用映射程序，避免对每个点再次展开几何依赖。
  if (iterFast.enabled && !ctx.posOverride?.size && iter.maps.length > 1 && iter.pre.length === 1 && s.states.length) {
    const mapIndex = iter.maps.findIndex(map => map.length === 1 && map[0] === d.src);
    const program = mapIndex >= 0 ? fastProgramOf(iter, page, ctx.iterCache)?.multi?.[mapIndex] : undefined;
    if (program?.pre[0]?.kind === 'pt') {
      const workspace = prepareFast(program, get);
      if (workspace) {
        const coord = new Float64Array(2);
        const points: Shape[] = new Array(s.states.length);
        let count = 0;
        for (const state of s.states) {
          const input = state[0]?.shape;
          if (input?.k !== 'pt' || !runFastPointInto(program, workspace, input.p.x, input.p.y, coord, 0)) break;
          points[count++] = { k: 'pt', p: { x: coord[0], y: coord[1] } };
        }
        if (count === points.length) return OK({ k: 'multi', items: points });
      }
    }
  }
  let stateIndices: number[] | undefined;
  for (const [index, st] of s.states.entries()) {
    const valueAt = underState(io.def, st, get, page, ctx, results);
    const r = valueAt(d.src);
    if (r.status !== 'ok' || !r.shape || r.shape.k === 'num') continue;
    if (index !== items.length && !stateIndices) stateIndices = Array.from({ length: items.length }, (_, i) => i);
    stateIndices?.push(index);
    if (r.shape.k === 'box' && source?.k === 'text' && source.refs?.length) {
      const textValues = source.refs.map(id => {
        const shape = valueAt(id).shape;
        return shape?.k === 'num' || shape?.k === 'coords' ? shape : undefined;
      });
      items.push({ ...r.shape, textValues });
    } else items.push(r.shape);
    colors.push(r.color);
  }
  // 迭代 0 次时迭代象是有定义的空集合：什么也不画（0867 的 0 层方块），但取迭代点时仍落在原象上（0617）。
  return items.length ? OK({ k: 'multi', items, ...(colors.some(Boolean) ? { colors } : {}), ...(stateIndices ? { stateIndices } : {}) }) : s.zeroDepth ? OK({ k: 'multi', items: [] }) : UNDEF;
}

/** 只读取迭代象的最后一个可显示对象，结果与先展开整个迭代象再取末尾一致。 */
export function evalLastIterPoint(d: Extract<Def, { k: 'iterimg' }>, get: Get, page: Page, ctx: Evaluation, results: Results): Result {
  const it = get(d.iter), io = byId(page, d.iter);
  if (it.shape?.k !== 'iter' || io?.def.k !== 'iterate') return UNDEF;
  const states = it.shape.states;
  for (let i = states.length - 1; i >= 0; i--) {
    const r = underState(io.def, states[i], get, page, ctx, results)(d.src);
    if (r.status !== 'ok' || !r.shape || r.shape.k === 'num') continue;
    return r.shape.k === 'pt' ? OK(r.shape) : UNDEF;
  }
  return UNDEF;
}

/** 数值快路径程序：编译结果按迭代定义缓存，迭代体里任何对象的定义被替换就重新编译；编译不了的本次求值内不再尝试。 */
const fastPrograms = new WeakMap<IterDef, FastProgram>();
function fastProgramOf(iter: IterDef, page: Page, iterCache: IterCache): FastProgram | undefined {
  if (iterCache.noFast.has(iter)) return undefined;
  let program = fastPrograms.get(iter);
  if (program && !programValid(program, page)) program = undefined;
  if (!program) {
    program = compileIterBody(iter, page);
    if (!program) { iterCache.noFast.add(iter); return undefined; }
    fastPrograms.set(iter, program);
  }
  return program;
}

/** 单映射迭代的数组式查表：对象 id 都是小整数，用数组代替 Map/Set，每层用代数戳代替 memo.clear()。 */
interface IterTables { size: number; pre: Int32Array; body: Uint8Array }
const iterTables = new WeakMap<IterDef, IterTables>();
function tablesOf(iter: IterDef): IterTables {
  let t = iterTables.get(iter);
  if (!t) {
    let size = 0;
    for (const id of iter.pre) size = Math.max(size, id + 1);
    for (const id of iter.body) size = Math.max(size, id + 1);
    const pre = new Int32Array(size).fill(-1), body = new Uint8Array(size);
    iter.pre.forEach((id, i) => { pre[id] = i; });   // 同一 id 重复出现时以后者为准，与原来的 Map 构造一致
    for (const id of iter.body) body[id] = 1;
    iterTables.set(iter, t = { size, pre, body });
  }
  return t;
}

/** 轨迹只需要单映射迭代象的末点时，复用状态求值器，避免每层保存闭包及缓存。
 * lastOnly 给出时只留末状态（读取这个迭代的只有这些源对象的迭代象）；其中任何一个在末状态上求不出末点时回到完整保留重来，结果与完整展开一致。 */
export function evalSingleMapLastIterPoint(d: Extract<Def, { k: 'iterimg' }>, iter: IterDef, get: Get, page: Page, ctx: Evaluation, results: Results,
  cacheIteration: (r: Result) => void, lastOnly?: Id[]): Result {
  const retainAll = !lastOnly;
  const dv = 'param' in iter.depth ? plainOf(get, iter.depth.param) : iter.depth.fixed;
  if (dv === undefined || !Number.isFinite(dv)) return UNDEF;
  const depth = Math.max(0, Math.min(ITER_MAX_DEPTH, Math.floor(dv + 1e-9)));
  let state = iter.pre.map(id => get(id));
  if (state.some(r => r.status !== 'ok' || !r.shape)) return UNDEF;
  if (depth === 0) {   // 迭代 0 次：迭代点就是原象本身（与 iterpt 一致）
    const r = underState(iter, state, get, page, ctx, results)(d.src);
    return r.shape?.k === 'pt' ? OK(r.shape) : UNDEF;
  }
  const { size, pre, body } = tablesOf(iter);
  const memoGen = new Int32Array(size), memoVal: Result[] = new Array(size);
  let gen = 1;
  const g: Get = id => {
    if (id >= 0 && id < size) {
      const i = pre[id];
      if (i >= 0 && state[i]) return state[i];
      if (body[id] === 0) return get(id);
      if (memoGen[id] === gen) { const cached = memoVal[id]; if (cached) return cached; }
      const ob = byId(page, id); if (!ob) return MISSING;
      memoGen[id] = gen; memoVal[id] = UNDEF;
      const r = ctx.compute(ob, g, page, ctx, results);
      memoGen[id] = gen; memoVal[id] = r;
      return r;
    }
    return get(id);
  };
  const map = iter.maps[0], width = map.length;
  const shown: Result[][] = [], chain: Result[][] = retainAll ? [state] : [];
  // 不保留各层状态时，两块缓冲交替使用；失败的一层写在另一块里，不破坏当前状态。
  let spare: Result[] | undefined = retainAll ? undefined : new Array<Result>(width);
  let level = 0;
  // 数值快路径：只在不需要保留各层状态时使用；中途任何不寻常的情形都退回下面的通用循环继续。
  if (!retainAll && iterFast.enabled && !ctx.posOverride?.size) {
    const program = fastProgramOf(iter, page, ctx.iterCache);
    if (program) {
      const run = runFast(program, get, state, depth);
      if (run.levels > 0) { level = run.levels; state = run.state; }
    }
  }
  for (; level < depth && level < ITER_MAX_DEPTH;) {
    gen++;
    const next: Result[] = spare ?? new Array<Result>(width);
    let bad = false;
    for (let i = 0; i < width; i++) { const r = g(map[i]); next[i] = r; if (r.status !== 'ok' || !r.shape) bad = true; }
    if (bad) break;
    if (!retainAll) spare = state;
    state = next; level++;
    if (retainAll) { chain.push(state); if (!iter.finalOnly) shown.push(state); }
  }
  if (retainAll) {
    if (iter.finalOnly && level === depth) shown.push(state);
  } else if (iter.finalOnly ? level === depth : level >= 1) shown.push(state);
  if (lastOnly && !iter.finalOnly && shown.length) {
    // 末状态求不出末点时，要往前找前一层：回到完整保留的做法。
    for (const src of lastOnly) {
      gen++;
      const r = g(src);
      if (r.status !== 'ok' || !r.shape || r.shape.k === 'num') return evalSingleMapLastIterPoint(d, iter, get, page, ctx, results, cacheIteration);
    }
  }
  const first = retainAll && !iter.finalOnly ? 1 : level;
  cacheIteration(OK({ k: 'iter', states: shown, layers: { first }, ...(retainAll ? { chain } : {}), ...(depth === 0 ? { zeroDepth: true as const } : {}) }));
  for (let i = shown.length - 1; i >= 0; i--) {
    state = shown[i]; gen++;
    const r = g(d.src);
    if (r.status !== 'ok' || !r.shape || r.shape.k === 'num') continue;
    return r.shape.k === 'pt' ? OK(r.shape) : UNDEF;
  }
  return UNDEF;
}
