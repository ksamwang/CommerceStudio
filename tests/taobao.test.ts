import { afterEach, expect, test } from 'vitest';
import { createContext, runInContext } from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RustCoreClient } from '@commerce/core-client';
import type { Context } from '@deepseek-ai/cordis';
import type { BrowserBroker } from '../apps/commerce/src/browser-broker.js';
import { TaobaoController } from '../apps/commerce/src/taobao-controller.js';
import { TaobaoApi } from '../apps/commerce/src/taobao-api.js';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
  'base64',
);
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

/** Sanitized recorded response shapes. Executes the actual injected page source,
 * not a second implementation of the adapter. No login or external network. */
class Site {
  id = '1084066068710';
  generation = 'generation-a';
  calls: { api: string; data: any; type?: string; ttid?: string }[] = [];
  apiFailure: { api: string; error: unknown } | undefined;
  uploads: any[] = [];
  published: any[] = [];
  tabs: any[] = [];
  pages = new Map<string, any>();
  strategy = { useMultiPartUpload: true, multiPartUploadMinSize: 5242880 };
  dropPublishReply = false;
  dropUploadReply = false;
  incompleteCheck = false;
  takenOver = false;
  fileSequence = 0;
  readTimeouts = 0;
  sku = {
    itemId: this.id,
    title: '测试商品真实标题',
    isUpShelf: true,
    picUrl: 'https://img.alicdn.com/main.jpg',
    price: '18.80',
  };
  contents: any[] = [];
  uploadInits = new Map<string, any>();
  finishUpload(name: string, size: number) {
    const fileId = `1221608877022319${String(++this.fileSequence).padStart(3, '0')}`;
    const object = {
      fileId,
      url: `https://img.alicdn.com/${fileId}.png`,
      fileName: name,
      folderId: '0',
      size: String(size),
      pix: '800x800',
    };
    this.uploads.push(object);
    return object;
  }
  sdk = async (request: any) => {
    const { api, data, type } = request;
    this.calls.push({ api, data, type, ttid: request.ttid });
    if (this.apiFailure?.api === api) throw this.apiFailure.error;
    let d: any;
    switch (api.toLowerCase()) {
      case 'mtop.taobao.feeds.material.item.list':
        d = {
          model: {
            data: [
              {
                ...this.sku,
                mainImg: this.sku.picUrl,
                upShelf: true,
                itemPrice: '18.80',
                selfContentCount: this.contents.length,
                selfContents: this.contents,
              },
            ],
            hasNext: false,
            totalCount: 1,
            pageIndex: data.pageNo,
          },
        };
        break;
      case 'mtop.taobao.media.guang.item.listitems':
        d = { data: [this.sku], hasNext: false };
        break;
      case 'mtop.taobao.detail.getdesc':
        if (!request.ttid) throw { ret: ['FAIL_SYS_SERVICE_INNER_FAULT::服务内部故障'] };
        d = {
          components: {
            layout: [
              { ID: 'detail_pic_2' },
              { ID: 'detail_pic_1' },
              { ID: 'detail_pic_tmallPriceDesc_3' },
            ],
            componentData: {
              detail_pic_1: {
                model: { itemId: this.id, picUrl: 'https://img.alicdn.com/first.jpg' },
              },
              detail_pic_2: {
                model: { itemId: this.id, picUrl: 'https://img.alicdn.com/second.jpg' },
              },
              detail_pic_tmallPriceDesc_3: {
                model: { itemId: this.id, picUrl: 'https://img.alicdn.com/platform.jpg' },
              },
            },
          },
        };
        break;
      case 'mtop.taobao.media.guang.session.generate':
        d = { publishSession: 'fresh-browser-only-session' };
        break;
      case 'mtop.taobao.media.guang.user.userinfo':
        d = { userId: 'seller-1' };
        break;
      case 'mtop.taobao.spongebob.item.material.publish.config':
        d = {
          bizCode: 's_upload_feeds',
          photoUploadCode: 'tu',
          publishPerm: { hasPerm: 'true' },
          publishParams: {
            short_title_min: '5',
            short_title_min_tb: '10',
            short_title_max: '20',
            text_min: '10',
            text_max: '1000',
          },
        };
        break;
      case 'mtop.taobao.picturecenter.console.user.upload.config.query':
        d = {
          supportImageSize: 20971520,
          imageWidthLimitRange: [0, 10000],
          imageHeightLimitRange: [0, 10000],
        };
        break;
      case 'mtop.taobao.mediacenter.pc.image.upload.config':
        d = { fail: false, model: this.strategy };
        break;
      case 'mtop.taobao.mediacenter.pc.image.upload.init': {
        const uploadId = `upload-${this.uploadInits.size}`;
        this.uploadInits.set(uploadId, data);
        const sliceSize = 1048576,
          sliceNum = Math.ceil(data.fileSize / sliceSize);
        d = {
          fail: false,
          model: {
            uploadId,
            uploadPolicy: { sliceSize, sliceNum },
            uploadUrlList: Array.from({ length: sliceNum }, (_, i) => ({
              partNumber: i + 1,
              url: `https://upload.example.test/${i}`,
            })),
          },
        };
        break;
      }
      case 'mtop.taobao.mediacenter.pc.image.upload.complete': {
        const init = this.uploadInits.get(data.uploadId);
        expect(JSON.parse(data.partList).map((p: string) => JSON.parse(p).partNumber)).toEqual(
          Array.from({ length: Math.ceil(init.fileSize / 1048576) }, (_, i) => i + 1),
        );
        d = {
          fail: false,
          model: { imageUploadDTO: this.finishUpload(init.fileName, init.fileSize) },
        };
        break;
      }
      case 'mtop.taobao.picturecenter.console.file.query':
        d = {
          fileModule:
            data.page === 1
              ? this.uploads
                  .slice()
                  .reverse()
                  .map((u) => ({
                    pictureId: u.fileId,
                    fullUrl: u.url,
                    pixel: u.pix,
                    sizes: u.size,
                    name: u.fileName,
                  }))
              : [],
        };
        break;
      case 'mtop.taobao.feeds.content.duplicate.submit':
        d = { requestId: `check-${this.calls.length}` };
        break;
      case 'mtop.taobao.feeds.content.duplicate.get':
        d = { status: this.incompleteCheck ? '0' : '1', duplicate: 'false' };
        this.incompleteCheck = false;
        break;
      case 'mtop.taobao.spongebob.item.material.publish': {
        const payload = JSON.parse(data.request);
        this.published.push(payload);
        const contentId = '3817896851849937';
        this.contents.push({
          baseInfo: {
            contentId,
            contentType: 'article',
            title: decodeURIComponent(payload.shortTitle),
            summary: decodeURIComponent(payload.title),
            createTime: Date.now(),
            pictures: payload.pics.map((p: any) => ({ url: p.url })),
          },
          items: [{ itemId: this.id }],
        });
        d = { contentId, itemId: this.id };
        break;
      }
      default:
        throw new Error(`Unrecorded API ${api}`);
    }
    return { ret: ['SUCCESS::调用成功'], data: d };
  };
  async open(_sessionId: string, url: string, _signal: AbortSignal, background: boolean) {
    expect(background).toBe(true);
    const id = `tab-${this.tabs.length}`;
    const tab = { tabId: id, url, active: false };
    this.tabs.push(tab);
    const site = this;
    const context = createContext({
      URL,
      URLSearchParams,
      Uint8Array,
      ArrayBuffer,
      Blob,
      File,
      FormData,
      atob,
      crypto: webcrypto,
      AbortController,
      location: new URL(url),
      lib: { mtop: { request: this.sdk } },
      __ICE_APP_CONTEXT__: {
        loaderData: {
          home: {
            data: {
              res: {
                seller: { sellerId: 'seller-1' },
                item: { itemId: this.id, title: this.sku.title, images: [this.sku.picUrl] },
              },
            },
          },
        },
      },
      createImageBitmap: async () => ({ width: 800, height: 800, close() {} }),
      fetch: async (url: string, init: any) => {
        expect(new URL(url).hostname).toBe('stream-upload.taobao.com');
        expect(init.credentials).toBe('include');
        const file = init.body.get('file');
        const bytes = Buffer.from(await file.arrayBuffer());
        expect(bytes.subarray(0, 8)).toEqual(png.subarray(0, 8));
        const object = this.finishUpload(init.body.get('name'), bytes.length);
        if (this.dropUploadReply) {
          this.dropUploadReply = false;
          throw new Error('upload response lost');
        }
        return { ok: true, json: async () => ({ success: true, object }) };
      },
      XMLHttpRequest: class {
        status = 200;
        onload: any;
        onerror: any;
        ontimeout: any;
        onabort: any;
        open(method: string, url: string) {
          expect(method).toBe('PUT');
          expect(url.startsWith('https://')).toBe(true);
        }
        setRequestHeader(name: string, value: string) {
          expect([name, value]).toEqual(['Content-Type', 'application/octet-stream']);
        }
        getResponseHeader() {
          return '"recorded-etag"';
        }
        send(blob: Blob) {
          expect(blob.size).toBeGreaterThan(0);
          queueMicrotask(() => this.onload());
        }
        abort() {
          this.onabort?.();
        }
      },
    });
    this.pages.set(id, context);
    return { status: 'loaded', url, title: 'Taobao fixture' };
  }
  async execute(_sessionId: string, action: any) {
    let value: any = {};
    if (action.action === 'connections')
      value = {
        selected: {
          connectionId: 'fixture-profile-instance',
          generation: this.generation,
          stale: false,
        },
      };
    else if (action.action === 'tabs') value = { tabs: this.tabs };
    else if (action.action === 'image')
      return {
        status: 'ok',
        tabId: action.tabId,
        data: '{}',
        image: { name: 'source.png', mediaType: 'image/png', base64: png.toString('base64') },
      };
    else if (action.action === 'evaluate') {
      if (this.takenOver) throw new Error('用户已接管浏览器。');
      if (this.readTimeouts > 0 && action.expression.includes(')("item",')) {
        this.readTimeouts--;
        throw new Error('CDP 操作超时；先前副作用可能已发生，不得自动重放。');
      }
      let returned;
      try {
        returned = await runInContext(action.expression, this.pages.get(action.tabId));
      } catch (error: any) {
        // Match CDP's serialization of a rejected Error versus a plain object.
        value = {
          state: 'completed',
          result: { exceptionDetails: { exception: { description: error?.stack ?? 'Object' } } },
        };
        return { status: 'ok', tabId: action.tabId, data: JSON.stringify(value) };
      }
      if (this.dropPublishReply && action.expression.includes(')("publish",')) {
        this.dropPublishReply = false;
        throw new Error('publish response lost');
      }
      value = { state: 'completed', result: { result: { type: 'object', value: returned } } };
    } else throw new Error(`DOM or unsupported action: ${action.action}`);
    return { status: 'ok', tabId: action.tabId ?? 'none', data: JSON.stringify(value) };
  }
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'commerce-taobao-'));
  const core = new RustCoreClient({ dataDir: directory, mode: 'framework' });
  cleanups.push(() => core.close());
  const site = new Site();
  const tools = new Map<string, any>();
  const attachments = new Map<string, Buffer>();
  let refId = 0;
  const ctx = {
    commerceCore: core,
    tools: {
      register: (t: any) => {
        tools.set(t.name, t);
        return () => {};
      },
    },
    effect: (f: any) => f(),
    attachments: {
      saveImage: async ({ data, name, mediaType }: any) => {
        const attachmentId = `ref-${++refId}`;
        attachments.set(attachmentId, Buffer.from(data));
        return { attachmentId, name, mediaType, width: 800, height: 800, bytes: data.length };
      },
      readImage: async (r: any) => ({ data: attachments.get(r.attachmentId) }),
      readFileStream: async function* (r: any) {
        yield attachments.get(r.attachmentId);
      },
    },
  } as unknown as Context;
  new TaobaoController(ctx, site as unknown as BrowserBroker);
  const messages: any[] = [];
  const signal = new AbortController();
  const call = async (name: string, args: object) => {
    const value = await tools.get(name).execute(args, {
      callId: `call-${name}`,
      signal: signal.signal,
      agent: { session: { id: 'session-a', deriveMessages: () => messages } },
    });
    return JSON.parse(value.data);
  };
  const generated = Array.from({ length: 3 }, (_, i) => {
    const id = `generated-${i}`;
    const bytes = Buffer.concat([png, Buffer.from([i])]);
    attachments.set(id, bytes);
    messages.push({
      type: 'image',
      attachment: {
        attachmentId: id,
        mediaType: 'image/png',
        width: 800,
        height: 800,
        bytes: bytes.length,
      },
    });
    return id;
  });
  return { core, directory, site, call, generated, attachments, signal, tools };
}

test('preview resolves final images in order without site calls or task mutations', async () => {
  const f = await fixture();
  const { task } = await f.call('taobao_soutu_prepare', { itemId: f.site.id });
  const calls = f.site.calls.length;
  const args = {
    taskId: task.id,
    title: '艾锐伦折叠车车把咖啡杯架',
    body: '通勤途中带上随行杯。\n车把旁的杯架，让停车取杯更方便。',
    attachments: [f.generated[2]!, f.generated[0]!, f.generated[1]!],
  };
  const value = await f.tools.get('taobao_soutu_preview').execute(args, {
    agent: {
      session: {
        id: 'session-a',
        deriveMessages: () =>
          f.generated.map((id) => ({
            type: 'image',
            attachment: {
              attachmentId: id,
              mediaType: 'image/png',
              width: 800,
              height: 800,
              bytes: f.attachments.get(id)!.length,
            },
          })),
      },
    },
    signal: f.signal.signal,
  });
  expect(JSON.parse(value.data)).toEqual({
    kind: 'commerce.soutu.preview',
    ...args,
    itemId: f.site.id,
    productTitle: task.input.product.title,
  });
  expect(value.images.map((ref: any) => f.attachments.get(ref.attachmentId))).toEqual(
    args.attachments.map((id) => f.attachments.get(id)),
  );
  expect(f.site.calls).toHaveLength(calls);
  expect(f.site.uploads).toHaveLength(0);
  expect(f.site.published).toHaveLength(0);
  expect(await f.core.request('soutu.get', { sessionId: 'session-a', taskId: task.id })).toEqual(
    task,
  );
  await expect(
    f.call('taobao_soutu_preview', { ...args, attachments: ['unknown'] }),
  ).rejects.toThrow('当前会话');
});

test('actual tools drive Rust checkpoints and site SDK to publish without any DOM action', async () => {
  const f = await fixture();
  expect((await f.call('taobao_product_search', { query: '测试' })).products[0].itemId).toBe(
    f.site.id,
  );
  const prepared = await f.call('taobao_soutu_prepare', {
    itemId: f.site.id,
    operationKey: 'prepare-1',
  });
  expect(prepared.task.input.product.detailImages).toEqual([
    'https://img.alicdn.com/second.jpg',
    'https://img.alicdn.com/first.jpg',
  ]);
  const again = await f.call('taobao_soutu_prepare', {
    itemId: f.site.id,
    operationKey: 'prepare-1',
  });
  expect(again.task.id).toBe(prepared.task.id);
  f.site.incompleteCheck = true;
  const args = {
    taskId: prepared.task.id,
    title: '测试商品真实场景素材标题',
    body: '根据商品真实资料制作的场景与功能说明内容。',
    attachments: f.generated,
    waitSeconds: 10,
  };
  const published = await f.call('taobao_soutu_publish', args);
  expect(published.status).toBe('published');
  expect(f.site.uploads).toHaveLength(3);
  expect(f.site.published).toHaveLength(1);
  const payload = f.site.published[0];
  expect(decodeURIComponent(payload.shortTitle)).toBe(args.title);
  expect(decodeURIComponent(payload.title)).toBe(args.body);
  expect(payload.pics.map((p: any) => p.fileId)).toEqual(f.site.uploads.map((p) => p.fileId));
  expect(payload.publishToken).toBe(
    createHash('md5').update(`seller-12088666${payload.requestId}`).digest('hex'),
  );
  expect((await f.call('taobao_soutu_publish', args)).contentId).toBe(published.contentId);
  expect(f.site.published).toHaveLength(1);
  expect(published.checkpoints.some((p: any) => p.stage === 'submit')).toBe(true);
  // A second post reuses only the product snapshot, with independent durable
  // upload/publication identities. A transient preflight read is recoverable.
  const reads = f.site.calls.length;
  const second = await f.call('taobao_soutu_prepare', {
    itemId: f.site.id,
    operationKey: 'prepare-2',
    sourceTaskId: prepared.task.id,
  });
  expect(f.site.calls).toHaveLength(reads);
  expect(second.task.id).not.toBe(prepared.task.id);
  expect(second.task.input.references).toEqual(prepared.task.input.references);
  f.site.readTimeouts = 2;
  await expect(f.call('taobao_soutu_publish', { ...args, taskId: second.task.id })).rejects.toThrow(
    '本次尚未开始上传或提交发布',
  );
  expect((await f.call('taobao_soutu_status', { taskId: second.task.id })).status).toBe('prepared');
  expect(f.site.published).toHaveLength(1);
  f.site.readTimeouts = 1;
  const secondPublished = await f.call('taobao_soutu_publish', { ...args, taskId: second.task.id });
  expect(secondPublished.status).toBe('published');
  expect(f.site.published).toHaveLength(2);
  expect(secondPublished.requestId).not.toBe(published.requestId);
  const persisted = await readFile(join(f.directory, 'tasks/soutu.json'), 'utf8');
  expect(persisted).not.toContain('fresh-browser-only-session');
  expect(persisted).not.toContain(payload.publishToken);
  await expect(
    f.core.request('soutu.get', { sessionId: 'other', taskId: published.id }),
  ).rejects.toThrow('当前会话');
});

test('preparation only reads ordered product images and returns usable attachments without publishing config', async () => {
  const f = await fixture();
  // Store association and publisher permission must not block picture preparation.
  f.site.apiFailure = { api: 'mtop.taobao.media.guang.item.listItems', error: 'unavailable' };
  const prepared = await f.call('taobao_soutu_prepare', { itemId: f.site.id });
  const product = prepared.task.input.product;
  expect(Object.keys(product).sort()).toEqual([
    'detailImages',
    'itemId',
    'mainImages',
    'sellerId',
    'title',
  ]);
  expect(product.mainImages).toEqual([f.site.sku.picUrl]);
  expect(product.detailImages).toEqual([
    'https://img.alicdn.com/second.jpg',
    'https://img.alicdn.com/first.jpg',
  ]);
  expect(prepared.task.input.rules).toBeNull();
  expect(prepared.task.input.references).toHaveLength(3);
  for (const ref of prepared.task.input.references)
    expect(f.attachments.get(ref.attachmentId)).toEqual(png);
  expect(f.site.calls.map((c) => c.api)).toEqual(['mtop.taobao.detail.getdesc']);
  expect(f.site.calls[0].ttid).toBe('2022@tmall_litepc_9.17.0');
  expect(f.site.tabs).toHaveLength(1);
  expect(f.site.uploads).toHaveLength(0);
  expect(f.site.published).toHaveLength(0);
});

test('MTOP rejection preserves stage, API and platform error across CDP and stops preparation', async () => {
  const f = await fixture();
  f.site.apiFailure = {
    api: 'mtop.taobao.detail.getdesc',
    error: { ret: ['FAIL_SYS_SERVICE_INNER_FAULT::服务内部故障'], responseHeaders: 'private' },
  };
  await expect(f.call('taobao_soutu_prepare', { itemId: f.site.id })).rejects.toThrow(
    /商品图片准备失败[\s\S]*product \/ mtop.taobao.detail.getdesc[\s\S]*FAIL_SYS_SERVICE_INNER_FAULT::服务内部故障[\s\S]*停止本次流程/,
  );
  expect(f.site.calls).toHaveLength(1);
  expect(
    await f.core.request('soutu.find', {
      sessionId: 'session-a',
      operationKey: 'call-taobao_soutu_prepare',
    }),
  ).toBeNull();
  expect(f.site.uploads).toHaveLength(0);
  expect(f.site.published).toHaveLength(0);
});

test('unknown publish is reconciled using recorded baseInfo and linked item, never submitted twice', async () => {
  const f = await fixture();
  const { task } = await f.call('taobao_soutu_prepare', { itemId: f.site.id });
  f.site.dropPublishReply = true;
  const args = {
    taskId: task.id,
    title: '测试商品真实场景素材标题',
    body: '根据商品真实资料制作的场景与功能说明内容。',
    attachments: f.generated,
    waitSeconds: 10,
  };
  expect((await f.call('taobao_soutu_publish', args)).status).toBe('needs_reconciliation');
  expect(f.site.published).toHaveLength(1);
  const reconciled = await f.call('taobao_soutu_status', { taskId: task.id, reconcile: true });
  expect(reconciled.status).toBe('published');
  expect(f.site.published).toHaveLength(1);
});

test('lost upload response resumes by unique filename without uploading it again', async () => {
  const f = await fixture();
  const { task } = await f.call('taobao_soutu_prepare', { itemId: f.site.id });
  f.site.dropUploadReply = true;
  const args = {
    taskId: task.id,
    title: '测试商品真实场景素材标题',
    body: '根据商品真实资料制作的场景与功能说明内容。',
    attachments: f.generated,
    waitSeconds: 10,
  };
  expect((await f.call('taobao_soutu_publish', args)).status).toBe('needs_reconciliation');
  expect(f.site.uploads).toHaveLength(1);
  const resumed = await f.call('taobao_soutu_publish', args);
  expect(resumed.status, resumed.message).toBe('published');
  expect(f.site.uploads).toHaveLength(3);
});

test('large originals use init, signed PUT parts and complete with nested serialized partList', async () => {
  const f = await fixture();
  const { task } = await f.call('taobao_soutu_prepare', { itemId: f.site.id });
  // Existing session references retain their recorded byte length; exercising
  // the adapter directly isolates binary chunking from fixture attachment refs.
  const api = new TaobaoApi(
    f.site as unknown as BrowserBroker,
    'session-a',
    new AbortController().signal,
  );
  await api.bind(task.input.binding);
  const config = await api.config(f.site.id);
  const data = Buffer.concat([png, Buffer.alloc(6 * 1024 * 1024)]);
  const dims = await api.stage(config.uploadTab, {
    name: 'large.png',
    mediaType: 'image/png',
    base64: data.toString('base64'),
  });
  const uploaded = await api.upload(config.uploadTab, config.strategy, 0, dims);
  expect(uploaded.size).toBe(data.length);
  expect(f.site.uploadInits.size).toBe(1);
  expect([...f.site.uploadInits.values()][0].sha256).toBe(
    createHash('sha256').update(data).digest('hex'),
  );
  expect(f.site.calls.some((c) => c.api.endsWith('.upload.complete') && c.type === 'POST')).toBe(
    true,
  );
  await api.dispose();
});

test('changed executor, manual takeover and invalid input cannot trigger publication', async () => {
  const f = await fixture();
  const { task } = await f.call('taobao_soutu_prepare', { itemId: f.site.id });
  const args = {
    taskId: task.id,
    title: '测试商品真实场景素材标题',
    body: '根据商品真实资料制作的场景与功能说明内容。',
    attachments: f.generated,
    waitSeconds: 10,
  };
  f.site.generation = 'generation-b';
  await expect(f.call('taobao_soutu_publish', args)).rejects.toThrow('执行端');
  f.site.generation = 'generation-a';
  f.site.takenOver = true;
  await expect(f.call('taobao_soutu_publish', args)).rejects.toThrow('接管');
  f.site.takenOver = false;
  await expect(f.call('taobao_soutu_publish', { ...args, title: '太短' })).rejects.toThrow('标题');
  expect(f.site.uploads).toHaveLength(0);
  expect(f.site.published).toHaveLength(0);
});

test('restart releases stale worker leases but preserves ambiguous upload intent and locked input', async () => {
  const f = await fixture();
  const { task } = await f.call('taobao_soutu_prepare', { itemId: f.site.id });
  const api = new TaobaoApi(f.site as unknown as BrowserBroker, 'session-a', f.signal.signal);
  await api.bind(task.input.binding);
  const { rules } = await api.config(f.site.id);
  await api.dispose();
  const draft = {
    title: '测试商品真实场景素材标题',
    body: '根据商品真实资料制作的场景与功能说明内容。',
    images: f.generated.map((attachmentId, i) => ({
      attachmentId,
      sha256: String(i).repeat(64),
      name: `${i}.png`,
      mediaType: 'image/png',
      bytes: 100,
      width: 800,
      height: 800,
    })),
  };
  const started = await f.core.request('soutu.start', {
    sessionId: 'session-a',
    taskId: task.id,
    binding: task.input.binding,
    draft,
    rules,
  });
  await f.core.request('soutu.update', {
    sessionId: 'session-a',
    taskId: task.id,
    runId: started.runId!,
    change: { event: 'upload_intent', index: 0 },
  });
  await f.core.close();
  // The new image-only snapshots must still load the previous full-product shape.
  const snapshotPath = join(f.directory, 'tasks/soutu.json');
  const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'));
  Object.assign(snapshot.tasks[task.id].input.product, {
    specifications: { skus: ['legacy-sku'] },
    attributes: { material: 'legacy-material' },
    item: f.site.sku,
  });
  await writeFile(snapshotPath, JSON.stringify(snapshot));
  const restarted = new RustCoreClient({ dataDir: f.directory, mode: 'framework' });
  cleanups.push(() => restarted.close());
  const recovered = await restarted.request('soutu.get', {
    sessionId: 'session-a',
    taskId: task.id,
  });
  expect(recovered.status).toBe('needs_reconciliation');
  expect(recovered.runId).toBeNull();
  expect(recovered.activeUpload).toBe(0);
  expect(recovered.input.product.specifications).toEqual({ skus: ['legacy-sku'] });
  expect(recovered.input.product.attributes).toEqual({ material: 'legacy-material' });
  expect(recovered.input.product.item).toEqual(f.site.sku);
  await expect(
    restarted.request('soutu.start', {
      sessionId: 'session-a',
      taskId: task.id,
      binding: task.input.binding,
      draft: { ...draft, title: '已经改变的另一组素材标题' },
      rules,
    }),
  ).rejects.toThrow('锁定');
  const resumed = await restarted.request('soutu.start', {
    sessionId: 'session-a',
    taskId: task.id,
    binding: task.input.binding,
    draft,
    rules,
  });
  await expect(
    restarted.request('soutu.update', {
      sessionId: 'session-a',
      taskId: task.id,
      runId: resumed.runId!,
      change: { event: 'submit', request_id: 'must-not-submit' },
    }),
  ).rejects.toThrow('不能重复提交');
  await expect(
    restarted.request('soutu.update', {
      sessionId: 'session-a',
      taskId: task.id,
      runId: started.runId!,
      change: { event: 'pause', message: 'stale worker' },
    }),
  ).rejects.toThrow('租约');
});
