import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type {
  SoutuBinding,
  SoutuProduct,
  SoutuRules,
  SoutuTask,
  SoutuUploaded,
} from '@commerce/contracts';
import type { BrowserBroker } from './browser-broker.js';
import { browserActionSchema } from './browser-protocol.js';
import { taobaoPage } from './taobao-page.js';

export const taobaoMaterialUrl =
  'https://qn.taobao.com/home.htm/material-center/material-management?tab=recommend';
export const taobaoUploadUrl =
  'https://qn.taobao.com/home.htm/material-center/mine-material/sucai-tu';
export function taobaoPublishUrl(itemId: string): string {
  return (
    'https://huodong.taobao.com/wow/z/guang/publish-feeds/imagePreview?' +
    new URLSearchParams({
      ugc_scene: 'qn_material_manager',
      pageType: 'article',
      from: 'sucaizhongxin',
      content_data: JSON.stringify({ items: [{ itemId }] }),
      hidePageTitleText: 'true',
    })
  );
}

export class TaobaoApi {
  readonly key = randomUUID();
  private binding: SoutuBinding | undefined;
  private touched = new Set<string>();
  constructor(
    private broker: BrowserBroker,
    readonly sessionId: string,
    readonly signal: AbortSignal,
  ) {}

  async selected(): Promise<SoutuBinding> {
    const r = await this.broker.execute(this.sessionId, { action: 'connections' }, this.signal);
    const s = JSON.parse(r.data).selected;
    if (!s?.connectionId || s.stale) throw new Error('浏览器连接已失效，请重新选择执行端。');
    return { connectionId: s.connectionId, generation: s.generation ?? null };
  }
  async bind(expected?: SoutuBinding): Promise<SoutuBinding> {
    const actual = await this.selected();
    if (actual.connectionId === 'embedded')
      throw new Error('淘宝搜推后台 API 需要先通过 browser_use 选择已连接的 Chrome/Edge 浏览器。');
    if (
      expected &&
      (actual.connectionId !== expected.connectionId || actual.generation !== expected.generation)
    )
      throw new Error('当前浏览器不是任务绑定的执行端，不能切换浏览器续发。');
    this.binding = actual;
    return actual;
  }
  private async guard() {
    this.signal.throwIfAborted();
    const actual = await this.selected();
    if (
      !this.binding ||
      actual.connectionId !== this.binding.connectionId ||
      actual.generation !== this.binding.generation
    )
      throw new Error('任务执行期间浏览器连接发生变化，已停止。');
  }
  async action(input: object) {
    await this.guard();
    return this.broker.execute(this.sessionId, browserActionSchema.parse(input), this.signal);
  }
  async page(url: string): Promise<string> {
    await this.guard();
    const target = new URL(url);
    const find = (rows: any[]) =>
      rows.find((t) => {
        try {
          const u = new URL(t.url);
          return (
            u.origin === target.origin &&
            u.pathname.replace(/\/$/, '') === target.pathname.replace(/\/$/, '') &&
            (!target.searchParams.has('id') ||
              u.searchParams.get('id') === target.searchParams.get('id')) &&
            (!target.searchParams.has('content_data') ||
              u.searchParams.get('content_data') === target.searchParams.get('content_data'))
          );
        } catch {
          return false;
        }
      });
    let tabs = JSON.parse((await this.action({ action: 'tabs' })).data).tabs;
    if (!find(tabs)) {
      await this.broker.open(this.sessionId, url, this.signal, true);
      tabs = JSON.parse((await this.action({ action: 'tabs' })).data).tabs;
    }
    const tab = find(tabs);
    if (!tab?.tabId) throw new Error('未找到目标淘宝页面；请检查登录或重定向。');
    for (let n = 0; n < 20; n++) {
      const ready = await this.call(tab.tabId, 'ready', {});
      if (ready.ready && ready.origin === target.origin) return tab.tabId;
      await pause(250, undefined, { signal: this.signal });
    }
    throw new Error('淘宝页面 SDK 未就绪，请完成登录后继续。');
  }
  async call<T = any>(tabId: string, op: string, input: object): Promise<T> {
    const readOnly = [
      'ready',
      'list',
      'item',
      'identity',
      'product',
      'config',
      'user',
      'uploadConfig',
      'files',
      'duplicateGet',
    ].includes(op);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.evaluate<T>(tabId, op, input);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Only retry a timed-out read once. Never replay uploads, publication,
        // user takeover, connection changes, or a platform rejection.
        if (readOnly && attempt === 0 && !this.signal.aborted && /CDP 操作超时/.test(message))
          continue;
        const detail = readOnly
          ? message.replace('；先前副作用可能已发生，不得自动重放。', '。')
          : message;
        const outcome = readOnly
          ? '只读步骤失败，本次调用未上传或发布。'
          : op === 'publish'
            ? '发布结果需按原任务回查，不得重发。'
            : ['uploadStart', 'uploadPart', 'uploadComplete'].includes(op)
              ? '上传结果需按原任务回查，不得重传。'
              : '此步骤不提交商品发布。';
        throw new Error(`淘宝步骤 [${op}]，标签 ${tabId}：${detail} ${outcome}`);
      }
    }
  }
  private async evaluate<T>(tabId: string, op: string, input: object): Promise<T> {
    this.touched.add(tabId);
    const response = await this.action({
      action: 'evaluate',
      tabId,
      timeoutMs: 15000,
      expression: `(${taobaoPage.toString()})(${JSON.stringify(op)},${JSON.stringify({ key: this.key, ...input })})`,
    });
    const d = JSON.parse(response.data);
    if (d.state !== 'completed')
      throw new Error('浏览器脚本尚未完成；请处理浏览器提示后回查任务。');
    let raw = d.result;
    if (!raw && typeof d.resultJson === 'string') {
      let json = d.resultJson;
      for (let offset = d.nextOffset; offset != null;) {
        const page = JSON.parse(
          (
            await this.action({
              action: 'cdp',
              tabId,
              op: 'result',
              resultId: d.resultId,
              offset,
              limit: 40000,
            })
          ).data,
        );
        json += page.resultJson;
        offset = page.nextOffset;
      }
      raw = JSON.parse(json);
    }
    if (raw?.exceptionDetails)
      throw new Error(
        String(raw.exceptionDetails.exception?.description ?? raw.exceptionDetails.text).slice(
          0,
          1000,
        ),
      );
    if (!raw?.result || !('value' in raw.result)) throw new Error('浏览器未返回结构化 API 结果。');
    return raw.result.value;
  }
  async list(query = '', page = 1) {
    return this.call(await this.page(taobaoMaterialUrl), 'list', { query, page });
  }
  async product(itemId: string): Promise<SoutuProduct> {
    const detail = await this.page(
      `https://detail.tmall.com/item.htm?id=${encodeURIComponent(itemId)}`,
    );
    return this.call(detail, 'product', { itemId });
  }
  async publishProduct(itemId: string) {
    const item = await this.call(await this.page(taobaoMaterialUrl), 'item', { itemId });
    const detail = await this.page(
      `https://detail.tmall.com/item.htm?id=${encodeURIComponent(itemId)}`,
    );
    return { ...(await this.call(detail, 'identity', { itemId })), item };
  }
  async config(itemId: string) {
    const publishTab = await this.page(taobaoPublishUrl(itemId));
    await this.call(publishTab, 'configSession', { itemId });
    const p = await this.call(publishTab, 'config', { itemId });
    const user = await this.call(publishTab, 'user', {});
    const uploadTab = await this.page(taobaoUploadUrl);
    const u = await this.call(uploadTab, 'uploadConfig', {});
    const n = (x: unknown) => {
      const value = Number(x);
      if (!Number.isFinite(value) || value <= 0) throw new Error('平台发布限制格式异常。');
      return value;
    };
    const params = p.config.publishParams;
    const rules: SoutuRules = {
      titleMin: Math.max(n(params.short_title_min), n(params.short_title_min_tb)),
      titleMax: n(params.short_title_max),
      bodyMin: n(params.text_min),
      bodyMax: n(params.text_max),
      // Versioned article component constraints observed in the recorded publisher.
      imagesMin: params.pic_min ? n(params.pic_min) : 3,
      imagesMax: params.pic_max ? n(params.pic_max) : 9,
      maxBytes: n(u.limits.supportImageSize),
      maxWidth: n(u.limits.imageWidthLimitRange?.[1]),
      maxHeight: n(u.limits.imageHeightLimitRange?.[1]),
    };
    return { publishTab, uploadTab, userId: user.userId as string, rules, strategy: u.strategy };
  }
  async stage(tabId: string, file: { base64: string; name: string; mediaType: string }) {
    const chunkSize = 240000; // Below Runtime expression and Native Messaging frame limits.
    for (let offset = 0; offset < file.base64.length; offset += chunkSize)
      await this.call(tabId, 'buffer', {
        reset: offset === 0,
        chunk: file.base64.slice(offset, offset + chunkSize),
      });
    return this.call<{ width: number; height: number }>(tabId, 'file', {
      name: file.name,
      mediaType: file.mediaType,
    });
  }
  async upload(
    tabId: string,
    strategy: any,
    index: number,
    dimensions: { width: number; height: number },
  ): Promise<SoutuUploaded> {
    const started = await this.call(tabId, 'uploadStart', { strategy, ...dimensions });
    if (started.phase === 'completed') return { index, ...started.result };
    if (started.phase !== 'parts' || !Number.isInteger(started.count) || started.count < 1)
      throw new Error('上传阶段返回异常。');
    for (let part = 0; part < started.count; part++) {
      this.signal.throwIfAborted();
      await this.call(tabId, 'uploadPart', { index: part });
    }
    return {
      index,
      ...(await this.call<Omit<SoutuUploaded, 'index'>>(tabId, 'uploadComplete', {})),
    };
  }
  async uploadedByName(tabId: string, name: string) {
    for (let page = 1; page <= 100; page++) {
      const result = await this.call(tabId, 'files', { page, names: [name] });
      if (result.files.length > 1)
        throw new Error('图片空间存在多个相同任务文件名，不能自动判定。');
      if (result.files.length === 1) return result.files[0];
      if (!result.hasNext) return null;
    }
    throw new Error('图片空间回查超过分页范围，结果仍不确定。');
  }
  async reconcile(task: SoutuTask): Promise<string | null> {
    const draft = task.draft;
    if (!draft) return null;
    for (let page = 1; page <= 100; page++) {
      const result = await this.list(task.input.product.itemId, page);
      const item = result.data.find((r: any) => String(r.itemId) === task.input.product.itemId);
      if (item) {
        const contents = item.selfContents;
        if (!Array.isArray(contents)) throw new Error('素材回查结构已变化。');
        if (task.contentId) {
          const content = contents.find(
            (c: any) =>
              String(c.baseInfo?.contentId) === task.contentId &&
              c.items?.some((i: any) => String(i.itemId) === task.input.product.itemId),
          );
          return content ? task.contentId : null;
        }
        // An unknown submission is matched only when all recorded image URLs and
        // both text fields are present. Count increases alone never prove success.
        const expected = task.uploaded.map((i) => i.url);
        const matches = contents.filter(
          (c: any) =>
            c.baseInfo?.contentType === 'article' &&
            c.baseInfo.title === draft.title &&
            c.baseInfo.summary === draft.body &&
            c.items?.some((i: any) => String(i.itemId) === task.input.product.itemId) &&
            Number(c.baseInfo.createTime) >= task.createdAt - 5000 &&
            Array.isArray(c.baseInfo.pictures) &&
            c.baseInfo.pictures.length === expected.length &&
            c.baseInfo.pictures.every((p: any, i: number) => (p.url ?? p) === expected[i]),
        );
        if (matches.length === 1 && matches[0].baseInfo.contentId)
          return String(matches[0].baseInfo.contentId);
        return null;
      }
      if (!result.hasNext) return null;
    }
    throw new Error('商品素材回查超过分页范围，无法确认发布结果。');
  }
  token(userId: string, requestId: string) {
    if (!userId) throw new Error('发布页用户信息未就绪，不能构建发布参数。');
    return createHash('md5').update(`${userId}2088666${requestId}`).digest('hex');
  }
  async dispose() {
    // Cleanup may run after the invocation signal aborted. Never route it through
    // a new connection; use the same binding and a short, independent lifetime.
    const cleanup = new TaobaoApi(this.broker, this.sessionId, AbortSignal.timeout(3000));
    try {
      await cleanup.bind(this.binding);
      for (const tabId of this.touched) await cleanup.call(tabId, 'dispose', { key: this.key });
    } catch {
      /* A disconnected page is not replayed. Browser jobs are reconciled on resume. */
    }
  }
}
