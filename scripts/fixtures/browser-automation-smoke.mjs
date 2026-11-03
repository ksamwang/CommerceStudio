import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { webContents } from 'electron';
import { screenshotNoiseExpression } from './browser-screenshot-noise.mjs';
import { checkBrowserMedia } from './browser-media-smoke.mjs';
import { checkBrowserForms } from './browser-form-smoke.mjs';

/** Real public tools -> authenticated Gateway -> visible Chromium, with zero model calls. */
export async function checkBrowserAutomation(window, request, { waitFor, screenshot }) {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/frame')
      return res.end(
        '<label>Frame email<input aria-label="Frame email"></label><button onclick="this.textContent=\'Frame clicked\'">Frame action</button>',
      );
    if (req.url === '/long')
      return res.end(
        '<title>Long page</title>' +
          Array.from({ length: 700 }, (_, i) => `<button>Long item ${i}</button>`).join(''),
      );
    if (req.url === '/next') return res.end('<title>Next page</title><h1>Next page verified</h1>');
    res.end(`<!doctype html><title>Browser actions</title>
      <style>body{font:16px system-ui;padding:16px}input,textarea,select{display:block;margin:6px}#hover-menu{display:none}#hover:hover #hover-menu{display:block}#drag,#drop{display:inline-block;width:100px;height:50px;background:#ddd;margin:10px}iframe{height:90px}#scroll{height:70px;overflow:auto}</style>
      <form><label>Email<input aria-label="Email" type="email"></label>
      <label>Password<input aria-label="Password" type="password" value="do-not-expose"></label>
      <label>Notes<textarea aria-label="Notes"></textarea></label>
      <div contenteditable="true" role="textbox" aria-label="Editable note"></div>
      <label>Region<select aria-label="Region"><option value="cn">China</option><option value="us">United States</option></select></label>
      <label><input type="checkbox" aria-label="Accept terms">Accept terms</label>
      <button>Submit form</button><output id="result"></output></form>
      <canvas width="160" height="50" tabindex="0" aria-label="Drawing canvas" role="img" onclick="document.querySelector('#canvas-result').textContent='Canvas clicked'"></canvas><output id="canvas-result"></output>
      <button id="hover">Hover menu<span id="hover-menu">Revealed menu item</span></button>
      <div id="drag" role="button" aria-label="Drag source" draggable="true">Drag</div><div id="drop" role="button" aria-label="Drop target">Drop here</div><output id="drag-result"></output>
      <div id="scroll" role="region" aria-label="Scroll region"><div style="height:300px">Scrollable area</div></div>
      <div id="shadow"></div><iframe title="Same origin frame" src="/frame"></iframe><iframe title="Cross origin frame" src="http://localhost:${server.address().port}/frame"></iframe>
      <a href="/next">Go next</a><div style="height:1000px">Page bottom spacer</div>
      <script>
      document.querySelector('form').onsubmit=e=>{e.preventDefault();document.querySelector('#result').textContent='Submitted '+document.querySelector('[aria-label=Email]').value;};
      document.querySelector('#shadow').attachShadow({mode:'open'}).innerHTML='<label>Shadow input<input aria-label="Shadow input"></label>';
      document.querySelector('#drag').ondragstart=e=>e.dataTransfer.setData('text/plain','dragged');
      document.querySelector('#drop').ondragover=e=>e.preventDefault();
      document.querySelector('#drop').ondrop=e=>{e.preventDefault();document.querySelector('#drag-result').textContent='Drop completed';};
      </script>`);
  });
  await new Promise((done) => server.listen(0, done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const evaluate = (source) => window.webContents.executeJavaScript(source, true);
  let sessionId;
  const raw = (name, args = {}) => request('tool', { sessionId, name, args });
  const tool = async (name, args = {}) => {
    const result = await raw(name, args);
    assert.equal(result.isError, false, `${name}: ${JSON.stringify(result).slice(0, 1500)}`);
    return { result, state: JSON.parse(result.value.data), tabId: result.value.tabId };
  };
  const find = (state, name, role) => {
    const element = state.elements.find(
      (el) => el.name === name && el.ref && (!role || el.role === role),
    );
    assert(element, `Missing element ${name}; ${JSON.stringify(state).slice(0, 3500)}`);
    return element.ref;
  };
  try {
    const status = await request('status');
    assert(status.allToolsRegistered);
    [sessionId] = status.connected;
    assert(sessionId);
    assert.equal((await request('open', { sessionId, url: base + '/form' })).isError, false);
    let current = await tool('browser_read');
    const tabId = current.tabId;
    assert(
      !JSON.stringify(current.state).includes('do-not-expose'),
      'Password values must not enter model text.',
    );
    const original = find(current.state, 'Email');
    current = await tool('browser_fill', { tabId, ref: original, text: 'agent@example.com' });
    assert.equal(current.state.verified.matches, true);
    assert.equal(
      (await raw('browser_fill', { tabId, ref: original, text: 'stale@example.com' })).isError,
      true,
      'Old refs must expire after a fresh observation.',
    );
    current = await tool('browser_fill', {
      tabId,
      ref: find(current.state, 'Notes'),
      text: 'First line\nSecond line',
    });
    current = await tool('browser_press', { tabId, ref: find(current.state, 'Notes'), key: 'End' });
    current = await tool('browser_fill', {
      tabId,
      ref: find(current.state, 'Editable note'),
      text: 'Editable content',
    });
    current = await tool('browser_select', {
      tabId,
      ref: find(current.state, 'Region'),
      values: ['us'],
    });
    assert.deepEqual(current.state.verified, ['us']);
    current = await tool('browser_click', { tabId, ref: find(current.state, 'Accept terms') });
    assert.equal(current.state.elements.find((el) => el.name === 'Accept terms').checked, true);
    current = await tool('browser_click', { tabId, ref: find(current.state, 'Submit form') });
    current = await tool('browser_wait', {
      tabId,
      text: 'Submitted agent@example.com',
      timeoutMs: 2000,
    });
    assert(current.state.matched);
    assert.equal(
      (await raw('browser_wait', { tabId, text: 'contentTrust', timeoutMs: 100 })).isError,
      true,
      'Wait must match page text, never protocol metadata.',
    );
    current = await tool('browser_read', { tabId });
    current = await tool('browser_fill', {
      tabId,
      ref: find(current.state, 'Shadow input'),
      text: 'Shadow verified',
    });
    const frameFields = current.state.elements.filter((el) => el.name === 'Frame email' && el.ref);
    assert.equal(
      frameFields.length,
      2,
      'Same-origin and cross-origin frame controls must be readable.',
    );
    const frameId = frameFields[0].frame;
    current = await tool('browser_fill', {
      tabId,
      ref: frameFields[0].ref,
      text: 'frame@example.com',
    });
    current = await tool('browser_fill', {
      tabId,
      ref: current.state.elements.find(
        (el) => el.name === 'Frame email' && el.ref && el.frame !== frameId,
      ).ref,
      text: 'cross@example.com',
    });
    const buttons = current.state.elements.filter((el) => el.name === 'Frame action' && el.ref);
    assert.equal(buttons.length, 2);
    current = await tool('browser_click', { tabId, ref: buttons[0].ref });
    current = await tool('browser_click', { tabId, ref: find(current.state, 'Frame action') });
    assert.equal(
      current.state.elements.filter((el) => el.role === 'button' && el.name === 'Frame clicked')
        .length,
      2,
    );
    current = await tool('browser_hover', { tabId, ref: find(current.state, 'Hover menu') });
    assert(JSON.stringify(current.state).includes('Revealed menu item'));
    current = await tool('browser_scroll', {
      tabId,
      ref: find(current.state, 'Scroll region'),
      y: 150,
    });
    assert(current.state.verified.after.y > 0);
    current = await tool('browser_drag', {
      tabId,
      ref: find(current.state, 'Drag source'),
      toRef: find(current.state, 'Drop target'),
    });
    assert(
      JSON.stringify(current.state).includes('Drop completed'),
      'HTML drag-and-drop must complete.',
    );
    await tool('browser_evaluate', { tabId, expression: screenshotNoiseExpression });
    const shot = await tool('browser_screenshot', { tabId });
    assert(shot.result.value.attachment.width > 0);
    assert(
      shot.result.value.attachment.bytes > 262144,
      'Screenshot must exceed the default Gateway 256 KiB uplink inbox: ' +
        JSON.stringify(shot.result.value.attachment),
    );
    assert(
      shot.result.content.some((block) => block.type === 'image'),
      'Screenshots must use Harness image attachments.',
    );
    await tool('browser_evaluate', {
      tabId,
      expression: "document.querySelector('#screenshot-noise').remove()",
    });
    current = await tool('browser_read', { tabId });
    current = await tool('browser_hover', { tabId, ref: find(current.state, 'Drawing canvas') });
    const canvasShot = await tool('browser_screenshot', { tabId });
    const canvasGuest = webContents
      .getAllWebContents()
      .find((web) => web.getType() === 'webview' && web.getURL() === base + '/form');
    const canvasPoint = await canvasGuest.executeJavaScript(
      '(()=>{const r=document.querySelector("canvas").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,width:innerWidth,height:innerHeight}})()',
    );
    current = await tool('browser_pointer', {
      tabId,
      screenshotId: canvasShot.state.screenshotId,
      kind: 'click',
      x: (canvasPoint.x * canvasShot.state.width) / canvasPoint.width,
      y: (canvasPoint.y * canvasShot.state.height) / canvasPoint.height,
    });
    assert(JSON.stringify(current.state).includes('Canvas clicked'));
    assert.equal(
      (
        await raw('browser_pointer', {
          tabId,
          screenshotId: canvasShot.state.screenshotId,
          kind: 'click',
          x: 1,
          y: 1,
        })
      ).isError,
      true,
      'A screenshot cannot be reused after an action.',
    );
    // Manual takeover is exercised after the user explicitly reveals the task tab.
    await tool('browser_focus', { tabId });
    current = await tool('browser_read', { tabId });
    await screenshot('-browser-automation');
    const guest = webContents
      .getAllWebContents()
      .find((web) => web.getType() === 'webview' && web.getURL() === base + '/form');
    assert(guest);
    const prior = find(current.state, 'Email');
    guest.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    guest.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    assert.equal(
      (await raw('browser_fill', { tabId, ref: prior, text: 'unsafe@example.com' })).isError,
      true,
      'Manual keyboard input invalidates refs.',
    );
    const menu = async () => {
      await evaluate(
        `document.querySelector('[data-sidebar-right-tab="'+${JSON.stringify(tabId)}+'"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:1000,clientY:25}))`,
      );
      await waitFor(
        'Boolean(document.querySelector(".commerce-browser-control button"))',
        'Browser takeover menu',
      );
      await evaluate('document.querySelector(".commerce-browser-control button").click()');
    };
    const pendingWait = raw('browser_wait', {
      tabId,
      text: 'This text never arrives',
      timeoutMs: 15000,
    });
    await new Promise((done) => setTimeout(done, 250));
    await menu();
    await waitFor(
      '!document.querySelector(".commerce-browser-control button")',
      'Takeover completed',
    );
    assert.equal((await pendingWait).isError, true, 'Taking over must cancel an in-flight tool.');
    assert.equal(
      (await raw('browser_read', { tabId })).isError,
      true,
      'Manual takeover blocks Agent tools.',
    );
    await menu();
    await waitFor(
      '!document.querySelector(".commerce-browser-control button")',
      'Resume completed',
    );
    current = await tool('browser_read', { tabId });
    const beforeReplacement = find(current.state, 'Email');
    await guest.executeJavaScript(
      '(()=>{const el=document.querySelector("[aria-label=Email]");el.replaceWith(el.cloneNode(true));})()',
    );
    assert.equal(
      (await raw('browser_fill', { tabId, ref: beforeReplacement, text: 'replaced@example.com' }))
        .isError,
      true,
      'Replaced DOM nodes cannot retain old references.',
    );
    current = await tool('browser_read', { tabId });
    current = await tool('browser_click', { tabId, ref: find(current.state, 'Go next') });
    assert(current.state.url.endsWith('/next'));
    current = await tool('browser_history', { tabId, direction: 'back' });
    assert(current.state.url.endsWith('/form'));
    current = await tool('browser_navigate', { tabId, url: base + '/next' });
    current = await tool('browser_history', { tabId, direction: 'reload' });
    assert(current.state.url.endsWith('/next'));
    current = await tool('browser_navigate', { tabId, url: base + '/long' });
    assert(current.state.truncated && current.state.nextOffset > 0);
    current = await tool('browser_read', { tabId, offset: current.state.nextOffset, limit: 50 });
    assert.equal(current.state.elements.filter((el) => el.ref).length, 50);
    assert(current.state.offset > 0, 'Long page controls must be pageable.');
    current = await tool('browser_wait', { tabId, text: 'Long item 699', timeoutMs: 15000 });
    assert(current.state.matched, 'Wait must search beyond the first page of elements.');
    current = await tool('browser_navigate', { tabId, url: base + '/next' });
    const tabs = await tool('browser_tabs');
    assert(tabs.state.tabs.some((tab) => tab.tabId === tabId && tab.url === base + '/next'));
    const other = tabs.state.tabs.find((tab) => tab.tabId !== tabId);
    assert(other);
    assert.equal(
      await evaluate(
        'Boolean(document.querySelector(".commerce-assistant textarea")?.value?.includes("agent@example.com"))',
      ),
      false,
      'Browser input must never leak into the conversation composer.',
    );
    const wrongLease = await evaluate(
      'window.commerceBrowserNavigation.execute({id:"wrong-lease",lease:"not-issued",action:{action:"read"}}).then(()=>false,()=>true)',
    );
    assert(wrongLease, 'Unissued leases cannot execute browser commands.');
    await tool('browser_focus', { tabId: other.tabId });
    assert.equal(
      (await raw('browser_navigate', { tabId, url: base + '/form' })).isError,
      false,
      'An inactive task tab remains executable without selecting it.',
    );
    await tool('browser_focus', { tabId });
    assert.equal((await tool('browser_close', { tabId })).state.closed, true);
    const media = await checkBrowserMedia(request, sessionId);
    const forms = await checkBrowserForms(request, sessionId);
    return {
      ...media,
      ...forms,
      browserRead: true,
      browserForms: true,
      browserTrustedInput: true,
      browserShadowAndFrames: true,
      browserScreenshotAttachment: true,
      browserLargeScreenshotStreamContinuity: true,
      browserVisualPointer: true,
      browserReadPagination: true,
      browserManualTakeover: true,
      browserStaleReferences: true,
      browserTabControl: true,
    };
  } catch (error) {
    await screenshot('-browser-automation-failed');
    throw error;
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}
