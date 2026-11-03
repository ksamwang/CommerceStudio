import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { webContents } from 'electron';

export async function checkBrowserTool(window, request, { screenshot }) {
  const counts = new Map();
  const server = createServer((req, res) => {
    counts.set(req.url, (counts.get(req.url) ?? 0) + 1);
    if (req.url === '/close') return;
    if (req.url === '/slow')
      return setTimeout(() => res.end('<title>Background loaded</title>'), 500);
    if (req.url === '/network-error') return res.destroy();
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/opened' });
      res.end();
      return;
    }
    res.writeHead(req.url === '/missing' ? 404 : 200, {
      'content-type': 'text/html; charset=utf-8',
      'x-frame-options': 'DENY',
    });
    res.end('<!doctype html><title>Agent browser test</title><h1>Opened by browser_open</h1>');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const evaluate = (source) => window.webContents.executeJavaScript(source, true);
  const wait = async (predicate, message) => {
    const deadline = Date.now() + 15000;
    while (!(await predicate())) {
      assert(Date.now() < deadline, message);
      await delay(100);
    }
  };
  const guests = () =>
    webContents
      .getAllWebContents()
      .filter((web) => web.getType() === 'webview' && web.hostWebContents === window.webContents);
  try {
    let state;
    await wait(async () => {
      state = await request('status');
      return state.connected.length === 1;
    }, 'Conversation must establish its authenticated control stream.');
    assert.equal(state.toolRegistered, true);
    const sessionId = state.connected[0];
    const initial = await evaluate('document.querySelectorAll("webview").length');
    const result = await request('open', { sessionId, url: base + '/redirect' });
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.equal(result.value.status, 'loaded');
    assert.equal(result.value.url, base + '/opened');
    assert.equal(result.value.title, 'Agent browser test');
    assert.equal(await evaluate('document.querySelectorAll("webview").length'), initial + 1);
    assert(guests().some((web) => web.getURL() === base + '/opened'));
    assert.equal(counts.get('/redirect'), 1, 'A single command must open exactly once.');
    const another = await request('open', {
      sessionId: 'other-browser-test-session',
      url: base + '/another-session',
    });
    assert.equal(another.isError, true);
    assert.equal(
      counts.has('/another-session'),
      false,
      'Another session cannot control the currently connected panel.',
    );
    await screenshot('-agent-browser');
    const host = new URL(window.webContents.getURL());
    for (const url of [
      'javascript:alert(1)',
      'file:///C:/Windows/win.ini',
      'https://user:pass@example.test',
      `http://localhost:${host.port}/`,
    ]) {
      const before = await evaluate('document.querySelectorAll("webview").length');
      const rejected = await request('open', { sessionId, url });
      assert.equal(rejected.isError, true);
      assert.equal(await evaluate('document.querySelectorAll("webview").length'), before);
    }
    const missing = await request('open', { sessionId, url: base + '/missing' });
    assert.equal(missing.isError, true, 'HTTP error pages must not be reported as success.');
    const networkError = await request('open', { sessionId, url: base + '/network-error' });
    assert.equal(networkError.isError, true, 'Native network errors must not report success.');
    const closed = request('open', { sessionId, url: base + '/close' });
    await wait(() => counts.has('/close'), 'Navigation before closing a tab');
    const closing = guests().find((guest) => guest.isLoadingMainFrame());
    assert(closing, 'The pending browser guest must exist.');
    closing.close({ waitForBeforeUnload: false });
    assert.equal((await closed).isError, true, 'Closing a pending tab must fail the request.');
    // Failure after URL submission must settle from Chromium, without retrying the request.
    const slow = request('open', { sessionId, url: base + '/slow' });
    await wait(() => counts.has('/slow'), 'Pending native navigation');
    await evaluate(
      '[...document.querySelectorAll("nav button")].find(b=>b.getAttribute("aria-label")==="工作台" || b.textContent.includes("工作台"))?.click()',
    );
    const background = await slow;
    assert.equal(background.isError, false, 'Switching away must preserve the original request.');
    assert(
      (await request('status')).connected.includes(sessionId),
      'Retained session keeps its control stream.',
    );
    const offscreen = await request('open', { sessionId, url: base + '/offscreen' });
    assert.equal(
      offscreen.isError,
      true,
      'Unshown embedded sessions do not create unmounted tabs or switch the user conversation.',
    );
    assert.equal(counts.has('/offscreen'), false);
    assert.equal(counts.get('/slow'), 1, 'Interrupted commands must never be retried.');
    await evaluate('document.querySelector(".commerce-assistant button").click()');
    await wait(
      async () => (await request('status')).connected.includes(sessionId),
      'Control stream must reconnect when returning.',
    );
    const again = await request('open', { sessionId, url: base + '/again' });
    assert.equal(again.isError, false, 'A failed request must not poison later commands.');
    // Leave the column collapsed before returning to the workbench.
    await evaluate('document.querySelector("button[aria-label=收起右侧边栏]")?.click()');
    return {
      agentBrowserOpen: true,
      nativeLoadAcknowledged: true,
      browserOpenFailures: true,
      browserOpenSessionIsolation: true,
    };
  } catch (error) {
    await screenshot('-agent-browser-failed');
    throw error;
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}
