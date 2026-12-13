import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createSourceFile, isExportDeclaration, isImportDeclaration, isNamedImports, isStringLiteral, preProcessFile, ScriptTarget } from 'typescript';
import { expect, it } from 'vitest';

const src = resolve(__dirname, '../src');
const allowed = {
  core: ['core'],
  gsp: ['core', 'gsp'],
  application: ['core', 'gsp', 'application'],
};

it.each(Object.entries(allowed))('%s 的项目内依赖遵守分层', (layer, dependencies) => {
  const violations = [];
  const dir = join(src, layer);
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts')) continue;
    const code = readFileSync(join(dir, file), 'utf8');
    for (const { fileName } of preProcessFile(code).importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const target = relative(src, resolve(dir, file, '..', fileName)).split(sep)[0];
      if (!dependencies.includes(target)) violations.push(file + ' → ' + fileName);
    }
  }
  expect(violations).toEqual([]);
});

it('产品模块的静态运行时依赖没有环，允许纯类型引用', () => {
  const graph = new Map<string, string[]>();
  const paths = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'));
  for (const file of paths) {
    const code = readFileSync(join(src, file), 'utf8');
    const tree = createSourceFile(file, code, ScriptTarget.Latest);
    const edges: string[] = [];
    for (const node of tree.statements) {
      if (!isImportDeclaration(node) && !isExportDeclaration(node)) continue;
      const spec = node.moduleSpecifier;
      if (!spec || !isStringLiteral(spec) || !spec.text.startsWith('.')) continue;
      if (isImportDeclaration(node)) {
        const clause = node.importClause, bindings = clause?.namedBindings;
        if (clause?.isTypeOnly || (!clause?.name && bindings && isNamedImports(bindings) &&
          bindings.elements.length && bindings.elements.every(e => e.isTypeOnly))) continue;
      } else if (node.isTypeOnly || (node.exportClause && 'elements' in node.exportClause &&
        node.exportClause.elements.every(e => e.isTypeOnly))) continue;
      const target = relative(src, resolve(src, file, '..', spec.text));
      edges.push(target.endsWith('.ts') ? target : target + '.ts');
    }
    graph.set(file, edges);
  }
  const done = new Set<string>(), stack: string[] = [];
  function visit(file: string) {
    if (done.has(file)) return;
    const i = stack.indexOf(file);
    if (i >= 0) throw Error('循环依赖 ' + [...stack.slice(i), file].join(' → '));
    stack.push(file);
    for (const other of graph.get(file) ?? []) visit(other);
    stack.pop();
    done.add(file);
  }
  for (const file of paths) visit(file);
});
