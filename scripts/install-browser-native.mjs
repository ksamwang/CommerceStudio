import { readFile, mkdir, writeFile, copyFile, rm, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const hostName = 'org.commercestudio.browser';
export const root = fileURLToPath(new URL('../', import.meta.url));
export function nativeDirectory(platform = process.platform, home = homedir()) {
  // MSIX hosts can redirect AppData writes into their private LocalCache. Chrome
  // runs outside that package and cannot read those manifest/executable paths.
  return platform === 'win32'
    ? join(home, '.commercestudio', 'browser-native')
    : join(home, '.local/share/CommerceStudio/browser-native');
}
export async function extensionId() {
  const manifest = JSON.parse(
    await readFile(join(root, 'extensions/chrome/manifest.json'), 'utf8'),
  );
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
} = {}) {
  directory ??= nativeDirectory();
  const id = await extensionId();
  const source = join(
    root,
    'target/debug',
    process.platform === 'win32' ? 'commerce-browser-native.exe' : 'commerce-browser-native',
  );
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
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const uninstall = process.argv.includes('--uninstall');
  const result = await installNative({ uninstall });
  console.log(
    uninstall
      ? 'Native Messaging 注册已移除。'
      : `Native Messaging 已安装。\n通信清单：${result.manifestPath}\n扩展目录：${join(root, 'extensions/chrome')}\n扩展 ID：${result.id}\nChrome 扩展管理页开启开发者模式，加载此目录，然后在扩展中连接 CommerceStudio。\n连接失败时运行 pnpm browser:doctor。`,
  );
}
