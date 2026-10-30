import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { BrowserWindow, shell, webContents } from 'electron';

/** Exercise the real Harness Browser UI and Chromium guests against disposable local pages. */
export async function checkBrowser(window, { waitFor, screenshot }) {
  const originalOpenExternal = shell.openExternal;
  const externalRequests = [];
  shell.openExternal = async (url) => {
    externalRequests.push(url);
  };
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'x-frame-options': 'DENY',
    });
    response.end(`<!doctype html><title>Browser check ${request.url}</title>
      <style>body{font:16px system-ui;background:#f5f7fb;padding:40px;color:#202a35}h1{font-size:24px}a{color:#3569d4}</style>
      <h1>CommerceStudio 浏览器验证</h1><p>独立 Chromium 页面 · ${request.url}</p>
      <a id="next" href="/two">第二页</a>
      <script>window.pageState = 'kept';</script>`);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const owner = window.webContents;
  const evaluate = (source) => owner.executeJavaScript(source, true);
  const wait = async (predicate, message) => {
    const deadline = Date.now() + 15_000;
    while (!(await predicate())) {
      assert(Date.now() < deadline, message);
      await delay(100);
    }
  };
  const submit = async (url) => {
    await evaluate(`(() => {
      const input = document.querySelector('input[placeholder="输入 HTTP(S) 地址"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(url)});
      input.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await evaluate(
      `document.querySelector('input[placeholder="输入 HTTP(S) 地址"]').closest('form').requestSubmit()`,
    );
  };
  try {
    await evaluate('document.querySelector("button[aria-label=打开右侧边栏]").click()');
    await waitFor(
      '[...document.querySelectorAll("button")].some(b => b.textContent.includes("浏览器") && b.textContent.includes("浏览网页"))',
      'Browser guide entry',
    );
    await screenshot('-browser-start');
    await evaluate(
      '[...document.querySelectorAll("button")].find(b => b.textContent.includes("浏览器") && b.textContent.includes("浏览网页")).click()',
    );
    await waitFor(
      `Boolean(document.querySelector('input[placeholder="输入 HTTP(S) 地址"]'))`,
      'Browser address bar',
    );
    const hostOrigin = new URL(owner.getURL()).origin;
    for (const [url, text] of [
      ['file:///C:/Windows/win.ini', '只支持 HTTP'],
      [hostOrigin, '应用自身'],
      ['https://user:password@example.test', '用户名或密码'],
    ]) {
      await submit(url);
      await waitFor(
        `document.body.innerText.includes(${JSON.stringify(text)})`,
        'Rejected browser address',
      );
      assert.equal(await evaluate('document.querySelectorAll("webview").length'), 0);
    }
    await submit(base + '/one');
    let guest;
    await wait(() => {
      guest = webContents
        .getAllWebContents()
        .find(
          (contents) => contents.getType() === 'webview' && contents.getURL() === base + '/one',
        );
      return Boolean(guest && !guest.isLoading());
    }, 'Real Electron browser page must load despite X-Frame-Options DENY.');
    const preferences = guest.getLastWebPreferences();
    assert(preferences.sandbox && preferences.contextIsolation && preferences.webSecurity);
    assert.equal(preferences.nodeIntegration, false);
    assert.equal(preferences.webviewTag, false);
    assert(!preferences.preload, 'Visited pages must never receive the application preload.');
    assert.notEqual(guest.session, owner.session);
    assert.deepEqual(
      await guest.executeJavaScript(
        '[typeof require, typeof commerceDesktop, typeof dshDesktop, typeof commerceBrowserNavigation]',
      ),
      ['undefined', 'undefined', 'undefined', 'undefined'],
    );
    assert.equal(await guest.executeJavaScript('window.pageState'), 'kept');
    await waitFor(
      `document.querySelector('input[placeholder="输入 HTTP(S) 地址"]').value === ${JSON.stringify(base + '/one')}`,
      'Observed address',
    );
    await waitFor(
      'document.querySelector("webview").getAttribute("aria-label") === "Browser check /one"',
      'First page observed by the Harness controller',
    );
    await screenshot('-browser');
    await guest.executeJavaScript('document.querySelector("#next").click()', true);
    await wait(() => guest.getURL() === base + '/two' && !guest.isLoading(), 'In-page navigation');
    await waitFor('!document.querySelector("button[aria-label=后退]").disabled', 'Back enabled');
    await evaluate('document.querySelector("button[aria-label=后退]").click()');
    await wait(() => guest.getURL() === base + '/one' && !guest.isLoading(), 'Browser back');
    await evaluate('document.querySelector("button[aria-label=前进]").click()');
    await wait(() => guest.getURL() === base + '/two' && !guest.isLoading(), 'Browser forward');
    const beforeReload = requests;
    await evaluate('document.querySelector("button[aria-label=刷新]").click()');
    await wait(() => requests > beforeReload && !guest.isLoading(), 'Browser reload');
    await evaluate('document.querySelector("button[aria-label=在系统浏览器中打开]").click()');
    await wait(() => externalRequests[0] === base + '/two', 'Explicit external-browser action');
    for (const hostname of ['127.0.0.1', 'localhost', '[::1]']) {
      const url = new URL(hostOrigin);
      url.hostname = hostname;
      await assert.rejects(
        () => guest.session.fetch(url.href),
        'Guest must not reach the Harness Host or its loopback aliases.',
      );
    }
    await guest.executeJavaScript('window.pageState = "still-alive"');
    await evaluate('document.querySelector("button[aria-label=收起右侧边栏]").click()');
    await delay(200);
    assert(!guest.isDestroyed());
    await evaluate('document.querySelector("button[aria-label=打开右侧边栏]").click()');
    assert.equal(await guest.executeJavaScript('window.pageState'), 'still-alive');

    // A renderer-created webview without a main-issued lease cannot attach at all.
    let rejected = false;
    owner.once('will-attach-webview', (event) => {
      rejected = event.defaultPrevented;
    });
    await evaluate(`(() => {
      const rogue = document.createElement('webview');
      rogue.id = 'rogue-browser'; rogue.src = ${JSON.stringify(base + '/rogue')};
      rogue.setAttribute('partition', 'persist:unapproved');
      document.body.append(rogue);
    })()`);
    await wait(() => rejected, 'Unapproved guest attachment must be denied.');
    await evaluate('document.querySelector("#rogue-browser").remove()');

    const reservation = await evaluate('window.dshDesktop.browser.acquire("session:browser-test")');
    const shared = await evaluate('window.dshDesktop.browser.acquire("session:browser-test")');
    const separate = await evaluate('window.dshDesktop.browser.acquire("session:browser-other")');
    assert.equal(reservation.partition, shared.partition);
    assert.notEqual(shared.partition, separate.partition);
    assert(!reservation.partition.startsWith('persist:'));
    assert.notEqual(reservation.partition, preferences.partition);
    // Even a valid lease cannot attach an app preload or renderer-requested privileges.
    const preload = new URL('../../apps/desktop/dist/preload.cjs', import.meta.url).href;
    await evaluate(`(() => {
      const probe = document.createElement('webview');
      probe.id = 'browser-policy-probe';
      probe.setAttribute('partition', ${JSON.stringify(reservation.partition)});
      probe.setAttribute('preload', ${JSON.stringify(preload)});
      probe.setAttribute('nodeintegration', '');
      probe.setAttribute('webpreferences', 'sandbox=no,contextIsolation=no,webSecurity=no');
      probe.src = ${JSON.stringify('about:blank#' + reservation.lease)};
      document.body.append(probe);
    })()`);
    let probe;
    await wait(() => {
      probe = webContents
        .getAllWebContents()
        .find(
          (w) => w.getType() === 'webview' && w.getURL() === 'about:blank#' + reservation.lease,
        );
      return Boolean(probe && !probe.isLoading());
    }, 'Approved probe guest');
    const hardened = probe.getLastWebPreferences();
    assert(hardened.sandbox && hardened.contextIsolation && hardened.webSecurity);
    assert.equal(hardened.nodeIntegration, false);
    assert(!hardened.preload);
    assert.deepEqual(await probe.executeJavaScript('[typeof require, typeof commerceDesktop]'), [
      'undefined',
      'undefined',
    ]);
    for (const item of [reservation, shared, separate])
      await evaluate(`window.dshDesktop.browser.release(${JSON.stringify(item.lease)})`);
    assert(probe.isDestroyed(), 'Releasing a lease must destroy its guest.');
    await evaluate('document.querySelector("#browser-policy-probe").remove()');

    const windowsBefore = BrowserWindow.getAllWindows().length;
    await guest.executeJavaScript(
      `window.open(${JSON.stringify(base + '/popup')}, '_blank'); void 0;`,
      true,
    );
    let popup;
    await wait(() => {
      popup = webContents
        .getAllWebContents()
        .find(
          (contents) => contents.getType() === 'webview' && contents.getURL() === base + '/popup',
        );
      return Boolean(popup && !popup.isLoading());
    }, 'Approved popup must become another Harness Browser tab.');
    assert.equal(BrowserWindow.getAllWindows().length, windowsBefore);
    assert.equal(popup.session, guest.session, 'Tabs in the same workspace share site storage.');
    assert(!guest.isDestroyed(), 'Switching browser tabs must keep the previous page alive.');
    await screenshot('-browser-tabs');
    return {
      nativeBrowser: true,
      browserNavigation: true,
      browserTabs: true,
      browserIsolation: true,
    };
  } catch (error) {
    console.log(
      'BROWSER_TEST_STATE=' +
        JSON.stringify({
          controls: await evaluate(
            `([...document.querySelectorAll('button[aria-label="后退"]')].map(b => ({disabled:b.disabled, width:b.getBoundingClientRect().width})))`,
          ),
          guests: webContents
            .getAllWebContents()
            .filter((w) => w.getType() === 'webview')
            .map((w) => ({
              url: w.getURL(),
              back: w.navigationHistory.canGoBack(),
              history: w.navigationHistory.length(),
            })),
        }),
    );
    await screenshot('-browser-failed');
    throw error;
  } finally {
    shell.openExternal = originalOpenExternal;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}
