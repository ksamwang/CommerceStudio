import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
const root = fileURLToPath(new URL('../', import.meta.url));
const rules = {
  'packages/contracts/src': new Set(),
  'packages/core-client/src': new Set(['@commerce/contracts']),
  'packages/harness-integration/src': new Set([
    '@commerce/core-client',
    '@commerce/contracts',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-tools',
  ]),
  'apps/workbench/src': new Set(['@commerce/contracts', 'react', 'react-dom/client']),
};
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : /\.tsx?$/.test(entry.name)
        ? [join(dir, entry.name)]
        : [],
  );
}
for (const [directory, allowed] of Object.entries(rules)) {
  for (const path of files(resolve(root, directory))) {
    const ast = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
    for (const node of ast.statements) {
      const value =
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier;
      if (!value || !ts.isStringLiteral(value)) continue;
      const specifier = value.text;
      if (specifier.startsWith('.')) continue;
      if (directory === 'packages/core-client/src' && specifier.startsWith('node:')) continue;
      if (!allowed.has(specifier)) throw new Error(`Forbidden dependency ${specifier} in ${path}`);
    }
  }
}
const core = readFileSync(resolve(root, 'crates/commerce-core/Cargo.toml'), 'utf8');
if (/sqlx|commerce-storage|commerce-connector-mock|commerce-rpc/.test(core))
  throw new Error('Rust core must depend on ports, not infrastructure.');
console.log('TypeScript and Rust module boundaries passed.');
