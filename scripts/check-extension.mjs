import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, access, readdir } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installNative, restoreNative } from './install-browser-native.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../apps/desktop/package.json', import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), 'commerce-extension-smoke-'));
const cache = join(process.env.LOCALAPPDATA ?? homedir(), 'ms-playwright');
const installed = (await readdir(cache).catch(() => []))
  .filter((name) => /^chromium-\d+$/.test(name))
  .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
const chrome =
  process.env.COMMERCE_CHROME_BIN ??
  join(cache, installed[0] ?? 'chromium-missing', 'chrome-win64/chrome.exe');
await access(chrome).catch(() => {
  throw new Error(
    '设置 COMMERCE_CHROME_BIN 为 Chromium 或 Chrome for Testing 的可执行文件；使用独立测试配置文件，不使用个人 Chrome。',
  );
});
const registration = await installNative({
  directory: join(temporary, 'native'),
  browsers: ['chrome'],
});
const env = {
  ...process.env,
  COMMERCE_EXTENSION_FOCUS: process.argv.includes('--taobao-api') ? 'taobao-api' : '',
  COMMERCE_NODE_BIN: process.execPath,
  COMMERCE_EXTENSION_TEST_DIR: temporary,
  COMMERCE_CHROME_BIN: chrome,
  COMMERCE_HARNESS_HOME: join(temporary, 'harness'),
  COMMERCE_DOCUMENTS_DIR: join(temporary, 'Documents'),
  COMMERCE_WORKSPACE_DIR: '',
  COMMERCE_BROWSER_PIPE:
    process.platform === 'win32'
      ? `\\\\.\\pipe\\commerce-extension-test-${process.pid}`
      : join(temporary, 'browser.sock'),
};
delete env.ELECTRON_RUN_AS_NODE;
let child;
try {
  child = spawn(require('electron'), ['scripts/fixtures/extension-smoke.mjs'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (data) => {
      output += data;
    });
  const timer = setTimeout(() => child.kill(), 120000);
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  clearTimeout(timer);
  assert.equal(code, 0, output.replace(/([?&]token=)[^\s&]+/g, '$1[redacted]'));
  const result = output.match(/EXTENSION_SMOKE_RESULT=(.*)/)?.[1];
  assert(result, output);
  console.log(JSON.stringify(JSON.parse(result), null, 2));
} finally {
  child?.kill();
  await restoreNative(registration.backups);
}
