import type { Context } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { AttachmentId, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type {} from '@deepseek-ai/dsh-commands';
import type {} from '@deepseek-ai/dsh-session';
import type {} from '@commerce/harness-integration/framework';
import type {
  ImageAsset,
  ImageJob,
  ImageModel,
  ImageOptions,
  ImageReference,
  SetImageModel,
} from '@commerce/contracts';
import { setTimeout as pause } from 'node:timers/promises';
import { MessageId } from '@deepseek-ai/dsh-llm';
import { z } from 'zod';
import { ImageCatalogService, type ImageRoute } from './image-catalog.js';
import { generateImages, ImageGenerationError, validateImageRequest } from './image-provider.js';
import { imageModelSchema, imageOptionsSchema, imageRefSchema } from './image-remote.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    commerceImages: ImageController;
  }
}

export function harnessImage(ref: ImageReference): ImageAttachmentRef {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(ref.mediaType))
    throw new Error('参考图格式无效。');
  return {
    attachmentId: AttachmentId(ref.attachmentId),
    mediaType: ref.mediaType as ImageAttachmentRef['mediaType'],
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
    ...(ref.name ? { name: ref.name } : {}),
  };
}
const reference = (ref: ImageAttachmentRef): ImageReference => ({
  attachmentId: ref.attachmentId,
  mediaType: ref.mediaType,
  bytes: ref.bytes,
  width: ref.width,
  height: ref.height,
  ...(ref.name ? { name: ref.name } : {}),
});

export class ImageController extends TypertRemoteService {
  readonly directory: ImageCatalogService;
  private readonly running = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private disposed = false;
  constructor(ctx: Context) {
    super(ctx, 'commerceImages');
    this.directory = new ImageCatalogService(ctx);
    this.registerTool(ctx);
    ctx.effect(() =>
      ctx.commands.register({
        name: 'imagen',
        description: '创建图像：使用会话中选择的生图模型生成或编辑图片',
        input: { hint: '描述要生成或修改的图片，可附加参考图', attachments: true },
        handler: async (invocation) => {
          if (invocation.attachments.some((item) => item.type !== 'image'))
            return { kind: 'error', text: '创建图像仅接受图片附件。' };
          const prompt = invocation.rawInput.trim();
          if (!prompt) return { kind: 'error', text: '请描述要生成或修改的图片。' };
          invocation.signal.throwIfAborted();
          invocation.agent.followup({
            id: MessageId(invocation.commandId),
            role: 'user',
            source: { kind: 'user' },
            content: [
              { type: 'text', text: `请使用 imagen 工具生成或编辑图像。\n${prompt}` },
              ...invocation.attachments,
            ],
          });
          return { kind: 'success' };
        },
      }),
    );
    ctx.effect(() => () => {
      this.disposed = true;
      for (const run of this.running.values()) run.abort.abort();
    });
  }

  @Remote
  async catalog(request: { refresh: boolean }) {
    return this.directory.catalog(request.refresh);
  }
  @Remote
  async preferences(request: Record<string, never>) {
    if (Object.keys(request).length) throw new Error('生图偏好读取不接受额外参数。');
    return this.ctx.commerceCore.request('image.preferences', {});
  }
  @Remote
  async select(request: SetImageModel) {
    if (request.selection) {
      imageModelSchema.parse(request.selection);
      await this.directory.route(request.selection);
    }
    return this.ctx.commerceCore.request('image.select', request);
  }
  async list(request: { sessionId: string; offset?: number; limit?: number }) {
    return this.ctx.commerceCore.request('image.list', request);
  }
  async cancel(request: { sessionId: string; jobId: string }) {
    const job = await this.ctx.commerceCore.request('image.cancel', request);
    this.running.get(job.id)?.abort.abort();
    return job;
  }

  async submit(
    sessionId: string,
    prompt: string,
    operationKey: string,
    refs: ImageReference[],
    explicit?: ImageModel,
    options: ImageOptions = {},
    mask?: ImageReference,
  ): Promise<ImageJob> {
    if (this.disposed) throw new Error('生图服务已停止。');
    const preferences = await this.preferences({});
    const selection = explicit ?? preferences.sessions[sessionId] ?? preferences.defaultModel;
    if (!selection) throw new Error('请先在会话中选择生图模型，或设置默认生图模型。');
    const route = await this.directory.route(selection);
    const input = {
      sessionId,
      operationKey,
      selection,
      endpoint: route.endpoint,
      prompt,
      references: refs,
      options: imageOptionsSchema.parse(options),
      ...(mask ? { mask } : {}),
    };
    validateImageRequest({ selection, input });
    // Verify references before creating a payable operation.
    for (const ref of [...refs, ...(mask ? [mask] : [])])
      await this.ctx.attachments.readImage(harnessImage(ref));
    const job = await this.ctx.commerceCore.request('image.create', input);
    if (job.status === 'queued' && !this.running.has(job.id)) {
      const abort = new AbortController();
      const done = this.run(job, route, abort.signal)
        .catch(() => {
          // A failed Rust write leaves running state for restart reconciliation.
          console.error(
            '[CommerceStudio] Image task checkpoint failed; inspect persisted task state.',
          );
        })
        .finally(() => this.running.delete(job.id));
      this.running.set(job.id, { abort, done });
    }
    return job;
  }

  private async run(job: ImageJob, route: ImageRoute, cancellation: AbortSignal) {
    const key = { sessionId: job.input.sessionId, jobId: job.id };
    try {
      await this.ctx.commerceCore.request('image.claim', key);
    } catch {
      return;
    } // Only a successful, durable claim authorizes a submission.
    const assets: ImageAsset[] = [];
    let sent = false;
    let requestId: string | null = null;
    try {
      const signal = AbortSignal.any([cancellation, AbortSignal.timeout(15 * 60_000)]);
      const refs = await Promise.all(
        job.input.references.map(async (ref) => {
          const stored = await this.ctx.attachments.readImage(harnessImage(ref), signal);
          return { data: stored.data, mediaType: stored.ref.mediaType };
        }),
      );
      const mask = job.input.mask
        ? await this.ctx.attachments.readImage(harnessImage(job.input.mask), signal)
        : undefined;
      signal.throwIfAborted();
      sent = true;
      const output = await generateImages(
        route,
        job,
        refs,
        mask ? { data: mask.data, mediaType: mask.ref.mediaType } : undefined,
        signal,
      );
      requestId = output.requestId;
      for (const [i, image] of output.images.entries()) {
        const name = `${job.id}-${i + 1}.${image.mediaType.split('/')[1]}`;
        const original = await this.ctx.attachments.saveFile({ data: image.data, name });
        const preview = await this.ctx.attachments.saveImage({ ...image, name });
        assets.push({ preview: reference(preview), original });
      }
      await this.ctx.commerceCore.request('image.settle', {
        ...key,
        status: 'completed',
        assets,
        message: output.text,
        providerRequestId: requestId,
      });
    } catch (error) {
      const uncertain = error instanceof ImageGenerationError ? error.uncertain : sent;
      await this.ctx.commerceCore.request('image.settle', {
        ...key,
        status: uncertain ? 'needs_reconciliation' : 'failed',
        assets,
        message:
          error instanceof ImageGenerationError
            ? error.message
            : sent
              ? '结果接收或保存中断，供应商可能已生成图片，请核对记录。'
              : '参考图读取失败或任务已取消，未提交生成请求。',
        providerRequestId: error instanceof ImageGenerationError ? error.requestId : requestId,
      });
    }
  }

  private registerTool(ctx: Context) {
    const controller = this;
    ctx.effect(() =>
      ctx.tools.register(
        defineTool({
          name: 'imagen',
          description:
            'Generate or edit images using the existing configured providers. Image understanding belongs to the conversation model. First use action=models to discover image models. generate uses explicit provider/model/protocol, then the session image model, then the application image default. Pass observed attachment IDs as references (and optional mask). Tasks, original images and input snapshots persist. An interrupted/needs_reconciliation task must NEVER be automatically resubmitted. Use status/list to observe; cancel stops local waiting but cannot guarantee provider cancellation or refund. Results are returned as Harness image attachments in this conversation. Use status to retrieve an admitted operation after an interrupted wait.',
          parameters: {
            action: {
              type: 'string',
              enum: ['models', 'generate', 'status', 'list', 'cancel'],
              required: true,
            },
            prompt: { type: 'string' },
            provider: { type: 'string' },
            model: { type: 'string' },
            protocol: {
              type: 'string',
              enum: ['openai_images', 'gemini_content', 'gemini_interactions', 'gemini_imagen'],
            },
            references: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Exact image attachment IDs already available in this session or its generated results.',
            },
            mask: {
              type: 'string',
              description: 'Observed PNG attachment ID for OpenAI edit mask.',
            },
            options: {
              type: 'string',
              description:
                'JSON object: size, aspectRatio, quality, background, outputFormat, count. OpenAI uses size WxH; Gemini uses size 1K/2K/4K and aspectRatio. Omit unsupported options.',
            },
            jobId: { type: 'string' },
            operationKey: {
              type: 'string',
              description:
                'Stable unique request identity. Reuse ONLY for identical input; no auto retry with a new key after uncertainty.',
            },
            offset: { type: 'integer', description: 'For list: history offset, 10 jobs per page.' },
            waitSeconds: {
              type: 'integer',
              description:
                'Generate waits up to 600 seconds by default; status observes immediately. Range 0..600. Continue with status for longer jobs.',
            },
          },
          timeoutMs: 610_000,
          presentCall: (args) => ({
            card: 'generic',
            title: args.action === 'generate' ? '生成图像' : 'imagen',
            rawInput: args.prompt ?? args.jobId ?? args.action,
          }),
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
            render: (_args, value) => {
              const result = value as unknown as { data: string; images: ImageReference[] };
              return [
                { type: 'text', text: result.data },
                ...result.images.map((image) => ({
                  type: 'image' as const,
                  attachment: harnessImage(image),
                })),
              ];
            },
          },
          async execute(args, exec) {
            if (!exec.agent) throw new Error('生图工具需要发起任务的会话。');
            const sessionId = exec.agent.session.id;
            const result = (data: unknown, jobs: ImageJob[] = []) => ({
              data: JSON.stringify(data),
              images: jobs.flatMap((job) => job.assets.map((asset) => harnessImage(asset.preview))),
            });
            if (args.action === 'models') return result(await controller.directory.catalog(true));
            if (args.action === 'list') {
              const jobs = await controller.list({
                sessionId,
                offset: z
                  .number()
                  .int()
                  .min(0)
                  .parse(args.offset ?? 0),
              });
              return result(jobs, jobs);
            }
            if (args.action === 'cancel') {
              if (!args.jobId) throw new Error('需要 jobId。');
              const job = await controller.cancel({ sessionId, jobId: args.jobId });
              return result(job, [job]);
            }
            let job: ImageJob;
            if (args.action === 'generate') {
              if (!args.prompt) throw new Error('需要 prompt。');
              const jobs = await controller.list({ sessionId });
              const known = new Map<string, ImageReference>();
              const collect = (value: any): void => {
                if (!value || typeof value !== 'object') return;
                if (value.type === 'image' && value.attachment) {
                  const parsed = imageRefSchema.safeParse(value.attachment);
                  if (parsed.success) known.set(parsed.data.attachmentId, parsed.data);
                  else if (value.attachment.attachmentId) {
                    // Harness adds originalDimensions for normalized uploads.
                    const { originalDimensions: _original, ...rest } = value.attachment;
                    const normalized = imageRefSchema.safeParse(rest);
                    if (normalized.success)
                      known.set(normalized.data.attachmentId, normalized.data);
                  }
                }
                for (const child of Object.values(value))
                  if (typeof child === 'object') {
                    if (Array.isArray(child)) child.forEach(collect);
                    else collect(child);
                  }
              };
              exec.agent.session.deriveMessages().forEach(collect);
              for (const task of jobs)
                for (const asset of task.assets)
                  known.set(asset.preview.attachmentId, asset.preview);
              const resolve = (id: string) => {
                const ref = known.get(id);
                if (!ref) throw new Error(`参考图片未出现在当前会话中：${id}`);
                return ref;
              };
              const explicit =
                args.provider || args.model || args.protocol
                  ? imageModelSchema.parse({
                      provider: args.provider,
                      model: args.model,
                      protocol: args.protocol,
                    })
                  : undefined;
              job = await controller.submit(
                sessionId,
                args.prompt,
                args.operationKey ?? exec.callId,
                (args.references ?? []).map(resolve),
                explicit,
                args.options ? imageOptionsSchema.parse(JSON.parse(args.options)) : {},
                args.mask ? resolve(args.mask) : undefined,
              );
            } else {
              if (!args.jobId) throw new Error('需要 jobId。');
              job = await ctx.commerceCore.request('image.get', { sessionId, jobId: args.jobId });
            }
            const seconds = z
              .number()
              .int()
              .min(0)
              .max(600)
              .parse(args.waitSeconds ?? (args.action === 'generate' ? 600 : 0));
            const deadline = Date.now() + seconds * 1000;
            while (['queued', 'running'].includes(job.status) && Date.now() < deadline) {
              await pause(Math.min(500, deadline - Date.now()), undefined, { signal: exec.signal });
              job = await ctx.commerceCore.request('image.get', { sessionId, jobId: job.id });
            }
            return result(job, [job]);
          },
        }),
      ),
    );
  }
}
