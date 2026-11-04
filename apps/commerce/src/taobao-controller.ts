import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type { Context } from '@deepseek-ai/cordis';
import { defineTool, type ParameterSchemaSpec } from '@deepseek-ai/dsh-tools';
import type { ImageReference, SoutuDraft, SoutuEvent, SoutuTask } from '@commerce/contracts';
import type {} from '@commerce/harness-integration/framework';
import { z } from 'zod';
import type { BrowserBroker } from './browser-broker.js';
import { browserAttachmentFiles } from './browser-attachments.js';
import { harnessImage } from './image-attachments.js';
import { TaobaoApi } from './taobao-api.js';

const itemId = z.string().regex(/^\d{5,30}$/);
const taskId = z.string().uuid();
const seconds = z.number().int().min(0).max(600);
const publishInput = z
  .object({
    taskId,
    title: z.string().min(1).max(1000),
    body: z.string().min(1).max(20000),
    attachments: z.array(z.string().min(1).max(200)).min(1).max(9),
    waitSeconds: seconds.default(30),
  })
  .strict();
const previewInput = publishInput.omit({ waitSeconds: true });

type Run = { abort: AbortController; done: Promise<void> };
export class TaobaoController {
  private running = new Map<string, Run>();
  private sessions = new Set<string>();
  private disposed = false;
  constructor(
    private ctx: Context,
    private broker: BrowserBroker,
  ) {
    this.register();
    ctx.effect(() => () => {
      this.disposed = true;
      for (const run of this.running.values()) run.abort.abort();
    });
  }
  private get(sessionId: string, taskId: string) {
    return this.ctx.commerceCore.request('soutu.get', { sessionId, taskId });
  }
  private update(task: SoutuTask, change: SoutuEvent) {
    if (!task.runId) throw new Error('搜推任务没有执行租约。');
    return this.ctx.commerceCore.request('soutu.update', {
      sessionId: task.input.sessionId,
      taskId: task.id,
      runId: task.runId,
      change,
    });
  }
  private async exclusive<T>(sessionId: string, work: () => Promise<T>) {
    if (this.disposed) throw new Error('淘宝任务服务已停止。');
    if (this.sessions.has(sessionId))
      throw new Error('当前会话已有淘宝 API 任务，请先查询其状态。');
    this.sessions.add(sessionId);
    try {
      return await work();
    } finally {
      this.sessions.delete(sessionId);
    }
  }
  private output(data: unknown, images: ImageReference[] = []) {
    return {
      data: JSON.stringify(data),
      images: images.map((i) => ({
        attachmentId: i.attachmentId,
        mediaType: i.mediaType,
        bytes: i.bytes,
        width: i.width,
        height: i.height,
        ...(i.name ? { name: i.name } : {}),
      })),
    };
  }
  private async search(sessionId: string, query: string, page: number, signal: AbortSignal) {
    return this.exclusive(sessionId, async () => {
      const api = new TaobaoApi(this.broker, sessionId, signal);
      await api.bind();
      const result = await api.list(query, page);
      return this.output({
        page: result.pageIndex ?? page,
        hasNext: result.hasNext,
        total: result.totalCount,
        products: result.data.map((r: any) => ({
          itemId: String(r.itemId),
          title: r.title,
          mainImage: r.mainImg,
          price: r.itemPrice,
          upShelf: r.upShelf,
          selfContentCount: r.selfContentCount,
        })),
      });
    });
  }
  private async prepare(
    sessionId: string,
    id: string,
    operationKey: string,
    signal: AbortSignal,
    sourceTaskId?: string,
  ) {
    return this.exclusive(sessionId, async () => {
      const previous = await this.ctx.commerceCore.request('soutu.find', {
        sessionId,
        operationKey,
      });
      if (previous) {
        if (previous.input.product.itemId !== id) throw new Error('该操作标识已绑定其它商品。');
        return this.output({ task: previous, warnings: [] }, previous.input.references);
      }
      const api = new TaobaoApi(this.broker, sessionId, signal);
      try {
        if (sourceTaskId) {
          const source = await this.get(sessionId, sourceTaskId);
          if (source.input.product.itemId !== id) throw new Error('图片来源任务不是同一商品。');
          const binding = await api.bind(source.input.binding);
          const task = await this.ctx.commerceCore.request('soutu.create', {
            sessionId,
            operationKey,
            binding,
            product: source.input.product,
            references: source.input.references,
          });
          return this.output({ task, warnings: [], sourceTaskId }, task.input.references);
        }
        const binding = await api.bind();
        const product = await api.product(id);
        const references: ImageReference[] = [];
        const warnings: string[] = [];
        const sourceTab = await api.page(`https://detail.tmall.com/item.htm?id=${id}`);
        // Deliver full structured URL inventory plus a bounded, spread-out visual
        // sample. More source images remain available through browser_image.
        const details = product.detailImages;
        const chosen = [
          ...new Set([
            ...product.mainImages.slice(0, 3),
            ...[0, 0.25, 0.5, 0.75, 1]
              .map((p) => details[Math.round(p * (details.length - 1))])
              .filter((u): u is string => !!u),
          ]),
        ];
        for (const url of chosen) {
          signal.throwIfAborted();
          try {
            const r = await api.action({ action: 'image', tabId: sourceTab, url });
            if (!r.image) throw new Error('浏览器未返回图片数据。');
            const ref = await this.ctx.attachments.saveImage({
              data: Buffer.from(r.image.base64, 'base64'),
              mediaType: r.image.mediaType,
              name: r.image.name,
            });
            references.push({
              attachmentId: String(ref.attachmentId),
              mediaType: ref.mediaType,
              bytes: ref.bytes,
              width: ref.width,
              height: ref.height,
              ...(ref.name ? { name: ref.name } : {}),
            });
          } catch (e) {
            throw new Error(`参考图获取中断：${e instanceof Error ? e.message : String(e)}`);
          }
        }
        if (!references.length)
          throw new Error('没有取得可供商品理解的参考图片，请检查浏览器连接。');
        const task = await this.ctx.commerceCore.request('soutu.create', {
          sessionId,
          operationKey,
          binding,
          product,
          references,
        });
        return this.output(
          { task, warnings, referenceSources: chosen, detailTabId: sourceTab },
          references,
        );
      } catch (error) {
        throw new Error(
          `商品图片准备失败：${error instanceof Error ? error.message : String(error)}。` +
            '请向用户说明具体原因并停止本次流程；不要自行检查源码、安装依赖、修改或重启应用。',
        );
      } finally {
        await api.dispose();
      }
    });
  }
  private async files(
    sessionId: string,
    ids: string[],
    messages: unknown[],
    signal: AbortSignal,
    maxBytes: number,
  ) {
    const files = [];
    for (const id of ids) {
      const [file] = await browserAttachmentFiles(
        this.ctx,
        sessionId,
        messages,
        [id],
        signal,
        maxBytes,
      );
      if (!file) throw new Error('未取得图片附件。');
      const bytes = Buffer.from(file.base64, 'base64');
      const ref = await this.ctx.attachments.saveImage({
        data: bytes,
        mediaType: file.mediaType,
        name: file.name,
      });
      files.push({
        file,
        image: {
          attachmentId: id,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          name: file.name,
          mediaType: file.mediaType,
          bytes: bytes.length,
          width: ref.originalDimensions?.width ?? ref.width,
          height: ref.originalDimensions?.height ?? ref.height,
        },
      });
    }
    return files;
  }
  private async launch(
    sessionId: string,
    args: z.infer<typeof publishInput>,
    messages: unknown[],
    signal: AbortSignal,
  ) {
    let task = await this.get(sessionId, args.taskId);
    if (
      task.draft &&
      (task.draft.title !== args.title ||
        task.draft.body !== args.body ||
        task.draft.images.length !== args.attachments.length ||
        task.draft.images.some((image, i) => image.attachmentId !== args.attachments[i]))
    )
      throw new Error('任务文案和图片已锁定；修改内容请建立新任务。');
    if (this.running.has(task.id) || task.status === 'published') return task;
    return this.exclusive(sessionId, async () => {
      const api = new TaobaoApi(this.broker, sessionId, signal);
      let files: Awaited<ReturnType<TaobaoController['files']>>;
      let item: unknown;
      try {
        await api.bind(task.input.binding);
        const current = await api.publishProduct(task.input.product.itemId);
        if (
          current.sellerId !== task.input.product.sellerId ||
          (current.item as { isUpShelf?: boolean }).isUpShelf !== true
        )
          throw new Error('商品店铺或在售状态发生变化。');
        item = current.item;
        const config = await api.config(task.input.product.itemId);
        files = await this.files(
          sessionId,
          args.attachments,
          messages,
          signal,
          config.rules.maxBytes,
        );
        const draft: SoutuDraft = {
          title: args.title,
          body: args.body,
          images: files.map((f) => f.image),
        };
        task = await this.ctx.commerceCore.request('soutu.start', {
          sessionId,
          taskId: task.id,
          binding: task.input.binding,
          draft,
          rules: config.rules,
        });
      } catch (error) {
        throw new Error(
          `发布前检查失败：${error instanceof Error ? error.message : String(error)} ` +
            (task.requestId || task.activeUpload != null
              ? '原任务仍有待核对的上传或发布；保留原 taskId 回查。'
              : '本次尚未开始上传或提交发布；保留原 taskId、文案和附件，恢复后可继续。'),
        );
      } finally {
        await api.dispose();
      }
      const abort = new AbortController();
      // Explicit tool cancellation cancels this run even after its initial result.
      const cancel = () => abort.abort();
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) abort.abort();
      const done = this.run(task, files!, item, abort.signal)
        .catch((e) => {
          console.error(
            '[CommerceStudio] Taobao checkpoint failed:',
            e instanceof Error ? e.message : String(e),
          );
        })
        .finally(() => {
          signal.removeEventListener('abort', cancel);
          this.running.delete(task.id);
          this.sessions.delete(sessionId);
        });
      this.running.set(task.id, { abort, done });
      return task;
    }).then((result) => {
      if (this.running.has(result.id)) this.sessions.add(sessionId);
      return result;
    });
  }
  private async run(
    initial: SoutuTask,
    files: Awaited<ReturnType<TaobaoController['files']>>,
    item: unknown,
    signal: AbortSignal,
  ) {
    let task = initial;
    const api = new TaobaoApi(this.broker, task.input.sessionId, signal);
    try {
      await api.bind(task.input.binding);
      if (task.requestId) {
        const contentId = await api.reconcile(task);
        if (!contentId) throw new Error('先前发布结果仍未确认；已停止，未再次提交。');
        await this.update(task, {
          event: 'verified',
          content_id: contentId,
          item_id: task.input.product.itemId,
        });
        return;
      }
      const config = await api.config(task.input.product.itemId);
      if (task.activeUpload != null) {
        const expected = this.fileName(task, task.activeUpload);
        const found = await api.uploadedByName(config.uploadTab, expected);
        if (!found) throw new Error('先前上传仍未找到确定结果；未重新上传，请核对图片空间。');
        const { name: _name, ...uploaded } = found;
        task = await this.update(task, {
          event: 'uploaded',
          image: { index: task.activeUpload, ...uploaded },
        });
      }
      for (let index = 0; index < files.length; index++) {
        if (task.uploaded.some((i) => i.index === index)) continue;
        const f = files[index]!;
        const dimensions = await api.stage(config.uploadTab, {
          ...f.file,
          name: this.fileName(task, index),
        });
        if (dimensions.width !== f.image.width || dimensions.height !== f.image.height)
          throw new Error('附件解码尺寸不一致。');
        task = await this.update(task, { event: 'upload_intent', index });
        const uploaded = await api.upload(config.uploadTab, config.strategy, index, dimensions);
        task = await this.update(task, { event: 'uploaded', image: uploaded });
      }
      // Submit every check first, then poll all unfinished checks in one code loop.
      for (const image of task.uploaded) {
        if (task.duplicates.some((d) => d.index === image.index)) continue;
        const d = await api.call(config.publishTab, 'duplicateSubmit', { url: image.url });
        if (!d.requestId) throw new Error('查重未返回任务 ID。');
        task = await this.update(task, {
          event: 'duplicate',
          result: {
            index: image.index,
            requestId: String(d.requestId),
            complete: false,
            duplicate: false,
          },
        });
      }
      const deadline = Date.now() + 180000;
      while (task.duplicates.some((d) => !d.complete)) {
        if (Date.now() > deadline) throw new Error('查重尚未完成；已保留任务，稍后继续。');
        for (const d of task.duplicates.filter((d) => !d.complete)) {
          const result = await api.call(config.publishTab, 'duplicateGet', {
            requestId: d.requestId,
            itemId: task.input.product.itemId,
          });
          task = await this.update(task, { event: 'duplicate', result: { ...d, ...result } });
        }
        if (task.duplicates.some((d) => d.duplicate))
          throw new Error('平台查重提示重复素材，请调整对应图片后创建新任务。');
        if (task.duplicates.some((d) => !d.complete)) await pause(1000, undefined, { signal });
      }
      const requestId = randomUUID();
      const publishToken = api.token(config.userId, requestId);
      // Durable intent precedes the only publish request.
      task = await this.update(task, { event: 'submit', request_id: requestId });
      const result = await api.call(config.publishTab, 'publish', {
        requestId,
        publishToken,
        item,
        title: task.draft!.title,
        body: task.draft!.body,
        pics: task.uploaded.map((p) => ({
          id: Date.now() + p.index,
          width: p.width,
          height: p.height,
          url: p.url,
          size: p.size,
          fileId: p.fileId,
        })),
      });
      task = await this.update(task, {
        event: 'submitted',
        content_id: String(result.contentId ?? ''),
        item_id: String(result.itemId ?? ''),
      });
      for (let attempt = 0; attempt < 15; attempt++) {
        const contentId = await api.reconcile(task);
        if (contentId) {
          await this.update(task, {
            event: 'verified',
            content_id: contentId,
            item_id: task.input.product.itemId,
          });
          return;
        }
        await pause(2000, undefined, { signal });
      }
      throw new Error('平台已返回内容 ID，素材列表尚未同步；请继续回查，不要再次发布。');
    } catch (e) {
      await this.update(task, {
        event: 'pause',
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      await api.dispose();
    }
  }
  private fileName(task: SoutuTask, index: number) {
    const image = task.draft!.images[index]!;
    return `cs-${task.id}-${index}-${image.sha256.slice(0, 12)}.${image.mediaType === 'image/jpeg' ? 'jpg' : image.mediaType.split('/')[1]}`;
  }
  private async wait(sessionId: string, taskId: string, waitSeconds: number, signal: AbortSignal) {
    const deadline = Date.now() + waitSeconds * 1000;
    let task = await this.get(sessionId, taskId);
    try {
      while (this.running.has(taskId) && Date.now() < deadline) {
        await pause(Math.min(500, Math.max(1, deadline - Date.now())), undefined, { signal });
        task = await this.get(sessionId, taskId);
      }
    } catch (e) {
      if (signal.aborted) this.running.get(taskId)?.abort.abort();
      throw e;
    }
    return task;
  }
  private register() {
    const tools: {
      name: string;
      title: string;
      description: string;
      parameters: ParameterSchemaSpec;
    }[] = [
      {
        name: 'taobao_product_search',
        title: '淘宝商品查询',
        description:
          '通过当前会话浏览器的淘宝 API 搜索当前店铺商品。无商品 ID 时在会话列出商品供用户选择，不能代选。先用 browser_use 选择已登录浏览器。',
        parameters: { query: { type: 'string' }, page: { type: 'integer' } },
      },
      {
        name: 'taobao_soutu_prepare',
        title: '准备搜推素材',
        description:
          '获取指定淘宝/天猫商品的主图和详情图，建立任务并返回图片附件。相同商品新增多篇时传 sourceTaskId 复用本会话已有任务的商品图片，每篇使用独立 operationKey 和 taskId，依次发布。仅复用参考图，不复用生成图、文案或发布记录。发布规则在发布时校验。失败时报告阶段并停止，不自行调试源码或重启应用。',
        parameters: {
          itemId: { type: 'string', required: true },
          operationKey: { type: 'string' },
          sourceTaskId: {
            type: 'string',
            description: '同会话、同商品的已有任务 ID；复用其主图、详情图和参考附件。',
          },
        },
      },
      {
        name: 'taobao_soutu_preview',
        title: '预览搜推图文',
        description:
          '在当前会话即时展示最终搜推图文：按发布顺序排列的图片（首张封面）、完整标题和正文。只读取当前会话附件，不访问淘宝、不上传、不发布。生成检查完成后、询问用户确认之前调用；已获发布授权时不必额外询问。发布使用同一 taskId、title、body 和 attachments；修改后重新预览。',
        parameters: {
          taskId: { type: 'string', required: true },
          title: { type: 'string', required: true },
          body: { type: 'string', required: true },
          attachments: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      {
        name: 'taobao_soutu_publish',
        title: '发布搜推图文',
        description:
          '将已检查的有序原图附件、添加标题与正文交给专用 API 任务，自动上传、查重、发布并回查。必须已获用户发布授权。复用同任务与完全相同输入可续做；未知发布先回查，绝不自动重发。',
        parameters: {
          taskId: { type: 'string', required: true },
          title: { type: 'string', required: true },
          body: { type: 'string', required: true },
          attachments: { type: 'array', required: true, items: { type: 'string' } },
          waitSeconds: {
            type: 'integer',
            description: '0..600，默认30秒；耗时任务返回检查点，随后用 status 等待。',
          },
        },
      },
      {
        name: 'taobao_soutu_status',
        title: '搜推任务进度',
        description:
          '查询持久搜推任务进度和产物，或按原发布身份只读回查不确定的发布结果。不会重新提交发布。',
        parameters: {
          taskId: { type: 'string', required: true },
          waitSeconds: { type: 'integer' },
          reconcile: {
            type: 'boolean',
            description: '任务没有运行且发布结果待确认时，执行只读回查。',
          },
        },
      },
    ];
    for (const definition of tools)
      this.ctx.effect(() =>
        this.ctx.tools.register(
          defineTool({
            name: definition.name,
            description: definition.description,
            parameters: definition.parameters,
            timeoutMs: 650000,
            presentCall: () => ({ card: 'generic', title: definition.title }),
            output: {
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  data: { type: 'string', required: true },
                  images: {
                    type: 'array',
                    required: true,
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        attachmentId: { type: 'string', required: true },
                        mediaType: { type: 'string', required: true },
                        bytes: { type: 'integer', required: true },
                        width: { type: 'integer', required: true },
                        height: { type: 'integer', required: true },
                        name: { type: 'string' },
                      },
                    },
                  },
                },
              },
              render: (_args, value) => [
                { type: 'text', text: value.data },
                ...value.images.map((image) => ({
                  type: 'image' as const,
                  attachment: harnessImage(image as unknown as ImageReference),
                })),
              ],
            },
            execute: async (raw, exec) => {
              if (!exec.agent) throw new Error('淘宝工具需要发起指令的会话。');
              const sessionId = exec.agent.session.id;
              if (definition.name === 'taobao_product_search') {
                const args = z
                  .object({
                    query: z.string().max(200).default(''),
                    page: z.number().int().min(1).max(100).default(1),
                  })
                  .strict()
                  .parse(raw);
                return this.search(sessionId, args.query, args.page, exec.signal);
              }
              if (definition.name === 'taobao_soutu_prepare') {
                const args = z
                  .object({
                    itemId,
                    operationKey: z.string().min(1).max(200).optional(),
                    sourceTaskId: taskId.optional(),
                  })
                  .strict()
                  .parse(raw);
                return this.prepare(
                  sessionId,
                  args.itemId,
                  args.operationKey ?? exec.callId,
                  exec.signal,
                  args.sourceTaskId,
                );
              }
              if (definition.name === 'taobao_soutu_publish') {
                const args = publishInput.parse(raw);
                await this.launch(
                  sessionId,
                  args,
                  exec.agent.session.deriveMessages(),
                  exec.signal,
                );
                return this.output(
                  await this.wait(sessionId, args.taskId, args.waitSeconds, exec.signal),
                );
              }
              if (definition.name === 'taobao_soutu_preview') {
                const args = previewInput.parse(raw);
                const task = await this.get(sessionId, args.taskId);
                const images: ImageReference[] = [];
                for (const id of args.attachments) {
                  const [file] = await browserAttachmentFiles(
                    this.ctx,
                    sessionId,
                    exec.agent.session.deriveMessages(),
                    [id],
                    exec.signal,
                    Number.MAX_SAFE_INTEGER, // Local preview; platform upload limits apply at publish.
                  );
                  const ref = await this.ctx.attachments.saveImage({
                    data: Buffer.from(file!.base64, 'base64'),
                    mediaType: file!.mediaType,
                    name: file!.name,
                  });
                  images.push({ ...ref, attachmentId: String(ref.attachmentId) });
                }
                return this.output(
                  {
                    kind: 'commerce.soutu.preview',
                    ...args,
                    itemId: task.input.product.itemId,
                    productTitle: task.input.product.title,
                  },
                  images,
                );
              }
              const args = z
                .object({
                  taskId,
                  waitSeconds: seconds.default(0),
                  reconcile: z.boolean().default(false),
                })
                .strict()
                .parse(raw);
              let task = await this.wait(sessionId, args.taskId, args.waitSeconds, exec.signal);
              if (
                args.reconcile &&
                !this.running.has(task.id) &&
                task.requestId &&
                task.status !== 'published'
              ) {
                await this.exclusive(sessionId, async () => {
                  const api = new TaobaoApi(this.broker, sessionId, exec.signal);
                  try {
                    await api.bind(task.input.binding);
                    const contentId = await api.reconcile(task);
                    if (contentId) {
                      if (!task.input.rules) throw new Error('任务缺少原发布规则，无法确认状态。');
                      const started = await this.ctx.commerceCore.request('soutu.start', {
                        sessionId,
                        taskId: task.id,
                        binding: task.input.binding,
                        draft: task.draft!,
                        rules: task.input.rules,
                      });
                      task = await this.update(started, {
                        event: 'verified',
                        content_id: contentId,
                        item_id: task.input.product.itemId,
                      });
                    }
                  } finally {
                    await api.dispose();
                  }
                });
              }
              return this.output(task, task.input.references);
            },
          }),
        ),
      );
  }
}
