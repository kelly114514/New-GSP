/** 协议结果的限制按最终 UTF-8 字节数计算，中文与转义字符也计入。 */
export const textBudget = 24 * 1024;
const encoder = new TextEncoder();
export const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

export class AgentError extends Error {
  constructor(readonly code: string, message: string, readonly detail?: object) { super(message); }
}

export type Parameters = Record<string, unknown>;

export function dict(value: unknown, field = 'params'): Parameters {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(field, '应为对象');
  return value as Parameters;
}

export function string(value: unknown, field: string, max = 4096): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) invalid(field, `应为长度 1–${max} 的字符串`);
  return value;
}

export function number(value: unknown, field: string, min: number, max: number, integral = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integral && !Number.isInteger(value))) {
    invalid(field, `应为 ${min}–${max} 的有限${integral ? '整数' : '数值'}`);
  }
  return value;
}

export function invalid(field: string, reason: string): never { throw new AgentError('invalid_params', `${field} ${reason}`); }

export function fieldProjection<T extends object>(value: unknown, allowed: readonly (keyof T & string)[]) {
  if (value === undefined) return (item: T) => item;
  if (!Array.isArray(value) || value.length === 0 || value.length > allowed.length || value.some(field => !allowed.includes(field))) {
    invalid('fields', `可选字段为 ${allowed.join('、')}`);
  }
  const fields = new Set<keyof T & string>(value);
  return (item: T) => Object.fromEntries([...fields].map(field => [field, item[field]]));
}

export function reply(result: unknown) { return { ok: true, result }; }

export function failure(err: unknown) {
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
  return { ok: false, error: err instanceof AgentError ? { code: err.code, message, detail: err.detail } : { code: 'operation_failed', message } };
}

interface ListPage { items: unknown[]; offset: number; next?: number; omitted?: number }

export function paginate<T>(values: Iterable<T>, params: Parameters, project: (value: T, index: number) => object): ListPage {
  const offset = params.offset === undefined ? 0 : number(params.offset, 'offset', 0, Number.MAX_SAFE_INTEGER, true);
  const limit = params.limit === undefined ? 20 : number(params.limit, 'limit', 1, 100, true);
  const items: unknown[] = [];
  let index = -1, itemBytes = 0, omitted = 0;
  for (const value of values) {
    if (++index < offset) continue;
    if (items.length + omitted >= limit) return { items, offset, next: index, omitted };
    const item = project(value, index);
    const size = bytes(item) + 1;
    if (size > textBudget - 512) { omitted++; continue; }
    if (itemBytes + size > textBudget - 512) return { items, offset, next: index, omitted };
    items.push(item);
    itemBytes += size;
  }
  return { items, offset, omitted };
}
