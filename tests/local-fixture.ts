import { existsSync } from 'node:fs';

/** 默认组不访问仓库外的资料。显式要求完整对照时，缺少夹具必须失败。 */
export function localFixture(path: string): boolean {
  if (import.meta.env.MODE !== 'compatibility') return false;
  if (!existsSync(path)) throw Error('本机兼容性对照缺少夹具 ' + path);
  return true;
}
