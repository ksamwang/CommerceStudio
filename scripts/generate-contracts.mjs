import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { compile } from 'json-schema-to-typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const binary = resolve(
  root,
  'target/debug',
  process.platform === 'win32' ? 'commerce-rpc.exe' : 'commerce-rpc',
);
const schemaText = execFileSync(binary, ['--schema'], { encoding: 'utf8' }).replaceAll(
  '\r\n',
  '\n',
);
const generated = await compile(JSON.parse(schemaText), 'CommerceProtocol', {
  bannerComment:
    '/* Generated from crates/commerce-contracts. Run pnpm contracts:generate. Do not edit. */',
  additionalProperties: false,
});
for (const [filename, content] of [
  ['packages/contracts/schema.json', schemaText],
  ['packages/contracts/src/generated.ts', generated],
]) {
  const path = resolve(root, filename);
  if (process.argv.includes('--check')) {
    if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') !== content)
      throw new Error(`${filename} is stale. Run pnpm contracts:generate.`);
  } else {
    writeFileSync(path, content);
  }
}
console.log(
  process.argv.includes('--check')
    ? 'Contract artifacts are current.'
    : 'Generated schema and TypeScript contracts from Rust.',
);
