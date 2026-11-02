// Real installer lifecycle check; temporary install, preserved user files/registrations.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeDirectory, hostName, restoreNative } from './install-browser-native.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const setup = join(root, 'release', `CommerceStudio-${version}-x64-Setup.exe`);
const existing = spawnSync(
  'reg.exe',
  [
    'query',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    '/s',
    '/f',
    'CommerceStudio',
    '/d',
  ],
  { encoding: 'utf8', windowsHide: true },
);
assert(
  existing.status !== 0,
  'An installed CommerceStudio already exists; use Windows Sandbox for installer checks.',
);
const temporary = await mkdtemp(join(tmpdir(), 'CommerceStudio Install 测试 '));
const install = join(temporary, '安装目录');
const native = nativeDirectory();
const manifestPath = join(native, `${hostName}.json`);
const ownerPath = join(native, 'installation.json');
const folders = spawnSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    "ConvertTo-Json @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))",
  ],
  { encoding: 'utf8', windowsHide: true },
);
assert.equal(folders.status, 0, folders.stderr);
const [desktop, programs] = JSON.parse(folders.stdout.replace(/^\uFEFF/, ''));
const files = [
  manifestPath,
  ownerPath,
  join(desktop, 'CommerceStudio.lnk'),
  join(programs, 'CommerceStudio.lnk'),
  join(programs, 'CommerceStudio Browser Extension.lnk'),
];
const saved = await Promise.all(
  files.map(async (path) => ({
    path,
    bytes: await readFile(path).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    }),
  })),
);
const registrations = ['chrome', 'edge'].map((browser) => {
  const company = browser === 'chrome' ? 'Google\\Chrome' : 'Microsoft\\Edge';
  const result = spawnSync(
    'reg.exe',
    ['query', `HKCU\\Software\\${company}\\NativeMessagingHosts\\${hostName}`, '/ve'],
    { encoding: 'utf8', windowsHide: true },
  );
  return {
    browser,
    old: result.status === 0 ? result.stdout.match(/REG_SZ\s+(.+)/)?.[1]?.trim() : undefined,
  };
});
const data = join(process.env.APPDATA ?? join(homedir(), 'AppData/Roaming'), 'CommerceStudio');
let dataCreated = false;
try {
  await mkdir(data);
  dataCreated = true;
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const marker = join(data, `.installer-check-${process.pid}.txt`);
await writeFile(marker, 'preserve-user-data', { flag: 'wx' });
async function run(command, args, uninstaller = false) {
  const child = spawn(command, args, {
    cwd: temporary,
    windowsHide: true,
    stdio: 'ignore',
    // NSIS requires the final _?=path to remain unquoted, even with spaces.
    // Otherwise it spawns a detached copy and exits before cleanup completes.
    ...(uninstaller ? { windowsVerbatimArguments: true, argv0: `"${command}"` } : {}),
  });
  const timer = setTimeout(
    () =>
      spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      }),
    120000,
  );
  try {
    const code = await new Promise((done, fail) => {
      child.once('error', fail);
      child.once('close', done);
    });
    assert.equal(code, 0, `${command} failed (${code})`);
  } finally {
    clearTimeout(timer);
  }
}
let installed = false;
let passed = false;
try {
  for (let pass = 0; pass < 2; pass++) {
    console.log(
      pass === 0
        ? '[installer-check] Installing…'
        : '[installer-check] Installing over the previous version…',
    );
    await run(setup, ['/S', `/D=${install}`]);
    installed = true;
    const owner = JSON.parse(await readFile(ownerPath, 'utf8'));
    assert.equal(owner.owner.toLowerCase(), install.toLowerCase());
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.equal(manifest.allowed_origins.length, 1);
    assert((await readFile(manifest.path)).length > 0);
    assert((await readFile(join(install, 'resources/runtime/node.exe'))).length > 0);
    assert((await readFile(join(install, 'resources/application/dist/main.js'))).length > 0);
    assert((await readFile(join(install, 'resources/extensions/chrome/manifest.json'))).length > 0);
    assert.equal(await readFile(marker, 'utf8'), 'preserve-user-data');
    for (const { browser } of registrations) {
      const company = browser === 'chrome' ? 'Google\\Chrome' : 'Microsoft\\Edge';
      const value = spawnSync(
        'reg.exe',
        ['query', `HKCU\\Software\\${company}\\NativeMessagingHosts\\${hostName}`, '/ve'],
        { encoding: 'utf8', windowsHide: true },
      );
      assert.equal(value.status, 0);
      assert(value.stdout.includes(manifestPath));
    }
  }
  console.log('[installer-check] Uninstalling…');
  await run(join(install, 'Uninstall CommerceStudio.exe'), ['/S', `_?=${install}`], true);
  installed = false;
  assert.equal(await readFile(marker, 'utf8'), 'preserve-user-data');
  const uninstallLog = await readFile(join(tmpdir(), 'CommerceStudio-uninstall.log'), 'utf8').catch(
    () => 'No uninstall log.',
  );
  await assert.rejects(readFile(manifestPath), { code: 'ENOENT' }, uninstallLog);
  await assert.rejects(access(join(install, 'resources/application')), { code: 'ENOENT' });
  for (const { browser } of registrations) {
    const company = browser === 'chrome' ? 'Google\\Chrome' : 'Microsoft\\Edge';
    assert.notEqual(
      spawnSync(
        'reg.exe',
        ['query', `HKCU\\Software\\${company}\\NativeMessagingHosts\\${hostName}`, '/ve'],
        { windowsHide: true },
      ).status,
      0,
      `${browser} registration must be removed`,
    );
  }
  console.log(
    JSON.stringify({
      result: 'passed',
      install: true,
      reinstall: true,
      chromeAndEdgeRegistration: true,
      uninstall: true,
      userDataPreserved: true,
    }),
  );
  passed = true;
} finally {
  if (installed)
    await run(join(install, 'Uninstall CommerceStudio.exe'), ['/S', `_?=${install}`], true).catch(
      console.error,
    );
  for (const { path, bytes } of saved) {
    if (bytes === null) await rm(path, { force: true });
    else await writeFile(path, bytes);
  }
  await restoreNative(registrations);
  await rm(marker, { force: true });
  if (dataCreated) await rmdir(data).catch(() => {});
  if (passed) {
    assert.equal(dirname(resolve(temporary)), resolve(tmpdir()));
    await rm(temporary, { recursive: true, force: true });
  }
}
