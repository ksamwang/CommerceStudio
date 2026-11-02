import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeImage, nativeTheme } from 'electron';

/** Real Harness Agent loop + native image presentation. Only provider responses are mocked. */
export async function checkImages(window, request, { waitFor, screenshot }) {
  const evaluate = (source) => window.webContents.executeJavaScript(source, true);
  const until = async (read, predicate, message) => {
    const end = Date.now() + 15000;
    while (true) {
      const value = await read();
      if (predicate(value)) return value;
      assert(Date.now() < end, message);
      await delay(100);
    }
  };
  const calls = [];
  let modelRequests = 0;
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
      modelRequests++;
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
    await until(
      async () => modelRequests,
      (count) => count === 1,
      'Provider configuration triggers automatic discovery before opening the menu',
    );
    await waitFor(
      'Boolean(document.querySelector("button[aria-label=生图模型]"))',
      'Image model trigger',
    );
    assert.equal(
      await evaluate('Boolean(document.querySelector(".commerce-image-model select"))'),
      false,
    );
    await evaluate('document.querySelector("button[aria-label=生图模型]").click()');
    await waitFor(
      'Boolean(document.querySelector(".commerce-image-menu"))',
      'Native image model menu',
    );
    await waitFor(
      '[...document.querySelectorAll(".commerce-image-option")].some(o=>o.textContent.includes("gpt-image-future"))',
      'Automatic supplier image model discovery without refresh',
    );
    assert.equal(
      await evaluate(
        '[...document.querySelectorAll(".commerce-image-option")].some(o=>o.textContent.includes("vision-only"))',
      ),
      false,
    );
    await waitFor(
      '!document.querySelector("button[aria-label=识别生图模型]").disabled',
      'Image discovery settled',
    );
    assert.equal(modelRequests, 1, 'One automatic discovery despite settings/adapter events');
    await screenshot('-image-model-menu');
    const lightMenuColor = await evaluate(
      'getComputedStyle(document.querySelector(".commerce-image-menu")).color',
    );
    nativeTheme.themeSource = 'dark';
    await waitFor(
      `getComputedStyle(document.querySelector('.commerce-image-menu')).color !== ${JSON.stringify(lightMenuColor)}`,
      'Image model menu follows theme',
    );
    await screenshot('-image-model-menu-dark');
    nativeTheme.themeSource = 'light';
    await waitFor(
      `getComputedStyle(document.querySelector('.commerce-image-menu')).color === ${JSON.stringify(lightMenuColor)}`,
      'Image model menu returns to light',
    );
    await evaluate(
      `(()=>{const input=document.querySelector('input[aria-label=搜索生图模型]');input.focus();document.execCommand('insertText',false,'future');})()`,
    );
    await waitFor(
      'document.querySelectorAll(".commerce-image-options [role=option]").length === 1',
      'Image model search',
    );
    // A keyboard pick uses the same saved selection as a pointer pick.
    await evaluate(
      'document.querySelector("input[aria-label=搜索生图模型]").dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}))',
    );
    await evaluate(
      'document.querySelector("input[aria-label=搜索生图模型]").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))',
    );
    await until(
      () => request('image-preferences', { sessionId }),
      (p) => p.sessions[sessionId],
      'Session image model saved',
    );
    await waitFor('!document.querySelector(".commerce-image-menu")', 'Selection closes menu');
    await evaluate('document.querySelector("button[aria-label=生图模型]").click()');
    await waitFor(
      'Boolean(document.querySelector("button[aria-label=设为默认生图模型]") && !document.querySelector("button[aria-label=设为默认生图模型]").disabled)',
      'Model preference ready',
    );
    await evaluate('document.querySelector("button[aria-label=设为默认生图模型]").click()');
    await until(
      () => request('image-preferences', { sessionId }),
      (p) => p.defaultModel,
      'Default image model saved',
    );
    await waitFor(
      'document.querySelector("button[aria-label=设为默认生图模型]")?.textContent.includes("已设为默认")',
      'Default selection displayed',
    );
    await evaluate('document.querySelector("button[aria-label=生图模型]").click()');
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
    const submitCommand = async (line) => {
      window.focus();
      window.webContents.focus();
      await evaluate(
        `(()=>{const editor=document.querySelector('[contenteditable=true]');editor.focus();editor.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));document.execCommand('selectAll',false);})()`,
      );
      await window.webContents.insertText(line);
      await waitFor(
        `document.querySelector('[contenteditable=true]').textContent.includes(${JSON.stringify(line)})`,
        'Command text inserted',
      );
      await delay(150);
      await evaluate('document.querySelector("button[aria-label=发送消息]").click()');
    };
    // The + launcher is scoped to Harness's command source, not every slash source.
    await evaluate(`document.querySelector('button[aria-haspopup="listbox"]').click()`);
    await waitFor(
      '[...document.querySelectorAll("[role=option]")].some(o=>o.textContent.includes("创建图像") && o.textContent.includes("imagen"))',
      'Image command in plus launcher',
    );
    assert.equal(
      await evaluate(
        '[...document.querySelectorAll("[role=option]")].filter(o=>o.textContent.includes("imagen")).length',
      ),
      1,
      'One image command row',
    );
    assert(
      await evaluate(
        '[...document.querySelectorAll("[role=option]")].find(o=>o.textContent.includes("imagen")).querySelector("svg") !== null',
      ),
      'Shared command icon',
    );
    await screenshot('-image-plus-menu');
    await evaluate(
      '[...document.querySelectorAll("[role=option]")].find(o=>o.textContent.includes("imagen")).dispatchEvent(new MouseEvent("mousedown",{bubbles:true,cancelable:true}))',
    );
    await waitFor(
      'document.querySelector("[contenteditable=true]").textContent.includes("创建图像")',
      'Plus menu enters image command',
    );
    await window.webContents.insertText('mock plus menu image');
    await waitFor(
      'document.querySelector("[contenteditable=true]").textContent.includes("mock plus menu image")',
      'Menu command prompt',
    );
    await evaluate('document.querySelector("button[aria-label=发送消息]").click()');
    await until(
      () => request('image-transcript', { sessionId }),
      (messages) =>
        messages.some((m) => m.role === 'tool' && m.content.some((p) => p.type === 'image')),
      'Agent records native tool image result',
    ).catch(async (error) => {
      await screenshot('-image-command-failed');
      throw new Error(
        error.message +
          '\nUI: ' +
          (await evaluate('document.body.innerText.slice(-5000)')) +
          '\nTranscript: ' +
          JSON.stringify(await request('image-transcript', { sessionId })),
      );
    });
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
    await submitCommand('/imagen mock English slash image');
    await until(
      () => request('image-transcript', { sessionId }),
      (messages) =>
        messages.filter((m) => m.role === 'tool' && m.content.some((p) => p.type === 'image'))
          .length >= 3,
      'English slash image alias',
    );
    await waitFor(
      'document.querySelectorAll(".commerce-imagen-result img").length >= 3',
      'All command paths render images',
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
    await evaluate('document.querySelector("button[aria-label=生图模型]").click()');
    await waitFor(
      '[...document.querySelectorAll(".commerce-image-option")].some(o=>o.textContent.includes("gpt-image-future"))',
      'Image model catalog restored after renderer reload without refresh',
    );
    assert.equal(modelRequests, 1, 'Reload reuses cached discovery');
    const transcript = await request('image-transcript', { sessionId });
    assert(
      transcript.some(
        (m) =>
          m.role === 'assistant' &&
          m.content.some((p) => p.type === 'tool-call' && p.name === 'imagen'),
      ),
      'Actual assistant tool call is recorded',
    );
    assert.equal(calls.length, 5, 'One submission per intentional image request');
    await evaluate('document.querySelector("button[aria-label=生图模型]").click()');
    const preview = await request('soutu-preview-config', { sessionId });
    await submitCommand('/imagen mock soutu review');
    await waitFor(
      'document.body.innerText.includes("请核对上方图片和文案")',
      'Agent waits for review before completing the turn',
    );
    await waitFor(
      'document.querySelectorAll(".commerce-soutu-preview img").length === 4 && [...document.querySelectorAll(".commerce-soutu-preview img")].every(i=>i.complete && i.naturalWidth===256)',
      'All final image previews are visible while the question is pending',
    );
    assert.equal(
      await evaluate('document.querySelector(".commerce-soutu-preview-copy").innerText'),
      `添加标题 · ${preview.title.length}/20 字符\n\n${preview.title}\n\n内容描述 · ${preview.body.length}/1000 字符\n\n${preview.body}`,
    );
    assert.deepEqual(
      await evaluate(
        '[...document.querySelectorAll(".commerce-soutu-preview figcaption")].map(e=>e.textContent)',
      ),
      ['1 · 封面', '2 · 配图', '3 · 配图', '4 · 配图'],
    );
    const pending = await request('image-transcript', { sessionId });
    assert(
      pending.some(
        (m) =>
          m.role === 'assistant' &&
          m.content.some((p) => p.type === 'tool-call' && p.name === 'ask_user_question'),
      ),
    );
    assert(
      !pending.some((m) => m.role === 'tool' && m.toolCallId === 'mock-review-1'),
      'Question has not been answered',
    );
    await screenshot('-soutu-preview');
    await evaluate('document.querySelector(".commerce-soutu-preview img").click()');
    await waitFor(
      'Boolean(document.querySelector("[role=dialog]"))',
      'Native image lightbox opens',
    );
    await screenshot('-soutu-preview-lightbox');
    await evaluate(
      'document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))',
    );
    nativeTheme.themeSource = 'dark';
    await delay(100);
    await screenshot('-soutu-preview-dark');
    nativeTheme.themeSource = 'light';
    await new Promise((resolve) => {
      window.webContents.once('did-finish-load', resolve);
      window.webContents.reload();
    });
    await waitFor(
      'Boolean(document.querySelector(".commerce-assistant button"))',
      'Workbench after preview reload',
    );
    await evaluate('document.querySelector(".commerce-assistant button").click()');
    await waitFor(
      'document.querySelectorAll(".commerce-soutu-preview img").length === 4 && [...document.querySelectorAll(".commerce-soutu-preview img")].every(i=>i.complete && i.naturalWidth===256)',
      'Preview replays from durable session while awaiting confirmation',
    );
    return {
      soutuPreviewBeforeConfirmation: true,
      soutuPreviewReplay: true,
      soutuNativeImageLightbox: true,
      imageModelDiscovery: true,
      imageAutomaticDiscovery: true,
      imageCachedDiscovery: true,
      imageSessionSelection: true,
      imageNativeModelMenu: true,
      imageModelKeyboardSearch: true,
      imageModelDarkTheme: true,
      imageLocalizedCommand: true,
      imagePlusMenu: true,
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
