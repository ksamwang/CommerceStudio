import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { BrowserWindow, clipboard, webContents } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';

/** Real Gateway + Chromium: task pages never require the user's foreground. */
export async function checkBrowserBackground(window, request) {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(
      `<!doctype html><title>Background task</title><input aria-label="Task input"><button onclick="document.querySelector('output').textContent=document.querySelector('input').value">Save</button><output></output>`,
    );
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  let sessionId = (await request('status')).connected[0];
  const originalSession = sessionId;
  const raw = (name, args = {}) => request('tool', { sessionId, name, args });
  const tool = async (name, args = {}) => {
    const result = await raw(name, args);
    assert.equal(result.isError, false, `${name}: ${JSON.stringify(result).slice(0, 1500)}`);
    return { ...JSON.parse(result.value.data), tabId: result.value.tabId };
  };
  const evaluate = (source) => window.webContents.executeJavaScript(source);
  const wait = async (predicate) => {
    const end = Date.now() + 10000;
    while (!(await predicate())) {
      assert(Date.now() < end, 'Background state change');
      await delay(50);
    }
  };
  const user = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  try {
    await user.loadURL('data:text/html,<textarea aria-label="User work"></textarea>');
    await user.webContents.executeJavaScript('document.querySelector("textarea").focus()');
    const focusedWindow = BrowserWindow.getFocusedWindow()?.id;
    const clipboardBefore = await clipboard.readText();
    assert.equal((await request('open', { sessionId, url: base + '/user-tab' })).isError, false);
    let state = await tool('browser_read');
    const userTab = state.tabId;
    await tool('browser_focus', { tabId: userTab });
    await evaluate(
      `(()=>{const t=document.createElement('textarea');t.id='background-user-work';document.body.append(t);t.focus();})()`,
    );
    assert.equal((await request('open', { sessionId, url: base + '/task' })).isError, false);
    state = await tool('browser_read');
    const taskTab = state.tabId;
    assert.notEqual(taskTab, userTab);
    assert.equal(
      (await tool('browser_tabs')).tabs.find((t) => t.active)?.tabId,
      userTab,
      'Opening a task preserves the visible tab',
    );
    assert.equal(
      await evaluate('document.activeElement.id'),
      'background-user-work',
      'Opening a task preserves renderer input focus',
    );
    await evaluate('document.querySelector("button[aria-label=收起右侧边栏]")?.click()');
    await tool('browser_evaluate', {
      tabId: taskTab,
      expression:
        "setTimeout(()=>document.querySelector('output').textContent='background-finished',800)",
    });
    const pending = raw('browser_wait', {
      tabId: taskTab,
      text: 'background-finished',
      timeoutMs: 5000,
    });
    await delay(100);
    for (const keyCode of 'User typing') user.webContents.sendInputEvent({ type: 'char', keyCode });
    await evaluate('document.querySelector("button[aria-label=展开右侧边栏]")?.click()');
    await evaluate('document.querySelector("button[aria-label=收起右侧边栏]")?.click()');
    assert.equal(
      (await pending).isError,
      false,
      'Unrelated window input and tab switching must not cancel the wait',
    );
    // Run input and screenshot while the task is hidden and another input is in use.
    await evaluate('document.querySelector("button[aria-label=收起右侧边栏]")?.click()');
    state = await tool('browser_read', { tabId: taskTab });
    state = await tool('browser_fill', {
      tabId: taskTab,
      ref: state.elements.find((e) => e.name === 'Task input' && e.ref).ref,
      text: '后台输入',
    });
    assert(state.verified.matches);
    await tool('browser_cdp', {
      tabId: taskTab,
      op: 'send',
      method: 'Runtime.evaluate',
      paramsJson: JSON.stringify({ expression: 'window.rawBackground=true' }),
    });
    // Use fresh refs after raw commands; preserve ordinary operation coverage.
    state = await tool('browser_read', { tabId: taskTab });
    await tool('browser_click', {
      tabId: taskTab,
      ref: state.elements.find((e) => e.name === 'Save' && e.ref).ref,
    });
    const result = await tool('browser_evaluate', {
      tabId: taskTab,
      expression: 'document.querySelector("input").value',
    });
    assert(JSON.stringify(result).includes('后台输入'));
    const shot = await raw('browser_screenshot', { tabId: taskTab });
    assert.equal(shot.isError, false, JSON.stringify(shot));
    assert(shot.value.attachment.width > 0);
    assert.equal(
      await evaluate(
        'Boolean(document.querySelector("[data-sidebar-right-panel][data-sidebar-right-open]"))',
      ),
      false,
      'Background input and screenshots do not expand the sidebar',
    );
    assert.equal(
      await user.webContents.executeJavaScript('document.querySelector("textarea").value'),
      'User typing',
    );
    assert.equal(
      BrowserWindow.getFocusedWindow()?.id,
      focusedWindow,
      'No native window focus change',
    );
    assert((await clipboard.readText()) === clipboardBefore, 'No clipboard use');
    // Retain the owner stream when switching sessions; no cross-session tab routing.
    await request('clipboard-fixture', { sessionId, text: 'Background task owner' });
    await evaluate('document.querySelector("button[aria-label=新建会话]").click()');
    await wait(async () =>
      (await request('status')).connected.some((id) => id !== originalSession),
    );
    sessionId = (await request('status')).connected.find((id) => id !== originalSession);
    assert.equal(
      (await request('open', { sessionId, url: base + '/second-session' })).isError,
      false,
    );
    assert.equal(
      (await raw('browser_read', { tabId: taskTab })).isError,
      true,
      'A second session cannot address the first session task',
    );
    sessionId = originalSession;
    state = await tool('browser_read', { tabId: taskTab });
    assert.equal(state.url, base + '/task', 'The old session remains executable in the background');
    const offscreen = await request('open', { sessionId, url: base + '/offscreen' });
    assert.equal(
      offscreen.isError,
      true,
      'An unmounted new embedded tab fails immediately without switching the user session',
    );
    const guest = webContents
      .getAllWebContents()
      .find((web) => web.getType() === 'webview' && web.getURL() === base + '/task');
    const interrupted = raw('browser_wait', {
      tabId: taskTab,
      text: 'never-arrives',
      timeoutMs: 5000,
    });
    await delay(100);
    guest.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    guest.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    assert.equal((await interrupted).isError, true, 'Manual input on the task page interrupts it');
    assert.equal(
      (await raw('browser_read', { tabId: taskTab })).isError,
      true,
      'Only the touched task is paused',
    );
    sessionId = (await request('status')).connected.find((id) => id !== originalSession);
    const unaffected = await tool('browser_read');
    assert.equal(unaffected.url, base + '/second-session');
    return {
      browserBackgroundOpen: true,
      browserBackgroundInput: true,
      browserBackgroundScreenshot: true,
      browserBackgroundSessionRouting: true,
      browserUnrelatedInputPreserved: true,
      browserBackgroundManualTakeover: true,
    };
  } finally {
    user.destroy();
    await evaluate('document.querySelector("#background-user-work")?.remove()').catch(() => {});
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}
