import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { nativeImage } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';

/** Regression of the publisher/editor/image-library structure, without any live publication. */
export async function checkBrowserForms(request, sessionId) {
  const png = nativeImage
    .createFromBitmap(Buffer.from([30, 60, 90, 255]), { width: 1, height: 1 })
    .toPNG();
  const received = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/image.png') {
      res.setHeader('content-type', 'image/png');
      return res.end(png);
    }
    if (req.url === '/received') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      received.push(JSON.parse(Buffer.concat(chunks).toString()));
      return res.end('ok');
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/library?replaced') return res.end('<title>Replaced library</title>');
    if (req.url === '/library')
      return res.end(`<!doctype html><title>Image library</title>
      <div id="shadow"></div><output id="uploads"></output><script>
      const root=document.querySelector('#shadow').attachShadow({mode:'open'});
      root.innerHTML='<input type="file" multiple hidden aria-label="Original image files">';
      const input=root.querySelector('input'); const events=[];
      input.addEventListener('input',()=>events.push('input'));
      input.addEventListener('change',async()=>{
        events.push('change');
        const files=await Promise.all([...input.files].map(async f=>({name:f.name,hash:[...new Uint8Array(await crypto.subtle.digest('SHA-256',await f.arrayBuffer()))].map(b=>b.toString(16).padStart(2,'0')).join('')})));
        await fetch('/received',{method:'POST',body:JSON.stringify({files,events})});
        document.querySelector('#uploads').textContent='Upload received';
      });</script>`);
    if (req.url === '/publisher')
      return res.end(`<!doctype html><title>Publisher</title>
      <style>[contenteditable]{min-height:32px;border:1px solid;padding:4px}iframe{height:90px}</style>
      <label>Title<input aria-label="Title" maxlength="20" required></label>
      <label>Content mirror<textarea aria-label="Content mirror"></textarea></label>
      <div contenteditable="true" data-cangjie-content="true" aria-label="Real description"><p data-cangjie-leaf="true">Existing <b>styled</b> text</p></div>
      <div contenteditable="true" aria-label="Rollback editor">Original</div>
      <input type="email" aria-label="Validated email">
      <button id="confirm">Confirm local form</button><output id="result"></output>
      <button onclick="document.querySelector('iframe').src='/library?replaced'">Replace library</button>
      <iframe title="Nested image library" src="http://127.0.0.1:${server.address().port}/library"></iframe>
      <script>
      const editor=document.querySelector('[data-cangjie-content]'); let committed='';let nativeInput=false;
      editor.addEventListener('input',e=>{nativeInput=e.isTrusted;document.querySelector('textarea').value=editor.innerText;});
      editor.addEventListener('blur',()=>{if(nativeInput)committed=editor.innerText;document.querySelector('textarea').value='';});
      document.querySelector('[aria-label="Rollback editor"]').addEventListener('blur',e=>setTimeout(()=>e.target.textContent='Original',20));
      document.querySelector('#confirm').onclick=()=>{
        document.querySelector('#result').textContent=committed?'Accepted: '+committed:'没有填内容描述';
      };
      </script>`);
    res.end(
      `<!doctype html><title>Form chain</title><iframe title="Cross origin publisher" style="width:90vw;height:800px" src="http://localhost:${server.address().port}/publisher"></iframe>`,
    );
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const raw = (name, args = {}) => request('tool', { sessionId, name, args });
  const tool = async (name, args = {}) => {
    const result = await raw(name, args);
    assert.equal(result.isError, false, name + ': ' + JSON.stringify(result).slice(0, 2000));
    return { tabId: result.value.tabId, ...JSON.parse(result.value.data) };
  };
  const find = (state, name) => {
    const el = state.elements.find((el) => el.name === name && el.ref);
    assert(el, name + ': ' + JSON.stringify(state).slice(0, 3000));
    return el.ref;
  };
  let tabId;
  try {
    const opened = await request('open', { sessionId, url: base });
    assert.equal(opened.isError, false, JSON.stringify(opened));
    let state = await tool('browser_read');
    tabId = state.tabId;
    const deadline = Date.now() + 10000;
    while (!state.elements.some((el) => el.type === 'file')) {
      assert(Date.now() < deadline, 'Nested upload discovery');
      await delay(100);
      state = await tool('browser_read', { tabId });
    }
    const publisher = state.frames.find(
      (frame) => frame.url === `http://localhost:${server.address().port}/publisher`,
    );
    const library = state.frames.find((frame) => frame.url === base + '/library');
    assert(publisher && library && library.parentId === publisher.id, JSON.stringify(state.frames));
    assert(
      state.elements.some(
        (el) => el.type === 'file' && el.frame === library.id && !el.visible && el.ref,
      ),
      'Hidden shadow file input is available in browser_read',
    );
    state = await tool('browser_read', { tabId, frameId: publisher.id });
    assert(
      state.elements.every((el) => el.frame === publisher.id),
      'Scoped read excludes other frames',
    );
    // A textarea mirror can display matching text without updating the actual editor model.
    state = await tool('browser_fill', {
      tabId,
      ref: find(state, 'Content mirror'),
      text: 'Preview only',
    });
    state = await tool('browser_click', { tabId, ref: find(state, 'Confirm local form') });
    assert(JSON.stringify(state.elements).includes('没有填内容描述'));
    state = await tool('browser_read', { tabId, frameId: publisher.id });
    state = await tool('browser_fill', { tabId, ref: find(state, 'Real description'), text: '' });
    assert.equal(state.verified.matches, true, 'Rich editor can be cleared');
    const text = '骑行束裤带，贴合裤脚。\n\n日常通勤也轻松。';
    state = await tool('browser_read', { tabId, frameId: publisher.id });
    state = await tool('browser_fill', { tabId, ref: find(state, 'Real description'), text });
    assert.deepEqual(state.verified, {
      matches: true,
      committed: true,
      valid: true,
      validationMessage: '',
      submissionConfirmed: false,
    });
    state = await tool('browser_click', { tabId, ref: find(state, 'Confirm local form') });
    assert(
      state.elements.some((el) => el.name.includes('Accepted:') && el.name.includes('骑行束裤带')),
      'Trusted editor input updates the actual committed application model',
    );
    state = await tool('browser_read', { tabId, frameId: publisher.id });
    assert(
      (
        await raw('browser_fill', {
          tabId,
          ref: find(state, 'Rollback editor'),
          text: 'Looks correct until blur',
        })
      ).isError,
      'Rollback on blur must not report success',
    );
    state = await tool('browser_read', { tabId, frameId: publisher.id });
    assert(
      (
        await raw('browser_fill', {
          tabId,
          ref: find(state, 'Validated email'),
          text: 'invalid-address',
        })
      ).isError,
      'Native validity failure is reported',
    );
    state = await tool('browser_read', { tabId, frameId: publisher.id });
    assert(
      (
        await raw('browser_fill', {
          tabId,
          ref: find(state, 'Title'),
          text: 'A title exceeding the allowed maximum length',
        })
      ).isError,
      'Truncated text is not accepted',
    );
    state = await tool('browser_read', { tabId, frameId: publisher.id });
    state = await tool('browser_fill', {
      tabId,
      ref: find(state, 'Title'),
      text: '继续编辑',
      commit: false,
    });
    assert.equal(state.verified.committed, false, 'Uncommitted edit is explicitly reported');
    const image = await raw('browser_image', { tabId, url: base + '/image.png' });
    assert.equal(image.isError, false, JSON.stringify(image));
    await request('media-remember', { sessionId, content: image.content });
    const tree = await tool('browser_dom', {
      tabId,
      op: 'tree',
      frameId: library.id,
      selector: 'input[type=file]',
      depth: 1,
    });
    const input = tree.items.find((item) => item.name === 'INPUT' && item.ref);
    assert(input && !input.visible && input.frame === library.id, JSON.stringify(tree));
    await tool('browser_upload_attachment', {
      tabId,
      ref: input.ref,
      attachments: [image.value.original.attachmentId],
    });
    const uploadDeadline = Date.now() + 5000;
    while (!received.length) {
      assert(Date.now() < uploadDeadline, 'Upload change handler reaches local server');
      await delay(50);
    }
    assert.deepEqual(received[0].events, ['input', 'change']);
    assert.equal(received[0].files[0].hash, createHash('sha256').update(png).digest('hex'));
    assert.equal(received.length, 1, 'No replay of upload');
    const old = await tool('browser_dom', {
      tabId,
      op: 'tree',
      frameId: library.id,
      selector: 'input[type=file]',
    });
    const staleRef = old.items.find((item) => item.ref).ref;
    state = await tool('browser_read', { tabId, frameId: publisher.id });
    await tool('browser_click', { tabId, ref: find(state, 'Replace library') });
    assert(
      (
        await raw('browser_upload_attachment', {
          tabId,
          ref: staleRef,
          attachments: [image.value.original.attachmentId],
        })
      ).isError,
      'Navigation cannot reuse old upload references',
    );
    assert(
      (await raw('browser_read', { tabId, frameId: 'missing-frame' })).isError,
      'Unknown frame ID rejected',
    );
    assert.equal(received.length, 1);
    return {
      browserNestedFrameForms: true,
      browserHiddenFrameUpload: true,
      browserRichEditorCommit: true,
      browserInputRollbackDetected: true,
    };
  } finally {
    if (tabId) await raw('browser_close', { tabId }).catch(() => {});
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
