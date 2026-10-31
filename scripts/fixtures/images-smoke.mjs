import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeImage } from 'electron';

/** Real Harness Agent loop + native image presentation. Only provider responses are mocked. */
export async function checkImages(window, request, { waitFor, screenshot }) {
  const evaluate = (source) => window.webContents.executeJavaScript(source, true);
  const calls = [];
  const image = nativeImage
    .createFromBitmap(
      Buffer.from([30, 100, 210, 255, 80, 200, 30, 255, 30, 100, 210, 255, 80, 200, 30, 255]),
      { width: 2, height: 2 },
    )
    .resize({ width: 256, height: 256 })
    .toPNG();
  const http = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer commerce-mock-only');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/models') {
      res.end(
        JSON.stringify({
          data: [{ id: 'gpt-image-future' }, { id: 'vision-only', input_modalities: ['image'] }],
        }),
      );
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ path: req.url, body: Buffer.concat(chunks).toString() });
    res.setHeader('x-request-id', 'mock-paid-request');
    res.end(JSON.stringify({ data: [{ b64_json: image.toString('base64') }] }));
  });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  try {
    const {
      connected: [sessionId],
    } = await request('status');
    assert(sessionId);
    const configured = await request('image-config', {
      sessionId,
      endpoint: `http://127.0.0.1:${http.address().port}/v1`,
    });
    assert(configured.imageTool);
    assert(configured.catalog.models.some((model) => model.model === 'gpt-image-future'));
    await waitFor(
      'Boolean(document.querySelector("select[aria-label=生图模型]"))',
      'Auxiliary image model selector',
    );
    await evaluate('document.querySelector("button[aria-label=识别生图模型]").click()');
    await waitFor(
      '[...document.querySelectorAll("select[aria-label=生图模型] option")].some(o=>o.textContent.includes("gpt-image-future"))',
      'Supplier image model discovery',
    );
    assert.equal(
      await evaluate(
        '[...document.querySelectorAll("select[aria-label=生图模型] option")].some(o=>o.textContent.includes("vision-only"))',
      ),
      false,
    );
    await evaluate(
      `(()=>{const select=document.querySelector('select[aria-label=生图模型]');select.value=[...select.options].find(o=>o.textContent.includes('gpt-image-future')).value;select.dispatchEvent(new Event('change',{bubbles:true}));})()`,
    );
    const until = async (read, predicate, message) => {
      const end = Date.now() + 15000;
      while (true) {
        const value = await read();
        if (predicate(value)) return value;
        assert(Date.now() < end, message);
        await delay(100);
      }
    };
    await until(
      () => request('image-preferences', { sessionId }),
      (p) => p.sessions[sessionId],
      'Session image model saved',
    );
    await waitFor(
      '!document.querySelector("button[aria-label=设为默认生图模型]").disabled',
      'Model preference ready',
    );
    await evaluate('document.querySelector("button[aria-label=设为默认生图模型]").click()');
    await until(
      () => request('image-preferences', { sessionId }),
      (p) => p.defaultModel,
      'Default image model saved',
    );
    const toolArgs = {
      action: 'generate',
      prompt: 'mock tool image',
      operationKey: 'desktop-image-tool',
      waitSeconds: 5,
    };
    const tool = await request('tool', { sessionId, name: 'imagen', args: toolArgs });
    assert.equal(tool.isError, false, JSON.stringify(tool));
    const generated = JSON.parse(tool.value.data);
    assert.equal(generated.status, 'completed');
    assert.equal(generated.assets[0].original.bytes, image.length);
    assert(tool.content.some((part) => part.type === 'image'));
    const again = await request('tool', { sessionId, name: 'imagen', args: toolArgs });
    assert.equal(JSON.parse(again.value.data).id, generated.id);
    assert.equal(calls.length, 1);
    const edited = await request('tool', {
      sessionId,
      name: 'imagen',
      args: {
        action: 'generate',
        prompt: 'mock reference edit',
        references: [generated.assets[0].preview.attachmentId],
        waitSeconds: 5,
      },
    });
    assert.equal(edited.isError, false, JSON.stringify(edited));
    assert.equal(calls[1].path, '/v1/images/edits');
    assert(calls[1].body.includes('name="image"'));
    const command = await request('image-command', {
      sessionId,
      line: '/imagen mock native slash image',
    });
    assert.equal(command.result.kind, 'success', JSON.stringify(command));
    await until(
      () => request('image-transcript', { sessionId }),
      (messages) =>
        messages.some((m) => m.role === 'tool' && m.content.some((p) => p.type === 'image')),
      'Agent records native tool image result',
    );
    // The final response must settle before submitting the next user turn.
    await waitFor(
      'document.body.innerText.includes("图片已生成，结果见上方")',
      'Normal Agent completion',
    );
    await waitFor(
      'document.querySelectorAll(".commerce-imagen-result img").length >= 1',
      'Native completed-turn image output',
    ).catch(async (error) => {
      await screenshot('-images-failed');
      throw error;
    });
    window.focus();
    window.webContents.focus();
    await delay(150);
    await evaluate(
      `(()=>{const editor=document.querySelector('[contenteditable=true]');editor.focus();document.execCommand('selectAll',false);document.execCommand('insertText',false,'/创建图像 mock Chinese slash image');})()`,
    );
    await delay(150);
    assert(await evaluate('document.activeElement?.getAttribute("contenteditable") === "true"'));
    await evaluate('document.querySelector("button[aria-label=发送消息]").click()');
    await until(
      () => request('image-transcript', { sessionId }),
      (messages) =>
        messages.filter((m) => m.role === 'tool' && m.content.some((p) => p.type === 'image'))
          .length >= 2,
      'Chinese slash enters native Agent/tool loop',
    ).catch(async (error) => {
      await screenshot('-images-failed');
      throw new Error(
        error.message + '\nUI: ' + (await evaluate('document.body.innerText.slice(-4000)')),
      );
    });
    await waitFor(
      'document.querySelectorAll(".commerce-imagen-result img").length >= 2',
      'Image results appear inside tool transcript',
    );
    await waitFor(
      '[...document.querySelectorAll(".commerce-imagen-result img")].every(img=>img.complete && img.naturalWidth===256)',
      'Native Harness image attachments load',
    );
    assert.equal(
      await evaluate(
        'Boolean(document.querySelector(".commerce-image-panel,.commerce-image-dock,.commerce-image-asset"))',
      ),
      false,
      'No separate generation panel/gallery',
    );
    await screenshot('-images');
    await new Promise((resolve) => {
      window.webContents.once('did-finish-load', resolve);
      window.webContents.reload();
    });
    await waitFor(
      'Boolean(document.querySelector(".commerce-assistant button"))',
      'Workbench after reload',
    );
    await evaluate('document.querySelector(".commerce-assistant button").click()');
    await waitFor(
      'document.querySelectorAll(".commerce-imagen-result img").length >= 2',
      'Native images replay from persisted tool transcript',
    );
    await waitFor(
      '[...document.querySelectorAll(".commerce-imagen-result img")].every(img=>img.complete && img.naturalWidth===256)',
      'Persisted attachments reload',
    );
    const transcript = await request('image-transcript', { sessionId });
    assert(
      transcript.some(
        (m) =>
          m.role === 'assistant' &&
          m.content.some((p) => p.type === 'tool-call' && p.name === 'imagen'),
      ),
      'Actual assistant tool call is recorded',
    );
    assert.equal(calls.length, 4, 'One submission per intentional image request');
    return {
      imageModelDiscovery: true,
      imageSessionSelection: true,
      imageDefaultSelection: true,
      imageToolAndReferenceEdit: true,
      chineseImageCommand: true,
      imageAgentTranscript: true,
      imageTranscriptReplay: true,
      imageAttachmentPreview: true,
      imageOriginalPreserved: true,
      imageProviderCalls: calls.length,
      paidModelCalls: 0,
    };
  } finally {
    http.closeAllConnections();
    await new Promise((resolve) => http.close(resolve));
  }
}
