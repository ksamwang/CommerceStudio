import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
if (process.argv.includes('--skills')) process.env.COMMERCE_SMOKE_FOCUS = 'skills';
if (process.argv.includes('--browser-media')) process.env.COMMERCE_SMOKE_FOCUS = 'browser-media';
if (process.argv.includes('--browser-forms')) process.env.COMMERCE_SMOKE_FOCUS = 'browser-forms';
if (process.argv.includes('--browser-runtime'))
  process.env.COMMERCE_SMOKE_FOCUS = 'browser-runtime';
const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), 'commerce-desktop-smoke-'));
const directory = join(temporary, 'files');
await mkdir(directory);
// Bound project skill discovery to the fixture; the user's home may itself be a Git repository.
await mkdir(join(temporary, 'Documents', 'CommerceStudio', 'default-workspace', '.git'), {
  recursive: true,
});
await writeFile(join(directory, 'sample.txt'), 'Desktop bridge test.');
if (!process.env.COMMERCE_SMOKE_FOCUS || process.env.COMMERCE_SMOKE_FOCUS === 'browser-runtime') {
  const skill = join(temporary, 'harness', 'skills', 'browser-script-fixture');
  await mkdir(join(skill, 'scripts'), { recursive: true });
  await writeFile(
    join(skill, 'SKILL.md'),
    '---\nname: browser-script-fixture\ndescription: Browser skill script integration fixture\n---\n\nUse scripts/echo.js.\n',
  );
  await writeFile(
    join(skill, 'scripts', 'echo.js'),
    'async function echo(input) { return { input, title: document.title }; }',
  );
}
const env = {
  ...process.env,
  COMMERCE_NODE_BIN: process.execPath,
  COMMERCE_HARNESS_HOME: join(temporary, 'harness'),
  COMMERCE_DATA_DIR: join(temporary, 'business'),
  COMMERCE_DOCUMENTS_DIR: join(temporary, 'Documents'),
  COMMERCE_WORKSPACE_DIR: '',
  DSH_AGENTS_HOME: join(temporary, 'agents'),
  COMMERCE_BROWSER_PIPE:
    process.platform === 'win32'
      ? `\\\\.\\pipe\\commerce-test-${process.pid}`
      : join(temporary, 'browser.sock'),
  COMMERCE_SMOKE_DIRECTORY: directory,
};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(require('electron'), ['scripts/fixtures/desktop-smoke.mjs'], {
  cwd: root,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: false,
});
let output = '';
for (const stream of [child.stdout, child.stderr])
  stream.on('data', (chunk) => {
    output += chunk;
  });
const timer = setTimeout(() => child.kill(), 90_000);
try {
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  assert.equal(code, 0, output.replace(/([?&]token=)[^\s&]+/g, '$1[redacted]'));
  const result = output.match(/DESKTOP_SMOKE_RESULT=(.*)/)?.[1];
  assert(result, output);
  console.log(JSON.stringify(JSON.parse(result), null, 2));
} finally {
  clearTimeout(timer);
}
