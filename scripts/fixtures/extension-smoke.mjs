import assert from 'node:assert/strict';
import { app, dialog, nativeImage } from 'electron';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { writeFile, mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { screenshotNoiseExpression } from './browser-screenshot-noise.mjs';
import { checkBrowserMedia } from './browser-media-smoke.mjs';
import { checkBrowserForms } from './browser-form-smoke.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url),
  children = require('node:child_process');
const fork = children.fork;
let host,
  nextId = 0,
  chrome,
  started = 0;
const stopChrome = async () => {
  if (!chrome || chrome.exitCode !== null) return;
  const stopped = new Promise((resolve) => chrome.once('exit', resolve));
  if (process.platform === 'win32')
    children.spawnSync('taskkill.exe', ['/pid', String(chrome.pid), '/t', '/f'], {
      windowsHide: true,
      stdio: 'ignore',
    });
  else chrome.kill();
  await stopped;
};
const pending = new Map();
children.fork = (entry, args, options) => {
  children.fork = fork;
  syncBuiltinESMExports();
  host = fork(fileURLToPath(new URL('./browser-tool-host.mjs', import.meta.url)), args, options);
  host.on('message', (message) => {
    if (message?.test === 'browser-tool') {
      const row = pending.get(message.id);
      if (!row) return;
      pending.delete(message.id);
      clearTimeout(row.timer);
      if (message.error) row.reject(new Error(message.error));
      else row.resolve(message.result);
    }
  });
  return host;
};
syncBuiltinESMExports();
const request = (action, args = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => reject(new Error('Extension test request timed out')), 30000);
    pending.set(id, { resolve, reject, timer });
    host.send({ test: 'browser-tool', id, action, ...args });
  });
dialog.showErrorBox = (title, message) => console.error(title, message);
const uploadPath = join(process.env.COMMERCE_EXTENSION_TEST_DIR, 'extension-upload.txt');
await writeFile(uploadPath, 'External browser upload fixture');
const profileDirectory = join(process.env.COMMERCE_EXTENSION_TEST_DIR, 'chrome-profile');
const downloadDirectory = join(process.env.COMMERCE_EXTENSION_TEST_DIR, 'downloads');
await mkdir(join(profileDirectory, 'Default'), { recursive: true });
await mkdir(downloadDirectory, { recursive: true });
await writeFile(
  join(profileDirectory, 'Default', 'Preferences'),
  JSON.stringify({
    download: { default_directory: downloadDirectory, prompt_for_download: false },
    savefile: { default_directory: downloadDirectory },
  }),
);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [uploadPath] });
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (details) => {
    if (details.level === 'error' || details.level === 'warning')
      console.error('Renderer:', details.message);
  });
});
const server = createServer((req, res) => {
  if (req.url === '/api-image') {
    res.setHeader('content-type', 'image/png');
    return res.end(
      nativeImage.createFromBitmap(Buffer.from([30, 60, 90, 255]), { width: 1, height: 1 }).toPNG(),
    );
  }
  if (req.url === '/started') {
    started++;
    return res.end('ok');
  }
  if (req.url === '/missing') {
    res.writeHead(404);
    return res.end('Missing page');
  }
  if (req.url === '/download') {
    res.setHeader('Content-Disposition', 'attachment; filename="extension.txt"');
    return res.end('Extension download');
  }
  if (req.url === '/frame') {
    res.setHeader('Content-Type', 'text/html');
    return res.end('<label>Frame input<input aria-label="Frame input"></label>');
  }
  if (req.url === '/api') {
    res.setHeader('content-type', 'application/json');
    return res.end('{"ok":true,"source":"chrome-extension"}');
  }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(
    `<!doctype html><title>User browser fixture</title><label>Email<input aria-label="Email"></label><button onclick="document.querySelector('output').textContent='Saved '+document.querySelector('input').value">Save</button><output></output><p>Existing user browser page</p><input aria-label="Upload" type="file"><iframe src="/frame"></iframe><iframe src="http://localhost:${server.address().port}/frame"></iframe><div id="shadow"></div><script>window.userBrowserValue=42;document.cookie='fixture_session=existing-profile;path=/;max-age=86400';document.querySelector('#shadow').attachShadow({mode:'open'}).innerHTML='<label>Shadow input<input aria-label="Shadow input"></label>';</script>`,
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const wait = async (predicate, label) => {
  const deadline = Date.now() + 35000;
  while (!(await predicate())) {
    assert(Date.now() < deadline, label);
    await delay(100);
  }
};
void import('../../apps/desktop/dist/main.js')
  .then(({ desktopReady }) => desktopReady)
  .then(async (runtime) => {
    const window = runtime.window;
    await wait(
      async () =>
        window.webContents.executeJavaScript(
          'Boolean(document.querySelector(".commerce-dot.ready")) && Boolean(document.querySelector("button[aria-label=新建会话]"))',
        ),
      'Workbench',
    );
    let chromeLog = '';
    const launchChrome = () => {
      chrome = children.spawn(
        process.env.COMMERCE_CHROME_BIN,
        [
          `--user-data-dir=${profileDirectory}`,
          `--load-extension=${join(root, 'extensions/chrome')}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-sync',
          '--disable-features=ChromeWhatsNewUI',
          '--window-size=1100,800',
          base,
        ],
        { env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
      );
      chrome.stdout.resume();
      chrome.stderr.on('data', (data) => {
        chromeLog += data;
      });
    };
    launchChrome();
    await window.webContents.executeJavaScript(
      'document.querySelector("button[aria-label=新建会话]").click()',
    );
    let sessionId;
    await wait(async () => {
      sessionId = (await request('status')).connected[0];
      return sessionId;
    }, 'Harness browser session');
    await request('clipboard-fixture', {
      sessionId,
      text: 'Browser extension integration fixture',
    });
    await wait(
      async () =>
        window.webContents.executeJavaScript(
          "[...document.querySelectorAll('button')].some(b => /^会话.+的操作$/.test(b.getAttribute('aria-label') ?? ''))",
        ),
      'Persisted Harness session',
    );
    await wait(
      async () => (await request('status')).connected.includes(sessionId),
      'Persisted session control stream',
    );
    const raw = (name, args = {}) => request('tool', { sessionId, name, args });
    const tool = async (name, args = {}) => {
      const result = await raw(name, args);
      assert.equal(result.isError, false, `${name}: ${JSON.stringify(result).slice(0, 1500)}`);
      return JSON.parse(result.value.data);
    };
    let connection;
    try {
      await wait(async () => {
        connection = (await tool('browser_connections')).connections.find(
          (item) => item.kind === 'extension',
        );
        return connection;
      }, 'Chrome extension -> real native host -> Electron pipe connection. ' + chromeLog);
      assert(connection.connectionId && connection.profileId && connection.instanceId);
      await window.webContents.executeJavaScript(
        '[...document.querySelectorAll("nav button")].find(b=>b.getAttribute("aria-label")==="工作台" || b.textContent.includes("工作台"))?.click()',
      );
      await wait(
        async () =>
          window.webContents.executeJavaScript(
            'Boolean(document.querySelector(".commerce-browser-connections button:not([disabled])[aria-pressed]"))',
          ),
        'Workbench remembers the visible conversation',
      );
      await window.webContents.executeJavaScript(
        '[...document.querySelectorAll(".commerce-browser-connections button[aria-pressed]")].find(b=>b.textContent.includes("我的 Chrome")).click()',
      );
      await wait(
        async () =>
          window.webContents.executeJavaScript(
            'Boolean([...document.querySelectorAll(".commerce-browser-connections button")].find(b=>b.textContent.includes("我的 Chrome") && b.getAttribute("aria-pressed")==="true"))',
          ),
        'Workbench selects the external executor',
      );
      await window.webContents.executeJavaScript(
        'document.querySelector(".commerce-assistant button").click()',
      );
      await wait(
        async () => (await request('status')).connected.includes(sessionId),
        'Return to original conversation',
      );
      assert.equal(
        (await tool('browser_connections')).selected.connectionId,
        connection.connectionId,
      );
      await tool('browser_use', { connectionId: connection.connectionId });
      const tabs = await tool('browser_tabs');
      const existing = tabs.tabs.find((tab) => tab.url === base + '/');
      assert(existing, 'Discover pre-existing user Chrome tabs');
      const tabId = existing.tabId;
      await tool('browser_focus', { tabId });
      await tool('browser_evaluate', {
        tabId,
        expression:
          'document.querySelector("input").focus();document.querySelector("input").value="user-kept"',
      });
      const foreground = (await tool('browser_tabs')).tabs
        .filter((tab) => tab.active)
        .map((tab) => tab.tabId);
      const backgroundOpened = await window.webContents.executeJavaScript(
        `window.commerceBrowserNavigation.external(${JSON.stringify({ kind: 'open', id: 'background-api-check', sessionId, url: base + '/background-api', background: true })})`,
      );
      assert(backgroundOpened.handled && backgroundOpened.result.status === 'loaded');
      const background = (await tool('browser_tabs')).tabs.find(
        (tab) => tab.url === base + '/background-api',
      );
      assert(background && !background.active, 'API context opens without selecting a tab');
      // Deterministically reproduce a dormant page instead of waiting for the
      // browser's variable memory-saving threshold. Focus changes are setup only.
      await tool('browser_focus', { tabId: background.tabId });
      await tool('browser_evaluate', {
        tabId: background.tabId,
        expression:
          'document.addEventListener("freeze",()=>{globalThis.__apiFrozen=true},{once:true});true',
      });
      await tool('browser_cdp', {
        tabId: background.tabId,
        op: 'send',
        method: 'Page.setWebLifecycleState',
        paramsJson: JSON.stringify({ state: 'frozen' }),
      });
      await tool('browser_focus', { tabId });
      await tool('browser_evaluate', {
        tabId,
        expression:
          'document.querySelector("input").focus();document.querySelector("input").value="user-kept"',
      });
      const apiResult = await tool('browser_evaluate', {
        tabId: background.tabId,
        expression:
          'new Promise(r=>setTimeout(r,200)).then(()=>fetch("/api",{credentials:"include"})).then(r=>r.json()).then(r=>({...r,frozen:globalThis.__apiFrozen,visibility:document.visibilityState}))',
      });
      assert.equal(apiResult.result.result.value.source, 'chrome-extension');
      assert.equal(apiResult.result.result.value.frozen, true);
      assert.equal(apiResult.result.result.value.visibility, 'hidden');
      const imageResult = await raw('browser_image', {
        tabId: background.tabId,
        url: base + '/api-image',
      });
      assert(
        !imageResult.isError && imageResult.value.attachment?.attachmentId,
        JSON.stringify(imageResult),
      );
      assert.deepEqual(
        (await tool('browser_tabs')).tabs.filter((tab) => tab.active).map((tab) => tab.tabId),
        foreground,
      );
      const userInput = await tool('browser_evaluate', {
        tabId,
        expression:
          '({focused:document.activeElement===document.querySelector("input"),value:document.querySelector("input").value})',
      });
      assert.deepEqual(userInput.result.result.value, { focused: true, value: 'user-kept' });
      await tool('browser_close', { tabId: background.tabId });
      if (process.env.COMMERCE_EXTENSION_FOCUS === 'taobao-api') {
        console.log(
          'EXTENSION_SMOKE_RESULT=' +
            JSON.stringify({
              result: 'passed',
              backgroundApi: true,
              frozenBackgroundApiResumed: true,
              backgroundImage: true,
              foregroundTabAndInputPreserved: true,
              realChrome: true,
              modelCalls: 0,
              livePublication: false,
            }),
        );
        await stopChrome();
        window.close();
        return;
      }
      await tool('browser_focus', { tabId });
      const mediaChecks = await checkBrowserMedia(request, sessionId);
      await tool('browser_focus', { tabId });
      let state = await tool('browser_read');
      assert(state.elements.some((item) => item.name === 'Existing user browser page'));
      const email = state.elements.find((item) => item.name === 'Email' && item.ref).ref;
      state = await tool('browser_fill', { tabId, ref: email, text: 'user-browser@example.com' });
      const save = state.elements.find((item) => item.name === 'Save' && item.ref).ref;
      await tool('browser_click', { tabId, ref: save });
      await tool('browser_wait', { tabId, text: 'Saved user-browser@example.com' });
      state = await tool('browser_read', { tabId });
      const frames = state.elements.filter(
        (item) => item.name === 'Frame input' && item.tag === 'input',
      );
      assert.equal(frames.length, 2, 'Same-origin and cross-origin iframe observations');
      for (const frame of frames) {
        state = await tool('browser_read', { tabId });
        const ref = state.elements.find(
          (item) => item.frame === frame.frame && item.tag === 'input',
        ).ref;
        await tool('browser_fill', { tabId, ref, text: 'Frame value' });
      }
      state = await tool('browser_read', { tabId });
      await tool('browser_fill', {
        tabId,
        ref: state.elements.find((item) => item.name === 'Shadow input' && item.tag === 'input')
          .ref,
        text: 'Shadow value',
      });
      state = await tool('browser_read', { tabId });
      const uploaded = await tool('browser_upload', {
        tabId,
        ref: state.elements.find((item) => item.tag === 'input' && item.type === 'file').ref,
      });
      assert(uploaded.uploaded);
      await tool('browser_downloads', { tabId, op: 'configure' });
      await tool('browser_evaluate', {
        tabId,
        expression: `(()=>{const a=document.createElement('a');a.href='/download';a.download='extension.txt';document.body.append(a);a.click();a.remove()})()`,
      });
      await wait(
        async () =>
          (await tool('browser_downloads', { tabId, op: 'list' })).downloads.some(
            (item) => item.name === 'extension.txt' && item.state === 'completed',
          ),
        'Real Chrome download API',
      );
      const value = await tool('browser_evaluate', {
        tabId,
        expression: 'window.userBrowserValue',
      });
      assert.equal(value.result.result.value, 42);
      const cookies = await tool('browser_cookies', { tabId, op: 'list', revealValues: true });
      assert(
        cookies.items.some(
          (row) => row.name === 'fixture_session' && row.value === 'existing-profile',
        ),
      );
      const doc = await tool('browser_cdp', { tabId, op: 'send', method: 'DOM.getDocument' });
      assert(doc.result.root.nodeId);
      await tool('browser_network', { tabId, op: 'start' });
      await tool('browser_evaluate', { tabId, expression: `fetch('/api').then(r=>r.json())` });
      assert((await tool('browser_network', { tabId, op: 'list', filter: '/api' })).items.length);
      const position = (
        await tool('browser_evaluate', {
          tabId,
          expression:
            '(()=>{const b=document.querySelector("button");b.onclick=()=>document.querySelector("output").textContent="Pointer clicked";const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:innerWidth,height:innerHeight}})()',
        })
      ).result.result.value;
      await tool('browser_evaluate', {
        tabId,
        expression: screenshotNoiseExpression,
      });
      const screenshot = await raw('browser_screenshot', { tabId });
      assert(
        !screenshot.isError && screenshot.value.attachment?.attachmentId,
        'Large browser screenshot: ' + JSON.stringify(screenshot).slice(0, 1500),
      );
      assert(
        screenshot.value.attachment.bytes > 262144,
        'Fixture must exceed the default Gateway 256 KiB uplink inbox',
      );
      const shot = JSON.parse(screenshot.value.data);
      await tool('browser_pointer', {
        tabId,
        screenshotId: shot.screenshotId,
        kind: 'click',
        x: (position.x * shot.width) / position.width,
        y: (position.y * shot.height) / position.height,
      });
      await tool('browser_wait', { tabId, text: 'Pointer clicked' });
      const nextScreenshot = await raw('browser_screenshot', { tabId });
      assert(!nextScreenshot.isError && nextScreenshot.value.attachment?.attachmentId);
      assert(
        (await request('status')).connected.includes(sessionId),
        'Repeated large screenshots preserve the session control stream',
      );
      await tool('browser_evaluate', {
        tabId,
        expression: "document.querySelector('#screenshot-noise').remove()",
      });
      const large = await tool('browser_evaluate', { tabId, expression: `'x'.repeat(90000)` });
      assert(large.resultId && large.nextOffset);
      const page = await tool('browser_cdp', {
        tabId,
        op: 'result',
        resultId: large.resultId,
        offset: 60000,
        limit: 40000,
      });
      assert.equal(page.nextOffset, null);
      const opened = await request('open', { sessionId, url: base + '/second' });
      assert(!opened.isError);
      assert.equal((await tool('browser_tabs')).tabs.length, tabs.tabs.length + 1);
      assert(
        (await request('open', { sessionId, url: base + '/missing' })).isError,
        'HTTP 404 is never reported as a successful open',
      );
      await tool('browser_focus', { tabId });
      await tool('browser_history', { tabId, direction: 'reload' });
      assert.equal(
        (await tool('browser_evaluate', { tabId, expression: 'window.userBrowserValue' })).result
          .result.value,
        42,
      );
      // The connection dies while a side-effecting script is pending. No command is replayed.
      const uncertain = raw('browser_evaluate', {
        tabId,
        expression:
          'localStorage.setItem("executions",String(Number(localStorage.getItem("executions")||0)+1));fetch("/started");new Promise(()=>{})',
      });
      await wait(() => started, 'Side effect dispatched before disconnect');
      await stopChrome();
      assert((await uncertain).isError);
      await wait(
        async () =>
          !(await tool('browser_connections')).connections.some(
            (item) => item.kind === 'extension',
          ),
        'Native port disconnect',
      );
      assert(
        (await raw('browser_tabs')).isError,
        'A disconnected selection never silently falls back to embedded',
      );
      launchChrome();
      let reconnected;
      await wait(async () => {
        reconnected = (await tool('browser_connections')).connections.find(
          (item) => item.kind === 'extension',
        );
        return reconnected;
      }, 'Chrome restart reconnect');
      assert.equal(reconnected.profileId, connection.profileId, 'Persistent profile identity');
      assert.notEqual(
        reconnected.instanceId,
        connection.instanceId,
        'Browser instance identity changes after restart',
      );
      assert(
        (await tool('browser_connections')).selected.stale,
        'Old connection selection is visibly stale',
      );
      assert((await raw('browser_tabs')).isError);
      await tool('browser_use', { connectionId: reconnected.connectionId });
      let restored;
      await wait(async () => {
        restored = (await tool('browser_tabs')).tabs.find((tab) => tab.url === base + '/');
        return Boolean(restored);
      }, 'Restored tab navigation committed');
      await tool('browser_focus', { tabId: restored.tabId });
      await tool('browser_read', { tabId: restored.tabId });
      assert.equal(
        started,
        1,
        'Server observes exactly one side effect across disconnect and reconnect',
      );
      const formChecks = await checkBrowserForms(request, sessionId);
      await tool('browser_use', { connectionId: 'embedded' });
      assert.equal((await tool('browser_connections')).selected.connectionId, 'embedded');
      console.log(
        'EXTENSION_SMOKE_RESULT=' +
          JSON.stringify({
            result: 'passed',
            realChrome: true,
            realRustNativeHost: true,
            harnessToolsToUserBrowser: true,
            existingProfileTabs: true,
            sharedPageAutomation: true,
            screenshotAttachment: true,
            ...mediaChecks,
            ...formChecks,
            largeScreenshotStreamContinuity: true,
            rawCdpAndJavaScript: true,
            networkAndCookies: true,
            nativeMessageChunking: true,
            disconnectWithoutReplay: true,
            profileRestartAndReselect: true,
            iframeAndShadowDom: true,
            nativeUpload: true,
            browserManagedDownload: true,
            visualPointer: true,
            workbenchExecutorSelection: true,
            modelCalls: 0,
          }),
      );
      await stopChrome();
      window.close();
    } catch (error) {
      console.error(error, chromeLog.slice(-4000));
      await stopChrome();
      window.close();
      process.exitCode = 1;
    }
  })
  .catch(async (error) => {
    console.error(error);
    await stopChrome();
    app.exit(1);
  });
app.on('quit', () => {
  void stopChrome();
  server.closeAllConnections();
  server.close();
});
