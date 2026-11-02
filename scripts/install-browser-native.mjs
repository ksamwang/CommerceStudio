import { readFile, mkdir, writeFile, copyFile, rm, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const hostName = 'org.commercestudio.browser';
export const root = fileURLToPath(new URL('../', import.meta.url));
export function nativeDirectory(platform = process.platform, home = homedir()) {
  // MSIX hosts can redirect AppData writes into their private LocalCache. Chrome
  // runs outside that package and cannot read those manifest/executable paths.
  return platform === 'win32'
    ? join(home, '.commercestudio', 'browser-native')
    : join(home, '.local/share/CommerceStudio/browser-native');
}
export async function extensionId(directory = join(root, 'extensions/chrome')) {
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  return [
    ...createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32),
  ]
    .map((hex) => String.fromCharCode(97 + parseInt(hex, 16)))
    .join('');
}
export async function installNative({
  directory,
  browsers = ['chrome', 'edge'],
  uninstall = false,
  source = join(
    root,
    'target/debug',
    process.platform === 'win32' ? 'commerce-browser-native.exe' : 'commerce-browser-native',
  ),
  extensionDirectory = join(root, 'extensions/chrome'),
  owner,
} = {}) {
  directory ??= nativeDirectory();
  const id = await extensionId(extensionDirectory);
  const ownership = join(directory, 'installation.json');
  if (uninstall && owner) {
    const installed = await readFile(ownership, 'utf8')
      .then(JSON.parse)
      .catch(() => null);
    if (installed?.owner?.toLowerCase() !== resolve(owner).toLowerCase())
      return {
        id,
        directory,
        manifestPath: join(directory, `${hostName}.json`),
        backups: [],
        skipped: true,
      };
  }
  const version = uninstall
    ? ''
    : createHash('sha256')
        .update(await readFile(source))
        .digest('hex')
        .slice(0, 16);
  const executable = join(
    directory,
    `commerce-browser-native-${version}${process.platform === 'win32' ? '.exe' : ''}`,
  );
  const manifestPath = join(directory, `${hostName}.json`);
  const manifest = {
    name: hostName,
    description: 'CommerceStudio browser transport',
    path: executable,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${id}/`],
  };
  const keys = {
    chrome: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${hostName}`,
    edge: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${hostName}`,
  };
  const locations = {
    chrome: join(homedir(), '.config/google-chrome/NativeMessagingHosts', `${hostName}.json`),
    edge: join(homedir(), '.config/microsoft-edge/NativeMessagingHosts', `${hostName}.json`),
  };
  const backups = [];
  if (!uninstall) {
    await mkdir(directory, { recursive: true });
    // A previous host may still be running. Versioned paths avoid replacing a locked Windows executable.
    await access(executable).catch(() => copyFile(source, executable));
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    if (owner) await writeFile(ownership, JSON.stringify({ owner: resolve(owner) }) + '\n');
    else await rm(ownership, { force: true });
  }
  for (const browser of browsers) {
    if (!(browser in keys)) throw new Error('Unsupported browser');
    if (process.platform === 'win32') {
      const prior = spawnSync('reg.exe', ['query', keys[browser], '/ve'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      const old = prior.status === 0 ? prior.stdout.match(/REG_SZ\s+(.+)/)?.[1]?.trim() : undefined;
      backups.push({ browser, old });
      if (uninstall && owner && old?.toLowerCase() !== manifestPath.toLowerCase()) continue;
      const args = uninstall
        ? ['delete', keys[browser], '/f']
        : ['add', keys[browser], '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f'];
      const result = spawnSync('reg.exe', args, { encoding: 'utf8', windowsHide: true });
      if (result.status !== 0 && !uninstall)
        throw new Error(result.stderr || 'Native host registration failed');
    } else {
      const path = locations[browser];
      let old;
      try {
        old = await readFile(path, 'utf8');
      } catch {}
      backups.push({ browser, old });
      if (uninstall) await rm(path, { force: true });
      else {
        await mkdir(resolve(path, '..'), { recursive: true });
        await writeFile(path, JSON.stringify(manifest, null, 2) + '\n');
      }
    }
  }
  if (uninstall && owner) {
    // Only remove our recorded files; a running old host may still hold its binary.
    const installed = await readFile(manifestPath, 'utf8')
      .then(JSON.parse)
      .catch(() => null);
    if (installed?.path && resolve(installed.path, '..') === resolve(directory))
      await rm(installed.path, { force: true }).catch(() => {});
    await rm(manifestPath, { force: true });
    await rm(ownership, { force: true });
  }
  return { id, directory, manifestPath, backups };
}
export async function restoreNative(backups) {
  for (const { browser, old } of backups) {
    if (process.platform === 'win32') {
      const company = browser === 'chrome' ? 'Google\\Chrome' : 'Microsoft\\Edge';
      const key = `HKCU\\Software\\${company}\\NativeMessagingHosts\\${hostName}`;
      spawnSync(
        'reg.exe',
        old ? ['add', key, '/ve', '/t', 'REG_SZ', '/d', old, '/f'] : ['delete', key, '/f'],
        { windowsHide: true },
      );
    } else {
      const path = join(
        homedir(),
        `.config/${browser === 'chrome' ? 'google-chrome' : 'microsoft-edge'}/NativeMessagingHosts`,
        `${hostName}.json`,
      );
      if (old === undefined) await rm(path, { force: true });
      else await writeFile(path, old);
    }
  }
}
const isMain =
  process.argv[1] &&
  (process.platform === 'win32'
    ? resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()
    : resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (isMain) {
  const { values } = parseArgs({
    options: {
      uninstall: { type: 'boolean', default: false },
      source: { type: 'string' },
      'extension-directory': { type: 'string' },
      owner: { type: 'string' },
    },
  });
  const uninstall = values.uninstall;
  const result = await installNative({
    uninstall,
    source: values.source,
    extensionDirectory: values['extension-directory'],
    owner: values.owner,
  });
  console.log(
    uninstall
      ? result.skipped
        ? 'Native Messaging belongs to another installation; skipped.'
        : 'Native Messaging 注册已移除。'
      : `Native Messaging 已安装。\n通信清单：${result.manifestPath}\n扩展目录：${values['extension-directory'] ?? join(root, 'extensions/chrome')}\n扩展 ID：${result.id}\nChrome / Edge 扩展管理页开启开发者模式，加载此目录，然后在扩展中连接 CommerceStudio。`,
  );
}
