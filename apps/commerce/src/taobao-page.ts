/** Runs in the site's MAIN world. Only structured data and site APIs are used.
 * Keep this function self-contained: its compiled source crosses BrowserBroker. */
export async function taobaoPage(op: string, input: any): Promise<any> {
  const w = globalThis as any;
  const api = async (
    name: string,
    data: any = {},
    type = 'GET',
    v = '1.0',
    options: { ttid?: string } = {},
  ) => {
    const sdk = w.__MTOP ?? w.lib?.mtop;
    if (!sdk?.request) throw new Error('淘宝页面 MTOP SDK 尚未就绪，或需要登录。');
    try {
      const r = await sdk.request({
        api: name,
        v,
        data,
        type,
        dataType: 'json',
        timeout: 12000,
        ...options,
      });
      if (!r?.ret?.some((s: string) => s.startsWith('SUCCESS'))) throw r;
      return r.data;
    } catch (error: any) {
      // MTOP rejects with a plain response object. Normalize it before CDP can
      // collapse the exception into the unhelpful description "Object".
      const message = Array.isArray(error?.ret)
        ? error.ret.join('; ')
        : typeof error === 'string'
          ? error
          : (error?.message ?? '响应格式异常');
      throw new Error(`淘宝 API 失败 [${op} / ${name}]: ${String(message).slice(0, 700)}`);
    }
  };
  const session = () => w.__commerceSoutu?.[input.key];
  const task = () => {
    const t = session();
    if (!t) throw new Error('页面任务数据已失效；先回查当前任务。');
    return t;
  };
  if (op === 'ready')
    return { ready: !!(w.__MTOP ?? w.lib?.mtop)?.request, origin: w.location.origin };
  if (op === 'list') {
    const d = await api('mtop.taobao.feeds.material.item.list', {
      pageNo: input.page,
      pageSize: 10,
      scene: 'material_center',
      source: 'qn_material_center',
      condition: JSON.stringify(input.query ? { itemIds: [input.query] } : {}),
      orderBys: '',
    });
    if (!Array.isArray(d?.model?.data)) throw new Error('商品列表响应结构已变化。');
    return d.model;
  }
  if (op === 'item') {
    const d = await api(
      'mtop.taobao.media.guang.item.listItems',
      { source: 'selfShop', item_id_pool: input.itemId },
      'POST',
    );
    const item = d.data?.find((i: any) => String(i.itemId) === input.itemId);
    if (!item) throw new Error('当前店铺查不到指定商品。');
    return { ...item, itemId: String(item.itemId) };
  }
  if (op === 'product' || op === 'identity') {
    const r = w.__ICE_APP_CONTEXT__?.loaderData?.home?.data?.res;
    if (!r?.item || String(r.item.itemId) !== input.itemId || !r.seller?.sellerId) {
      throw new Error('商品结构化数据未就绪、已变化或商品 ID 不匹配。');
    }
    const identity = {
      itemId: String(r.item.itemId),
      sellerId: String(r.seller.sellerId),
      title: r.item.title ?? '',
    };
    if (op === 'identity') return identity;
    const sdk = w.__MTOP ?? w.lib?.mtop;
    const desc = await api(
      'mtop.taobao.detail.getdesc',
      { id: input.itemId, detail_v: '3.3.0', preferWireless: 'true' },
      'GET',
      '7.0',
      // Current Tmall desktop request context, verified against the live page.
      { ttid: sdk?.config?.ttid || '2022@tmall_litepc_9.17.0' },
    );
    if (!Array.isArray(desc?.components?.layout)) throw new Error('商品详情图结构已变化。');
    const detailImages: string[] = [];
    for (const row of desc.components.layout) {
      if (!row.ID?.startsWith('detail_pic_') || row.ID.startsWith('detail_pic_tmallPriceDesc_'))
        continue;
      const m = desc.components.componentData?.[row.ID]?.model;
      if (!m || String(m.itemId) !== input.itemId || !m.picUrl)
        throw new Error('商品详情图身份不匹配。');
      detailImages.push(new URL(m.picUrl, w.location.href).href);
    }
    return {
      ...identity,
      mainImages: r.item.images.map((u: string) => new URL(u, w.location.href).href),
      detailImages,
    };
  }
  if (op === 'configSession') {
    const generated = await api(
      'mtop.taobao.media.guang.session.generate',
      { request: JSON.stringify({ ugcScene: 'qn_material_manager' }) },
      'POST',
    );
    if (!generated.publishSession) throw new Error('没有取得发布会话。');
    const publishSession = generated.publishSession;
    const dataSession = w.dataSession || `${crypto.randomUUID()}${Math.floor(Math.random() * 100)}`;
    w.__commerceSoutu ??= {};
    w.__commerceSoutu[input.key] = { publishSession, dataSession, buffers: [], jobs: {} };
    return { ready: true };
  }
  if (op === 'config') {
    const { publishSession, dataSession } = task();
    const config = await api('mtop.taobao.spongebob.item.material.publish.config', {
      contentType: 'article',
      ugcScene: 'qn_material_manager',
      contentId: null,
      publishSession,
      dataSession,
      itemId: input.itemId,
    });
    if (String(config.publishPerm?.hasPerm) !== 'true' || config.photoUploadCode !== 'tu')
      throw new Error('当前账号无图文发布权限，或上传类型已变化。');
    // Auth/session material lives only in this browser page, never in task persistence.
    task().config = config;
    return { config };
  }
  if (op === 'user') {
    const user = w.__USER_INFO__?.userId
      ? w.__USER_INFO__
      : await api('mtop.taobao.media.guang.user.userinfo');
    return { userId: String(user?.userId ?? '') };
  }
  if (op === 'uploadConfig') {
    const [limits, strategy] = await Promise.all([
      api('mtop.taobao.picturecenter.console.user.upload.config.query'),
      api('mtop.taobao.mediacenter.pc.image.upload.config', { bizCode: 'tu' }),
    ]);
    if (strategy.fail || !strategy.model) throw new Error('上传策略获取失败。');
    return { limits, strategy: strategy.model };
  }
  if (op === 'buffer') {
    w.__commerceSoutu ??= {};
    w.__commerceSoutu[input.key] ??= { buffers: [], jobs: {} };
    const s = task();
    if (input.reset) s.buffers = [];
    s.buffers.push(input.chunk);
    return { received: s.buffers.length };
  }
  if (op === 'file') {
    const s = task();
    const bytes = Uint8Array.from(atob(s.buffers.join('')), (c) => c.charCodeAt(0));
    s.buffers = [];
    s.file = new File([bytes], input.name, { type: input.mediaType });
    const bitmap = await createImageBitmap(s.file);
    const dimensions = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return dimensions;
  }
  const normalizeUpload = (object: any) => {
    if (!object?.fileId || !(object.url || object.fileUrl)) throw new Error('上传未返回图片标识。');
    const pixel = String(object.pix ?? object.pixel ?? `${object.fileWidth}x${object.fileHeight}`)
      .split('x')
      .map(Number);
    return {
      fileId: String(object.fileId),
      url: object.url ?? object.fileUrl,
      width: Number(object.fileWidth ?? pixel[0]),
      height: Number(object.fileHeight ?? pixel[1]),
      size: Number(object.size ?? object.fileSize ?? task().file.size),
    };
  };
  if (op === 'uploadStart') {
    const s = task(),
      file: File = s.file;
    if (!file) throw new Error('缺少上传二进制。');
    s.abort = new AbortController();
    if (
      input.strategy.useMultiPartUpload &&
      file.size > Number(input.strategy.multiPartUploadMinSize)
    ) {
      const digest = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),
        (b) => b.toString(16).padStart(2, '0'),
      ).join('');
      const init = await api('mtop.taobao.mediacenter.pc.image.upload.init', {
        sha256: digest,
        bizCode: 'tu',
        fileSize: file.size,
        fileName: file.name,
        dirId: '0',
        clientType: 1,
        pixel: `${input.width}x${input.height}`,
        fileType: file.name.split('.').pop(),
      });
      if (init.fail || !init.model) throw new Error('分片上传初始化失败。');
      if (init.model.imageUploadDTO)
        return { phase: 'completed', result: normalizeUpload(init.model.imageUploadDTO) };
      const m = init.model;
      const size = Number(m.uploadPolicy?.sliceSize),
        count = Number(m.uploadPolicy?.sliceNum);
      if (!size || !count || count !== Math.ceil(file.size / size))
        throw new Error('分片上传策略不完整。');
      s.multipart = { uploadId: m.uploadId, urls: m.uploadUrlList, size, count, parts: [] };
      return { phase: 'parts', count };
    }
    const form = new FormData();
    form.append('name', file.name);
    form.append('file', file);
    const response = await fetch(
      'https://stream-upload.taobao.com/api/upload.api?' +
        new URLSearchParams({
          _input_charset: 'utf-8',
          appkey: 'tu',
          folderId: '0',
          picCompress: 'false',
          watermark: 'false',
        }),
      { method: 'POST', credentials: 'include', body: form, signal: s.abort.signal },
    );
    if (!response.ok) throw new Error(`图片上传 HTTP ${response.status}`);
    const result = await response.json();
    if (result.success !== true) throw new Error(result.message || '图片上传失败。');
    return { phase: 'completed', result: normalizeUpload(result.object) };
  }
  if (op === 'uploadPart') {
    const s = task(),
      m = s.multipart,
      index = input.index;
    if (!m || index !== m.parts.length || index >= m.count) throw new Error('分片上传顺序不一致。');
    const url = m.urls?.find((p: any) => p.partNumber === index + 1)?.url;
    if (!url) throw new Error('缺少分片地址。');
    const md5 = await new Promise<string>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const cancel = () => xhr.abort();
      s.abort.signal.addEventListener('abort', cancel, { once: true });
      xhr.open('PUT', url.replace(/^http:/, 'https:'));
      xhr.withCredentials = url.includes('stream-upload');
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.timeout = 12000;
      xhr.onload = () => {
        s.abort.signal.removeEventListener('abort', cancel);
        const tag = xhr.getResponseHeader('ETag');
        if (xhr.status >= 200 && xhr.status < 300 && tag) resolve(tag.replace(/"/g, ''));
        else reject(new Error(`图片分片上传失败或缺少 ETag (${xhr.status})`));
      };
      xhr.onerror =
        xhr.ontimeout =
        xhr.onabort =
          () => {
            s.abort.signal.removeEventListener('abort', cancel);
            reject(new Error('图片分片上传中断。'));
          };
      if (s.abort.signal.aborted) {
        reject(new Error('图片上传已取消。'));
        return;
      }
      xhr.send(s.file.slice(index * m.size, Math.min((index + 1) * m.size, s.file.size)));
    });
    m.parts.push({ partNumber: index + 1, md5 });
    return { completedParts: m.parts.length };
  }
  if (op === 'uploadComplete') {
    const m = task().multipart;
    if (!m || m.parts.length !== m.count) throw new Error('分片尚未传完。');
    const complete = await api(
      'mtop.taobao.mediacenter.pc.image.upload.complete',
      {
        bizCode: 'tu',
        uploadId: m.uploadId,
        clientType: '1',
        partList: JSON.stringify(m.parts.map((p: any) => JSON.stringify(p))),
      },
      'POST',
    );
    if (complete.fail) throw new Error('分片合并失败。');
    return normalizeUpload(complete.model?.imageUploadDTO);
  }
  if (op === 'cancel') {
    const s = session();
    s?.abort?.abort();
    if (s) {
      delete s.file;
      s.buffers = [];
    }
    return { cancelled: true };
  }
  if (op === 'dispose') {
    const s = session();
    s?.abort?.abort();
    if (w.__commerceSoutu) delete w.__commerceSoutu[input.key];
    return { disposed: true };
  }
  if (op === 'files') {
    const d = await api('mtop.taobao.picturecenter.console.file.query', {
      catId: '0',
      page: input.page,
      orderBy: '0',
      deleted: 0,
      status: 0,
      ignoreCat: 1,
      clientType: 0,
      type: 1,
      skipPermissionCheck: false,
    });
    if (!Array.isArray(d.fileModule)) throw new Error('图片空间响应结构已变化。');
    return {
      files: d.fileModule
        .filter((f: any) => input.names.includes(f.name))
        .map((f: any) => ({
          name: f.name,
          fileId: String(f.pictureId),
          url: f.fullUrl,
          width: Number(f.pixel?.split('x')[0]),
          height: Number(f.pixel?.split('x')[1]),
          size: Number(f.sizes),
        })),
      hasNext: d.fileModule.length > 0,
    };
  }
  if (op === 'duplicateSubmit')
    return api('mtop.taobao.feeds.content.duplicate.submit', {
      request: JSON.stringify({ resourceUrl: input.url, actingId: '', contentType: 'article' }),
    });
  if (op === 'duplicateGet') {
    const d = await api('mtop.taobao.feeds.content.duplicate.get', {
      request: JSON.stringify({
        requestId: input.requestId,
        actingId: '',
        contentType: 'article',
        itemId: input.itemId,
        contentId: null,
      }),
    });
    if (!['0', '1'].includes(String(d.status)) || !['true', 'false'].includes(String(d.duplicate)))
      throw new Error('查重状态格式已变化。');
    return { complete: String(d.status) === '1', duplicate: String(d.duplicate) === 'true' };
  }
  if (op === 'publish') {
    const s = task();
    const extra = {
      ...s.config.publishParams,
      taopai_select_goods: JSON.stringify([{ itemId: input.item.itemId }]),
      publish_ai_tool_type: '',
      publish_ai_tool_info: '',
      umi_pub_session: s.publishSession,
      dataSession: s.dataSession,
      text_type: '0',
      post_channel: 'exnormal',
      is_rcmd_publisher: '1',
      duplicate_tips: 0,
    };
    // duplicate_tips=0 is the recorded frontend value after completed, non-duplicate checks.
    const payload = {
      id: '',
      bizCode: s.config.bizCode,
      requestId: input.requestId,
      title: encodeURIComponent(input.body),
      shortTitle: encodeURIComponent(input.title),
      titleRaw: encodeURIComponent(input.body),
      titleElements: null,
      contentType: 'article',
      ugcScene: 'qn_material_manager',
      shareResult: '',
      topics: [],
      items: [input.item],
      pics: input.pics,
      downloadEnable: '0',
      customModuleFrontData: {},
      publishExtra: extra,
      pois: [],
      shops: [],
      publishSession: s.publishSession,
      publishToken: input.publishToken,
    };
    return api(
      'mtop.taobao.spongebob.item.material.publish',
      { request: JSON.stringify(payload) },
      'POST',
    );
  }
  throw new Error('未知淘宝 API 操作。');
}
