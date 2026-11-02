import { afterEach, expect, test } from 'vitest';
import { createContext, runInContext } from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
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
  calls: { api: string; data: any; type?: string }[] = [];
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
    this.calls.push({ api, data, type });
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
  async open(_sessionId: string, url: string) {
    const id = `tab-${this.tabs.length}`;
    const tab = { tabId: id, url, active: true };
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
                skuBase: { skus: [], props: [] },
                plusViewVO: {
                  industryParamVO: { basicParamList: [{ propertyName: '材质', value: '抓绒' }] },
                },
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
    else if (action.action === 'focus') value = { focused: true };
    else if (action.action === 'image')
      return {
        status: 'ok',
        tabId: action.tabId,
        data: '{}',
        image: { name: 'source.png', mediaType: 'image/png', base64: png.toString('base64') },
      };
    else if (action.action === 'evaluate') {
      if (this.takenOver) throw new Error('用户已接管浏览器。');
      const returned = await runInContext(action.expression, this.pages.get(action.tabId));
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
  return { core, directory, site, call, generated, attachments, signal };
}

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
  const persisted = await readFile(join(f.directory, 'tasks/soutu.json'), 'utf8');
  expect(persisted).not.toContain('fresh-browser-only-session');
  expect(persisted).not.toContain(payload.publishToken);
  await expect(
    f.core.request('soutu.get', { sessionId: 'other', taskId: published.id }),
  ).rejects.toThrow('当前会话');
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
    rules: task.input.rules,
  });
  await f.core.request('soutu.update', {
    sessionId: 'session-a',
    taskId: task.id,
    runId: started.runId!,
    change: { event: 'upload_intent', index: 0 },
  });
  await f.core.close();
  const restarted = new RustCoreClient({ dataDir: f.directory, mode: 'framework' });
  cleanups.push(() => restarted.close());
  const recovered = await restarted.request('soutu.get', {
    sessionId: 'session-a',
    taskId: task.id,
  });
  expect(recovered.status).toBe('needs_reconciliation');
  expect(recovered.runId).toBeNull();
  expect(recovered.activeUpload).toBe(0);
  await expect(
    restarted.request('soutu.start', {
      sessionId: 'session-a',
      taskId: task.id,
      binding: task.input.binding,
      draft: { ...draft, title: '已经改变的另一组素材标题' },
      rules: task.input.rules,
    }),
  ).rejects.toThrow('锁定');
  const resumed = await restarted.request('soutu.start', {
    sessionId: 'session-a',
    taskId: task.id,
    binding: task.input.binding,
    draft,
    rules: task.input.rules,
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
