// package.json 是发布版本的唯一输入。默认只读校验，--sync 显式同步派生文件。
import { readFileSync, writeFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const { version } = JSON.parse(read('package.json'));
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version)) {
  throw Error('package.json 缺少有效的发布版本号');
}
const rules = [
  ['package-lock.json', [/^(\s*"version": ")[^"]+/m, /("packages":\s*\{\s*"":\s*\{\s*"name": "new-gsp",\s*"version": ")[^"]+/]],
  ['src-tauri/tauri.conf.json', [/^(\s*"version": ")[^"]+/m]],
  ['src-tauri/Cargo.toml', [/(\[package\]\s*name = "new-gsp"\s*version = ")[^"]+/]],
  ['src-tauri/Cargo.lock', [/(\[\[package\]\]\s*name = "new-gsp"\s*version = ")[^"]+/]],
  ['README.md', [/^(# 新版（)[^）]+/]],
  ['docs/使用说明.md', [/^(# 新版 使用说明（)[^）]+/, /(新版_)[^_\r\n]+(?=_x64-setup\.exe)/]],
];
const updates = new Map();
for (const [file, patterns] of rules) {
  const current = read(file);
  let next = current;
  for (const pattern of patterns) {
    if (!pattern.test(next)) throw Error('未找到版本字段 ' + file);
    next = next.replace(pattern, (_, prefix) => prefix + version);
  }
  if (current !== next) updates.set(file, next);
}
if (updates.size && !process.argv.includes('--sync')) {
  throw Error('下列文件与 package.json 版本不一致，请运行 npm run version:sync\n' + [...updates.keys()].join('\n'));
}
for (const [file, text] of updates) writeFileSync(new URL('../' + file, import.meta.url), text);
console.log('发布版本一致', version);
