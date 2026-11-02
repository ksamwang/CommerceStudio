import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { cp, copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, Platform, Arch } from 'electron-builder';
import { build as bundleRuntime } from 'esbuild';
import { c as createTar } from 'tar';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const work = join(root, '.packaging');
const app = join(work, 'app');
const runtime = join(work, 'runtime');
const launcher = join(work, 'launcher');
const config = JSON.parse(await readFile(join(root, 'build/windows-runtime.json'), 'utf8'));
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--dir')) throw new Error('Usage: package-windows.mjs [--dir]');
if (process.platform !== 'win32' || process.arch !== 'x64')
  throw new Error('Use Windows x64 to build.');
if (process.versions.node !== config.nodeVersion)
  throw new Error(
    `Build with Node ${config.nodeVersion}; current version is ${process.versions.node}.`,
  );
const node = await readFile(process.execPath);
if (hash(node) !== config.nodeSha256)
  throw new Error('Node binary does not match the pinned official Windows x64 runtime.');
const pnpmManifest = require.resolve('pnpm');
const pnpm = JSON.parse(await readFile(pnpmManifest, 'utf8'));
if (pnpm.version !== config.pnpmVersion)
  throw new Error('Bundled pnpm version differs from windows-runtime.json.');
const pnpmEntry = join(dirname(pnpmManifest), pnpm.bin.pnpm);
async function run(command, commandArgs, environment = {}) {
  const child = spawn(command, commandArgs, {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, ...environment },
  });
  await new Promise((done, fail) => {
    child.once('error', fail);
    child.once('exit', (code) =>
      code === 0 ? done() : fail(new Error(`${command} exited with ${code}`)),
    );
  });
}
// Only these generated staging directories may be recursively replaced.
for (const directory of [app, runtime, launcher]) {
  if (dirname(resolve(directory)) !== resolve(work)) throw new Error('Invalid staging directory.');
  await rm(directory, { recursive: true, force: true });
}
await mkdir(runtime, { recursive: true });
console.log('[package] Building Rust release binaries and Harness client…');
const rustTarget = 'x86_64-pc-windows-msvc';
await run(
  'cargo',
  [
    'build',
    '--locked',
    '--release',
    '--target',
    rustTarget,
    '-p',
    'commerce-rpc',
    '-p',
    'commerce-browser-native',
  ],
  { RUSTFLAGS: `${process.env.RUSTFLAGS ?? ''} -C target-feature=+crt-static` },
);
await run(process.execPath, [pnpmEntry, 'contracts:check']);
await run(process.execPath, [pnpmEntry, '--filter', '@commerce/desktop...', 'build']);
console.log('[package] Deploying the production dependency graph…');
// Enable injection only for this deploy invocation. Modern deploy freezes the lockfile.
await run(process.execPath, [
  pnpmEntry,
  '--filter',
  '@commerce/desktop',
  'deploy',
  '--prod',
  '--config.inject-workspace-packages=true',
  '--config.node-linker=hoisted',
  app,
]);
const deployedManifest = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
await writeFile(
  join(app, 'package.json'),
  JSON.stringify(
    {
      ...deployedManifest,
      name: 'commerce-studio',
      version: manifest.version,
      description: 'CommerceStudio desktop commerce workbench',
      author: 'CommerceStudio',
      private: true,
      scripts: undefined,
      devDependencies: undefined,
    },
    null,
    2,
  ) + '\n',
);
await writeFile(join(app, '.npmrc'), 'node-linker=hoisted\n');
// Treat the deploy directory as an independent workspace, never its source parent.
await writeFile(join(app, 'pnpm-workspace.yaml'), 'packages: []\n');
await mkdir(launcher, { recursive: true });
await writeFile(
  join(launcher, 'package.json'),
  JSON.stringify(
    {
      name: 'commerce-studio',
      version: manifest.version,
      main: 'main.mjs',
      type: 'module',
      description: 'CommerceStudio desktop commerce workbench',
      author: 'CommerceStudio',
    },
    null,
    2,
  ),
);
await writeFile(
  join(launcher, 'main.mjs'),
  `import { app, dialog } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
void import(pathToFileURL(join(process.resourcesPath, 'application/dist/main.js')).href).catch(error => {
  dialog.showErrorBox('CommerceStudio', error instanceof Error ? error.message : String(error));
  app.exit(1);
});
`,
);
await copyFile(process.execPath, join(runtime, 'node.exe'));
for (const name of ['commerce-rpc.exe', 'commerce-browser-native.exe'])
  await copyFile(join(root, 'target', rustTarget, 'release', name), join(runtime, name));
await cp(dirname(pnpmManifest), join(runtime, 'pnpm'), { recursive: true, dereference: true });
await writeFile(
  join(runtime, 'pnpm.cmd'),
  `@echo off\r\n"%~dp0node.exe" "%~dp0pnpm\\${pnpm.bin.pnpm.replaceAll('/', '\\')}" %*\r\n`,
);
// License download is cached; the executable itself is pinned by SHA-256 above.
const cache = join(work, 'cache');
await mkdir(cache, { recursive: true });
const licensePath = join(cache, `node-${config.nodeVersion}-LICENSE.txt`);
let license = await readFile(licensePath).catch(() => null);
if (!license) {
  const response = await fetch(
    `https://raw.githubusercontent.com/nodejs/node/v${config.nodeVersion}/LICENSE`,
    {
      signal: AbortSignal.timeout(30000),
    },
  );
  if (!response.ok) throw new Error(`Node license download failed: ${response.status}`);
  license = Buffer.from(await response.arrayBuffer());
  await writeFile(licensePath, license);
}
await writeFile(join(runtime, 'NODE-LICENSE.txt'), license);
await writeFile(
  join(runtime, 'versions.json'),
  JSON.stringify({ version: manifest.version, ...config, electronVersion: '44.7.0' }, null, 2) +
    '\n',
);
console.log('[package] Creating Windows application…');
await createTar(
  {
    cwd: app,
    file: join(work, 'application.tar.gz'),
    gzip: true,
    portable: true,
    // pnpm deploy uses hard links; serialize entries to avoid pending-link stalls.
    jobs: 1,
    filter: (path) =>
      !path
        .split('/')
        .some((part) => ['.pnpm', '.modules.yaml', '.pnpm-workspace-state-v1.json'].includes(part)),
  },
  ['dist', 'package.json', 'node_modules'],
);
await bundleRuntime({
  entryPoints: [join(root, 'scripts/install-windows-runtime.cjs')],
  outfile: join(work, 'install-runtime.cjs'),
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  bundle: true,
});
// esbuild inlines the archive reader, so retain its dependencies' license texts.
const licenseSections = [];
const licensed = new Set();
async function collectLicenses(name, resolver) {
  let directory = dirname(resolver.resolve(name));
  while (true) {
    const metadata = await readFile(join(directory, 'package.json'), 'utf8')
      .then(JSON.parse)
      .catch(() => null);
    if (metadata?.name === name) {
      if (licensed.has(directory)) return;
      licensed.add(directory);
      const names = (await readdir(directory)).filter((file) => /^licen[cs]e(?:\.|$)/i.test(file));
      if (!names.length) throw new Error(`Missing license for installer dependency ${name}`);
      for (const file of names)
        licenseSections.push(
          `${name}@${metadata.version}\n${await readFile(join(directory, file), 'utf8')}`,
        );
      for (const dependency of Object.keys(metadata.dependencies ?? {}))
        await collectLicenses(dependency, createRequire(join(directory, 'package.json')));
      return;
    }
    const parent = dirname(directory);
    if (parent === directory) throw new Error(`Cannot find package metadata for ${name}`);
    directory = parent;
  }
}
await collectLicenses('tar', require);
await writeFile(join(runtime, 'INSTALLER-LICENSES.txt'), licenseSections.join('\n\n'));
const artifacts = await build({
  projectDir: root,
  config: join(root, 'electron-builder.yml'),
  targets: Platform.WINDOWS.createTarget(args.includes('--dir') ? 'dir' : 'nsis', Arch.x64),
  publish: 'never',
});
// The directory build is directly runnable; the installer expands the same archive.
await run(join(root, 'release/win-unpacked/resources/runtime/node.exe'), [
  join(root, 'release/win-unpacked/resources/install-runtime.cjs'),
  'install',
]);
// Also retain a standalone extension archive next to the installer.
const extensionArchive = join(root, 'release', `CommerceStudio-Browser-${manifest.version}.zip`);
await run(
  'powershell.exe',
  [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    "$ErrorActionPreference = 'Stop'; Compress-Archive -Path (Join-Path $env:COMMERCE_EXTENSION_SOURCE '*') -DestinationPath $env:COMMERCE_EXTENSION_ARCHIVE -Force",
  ],
  {
    COMMERCE_EXTENSION_SOURCE: join(root, 'extensions/chrome'),
    COMMERCE_EXTENSION_ARCHIVE: extensionArchive,
  },
);
const files = (await readdir(join(root, 'release'))).filter(
  (name) =>
    (!args.includes('--dir') && name === `CommerceStudio-${manifest.version}-x64-Setup.exe`) ||
    name === `CommerceStudio-Browser-${manifest.version}.zip`,
);
await writeFile(
  join(root, 'release/SHA256SUMS.txt'),
  (
    await Promise.all(
      files
        .sort()
        .map(async (name) => `${hash(await readFile(join(root, 'release', name)))}  ${name}`),
    )
  ).join('\n') + '\n',
);
console.log('[package] Done:', artifacts.join(', ') || join(root, 'release/win-unpacked'));
