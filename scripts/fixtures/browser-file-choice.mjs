import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

/** Click the nonmodal conversation request; only this human action opens a picker. */
export async function chooseBrowserFiles(window, request, { screenshot } = {}) {
  assert(request.requiresUserAction && request.requestId, JSON.stringify(request));
  const evaluate = (source) => window.webContents.executeJavaScript(source);
  const end = Date.now() + 5000;
  const selector = `[data-commerce-file-request="${request.requestId}"]`;
  while (!(await evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`))) {
    assert(Date.now() < end, 'Conversation file request renders');
    await delay(30);
  }
  await evaluate(
    `(()=>{const row=document.querySelector(${JSON.stringify(selector)});row.closest('details').open=true;})()`,
  );
  if (screenshot) await screenshot('-browser-file-request');
  await evaluate(`document.querySelector(${JSON.stringify(selector + ' button')}).click()`);
  while (
    await evaluate(
      `window.commerceBrowserNavigation.pendingFiles().then(rows=>rows.some(row=>row.id===${JSON.stringify(request.requestId)}))`,
    )
  ) {
    assert(Date.now() < end, 'Human file choice completed');
    await delay(30);
  }
}
