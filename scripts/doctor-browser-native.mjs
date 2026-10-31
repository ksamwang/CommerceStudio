import { readFile, access } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extensionId, hostName } from './install-browser-native.mjs';

export async function probeNative(
  executable,
  { args = [], env = process.env, timeout = 25000 } = {},
) {
  const child = spawn(executable, args, {
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stopped = new Promise((resolve) => child.once('close', resolve));
  try {
    await new Promise((resolve, reject) => {
      let buffer = Buffer.alloc(0);
      let settled = false;
      const timer = setTimeout(
        () => finish(new Error('桌面应用握手超时，请先启动 CommerceStudio。')),
        timeout,
      );
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      child.once('error', finish);
      child.stdin.on('error', finish);
      child.stderr.resume();
      child.once('exit', (code) =>
        finish(new Error(`通信组件退出（${code}），请先启动 CommerceStudio，再重试。`)),
      );
      child.stdout.on('data', (data) => {
        if (settled) return;
        buffer = Buffer.concat([buffer, data]);
        if (buffer.length < 4) return;
        const length = buffer.readUInt32LE();
        if (length > 1000000) return finish(new Error('通信组件返回了无效消息长度。'));
        if (buffer.length < length + 4) return;
        try {
          const message = JSON.parse(buffer.subarray(4, length + 4).toString('utf8'));
          if (message.type !== 'welcome' || message.protocol !== 1)
            throw new Error('通信组件未返回有效的桌面应用握手。');
          finish();
        } catch (error) {
          finish(error);
        }
      });
      const body = Buffer.from(
        JSON.stringify({
          type: 'hello',
          protocol: 1,
          profileId: `doctor-${randomUUID()}`,
          instanceId: randomUUID(),
          name: '连接自检',
          tabs: [],
        }),
      );
      const size = Buffer.alloc(4);
      size.writeUInt32LE(body.length);
      child.stdin.write(Buffer.concat([size, body]));
    });
  } finally {
    if (child.pid && child.exitCode === null) child.kill();
    await stopped;
  }
}

export async function doctorNative({ browser = 'chrome', handshake = true } = {}) {
  if (!['chrome', 'edge'].includes(browser)) throw new Error('仅支持 chrome 或 edge。');
  const id = await extensionId();
  const manifests = [];
  if (process.platform === 'win32') {
    const company = browser === 'chrome' ? 'Google\\Chrome' : 'Microsoft\\Edge';
    const key = `HKCU\\Software\\${company}\\NativeMessagingHosts\\${hostName}`;
    for (const view of ['32', '64']) {
      const result = spawnSync('reg.exe', ['query', key, '/ve', `/reg:${view}`], {
        encoding: 'utf8',
        windowsHide: true,
      });
      const path =
        result.status === 0 ? result.stdout.match(/REG_SZ\s+(.+)/)?.[1]?.trim() : undefined;
      if (!path) throw new Error(`${browser} 的 ${view} 位注册缺失，请运行 pnpm browser:install。`);
      manifests.push(path);
    }
  } else {
    manifests.push(
      join(
        homedir(),
        `.config/${browser === 'chrome' ? 'google-chrome' : 'microsoft-edge'}/NativeMessagingHosts`,
        `${hostName}.json`,
      ),
    );
  }
  let executable;
  for (const path of new Set(manifests)) {
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    if (
      manifest.name !== hostName ||
      manifest.type !== 'stdio' ||
      typeof manifest.description !== 'string' ||
      typeof manifest.path !== 'string' ||
      !isAbsolute(manifest.path)
    )
      throw new Error('本机通信清单无效，请重新运行 pnpm browser:install。');
    if (
      !Array.isArray(manifest.allowed_origins) ||
      !manifest.allowed_origins.includes(`chrome-extension://${id}/`)
    )
      throw new Error(`本机通信清单不允许当前扩展 ID ${id}，请重新安装通信组件。`);
    await access(manifest.path);
    executable = manifest.path;
    // Check every registry view, since Chrome tries the 32-bit registration first.
    if (handshake) await probeNative(executable);
  }
  return { browser, extensionId: id, manifests: [...new Set(manifests)], executable, handshake };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await doctorNative({
      browser: process.argv.includes('--edge') ? 'edge' : 'chrome',
      handshake: !process.argv.includes('--registration-only'),
    });
    console.log(JSON.stringify(result, null, 2));
    console.log(
      result.handshake
        ? '注册、扩展 ID、可执行文件与桌面应用握手均正常。请在实际使用的浏览器扩展中点击连接；此自检不能代替浏览器实际连接验证。'
        : '注册检查通过。尚未检查桌面应用是否运行。',
    );
  } catch (error) {
    console.error(`浏览器连接自检失败：${error.message}`);
    process.exitCode = 1;
  }
}
