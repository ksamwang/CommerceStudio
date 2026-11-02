import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { nativeImage } from 'electron';

/** Same real tool/Host/CDP/media roundtrip for embedded and extension browsers. */
export async function checkBrowserMedia(request, sessionId) {
  const source = nativeImage
    .createFromBitmap(Buffer.from([20, 80, 150, 255]), { width: 1, height: 1 })
    .resize({ width: 256, height: 256 })
    .toPNG();
  // A valid PNG with trailing bytes makes verbatim-original vs normalized-preview observable.
  const generated = Buffer.concat([
    nativeImage
      .createFromBitmap(randomBytes(1024 * 1024 * 4), { width: 1024, height: 1024 })
      .toPNG(),
    Buffer.from('verbatim generated original'),
  ]);
  assert(generated.length > 1000000, 'Exercise native-message and Gateway large-image transfers');
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  let editCalls = 0;
  const cdn = createServer((req, res) => {
    if (!req.headers.cookie?.includes('media_fixture=owned-browser')) {
      res.writeHead(403);
      return res.end('Login needed');
    }
    res.setHeader('content-type', 'image/png');
    res.end(source);
  });
  await new Promise((resolve) => cdn.listen(0, '127.0.0.1', resolve));
  const http = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ data: [{ id: 'gpt-image-future' }] }));
    }
    if (req.url === '/v1/images/edits') {
      assert.equal(req.headers.authorization, 'Bearer commerce-mock-only');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      assert(
        body.includes(Buffer.from('image/png')),
        'Reference image forwarded to imagen provider',
      );
      assert(
        body.includes(Buffer.from([137, 80, 78, 71])),
        'Image bytes, not a URL or screenshot placeholder',
      );
      editCalls++;
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ data: [{ b64_json: generated.toString('base64') }] }));
    }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.setHeader('set-cookie', 'media_fixture=owned-browser; Path=/; SameSite=Lax');
    res.end(`<!doctype html><title>Media bridge fixture</title><h1>Media roundtrip</h1>
      <input type="file" multiple aria-label="Media files"><script>
      window.mediaEvents=[]; for(const type of ['input','change']) document.querySelector('input').addEventListener(type,()=>mediaEvents.push(type));
      </script>`);
  });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${http.address().port}`;
  const raw = (name, args = {}, owner = sessionId) =>
    request('tool', { sessionId: owner, name, args });
  const tool = async (name, args = {}) => {
    const result = await raw(name, args);
    assert.equal(result.isError, false, name + ': ' + JSON.stringify(result).slice(0, 1500));
    return result;
  };
  let tabId;
  const freshInput = async () => {
    const state = JSON.parse(
      (await tool('browser_dom', { tabId, op: 'tree', depth: 6, limit: 100 })).value.data,
    );
    const input = state.items.find((item) => item.ref && item.name === 'INPUT');
    assert(input, JSON.stringify(state).slice(0, 2000));
    return input.ref;
  };
  const uploadedFiles = async () =>
    JSON.parse(
      (
        await tool('browser_evaluate', {
          tabId,
          expression: `(async()=>({events:window.mediaEvents, files:await Promise.all([...document.querySelector('input').files].map(async f=>({name:f.name,bytes:f.size,hash:[...new Uint8Array(await crypto.subtle.digest('SHA-256',await f.arrayBuffer()))].map(b=>b.toString(16).padStart(2,'0')).join('')})))}))()`,
        })
      ).value.data,
    ).result.result.value;
  try {
    const opened = await request('open', { sessionId, url: base });
    assert.equal(opened.isError, false, JSON.stringify(opened));
    tabId = (await tool('browser_read')).value.tabId;
    await tool('browser_focus', { tabId });
    const image = await tool('browser_image', {
      tabId,
      url: `http://127.0.0.1:${cdn.address().port}/product.png`,
    });
    assert(image.value.attachment.attachmentId && image.value.original.attachmentId);
    assert.equal(image.value.original.bytes, source.length);
    assert(
      image.content.some((part) => part.type === 'image'),
      'Native image block for imagen / visual understanding',
    );
    assert(
      image.content.some((part) => part.type === 'file'),
      'Durable original file ownership survives session replay',
    );
    await request('media-remember', { sessionId, content: image.content });
    await tool('browser_focus', { tabId });
    await tool('browser_upload_attachment', {
      tabId,
      ref: await freshInput(),
      attachments: [image.value.original.attachmentId],
    });
    let files = await uploadedFiles();
    assert.equal(files.files[0].hash, hash(source));
    assert.deepEqual(files.events, ['input', 'change']);
    const missing = await raw('browser_upload_attachment', {
      tabId,
      ref: await freshInput(),
      attachments: ['not-an-owned-attachment'],
    });
    assert(missing.isError, 'Unowned attachment rejected before browser dispatch');
    const crossSession = await raw(
      'browser_upload_attachment',
      { tabId, ref: 'unused', attachments: [image.value.original.attachmentId] },
      'media-other-session',
    );
    assert(crossSession.isError, 'Other session cannot use source originals');
    const badImage = await raw('browser_image', { tabId, url: base + '/html-is-not-an-image' });
    assert(badImage.isError, 'HTML/login responses are not admitted as images');
    await request('image-config', { sessionId, endpoint: base + '/v1' });
    const result = await tool('imagen', {
      action: 'generate',
      provider: 'image-mock',
      model: 'gpt-image-future',
      protocol: 'openai_images',
      prompt: 'Edit the actual referenced product into a scene',
      references: [image.value.attachment.attachmentId],
      operationKey: `media-roundtrip-${sessionId}`,
      waitSeconds: 10,
    });
    const job = JSON.parse(result.value.data);
    assert.equal(job.status, 'completed', JSON.stringify(job));
    assert.equal(editCalls, 1);
    // Supplying the display preview ID must resolve to exact generated-original bytes.
    await tool('browser_focus', { tabId });
    const ref = await freshInput();
    await tool('browser_upload_attachment', {
      tabId,
      ref,
      attachments: [job.assets[0].preview.attachmentId, image.value.original.attachmentId],
    });
    files = await uploadedFiles();
    assert.deepEqual(
      files.files.map((file) => file.hash),
      [hash(generated), hash(source)],
    );
    assert.equal(files.files[0].bytes, generated.length);
    const stale = await raw('browser_upload_attachment', {
      tabId,
      ref,
      attachments: [job.assets[0].original.attachmentId],
    });
    assert(stale.isError, 'Uploading invalidates old refs');
    return {
      browserImageCredentials: true,
      browserImageToImagen: true,
      browserGeneratedOriginalUpload: true,
      browserAttachmentOwnership: true,
    };
  } finally {
    if (tabId) await raw('browser_close', { tabId }).catch(() => {});
    for (const server of [http, cdn]) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }
}
