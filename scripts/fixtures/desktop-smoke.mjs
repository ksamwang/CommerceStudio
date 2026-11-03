// Real Electron integration test; native dialogs are stubbed only in this fixture.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { app, dialog, nativeImage, nativeTheme, shell } from 'electron';
import { checkClipboard } from './clipboard-smoke.mjs';
import { checkImages } from './images-smoke.mjs';
import { checkSkills } from './skills-smoke.mjs';
import { checkBrowser } from './browser-smoke.mjs';
import { checkBrowserTool } from './browser-tool-smoke.mjs';
import { checkBrowserAutomation } from './browser-automation-smoke.mjs';
import { checkBrowserDevtools } from './browser-devtools-smoke.mjs';
import { checkBrowserBackground } from './browser-background-smoke.mjs';
import { checkBrowserRuntime } from './browser-runtime-smoke.mjs';
import { checkBrowserMedia } from './browser-media-smoke.mjs';
import { checkBrowserForms } from './browser-form-smoke.mjs';
import { createRequire, syncBuiltinESMExports } from 'node:module';

// Swap only the private Host entry inside this fixture; production has no test endpoint.
const require = createRequire(import.meta.url);
const children = require('node:child_process');
const originalFork = children.fork;
let testHost;
let nextRequest = 0;
const requests = new Map();
children.fork = (entry, args, options) => {
  children.fork = originalFork;
  syncBuiltinESMExports();
  assert(String(entry).replaceAll('\\', '/').endsWith('/apps/commerce/dist/desktop-host.js'));
  testHost = originalFork(
    fileURLToPath(new URL('./browser-tool-host.mjs', import.meta.url)),
    args,
    options,
  );
  testHost.on('message', (message) => {
    if (message?.test !== 'browser-tool') return;
    const waiter = requests.get(message.id);
    if (!waiter) return;
    requests.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(message.error));
    else waiter.resolve(message.result);
  });
  return testHost;
};
syncBuiltinESMExports();
const requestBrowserTool = (action, args = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextRequest;
    const timer = setTimeout(() => {
      requests.delete(id);
      reject(new Error(`Browser tool test timed out: ${action}`));
    }, 35000);
    requests.set(id, { resolve, reject, timer });
    testHost.send({ test: 'browser-tool', id, action, ...args });
  });

nativeTheme.themeSource = 'light';
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'webview') return;
  contents.on('console-message', (details) => {
    if (details?.level === 'error' || details?.level === 'warning')
      console.error('Renderer:', details.message);
  });
});

let status;
let failure;
dialog.showErrorBox = (title, message) => {
  failure = new Error(`${title}: ${message}`);
  console.error(failure.message);
};
let reveal;
let opened;
let selectedPaths = [];
dialog.showOpenDialog = async () => ({
  canceled: selectedPaths.length === 0,
  filePaths: selectedPaths,
});
shell.showItemInFolder = (path) => {
  reveal = path;
};
shell.openPath = async (path) => {
  opened = path;
  return '';
};
app.on('quit', () => {
  try {
    if (failure) throw failure;
    assert(status);
    assert.throws(() => process.kill(status.hostPid, 0), 'Harness must exit with the window.');
    assert.throws(() => process.kill(status.corePid, 0), 'Rust must exit with the window.');
    console.log('DESKTOP_SMOKE_RESULT=' + JSON.stringify({ result: 'passed', ...status }));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
});

void import('../../apps/desktop/dist/main.js')
  .then(({ desktopReady }) => desktopReady)
  .then(async (runtime) => {
    assert(runtime);
    const { window } = runtime;
    const web = window.webContents;
    const evaluate = (source) => web.executeJavaScript(source);
    const waitFor = async (source, message) => {
      const deadline = Date.now() + 20_000;
      while (!(await evaluate(source))) {
        assert(Date.now() < deadline, message);
        await delay(100);
      }
    };
    const screenshot = async (suffix = '') => {
      const path = process.env.COMMERCE_SMOKE_SCREENSHOT;
      if (!path) return;
      const extension = extname(path);
      const target = suffix ? path.slice(0, -extension.length) + suffix + extension : path;
      await writeFile(target, (await web.capturePage()).toPNG());
    };
    await waitFor('Boolean(document.querySelector(".commerce-dot.ready"))', 'Rust health response');
    await waitFor('Boolean(document.querySelector(".commerce-brand-name"))', 'Own sidebar brand');
    const workspaceState = JSON.parse(
      await readFile(join(process.env.COMMERCE_HARNESS_HOME, 'storages/workspace.json'), 'utf8'),
    );
    const defaultWorkspace =
      workspaceState.tables.workspaces[workspaceState.global.defaultWorkspaceId];
    assert.equal(
      defaultWorkspace.path,
      join(process.env.COMMERCE_DOCUMENTS_DIR, 'CommerceStudio', 'default-workspace'),
    );
    if (
      [
        'skills',
        'browser-media',
        'browser-forms',
        'browser-runtime',
        'browser-background',
      ].includes(process.env.COMMERCE_SMOKE_FOCUS)
    ) {
      await evaluate('document.querySelector(".commerce-assistant button").click()');
      await waitFor('Boolean(document.querySelector("[contenteditable=true]"))', 'Conversation');
      const end = Date.now() + 15000;
      while (!(await requestBrowserTool('status')).connected.length) {
        assert(Date.now() < end, 'Session connection');
        await delay(100);
      }
      const checks =
        process.env.COMMERCE_SMOKE_FOCUS === 'browser-background'
          ? await checkBrowserBackground(window, requestBrowserTool)
          : process.env.COMMERCE_SMOKE_FOCUS === 'browser-runtime'
            ? await checkBrowserRuntime(window, requestBrowserTool)
            : ['browser-media', 'browser-forms'].includes(process.env.COMMERCE_SMOKE_FOCUS)
              ? await (
                  process.env.COMMERCE_SMOKE_FOCUS === 'browser-forms'
                    ? checkBrowserForms
                    : checkBrowserMedia
                )(requestBrowserTool, (await requestBrowserTool('status')).connected[0])
              : await checkSkills(window, requestBrowserTool, {
                  waitFor,
                  screenshot,
                  directory: process.env.COMMERCE_SMOKE_DIRECTORY,
                  selectPaths: (paths) => {
                    selectedPaths = paths;
                  },
                  opened: () => opened,
                });
      status = { hostPid: runtime.hostPid, corePid: runtime.corePid, ...checks, modelCalls: 0 };
      window.close();
      return;
    }
    await delay(600);
    assert.equal(
      await evaluate('Boolean(document.querySelector("[role=dialog]"))'),
      false,
      'A new desktop profile must start without official login or welcome dialogs.',
    );
    assert.equal(
      await evaluate('document.querySelector(".commerce-brand-name").textContent'),
      'CommerceStudio',
    );
    assert.equal(
      await evaluate('Boolean(document.querySelector(".commerce-desktop-badge"))'),
      false,
    );
    assert.equal(
      await evaluate('/登录|登入|预览版说明|DeepSeek Harness/.test(document.body.innerText)'),
      false,
    );
    const icon = nativeImage.createFromPath(
      fileURLToPath(new URL('../../assets/brand/commerce-studio-app-icon.png', import.meta.url)),
    );
    assert.equal(icon.getSize().width, 256, 'Electron must decode the native icon.');
    await screenshot();

    // Account UI is absent, but the upstream standalone settings launcher must work.
    await evaluate('document.querySelector("button[aria-label=设置]").click()');
    await waitFor('Boolean(document.querySelector("[role=dialog]"))', 'Standalone settings dialog');
    await evaluate(
      '[...document.querySelectorAll("[role=dialog] nav button")].find(b => b.textContent.trim() === "模型").click()',
    );
    await waitFor(
      'document.querySelector("[role=dialog]").innerText.includes("DeepSeek")',
      'Model configuration',
    );
    assert.equal(
      await evaluate(
        '/登录|DeepSeek Account|DeepSeek 账号/.test(document.querySelector("[role=dialog]").innerText)',
      ),
      false,
    );
    await waitFor(
      'Boolean(document.querySelector("[role=dialog] input[type=password]"))',
      'API Key editor',
    );
    await screenshot('-models');
    await evaluate(
      '[...document.querySelectorAll("[role=dialog] button")].find(b => b.textContent.trim() === "关闭").click()',
    );
    await waitFor('!document.querySelector("[role=dialog]")', 'Settings closes');
    await evaluate('document.querySelector("button[aria-label=收起侧边栏]").click()');
    await waitFor(
      'Boolean(document.querySelector("button[aria-label=打开侧边栏]")) && !document.querySelector(".commerce-brand-name")',
      'Collapsed sidebar',
    );
    assert.equal(
      await evaluate(
        'document.querySelector(".commerce-brand-mark svg").getAttribute("aria-label")',
      ),
      'CommerceStudio',
    );
    await screenshot('-collapsed');
    await evaluate('document.querySelector("button[aria-label=设置]").click()');
    await waitFor(
      'Boolean(document.querySelector("[role=dialog]"))',
      'Collapsed standalone settings',
    );
    await evaluate(
      '[...document.querySelectorAll("[role=dialog] button")].find(b => b.textContent.trim() === "关闭").click()',
    );
    await evaluate('document.querySelector("button[aria-label=打开侧边栏]").click()');
    assert.equal(await evaluate('typeof require'), 'undefined');
    assert.equal(await evaluate('window.commerceDesktop.version'), 1);
    assert(web.getLastWebPreferences().sandbox);
    assert(web.getLastWebPreferences().contextIsolation);
    assert.equal(await evaluate('window.commerceDesktop.chooseDirectory()'), null);
    const directory = process.env.COMMERCE_SMOKE_DIRECTORY;
    selectedPaths = [directory];
    const selection = await evaluate('window.commerceDesktop.chooseDirectory()');
    assert.equal(selection.path.toLowerCase(), directory.toLowerCase());
    assert.equal(selection.kind, 'directory');
    await evaluate(`window.commerceDesktop.reveal(${JSON.stringify(selection.id)})`);
    assert.equal(reveal, selection.path);
    await evaluate(`window.commerceDesktop.openDirectory(${JSON.stringify(selection.id)})`);
    assert.equal(opened, selection.path);
    assert.equal(await evaluate('window.__DSH_DIRECTORY_PICKER__.pick()'), selection.path);
    assert.equal(
      await evaluate('window.commerceDesktop.reveal("unselected").then(() => false, () => true)'),
      true,
    );
    selectedPaths = [join(directory, 'sample.txt')];
    const file = await evaluate('window.commerceDesktop.chooseFile()');
    assert.equal(file.kind, 'file');
    assert.equal(
      await evaluate(
        `window.commerceDesktop.openDirectory(${JSON.stringify(file.id)}).then(() => false, () => true)`,
      ),
      true,
    );
    // Verify both navigation directions, keeping the upstream conversation intact.
    await evaluate('document.querySelector(".commerce-assistant button").click()');
    await waitFor(
      `Boolean(document.querySelector('[data-slot="conversation.hero.brand.mark"] .commerce-brand-mark'))`,
      'Own conversation brand',
    );
    assert.equal(await evaluate('Boolean(document.querySelector(".commerce-workbench"))'), false);
    await screenshot('-conversation');
    assert.equal(await evaluate('document.body.innerText.includes("deepseek-harness")'), false);
    const clipboardChecks = await checkClipboard(window, requestBrowserTool, { waitFor });
    const skillChecks = await checkSkills(window, requestBrowserTool, {
      waitFor,
      screenshot,
      directory,
      selectPaths: (paths) => {
        selectedPaths = paths;
      },
      opened: () => opened,
    });
    const imageChecks = await checkImages(window, requestBrowserTool, { waitFor, screenshot });
    const browserChecks = await checkBrowser(window, { waitFor, screenshot });
    const agentBrowserChecks = await checkBrowserTool(window, requestBrowserTool, {
      waitFor,
      screenshot,
    });
    const automationChecks = await checkBrowserAutomation(window, requestBrowserTool, {
      waitFor,
      screenshot,
    });
    const devtoolsChecks = await checkBrowserDevtools(window, requestBrowserTool, {
      screenshot,
      selectPaths: (paths) => {
        selectedPaths = paths;
      },
    });
    const runtimeChecks = await checkBrowserRuntime(window, requestBrowserTool);
    Object.assign(browserChecks, await checkBrowserBackground(window, requestBrowserTool));
    await evaluate(
      '[...document.querySelectorAll("nav button")].find(b=>b.getAttribute("aria-label")==="工作台" || b.textContent.includes("工作台"))?.click()',
    );
    await delay(100);
    assert.equal(await evaluate('Boolean(document.querySelector(".commerce-workbench"))'), true);
    const lightBackground = await evaluate(
      'getComputedStyle(document.querySelector(".commerce-workbench")).backgroundColor',
    );
    const lightStroke = await evaluate(
      'getComputedStyle(document.querySelector(".commerce-brand-mark svg path:last-child")).stroke',
    );
    nativeTheme.themeSource = 'dark';
    await waitFor(
      `getComputedStyle(document.querySelector('.commerce-workbench')).backgroundColor !== ${JSON.stringify(lightBackground)}`,
      'Workbench follows dark theme',
    );
    await waitFor(
      `getComputedStyle(document.querySelector('.commerce-brand-mark svg path:last-child')).stroke !== ${JSON.stringify(lightStroke)}`,
      'Logo follows dark theme',
    );
    await screenshot('-dark');
    status = {
      hostPid: runtime.hostPid,
      corePid: runtime.corePid,
      rendererToRust: true,
      nativeFileBridge: true,
      workspaceNativePicker: true,
      commerceWorkspaceDefault: true,
      windowLifecycle: true,
      isolatedRenderer: true,
      ownBrand: true,
      accountFreeSettings: true,
      apiKeyEditor: true,
      ...clipboardChecks,
      ...skillChecks,
      ...imageChecks,
      ...browserChecks,
      ...agentBrowserChecks,
      ...automationChecks,
      ...devtoolsChecks,
      ...runtimeChecks,
      modelCalls: 0,
    };
    window.close();
  })
  .catch((error) => {
    failure = error;
    console.error(error);
    app.quit();
  });
