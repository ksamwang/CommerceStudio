import { chooseBrowserFiles } from './browser-file-choice.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

/** Real Harness tools -> authenticated stream -> Electron DevTools domains. No model or external site. */
export async function checkBrowserDevtools(window, request, { selectPaths, screenshot }) {
  const sockets = new Set();
  const server = createServer(async (req, res) => {
    if (req.url === '/api') {
      let body = '';
      for await (const chunk of req) body += chunk;
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'demo_session=fixture-cookie-value; HttpOnly; Path=/; SameSite=Lax',
      });
      return res.end(
        JSON.stringify({
          ok: true,
          echo: JSON.parse(body || '{}'),
          access_token: 'fixture-response-secret',
        }),
      );
    }
    if (req.url === '/large-api') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ text: 'x'.repeat(45000), secret: 'large-secret' }));
    }
    if (req.url === '/download/slow') {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="slow.txt"',
      });
      res.write('pending download');
      const timer = setInterval(() => res.write('x'.repeat(1000)), 30);
      res.on('close', () => clearInterval(timer));
      return;
    }
    if (req.url?.startsWith('/download')) {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="fixture.txt"',
      });
      return res.end('Downloaded through the visible browser.');
    }
    if (req.url === '/script.js') {
      res.setHeader('content-type', 'application/javascript');
      return res.end(`window.diagnostic = function diagnostic() {
        const diagnosticValue = 42;
        return diagnosticValue;
      };
      setInterval(() => window.diagnostic(), 200);
      console.log('source-ready');`);
    }
    if (req.url === '/worker.js') {
      res.setHeader('content-type', 'application/javascript');
      return res.end("self.addEventListener('install',()=>self.skipWaiting());");
    }
    if (req.url === '/manifest.json') {
      res.setHeader('content-type', 'application/manifest+json');
      return res.end(
        JSON.stringify({ name: 'Browser fixture', start_url: '/', display: 'standalone' }),
      );
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>DevTools fixture</title><link rel="manifest" href="/manifest.json">
      <button id="request" onclick="runRequest()">Send request</button>
      <button onclick="console.warn('fixture-warning');setTimeout(()=>{throw new Error('fixture-exception')},0)">Log error</button>
      <button id="subject">DOM subject</button>
      <input id="hidden-field" type="hidden" value="hidden-test-value">
      <button onclick="document.querySelector('#ready').textContent=confirm('Continue fixture?')?'Dialog accepted':'Dialog dismissed'">Open dialog</button>
      <label>Upload file<input aria-label="Upload file" type="file" onchange="document.querySelector('output').textContent='Uploaded '+this.files[0]?.name"></label><output></output>
      <input id="hidden-upload" type="file" hidden onchange="document.querySelector('output').textContent='Hidden upload '+this.files[0]?.name">
      <a href="/download">Download file</a>
      <a href="/download/slow">Slow download</a>
      <button onclick="window.allocations=Array.from({length:5000},()=>({text:'allocation-test'.repeat(20)}));console.log('work-completed')">Allocate memory</button>
      <p id="ready">Loading fixture</p><script src="/script.js"></script><script>
      async function runRequest(){try{await fetch('/api',{method:'POST',headers:{'content-type':'application/json','authorization':'Bearer fixture-request-secret'},body:JSON.stringify({product:'demo',password:'fixture-password'})});document.querySelector('#ready').textContent='Request completed'}catch(e){document.querySelector('#ready').textContent='Request failed'}}
      const socket=new WebSocket(location.origin.replace('http:','ws:')+'/socket');socket.onopen=()=>socket.send('fixture-client-frame');
      (async()=>{const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('fixture-db',1);r.onupgradeneeded=()=>r.result.createObjectStore('products');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});const tx=db.transaction('products','readwrite');tx.objectStore('products').put({name:'fixture-product'},'one');await new Promise(r=>tx.oncomplete=r);db.close();const cache=await caches.open('fixture-cache');await cache.put('/cached',new Response('cached fixture'));await navigator.serviceWorker.register('/worker.js');await fetch('/large-api');await runRequest();})()
      </script>`);
  });
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
        accept +
        '\r\n\r\n',
    );
    const message = Buffer.from('fixture-server-frame');
    socket.write(Buffer.concat([Buffer.from([0x81, message.length]), message]));
    socket.on('data', () => {});
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const wait = async (predicate, label) => {
    const deadline = Date.now() + 10000;
    while (!(await predicate())) {
      assert(Date.now() < deadline, label);
      await delay(80);
    }
  };
  let sessionId;
  await wait(async () => {
    sessionId = (await request('status')).connected[0];
    return sessionId;
  }, 'Browser session');
  const raw = (name, args = {}) => request('tool', { sessionId, name, args });
  const call = async (name, args = {}) => {
    const result = await raw(name, args);
    assert.equal(result.isError, false, `${name}: ${JSON.stringify(result).slice(0, 1200)}`);
    return JSON.parse(result.value.data);
  };
  let tabId;
  const tool = (name, args = {}) => call(name, { tabId, ...args });
  const read = () => tool('browser_read');
  const click = async (name) => {
    const state = await read();
    const ref = state.elements.find((el) => el.name === name && el.ref)?.ref;
    assert(ref, name);
    return tool('browser_click', { ref });
  };
  try {
    assert.equal((await request('open', { sessionId, url: base })).isError, false);
    tabId = (await call('browser_tabs')).tabs.find((tab) => tab.selected).tabId;
    const caps = await tool('browser_capabilities');
    assert(caps.domains.includes('network') && caps.domains.includes('debugger'));
    await tool('browser_network', { op: 'start' });
    await tool('browser_sources', { op: 'list' });
    await tool('browser_history', { direction: 'reload' });
    await tool('browser_wait', { text: 'Request completed' });
    await wait(async () => {
      const rows = (await tool('browser_network', { op: 'list', filter: '/socket' })).items;
      if (!rows.length) return false;
      const detail = await tool('browser_network', { op: 'detail', requestId: rows.at(-1).id });
      return (
        detail.frames.some(
          (frame) => frame.direction === 'sent' && frame.data === 'fixture-client-frame',
        ) &&
        detail.frames.some(
          (frame) => frame.direction === 'received' && frame.data === 'fixture-server-frame',
        )
      );
    }, 'WebSocket frames in both directions');
    let requests;
    await wait(async () => {
      requests = await tool('browser_network', { op: 'list', filter: '/api' });
      return requests.items.some((row) => row.finished);
    }, 'Network capture');
    const requestId = requests.items.find((row) => row.finished).id;
    const details = await tool('browser_network', { op: 'detail', requestId, body: 'response' });
    assert.equal(details.status, 200);
    assert.equal(
      details.requestHeaders.Authorization ?? details.requestHeaders.authorization,
      '[redacted]',
    );
    assert(!JSON.stringify(details).includes('fixture-response-secret'));
    assert(
      (
        await tool('browser_network', {
          op: 'detail',
          requestId,
          body: 'response',
          revealValues: true,
        })
      ).responseBody.includes('fixture-response-secret'),
    );
    assert(
      !(
        await tool('browser_network', { op: 'detail', requestId, body: 'request' })
      ).requestBody.includes('fixture-password'),
    );
    let largeId;
    await wait(async () => {
      largeId = (await tool('browser_network', { op: 'list', filter: '/large-api' })).items
        .filter((row) => row.finished && !row.error)
        .at(-1)?.id;
      return largeId;
    }, 'Completed large response');
    let combined = '',
      bodyOffset = 0;
    do {
      const page = await tool('browser_network', {
        op: 'detail',
        requestId: largeId,
        body: 'response',
        bodyOffset,
        bodyLimit: 30000,
      });
      combined += page.responseBody;
      bodyOffset = page.nextBodyOffset;
    } while (bodyOffset !== null);
    assert.equal(JSON.parse(combined).text.length, 45000);
    assert.equal(JSON.parse(combined).secret, '[redacted]');
    await tool('browser_network', {
      op: 'configure',
      cacheDisabled: true,
      bypassServiceWorker: true,
    });
    await click('Log error');
    await wait(
      async () =>
        (await tool('browser_console', { op: 'list', level: 'error' })).items.some((row) =>
          row.text.includes('fixture-exception'),
        ),
      'Console exception',
    );
    assert((await tool('browser_console', { op: 'list', filter: 'fixture-warning' })).items.length);
    const cookies = await tool('browser_cookies', { op: 'list' });
    assert(
      cookies.items.some(
        (cookie) =>
          cookie.name === 'demo_session' && cookie.httpOnly && cookie.value === '[redacted]',
      ),
    );
    await tool('browser_cookies', { op: 'set', name: 'preference', value: 'compact' });
    assert(
      (await tool('browser_cookies', { op: 'list', revealValues: true })).items.some(
        (cookie) => cookie.name === 'preference' && cookie.value === 'compact',
      ),
    );
    await tool('browser_cookies', { op: 'delete', name: 'preference' });
    assert(
      !(await tool('browser_cookies', { op: 'list' })).items.some(
        (cookie) => cookie.name === 'preference',
      ),
    );
    for (const area of ['local', 'session']) {
      await tool('browser_storage', { op: 'set', area, key: 'theme', value: 'dark' });
      assert.equal(
        (await tool('browser_storage', { op: 'get', area, key: 'theme' })).items[0].value,
        'dark',
      );
      await tool('browser_storage', {
        op: 'set',
        area,
        key: 'access_token',
        value: 'fixture-storage-secret',
      });
      assert.equal(
        (await tool('browser_storage', { op: 'get', area, key: 'access_token' })).items[0].value,
        '[redacted]',
      );
      await tool('browser_storage', { op: 'delete', area, key: 'theme' });
      await tool('browser_storage', { op: 'clear', area });
      assert.equal((await tool('browser_storage', { op: 'list', area })).items.length, 0);
    }
    assert((await tool('browser_application', { op: 'usage' })).quota > 0);
    assert(
      (await tool('browser_application', { op: 'manifest' })).data.includes('Browser fixture'),
    );
    assert(
      (await tool('browser_application', { op: 'indexeddb_list' })).databaseNames.includes(
        'fixture-db',
      ),
    );
    assert.equal(
      (await tool('browser_application', { op: 'indexeddb_schema', database: 'fixture-db' }))
        .databaseWithObjectStores.objectStores[0].name,
      'products',
    );
    assert.equal(
      (
        await tool('browser_application', {
          op: 'indexeddb_data',
          database: 'fixture-db',
          store: 'products',
        })
      ).entries[0].value.name,
      'fixture-product',
    );
    const cacheId = (await tool('browser_application', { op: 'cache_list' })).caches[0].cacheId;
    assert(
      (await tool('browser_application', { op: 'cache_entries', cacheId })).cacheDataEntries.length,
    );
    let workers;
    await wait(async () => {
      workers = await tool('browser_application', { op: 'workers' });
      return workers.workers.length;
    }, 'Service Worker registration');
    await tool('browser_application', { op: 'worker_unregister', scope: workers.workers[0].scope });
    const sources = await tool('browser_sources', { op: 'list' });
    const sourceId = sources.items.find((source) => source.url.endsWith('/script.js')).sourceId;
    assert(
      (await tool('browser_sources', { op: 'read', sourceId })).source.includes('diagnosticValue'),
    );
    assert(
      (await tool('browser_sources', { op: 'search', sourceId, query: 'diagnosticValue' })).items
        .length,
    );
    const breakpoint = await tool('browser_debugger', { op: 'breakpoint_set', sourceId, line: 1 });
    let paused;
    await wait(async () => {
      paused = await tool('browser_debugger', { op: 'status' });
      return paused.paused;
    }, 'Debugger breakpoint');
    assert(
      (await tool('browser_debugger', { op: 'scope', frameId: paused.frames[0].frameId }))
        .properties,
    );
    await tool('browser_debugger', {
      op: 'breakpoint_remove',
      breakpointId: breakpoint.breakpointId,
    });
    await tool('browser_debugger', { op: 'resume' });
    const tree = await tool('browser_dom', { op: 'tree', depth: 4, limit: 100 });
    const hidden = tree.items.find((node) => node.attributes.includes('hidden-field'));
    assert(hidden.ref && !hidden.visible);
    assert(
      (await tool('browser_dom', { op: 'inspect', ref: hidden.ref })).html.includes(
        'hidden-test-value',
      ),
    );
    let state = await read();
    let ref = state.elements.find((el) => el.name === 'DOM subject' && el.ref).ref;
    assert((await tool('browser_dom', { op: 'inspect', ref })).html.includes('subject'));
    await tool('browser_dom', { op: 'set_attribute', ref, name: 'title', value: 'edited' });
    state = await read();
    ref = state.elements.find((el) => el.name === 'DOM subject' && el.ref).ref;
    await tool('browser_dom', { op: 'set_style', ref, name: 'color', value: 'rgb(255, 0, 0)' });
    state = await read();
    ref = state.elements.find((el) => el.name === 'DOM subject' && el.ref).ref;
    assert.equal(
      (await tool('browser_dom', { op: 'inspect', ref })).computed.color,
      'rgb(255, 0, 0)',
    );
    assert.equal(
      (
        await raw('browser_dom', {
          tabId,
          op: 'set_attribute',
          ref,
          name: 'onclick',
          value: 'alert(1)',
        })
      ).isError,
      true,
    );
    assert((await tool('browser_performance', { op: 'metrics' })).metrics.length);
    assert((await tool('browser_memory', { op: 'usage' })).heap.usedSize > 0);
    await tool('browser_performance', { op: 'trace_start' });
    await tool('browser_performance', { op: 'profile_start' });
    await tool('browser_memory', { op: 'sample_start' });
    await click('Allocate memory');
    assert((await tool('browser_performance', { op: 'profile_stop' })).items.length);
    assert((await tool('browser_memory', { op: 'sample_stop' })).items.length);
    await tool('browser_performance', { op: 'trace_stop' });
    const timeline = await tool('browser_performance', { op: 'trace_read' });
    assert(timeline.items.length);
    assert.equal(
      new Set(timeline.items.map((event) => event.processId)).size,
      1,
      'Trace cannot include application/other-window processes',
    );
    await tool('browser_memory', { op: 'collect' });
    await tool('browser_emulate', {
      op: 'set',
      width: 640,
      height: 480,
      colorScheme: 'dark',
      timezone: 'Asia/Shanghai',
      locale: 'zh-CN',
      cpuRate: 2,
    });
    assert.equal((await read()).viewport.clientWidth, 640);
    await tool('browser_emulate', { op: 'set', offline: true });
    await click('Send request');
    await tool('browser_wait', { text: 'Request failed' });
    await tool('browser_emulate', { op: 'reset' });
    assert.deepEqual((await tool('browser_emulate', { op: 'status' })).settings, {});
    const dialog = await click('Open dialog');
    assert.equal(dialog.dialog.type, 'confirm');
    assert.equal(
      (await tool('browser_dialog', { op: 'status' })).dialog.message,
      'Continue fixture?',
    );
    await tool('browser_dialog', { op: 'accept' });
    await tool('browser_wait', { text: 'Dialog accepted' });
    await click('Open dialog');
    await tool('browser_dialog', { op: 'dismiss' });
    await tool('browser_wait', { text: 'Dialog dismissed' });
    state = await read();
    ref = state.elements.find((el) => el.type === 'file' && el.ref).ref;
    selectPaths([join(process.env.COMMERCE_SMOKE_DIRECTORY, 'sample.txt')]);
    const uploadRequest = await tool('browser_upload', { ref });
    await chooseBrowserFiles(window, uploadRequest, { screenshot });
    state = await read();
    ref = state.elements.find((el) => el.type === 'file' && el.ref).ref;
    const upload = await tool('browser_upload', { ref });
    assert(upload.uploaded && upload.files[0].name === 'sample.txt');
    assert(!JSON.stringify(upload).includes(process.env.COMMERCE_SMOKE_DIRECTORY));
    await tool('browser_wait', { text: 'Uploaded sample.txt' });
    const uploadTree = await tool('browser_dom', { op: 'tree', depth: 4, limit: 100 });
    const hiddenUpload = uploadTree.items.find((node) => node.attributes.includes('hidden-upload'));
    assert(hiddenUpload.ref && !hiddenUpload.visible);
    selectPaths([join(process.env.COMMERCE_SMOKE_DIRECTORY, 'sample.txt')]);
    await chooseBrowserFiles(window, await tool('browser_upload', { ref: hiddenUpload.ref }));
    const newUploadTree = await tool('browser_dom', { op: 'tree', depth: 4, limit: 100 });
    const newHiddenUpload = newUploadTree.items.find((node) =>
      node.attributes.includes('hidden-upload'),
    );
    assert((await tool('browser_upload', { ref: newHiddenUpload.ref })).uploaded);
    await tool('browser_wait', { text: 'Hidden upload sample.txt' });
    selectPaths([process.env.COMMERCE_SMOKE_DIRECTORY]);
    await chooseBrowserFiles(window, await tool('browser_downloads', { op: 'configure' }));
    assert((await tool('browser_downloads', { op: 'list' })).enabled);
    await click('Download file');
    let downloads;
    await wait(async () => {
      downloads = await tool('browser_downloads', { op: 'list' });
      return downloads.downloads.some((row) => row.state === 'completed');
    }, 'Browser file download');
    await tool('browser_downloads', {
      op: 'reveal',
      downloadId: downloads.downloads[0].downloadId,
    });
    await click('Slow download');
    let slow;
    await wait(async () => {
      slow = (await tool('browser_downloads', { op: 'list' })).downloads.find(
        (row) => row.name === 'slow.txt',
      );
      return slow?.state === 'progressing';
    }, 'Pending download');
    await tool('browser_downloads', { op: 'cancel', downloadId: slow.downloadId });
    await wait(
      async () =>
        (await tool('browser_downloads', { op: 'list' })).downloads.find(
          (row) => row.downloadId === slow.downloadId,
        ).state === 'cancelled',
      'Cancelled download',
    );
    await tool('browser_downloads', { op: 'disable' });
    const currentCache = (await tool('browser_application', { op: 'cache_list' })).caches[0]
      .cacheId;
    await tool('browser_application', { op: 'cache_delete', cacheId: currentCache });
    await tool('browser_application', { op: 'indexeddb_delete', database: 'fixture-db' });
    await tool('browser_console', { op: 'clear' });
    await tool('browser_network', { op: 'stop' });
    await tool('browser_network', { op: 'clear' });
    assert.equal((await tool('browser_network', { op: 'list' })).items.length, 0);
    await tool('browser_performance', { op: 'profile_start' });
    await tool('browser_memory', { op: 'sample_start' });
    const freshSources = await tool('browser_sources', { op: 'list' });
    await tool('browser_debugger', {
      op: 'breakpoint_set',
      sourceId: freshSources.items.find((source) => source.url.endsWith('/script.js')).sourceId,
      line: 1,
    });
    await wait(
      async () => (await tool('browser_debugger', { op: 'status' })).paused,
      'Pause before takeover',
    );
    const toggleTakeover = async () => {
      await tool('browser_focus');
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
        'Takeover menu dismissed',
      );
    };
    await toggleTakeover();
    assert((await raw('browser_capabilities', { tabId })).isError);
    await toggleTakeover();
    const afterTakeover = await tool('browser_capabilities');
    assert(
      !afterTakeover.cpuProfiling && !afterTakeover.heapSampling && !afterTakeover.networkRecording,
    );
    const afterDebug = await tool('browser_debugger', { op: 'status' });
    assert(!afterDebug.paused && afterDebug.breakpoints.length === 0);
    await tool('browser_close');
    return {
      browserDevtoolsNetwork: true,
      browserDevtoolsConsole: true,
      browserCookiesStorage: true,
      browserApplicationData: true,
      browserSourcesDebugger: true,
      browserDomInspector: true,
      browserPerformanceMemory: true,
      browserEmulation: true,
      browserFileUploadDownload: true,
      browserDevtoolsTakeover: true,
      browserWebSocketCapture: true,
    };
  } finally {
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}
