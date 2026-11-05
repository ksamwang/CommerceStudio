import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { taobaoPage } from '../../apps/commerce/dist/taobao-page.js';
import { nativeImage } from 'electron';

/** Public tools -> real Harness -> visible Electron guest, with arbitrary JS and raw CDP. */
export async function checkBrowserRuntime(window, request) {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(
      req.url === '/frame'
        ? '<title>Runtime frame</title><p>Frame document</p>'
        : `<!doctype html><title>Runtime fixture</title><p id="value">Initial</p>
        <button>Runtime button</button><iframe src="/frame"></iframe>
        <script>window.frameworkValue=40;</script>`,
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const wait = async (fn, label) => {
    const deadline = Date.now() + 10000;
    while (!(await fn())) {
      assert(Date.now() < deadline, label);
      await delay(50);
    }
  };
  const sessionId = (await request('status')).connected[0];
  const raw = (name, args = {}) => request('tool', { sessionId, name, args });
  const call = async (name, args = {}) => {
    const result = await raw(name, args);
    assert.equal(result.isError, false, `${name}: ${JSON.stringify(result).slice(0, 1500)}`);
    return JSON.parse(result.value.data);
  };
  let tabId;
  const tool = (name, args = {}) => call(name, { tabId, ...args });
  const evaluate = (expression, options = {}) =>
    tool('browser_evaluate', { expression, ...options });
  const cdp = (method, params = {}, options = {}) =>
    tool('browser_cdp', {
      op: 'send',
      method,
      paramsJson: JSON.stringify(params),
      ...options,
    });
  const fullResult = async (resultId) => {
    let offset = 0,
      json = '';
    do {
      const page = await tool('browser_cdp', { op: 'result', resultId, offset, limit: 40000 });
      assert.equal(page.state, 'completed');
      json += page.resultJson;
      if (page.nextOffset === null) return JSON.parse(json);
      offset = page.nextOffset;
    } while (true);
  };
  try {
    assert.equal((await request('open', { sessionId, url: base })).isError, false);
    tabId = (await call('browser_tabs')).tabs.find((row) => row.active).tabId;
    const caps = await tool('browser_capabilities');
    assert(caps.domains.includes('javascript') && caps.domains.includes('raw_cdp'));
    const state = await tool('browser_read');
    const priorRef = state.elements.find((row) => row.name === 'Runtime button').ref;
    const initial = await evaluate(`(() => {
      document.querySelector('#value').textContent=String(window.frameworkValue+2);
      return {answer:window.frameworkValue+2, text:document.querySelector('#value').textContent};
    })()`);
    assert.deepEqual(initial.result.result.value, { answer: 42, text: '42' });
    assert((await raw('browser_click', { tabId, ref: priorRef })).isError);
    assert.equal((await evaluate('Promise.resolve({answer:42})')).result.result.value.answer, 42);
    const scriptInput = { text: "中文 '\n` ${literal}" };
    const skillResult = await tool('browser_evaluate', {
      skill: 'browser-script-fixture',
      script: 'echo.js',
      inputJson: JSON.stringify(scriptInput),
    });
    assert.deepEqual(skillResult.result.result.value, {
      input: scriptInput,
      title: 'Runtime fixture',
    });
    assert.equal((await evaluate('undefined')).result.result.type, 'undefined');
    assert.equal((await evaluate('123n')).result.result.unserializableValue, '123n');
    assert(
      (
        await evaluate(`(() => {throw new Error('fixture-js-exception')})()`)
      ).result.exceptionDetails.exception.description.includes('fixture-js-exception'),
    );
    assert.equal(
      (await evaluate(`({access_token:'fixture-raw-value'})`)).result.result.value.access_token,
      'fixture-raw-value',
    );

    const remote = (await evaluate('({answer:42})', { returnByValue: false })).result.result;
    assert(remote.objectId);
    const properties = await cdp('Runtime.getProperties', {
      objectId: remote.objectId,
      ownProperties: true,
    });
    assert.equal(properties.result.result.find((row) => row.name === 'answer').value.value, 42);
    const applied = await cdp('Runtime.callFunctionOn', {
      objectId: remote.objectId,
      functionDeclaration: 'function(n){return this.answer+n}',
      arguments: [{ value: 8 }],
      returnByValue: true,
    });
    assert.equal(applied.result.result.value, 50);
    await cdp('Runtime.releaseObject', { objectId: remote.objectId });
    assert(
      (
        await raw('browser_cdp', {
          tabId,
          op: 'send',
          method: 'Runtime.getProperties',
          paramsJson: JSON.stringify({ objectId: remote.objectId }),
        })
      ).isError,
    );
    const tree = (await cdp('Page.getFrameTree')).result.frameTree;
    const world = await cdp('Page.createIsolatedWorld', {
      frameId: tree.childFrames[0].frame.id,
      worldName: 'Runtime fixture world',
    });
    assert.equal(
      (
        await evaluate('document.body.textContent', {
          contextId: world.result.executionContextId,
        })
      ).result.result.value,
      'Frame document',
    );
    const root = (await cdp('DOM.getDocument')).result.root.nodeId;
    const node = (await cdp('DOM.querySelector', { nodeId: root, selector: '#value' })).result
      .nodeId;
    await cdp('DOM.setAttributeValue', { nodeId: node, name: 'data-cdp', value: 'raw-change' });
    assert.equal(
      (await evaluate(`document.querySelector('#value').dataset.cdp`)).result.result.value,
      'raw-change',
    );
    assert(
      (await raw('browser_cdp', { tabId, op: 'send', method: 'Fixture.nonexistent' })).isError,
    );
    assert(
      (await raw('browser_cdp', { tabId, op: 'send', method: 'DOM.getDocument', paramsJson: '[]' }))
        .isError,
    );

    const cursor = (await tool('browser_cdp', { op: 'clear' })).nextAfter;
    await evaluate(`console.log('raw-event-'+'x'.repeat(6000))`);
    let observed;
    await wait(async () => {
      observed = (
        await tool('browser_cdp', {
          op: 'events',
          after: cursor,
          method: 'Runtime.consoleAPICalled',
          limit: 100,
        })
      ).events[0];
      return observed;
    }, 'Raw protocol event');
    const event = await fullResult(observed.resultId);
    assert.equal(event.params.args[0].value.length, 6010);
    const interceptCursor = (await tool('browser_cdp', { op: 'clear' })).nextAfter;
    await cdp('Fetch.enable', { patterns: [{ urlPattern: base + '/intercepted' }] });
    await evaluate(
      `void fetch('/intercepted').then(r=>r.text()).then(text=>window.intercepted=text)`,
    );
    let interception;
    await wait(async () => {
      const events = await tool('browser_cdp', {
        op: 'events',
        after: interceptCursor,
        method: 'Fetch.requestPaused',
      });
      interception = events.events[0];
      return interception;
    }, 'Raw request interception event');
    const pausedRequest = (await fullResult(interception.resultId)).params.requestId;
    await cdp('Fetch.fulfillRequest', {
      requestId: pausedRequest,
      responseCode: 200,
      body: Buffer.from('fulfilled-via-raw-cdp').toString('base64'),
    });
    await wait(
      async () =>
        (await evaluate('window.intercepted')).result.result.value === 'fulfilled-via-raw-cdp',
      'Raw request fulfillment',
    );
    await cdp('Fetch.disable');
    const large = await evaluate(`'x'.repeat(90000)`);
    assert(large.nextOffset !== null && large.resultId);
    assert.equal((await fullResult(large.resultId)).result.value.length, 90000);
    const timed = await raw('browser_evaluate', {
      tabId,
      expression: 'window.executions=(window.executions||0)+1;new Promise(()=>{})',
      timeoutMs: 100,
    });
    assert(timed.isError, 'An unresolved Promise must time out');
    assert.equal((await evaluate('window.executions')).result.result.value, 1);
    const loop = await raw('browser_evaluate', {
      tabId,
      expression: 'while(true){}',
      timeoutMs: 100,
    });
    assert(
      loop.isError || JSON.parse(loop.value.data).result.exceptionDetails,
      'Infinite JS must terminate',
    );
    assert.equal((await evaluate('document.title')).result.result.value, 'Runtime fixture');

    const modal = await evaluate(`confirm('Runtime confirm?')`);
    assert.equal(modal.state, 'pending');
    await tool('browser_dialog', { op: 'accept' });
    await wait(
      async () =>
        (await tool('browser_cdp', { op: 'result', resultId: modal.resultId })).state ===
        'completed',
      'Pending evaluate result',
    );
    assert.equal((await fullResult(modal.resultId)).result.value, true);

    await cdp('Debugger.enable');
    await cdp('Debugger.setBreakpointByUrl', { url: base, lineNumber: 0 });
    await cdp('Profiler.enable');
    await cdp('Profiler.start');
    await cdp('HeapProfiler.enable');
    await cdp('HeapProfiler.startSampling');
    const toggleTakeover = async () => {
      await window.webContents.executeJavaScript(
        `document.querySelector('[data-sidebar-right-tab="'+${JSON.stringify(tabId)}+'"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:1000,clientY:25}))`,
      );
      await wait(
        async () =>
          window.webContents.executeJavaScript(
            'Boolean(document.querySelector(".commerce-browser-control button"))',
          ),
        'Takeover menu',
      );
      await window.webContents.executeJavaScript(
        'document.querySelector(".commerce-browser-control button").click()',
      );
      await wait(
        async () =>
          !(await window.webContents.executeJavaScript(
            'Boolean(document.querySelector(".commerce-browser-control button"))',
          )),
        'Takeover completed',
      );
    };
    const pending = raw('browser_evaluate', {
      tabId,
      expression: 'window.pendingExecutions=(window.pendingExecutions||0)+1;new Promise(()=>{})',
    });
    await delay(100);
    await toggleTakeover();
    assert((await pending).isError, 'Manual takeover cancels a pending JavaScript operation');
    await toggleTakeover();
    assert.equal((await evaluate('window.pendingExecutions')).result.result.value, 1);
    const afterTakeover = await tool('browser_capabilities');
    assert(!afterTakeover.cpuProfiling && !afterTakeover.heapSampling);
    assert.equal((await tool('browser_debugger', { op: 'status' })).breakpoints.length, 0);
    assert.equal((await evaluate('debugger;42')).result.result.value, 42);
    // Real MAIN-world decoding of transported original bytes, without file
    // inputs. Platform HTTP is covered separately by sanitized SDK fixtures.
    const pixels = Buffer.alloc(256 * 256 * 4);
    let seed = 17;
    for (let i = 0; i < pixels.length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      pixels[i] = i % 4 === 3 ? 255 : seed & 255;
    }
    const original = nativeImage
      .createFromBitmap(pixels, { width: 256, height: 256 })
      .toPNG()
      .toString('base64');
    const siteCall = async (op, input) => {
      const response = await evaluate(
        `(${taobaoPage.toString()})(${JSON.stringify(op)},${JSON.stringify({ key: 'soutu-smoke', ...input })})`,
      );
      assert(!response.result.exceptionDetails, JSON.stringify(response.result.exceptionDetails));
      return response.result.result.value;
    };
    for (let offset = 0; offset < original.length; offset += 120000)
      await siteCall('buffer', {
        chunk: original.slice(offset, offset + 120000),
        reset: offset === 0,
      });
    assert.deepEqual(await siteCall('file', { name: 'original.png', mediaType: 'image/png' }), {
      width: 256,
      height: 256,
    });
    await siteCall('dispose', {});
    assert.equal(
      (await evaluate(`Boolean(window.__commerceSoutu['soutu-smoke'])`)).result.result.value,
      false,
    );
    await tool('browser_close');
    return {
      browserPageJavaScript: true,
      browserSkillScript: true,
      browserRawCdp: true,
      browserRawCdpEvents: true,
      browserRuntimePagination: true,
      browserRuntimeCancellation: true,
      taobaoOriginalBinaryStaging: true,
    };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
