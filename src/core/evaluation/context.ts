/** 一次页面求值独占的缓存和递归入口，不存入文档或传给工作线程。 */
import type { EvalEnv } from '../expr';
import type { Def, Id, Obj, Page } from '../model';
import type { EvalCtx, Get, Result, Results } from './values';

interface LocusShare { table: (Result[] | undefined)[]; fixed: (Result | undefined)[]; driven: boolean[] }
export interface Evaluation extends EvalCtx {
  /** 本次页面求值的顶层取值函数。迭代状态或外层轨迹样本下求值的轨迹，输入随状态变化，不能共用表。 */
  topGet?: Get;
  reversedAxisPaths: Set<Id>;
  locusShare: Map<string, LocusShare>;
  iterCache: IterCache;
  compute: (object: Obj, get: Get, page: Page, ctx: Evaluation, results: Results) => Result;
}
export type IterDef = Extract<Def, { k: 'iterate' }>;
export type IterState = Result[] & { randomPoints?: ReadonlyMap<Id, number> };

interface IterPlan {
  body: Set<Id>;
  pre: Map<Id, number>;
  dense?: { pre: Int32Array; body: Int32Array };
}
export interface IterCache {
  getters: WeakMap<Result[], Get>;
  plans: WeakMap<IterDef, IterPlan>;
  calculations: WeakMap<Get, { page: Page; env: EvalEnv }>;
  noFast: WeakSet<IterDef>;
}
