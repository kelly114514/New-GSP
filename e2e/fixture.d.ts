import type { App } from '../src/app';

declare global {
  interface Window {
    // 旧用例会临时构造局部文档和替换 Store 方法。只在这层保留动态类型。
    __app: App & { active: { store: any }; testOpenedUrls?: string[] };
  }
}
