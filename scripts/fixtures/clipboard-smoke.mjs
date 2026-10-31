import assert from 'node:assert/strict';
import { clipboard, ClipboardItem } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';

/** Exercise upstream copy buttons and verify the real operating-system clipboard. */
export async function checkClipboard(window, request, { waitFor }) {
  const saved = await Promise.all(
    (await clipboard.read()).map(
      async (item) =>
        new ClipboardItem(
          Object.fromEntries(
            await Promise.all(item.types.map(async (type) => [type, await item.getType(type)])),
          ),
        ),
    ),
  );
  try {
    return await checkCopyActions(window, request, waitFor);
  } finally {
    if (saved.length) await clipboard.write(saved);
    else clipboard.clear();
  }
}

async function checkCopyActions(window, request, waitFor) {
  const web = window.webContents;
  const evaluate = (source) => web.executeJavaScript(source, true);
  // Windows stores native plain-text line breaks as CRLF.
  const readText = async () => (await clipboard.readText()).replaceAll('\r\n', '\n');
  window.focus();
  web.focus();
  const text = '看看隐私政策有什么\n中文、emoji 🛍️ 和 https://example.test/privacy';
  const write = await evaluate(`navigator.clipboard.writeText(${JSON.stringify(text)}).then(
    () => 'written', error => error.name + ': ' + error.message)`);
  assert.equal(write, 'written', 'The desktop must allow text copying to the system clipboard.');
  // Chromium may acknowledge before the native asynchronous clipboard reader
  // observes the new sequence number on Windows.
  const clipboardDeadline = Date.now() + 5000;
  while ((await readText()) !== text) {
    assert(Date.now() < clipboardDeadline, 'Native clipboard must observe the completed write.');
    await delay(50);
  }
  assert.equal(
    await evaluate(`navigator.clipboard.readText().then(
    () => 'allowed', error => error.name)`),
    'NotAllowedError',
    'Copy support must not grant arbitrary clipboard reads.',
  );

  let sessionId;
  const deadline = Date.now() + 15000;
  while (!sessionId) {
    sessionId = (await request('status')).connected[0];
    assert(Date.now() < deadline, 'Conversation control stream');
    if (!sessionId) await delay(100);
  }
  await request('clipboard-fixture', { sessionId, text });
  await waitFor(
    `[...document.querySelectorAll('button')].some(b =>
    /复制/.test(b.getAttribute('aria-label') ?? ''))`,
    'Message copy button',
  );
  await clipboard.writeText('message copy did not run');
  await evaluate(`[...document.querySelectorAll('button')].find(b =>
    /复制/.test(b.getAttribute('aria-label') ?? '')).click()`);
  const waitClipboard = async (expected) => {
    const deadline = Date.now() + 5000;
    while ((await readText()) !== expected) {
      assert(Date.now() < deadline, 'Copy button must write the exact text to the OS clipboard.');
      await delay(50);
    }
  };
  await waitClipboard(text);
  await waitFor(
    `[...document.querySelectorAll('button')].some(b =>
    /^会话.+的操作$/.test(b.getAttribute('aria-label') ?? ''))`,
    'Session row actions',
  );
  await evaluate(`[...document.querySelectorAll('button')].find(b =>
    /^会话.+的操作$/.test(b.getAttribute('aria-label') ?? '')).click()`);
  await waitFor(
    `[...document.querySelectorAll('[role=menuitem]')].some(b =>
    /复制 Session ID/.test(b.textContent))`,
    'Copy Session ID menu',
  );
  await clipboard.writeText('session ID copy did not run');
  await evaluate(`[...document.querySelectorAll('[role=menuitem]')].find(b =>
    /复制 Session ID/.test(b.textContent)).click()`);
  await waitClipboard(sessionId);
  return { nativeClipboardWrite: true, messageCopy: true, sessionIdCopy: true };
}
