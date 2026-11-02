import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const unpacked = join(root, 'release/win-unpacked');
await readFile(join(unpacked, 'resources/application/dist/main.js'));
const temporary = await mkdtemp(join(tmpdir(), 'CommerceStudio Windows 测试 '));
const relocated = join(temporary, '应用目录');
const results = join(root, 'test-results');
await mkdir(results, { recursive: true });
// No package junction may depend on the source workspace or package manager store.
async function audit(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      const destination = await realpath(path);
      const rel = relative(unpacked, destination);
      assert(
        !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..\\'),
        `External package link: ${path} -> ${await readlink(path)}`,
      );
    } else if (entry.isDirectory()) await audit(path);
  }
}
await audit(unpacked);
console.log('[package-check] Relocating built application outside the source workspace…');
await cp(unpacked, relocated, { recursive: true, dereference: true });
const appRoot = join(relocated, 'resources/app');
for (const directory of [appRoot, join(relocated, 'resources/application')])
  for (const forbidden of ['.harness', '.commerce-data', '.env', 'src', 'tests'])
    assert(
      !(await readdir(directory)).includes(forbidden),
      `Development data in package: ${forbidden}`,
    );
// Replace only the test copy's entry; the packaged main/preload/Host remain unchanged.
const manifest = JSON.parse(await readFile(join(appRoot, 'package.json'), 'utf8'));
await cp(
  join(root, 'scripts/fixtures/windows-package-smoke.mjs'),
  join(appRoot, 'package-smoke.mjs'),
);
await writeFile(
  join(appRoot, 'package.json'),
  JSON.stringify({ ...manifest, main: 'package-smoke.mjs' }),
);
const documents = join(temporary, 'Documents');
await mkdir(join(documents, 'CommerceStudio/default-workspace/.git'), { recursive: true });
const env = {
  ...process.env,
  PATH: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'),
  COMMERCE_PACKAGE_TEST_APPDATA: join(temporary, 'AppData/Roaming'),
  COMMERCE_PACKAGE_TEST_RESULTS: results,
  COMMERCE_DOCUMENTS_DIR: documents,
  COMMERCE_WORKSPACE_DIR: '',
  DSH_AGENTS_HOME: join(temporary, 'agents'),
  COMMERCE_BROWSER_PIPE: `\\\\.\\pipe\\commerce-package-${process.pid}`,
};
await mkdir(env.COMMERCE_PACKAGE_TEST_APPDATA, { recursive: true });
for (const key of [
  'ELECTRON_RUN_AS_NODE',
  'NODE_OPTIONS',
  'NODE_PATH',
  'COMMERCE_NODE_BIN',
  'COMMERCE_CORE_BIN',
  'COMMERCE_HARNESS_HOME',
  'COMMERCE_DATA_DIR',
  'DSH_HOME',
])
  delete env[key];
async function run(command, args) {
  const child = spawn(command, args, {
    cwd: temporary,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      output += chunk;
    });
  const timer = setTimeout(() => {
    spawn(join(env.PATH, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
  }, 90000);
  try {
    const code = await new Promise((done, fail) => {
      child.once('error', fail);
      child.once('close', done);
    });
    assert.equal(code, 0, output.replace(/([?&]token=)[^\s&]+/g, '$1[redacted]'));
    return output;
  } finally {
    clearTimeout(timer);
  }
}
const runtime = join(relocated, 'resources/runtime');
const versions = JSON.parse(await readFile(join(runtime, 'versions.json'), 'utf8'));
assert.equal(
  (await run(join(runtime, 'node.exe'), ['--version'])).trim(),
  'v' + versions.nodeVersion,
);
assert.equal(
  (await run(join(runtime, 'node.exe'), [join(runtime, 'pnpm/bin/pnpm.mjs'), '--version'])).trim(),
  versions.pnpmVersion,
);
const terminalOutput = await run(join(runtime, 'node.exe'), [
  '-e',
  `const assert = require('node:assert/strict');
const pty = require(process.argv[1]).spawn(process.env.ComSpec, ['/d', '/c', 'echo COMMERCE_PTY_OK'], {env: process.env});
let output = '';
pty.onData(data => output += data);
const timer = setTimeout(() => { pty.kill(); process.exit(1); }, 10000);
pty.onExit(({exitCode}) => {
  clearTimeout(timer);
  assert.equal(exitCode, 0);
  assert(output.includes('COMMERCE_PTY_OK'), output);
  console.log('TERMINAL_OK');
  process.exit(0);
});`,
  join(relocated, 'resources/application/node_modules/node-pty'),
]);
assert(terminalOutput.includes('TERMINAL_OK'), terminalOutput);
for (let pass = 0; pass < 2; pass++) {
  const output = await run(join(relocated, 'CommerceStudio.exe'), []);
  assert(output.includes('PACKAGE_SMOKE_RESULT='), output);
  const workspaceFile = join(
    env.COMMERCE_PACKAGE_TEST_APPDATA,
    'CommerceStudio/storages/workspace.json',
  );
  const state = JSON.parse(await readFile(workspaceFile, 'utf8'));
  if (pass === 0) env.COMMERCE_PACKAGE_TEST_WORKSPACE = state.global.defaultWorkspaceId;
  else
    assert.equal(
      state.global.defaultWorkspaceId,
      env.COMMERCE_PACKAGE_TEST_WORKSPACE,
      'Workspace survives restart',
    );
}
console.log(
  JSON.stringify(
    {
      result: 'passed',
      relocated,
      bundledNode: true,
      bundledPnpm: true,
      nativeTerminal: true,
      systemNodeOnPath: false,
      packagedElectron: true,
      rust: true,
      modelSettings: true,
      skillArtwork: true,
      restartPersistence: true,
      modelCalls: 0,
    },
    null,
    2,
  ),
);
assert.equal(dirname(resolve(temporary)), resolve(tmpdir()));
await rm(temporary, { recursive: true, force: true });
