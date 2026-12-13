import { defineConfig } from 'vitest/config';
import { existsSync } from 'node:fs';

const menuSuites = ['tests/scenes.test.ts', 'tests/context-menu-availability.test.ts'];
const inputs = [
  '../reference/spec/menus.json', '../sketchpad5/Tool Folder', '../sketchpad5/Samples',
  ...['scenes-points.json', 'scenes-verified.json', 'scenes-more.json', 'menu-availability-probes.json',
    'context-menus.json', 'context-menus-more.json', 'context-menus-real.json',
    'fixtures-v2', 'fixtures-v3', 'fixtures-v4', 'fixtures-p1', 'interop-evidence',
  ].map(name => '../reference/raw/runtime/' + name),
];

export default defineConfig(({ mode }) => {
  const full = mode === 'compatibility';
  if (full) {
    const missing = inputs.filter(file => !existsSync(file));
    if (missing.length) throw Error('本机兼容性对照缺少以下输入，不能作为完整回归。仅运行独立测试请用 npm test。\n' + missing.join('\n'));
  }
  return { test: { include: ['tests/**/*.test.ts'], exclude: full ? [] : menuSuites } };
});
