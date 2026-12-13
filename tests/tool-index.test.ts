import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const tools = join(root, 'tools');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const scripts = readdirSync(tools, { recursive: true, encoding: 'utf8' })
  .filter(file => /\.(?:m?ts|mjs|ps1|py)$/.test(file)).map(file => file.split(sep).join('/'));

it('工具索引收录各分类的实现，旧入口转到已收录的脚本', () => {
  const links = new Set([...read('tools/README.md').matchAll(/\]\(([^)]+)\)/g)].map(m => m[1]));
  const actual = new Set(scripts);
  for (const link of links) expect(actual.has(link), link).toBe(true);
  for (const path of scripts) {
    if (links.has(path)) continue;
    const redirect = read('tools/' + path).match(/^(?:export \* from|import) '\.\/([^']+)';$/m);
    expect(path, '请在 tools/README.md 中登记 ' + path).not.toContain('/');
    expect(redirect && links.has(redirect[1] + '.ts'), path).toBe(true);
  }
});

it('开发命令、文档与脚本引用的工具路径存在', () => {
  const known = new Set(scripts.map(file => 'tools/' + file));
  const docs = readdirSync(join(root, 'docs')).filter(file => file.endsWith('.md')).map(file => 'docs/' + file);
  const absent: string[] = [];
  for (const file of ['README.md', 'package.json', 'tools/README.md', ...docs, ...known]) {
    for (const [path] of read(file).matchAll(/(?<![\w-])tools[/\\][\w./\\-]+\.(?:ts|mjs|py|ps1)\b/g)) {
      if (!known.has(path.replaceAll('\\', '/'))) absent.push(file + ' → ' + path);
    }
  }
  expect(absent).toEqual([]);
});
