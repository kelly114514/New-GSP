/** 整页、目标及增量重算。每次调用创建独立的求值上下文。 */
import { setRadianMode } from '../expr';
import { descendants, type Id, type Page } from '../model';
import type { Evaluation } from './context';
import { evalObject } from './object';
import { MISSING, parentsMemo, SKIPPED_LOCUS, UNDEF, type EvalCtx, type Result, type Results } from './values';

export function evaluatePage(page: Page, changed?: Iterable<Id>, prev?: Results, ctx: EvalCtx = {}): Results {
  return evaluateScoped(page, changed, prev, ctx);
}

/** 仅计算指定对象及其递归依赖；用于读取时恢复附着文字的相对位置。 */
export function evaluateTargets(page: Page, targets: Iterable<Id>, ctx: EvalCtx = {}): Results {
  return evaluateScoped(page, undefined, undefined, ctx, targets);
}

function evaluateScoped(page: Page, changed: Iterable<Id> | undefined, prev: Results | undefined, ctx: EvalCtx, targets?: Iterable<Id>): Results {
  const reversedAxisPaths = new Set<Id>();
  const session: Evaluation = {
    ...ctx, compute: evalObject, reversedAxisPaths, locusShare: new Map(),
    iterCache: { getters: new WeakMap(), plans: new WeakMap(), calculations: new WeakMap(), noFast: new WeakSet() },
  };
  const derivedLines = new Map<Id, Id[]>();
  for (const { id, def } of page.objects) {
    if (def.k === 'sys') reversedAxisPaths.add(def.axisY);
    else if (def.k === 'axis-line' && def.axis === 'y') reversedAxisPaths.add(id);
    else if (def.k === 'parallel' || def.k === 'perp') {
      const children = derivedLines.get(def.line);
      if (children) children.push(id);
      else derivedLines.set(def.line, [id]);
    }
  }
  // Set 会遍历新加入的派生线。撤消重排后，仍按依赖传递参照线的路径方向。
  for (const parent of reversedAxisPaths) for (const child of derivedLines.get(parent) ?? []) reversedAxisPaths.add(child);
  const outerRad = setRadianMode(ctx.angleUnit === 'rad');
  try { return evaluatePageInner(page, changed, prev, session, targets); }
  finally { setRadianMode(outerRad); }
}
function evaluatePageInner(page: Page, changed: Iterable<Id> | undefined, prev: Results | undefined, ctx: Evaluation, targets?: Iterable<Id>): Results {
  const map = new Map(page.objects.map(o => [o.id, o]));
  // changed 可能是一次性迭代器（如 Map.keys()），先展开，否则算后代时已经读空。
  const changedIds = changed && [...changed];
  const dirty = changedIds && prev ? new Set<Id>([...changedIds, ...descendants(page, changedIds)]) : undefined;
  const results: Results = prev && dirty ? new Map(prev) : new Map();
  const visiting = new Set<Id>();
  const get = (id: Id): Result => {
    const cached = results.get(id);
    if (cached && cached !== SKIPPED_LOCUS && !dirty?.has(id)) return cached;
    const o = map.get(id);
    if (!o) return MISSING;
    if (visiting.has(id)) return UNDEF;
    visiting.add(id);
    const r = evalObject(o, get, page, ctx, results);
    visiting.delete(id);
    dirty?.delete(id);
    results.set(id, r);
    return r;
  };
  ctx.topGet = get;
  if (targets !== undefined) { for (const id of targets) get(id); return results; }
  // 隐藏且没有子对象的轨迹不必取样：它不显示，也没有别的对象用它（显示时会重新求值）。
  // 椭圆滚动全解.gsp 第 1 页的隐藏轨迹每个样本都要做 49 层迭代，取样一次要好几秒。
  let parentIds: Set<Id> | undefined;
  for (const o of page.objects) {
    if (o.hidden && o.def.k === 'locus' && (!dirty || dirty.has(o.id) || !results.has(o.id) || results.get(o.id) === SKIPPED_LOCUS)) {
      parentIds ??= new Set(page.objects.flatMap(x => parentsMemo(x.def)));
      if (!parentIds.has(o.id)) { results.set(o.id, SKIPPED_LOCUS); dirty?.delete(o.id); continue; }
    }
    get(o.id);
  }
  return results;
}
