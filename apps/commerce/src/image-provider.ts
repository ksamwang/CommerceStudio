import type { ImageJob, ImageOptions } from '@commerce/contracts';
import {
  endpointURL,
  readProviderJSON,
  ProviderHTTPError,
  type ImageRoute,
} from './image-catalog.js';

export interface ProviderImage {
  data: Uint8Array;
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
}
export interface ProviderImageInput extends ProviderImage {
  name?: string;
}
export interface ImageProviderResult {
  images: ProviderImage[];
  requestId: string | null;
  text: string | null;
}
export class ImageGenerationError extends Error {
  constructor(
    message: string,
    readonly uncertain: boolean,
    readonly requestId: string | null = null,
  ) {
    super(message);
  }
}

export function validateImageRequest(job: Pick<ImageJob, 'selection' | 'input'>): void {
  const protocol = job.selection.protocol;
  const opts = job.input.options;
  const count = opts.count ?? 1;
  if (protocol === 'openai_images') {
    if (job.input.mask && !job.input.references.length)
      throw new Error('蒙版编辑需要同时提供参考图片。');
    if (job.input.mask && job.input.mask.mediaType !== 'image/png')
      throw new Error('OpenAI 编辑蒙版需要 PNG 图片。');
    if (opts.aspectRatio)
      throw new Error('OpenAI Images 使用 size（如 1536x1024），请不要同时传 aspectRatio。');
    if (
      /dall-e-3/i.test(job.selection.model) &&
      (count !== 1 || job.input.references.length || job.input.mask)
    )
      throw new Error('DALL·E 3 只支持单张文生图；图像编辑请选择 GPT Image 或 DALL·E 2。');
  } else {
    if (protocol === 'gemini_content' && opts.outputFormat)
      throw new Error(
        'Gemini generateContent 由供应商决定原图格式；需要指定格式时请选择 Interactions 协议。',
      );
    if (job.input.mask)
      throw new Error('Gemini 图像接口不支持此蒙版参数，请使用参考图和文字描述修改区域。');
    if (opts.quality || opts.background)
      throw new Error('Gemini 接口不接受 quality/background，请在提示词中描述效果。');
    if (protocol !== 'gemini_imagen' && count !== 1)
      throw new Error('Gemini 每个请求生成一组结果；count 请设为 1，避免隐式提交多个付费请求。');
    if (protocol === 'gemini_imagen' && job.input.references.length)
      throw new Error('Imagen predict 仅支持文生图；参考图编辑请选择 Gemini Image。');
  }
  if (opts.outputFormat && !['png', 'jpeg', 'webp'].includes(opts.outputFormat))
    throw new Error('outputFormat 支持 png、jpeg、webp。');
}

function openAIOptions(options: ImageOptions, model: string): Record<string, unknown> {
  const result: Record<string, unknown> = { n: options.count ?? 1 };
  for (const key of ['size', 'quality', 'background'] as const)
    if (options[key]) result[key] = options[key];
  if (/dall-e/i.test(model)) result.response_format = 'b64_json';
  else if (options.outputFormat) result.output_format = options.outputFormat;
  return result;
}

function encodedImage(data: unknown, mime: unknown): ProviderImage {
  if (
    typeof data !== 'string' ||
    !data ||
    data.length > 90_000_000 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
  )
    throw new Error('供应商返回的图片编码无效。');
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(mime)))
    throw new Error('供应商返回了不支持的图片格式。');
  return { data: Buffer.from(data, 'base64'), mediaType: mime as ProviderImage['mediaType'] };
}

/** One submission, no implicit provider retries or protocol fallback. */
export async function generateImages(
  route: ImageRoute,
  job: ImageJob,
  references: ProviderImageInput[],
  mask: ProviderImageInput | undefined,
  signal: AbortSignal,
): Promise<ImageProviderResult> {
  validateImageRequest(job);
  const model = job.selection.model.replace(/^models\//, '');
  const protocol = job.selection.protocol;
  const options = job.input.options;
  let path: string;
  let body: string | FormData;
  const headers = { ...route.headers };
  if (protocol === 'openai_images') {
    const payload = { model, prompt: job.input.prompt, ...openAIOptions(options, model) };
    if (references.length) {
      path = 'images/edits';
      const form = new FormData();
      for (const [key, value] of Object.entries(payload)) form.append(key, String(value));
      for (const [i, ref] of references.entries())
        form.append(
          references.length > 1 ? 'image[]' : 'image',
          new Blob([Buffer.from(ref.data)], { type: ref.mediaType }),
          `reference-${i}.${ref.mediaType.split('/')[1]}`,
        );
      if (mask)
        form.append(
          'mask',
          new Blob([Buffer.from(mask.data)], { type: mask.mediaType }),
          'mask.png',
        );
      body = form;
    } else {
      path = 'images/generations';
      body = JSON.stringify(payload);
    }
  } else if (protocol === 'gemini_interactions') {
    path = 'interactions';
    body = JSON.stringify({
      model,
      input: [
        { type: 'text', text: job.input.prompt },
        ...references.map((ref) => ({
          type: 'image',
          mime_type: ref.mediaType,
          data: Buffer.from(ref.data).toString('base64'),
        })),
      ],
      response_format: {
        type: 'image',
        mime_type: `image/${options.outputFormat ?? 'png'}`,
        ...(options.aspectRatio ? { aspect_ratio: options.aspectRatio } : {}),
        ...(options.size ? { image_size: options.size } : {}),
      },
    });
  } else if (protocol === 'gemini_imagen') {
    path = `models/${encodeURIComponent(model)}:predict`;
    body = JSON.stringify({
      instances: [{ prompt: job.input.prompt }],
      parameters: {
        sampleCount: options.count ?? 1,
        ...(options.aspectRatio ? { aspectRatio: options.aspectRatio } : {}),
        ...(options.size ? { sampleImageSize: options.size } : {}),
        ...(options.outputFormat
          ? { outputOptions: { mimeType: `image/${options.outputFormat}` } }
          : {}),
      },
    });
  } else {
    path = `models/${encodeURIComponent(model)}:generateContent`;
    body = JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { text: job.input.prompt },
            ...references.map((ref) => ({
              inlineData: {
                mimeType: ref.mediaType,
                data: Buffer.from(ref.data).toString('base64'),
              },
            })),
          ],
        },
      ],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        ...(options.size || options.aspectRatio
          ? {
              imageConfig: {
                ...(options.size ? { imageSize: options.size } : {}),
                ...(options.aspectRatio ? { aspectRatio: options.aspectRatio } : {}),
              },
            }
          : {}),
      },
    });
  }
  if (typeof body === 'string') headers['content-type'] = 'application/json';
  else
    for (const name of Object.keys(headers))
      if (name.toLowerCase() === 'content-type') delete headers[name];
  let requestId: string | null = null;
  try {
    signal.throwIfAborted();
    const response = await fetch(endpointURL(route.endpoint, path), {
      method: 'POST',
      headers,
      body,
      signal,
    });
    requestId = response.headers.get('x-request-id') ?? response.headers.get('x-goog-request-id');
    const payload = await readProviderJSON(response);
    const images: ProviderImage[] = [];
    const texts: string[] = [];
    if (protocol === 'openai_images') {
      for (const item of payload.data ?? []) {
        if (item.b64_json)
          images.push(encodedImage(item.b64_json, `image/${options.outputFormat ?? 'png'}`));
        else if (typeof item.url === 'string') {
          const url = new URL(item.url);
          if (!['https:', 'http:'].includes(url.protocol))
            throw new Error('供应商返回了无效图片地址。');
          // Signed output URLs receive no provider authentication headers.
          const image = await fetch(url, { signal });
          if (!image.ok) throw new Error('供应商图片下载失败。');
          const contentType = image.headers.get('content-type')?.split(';')[0];
          const reader = image.body!.getReader();
          const chunks: Uint8Array[] = [];
          let total = 0;
          try {
            for (;;) {
              const part = await reader.read();
              if (part.done) break;
              total += part.value.length;
              if (total > 64_000_000) throw new Error('图片超过可处理大小。');
              chunks.push(part.value);
            }
          } finally {
            await reader.cancel().catch(() => {});
          }
          images.push(encodedImage(Buffer.concat(chunks).toString('base64'), contentType));
        }
      }
    } else if (protocol === 'gemini_imagen') {
      for (const item of payload.predictions ?? [])
        if (item.bytesBase64Encoded)
          images.push(encodedImage(item.bytesBase64Encoded, item.mimeType ?? 'image/png'));
    } else {
      const parts =
        protocol === 'gemini_content'
          ? (payload.candidates ?? []).flatMap((c: any) => c.content?.parts ?? [])
          : [
              ...(Array.isArray(payload.outputs) ? payload.outputs : []),
              ...(payload.output_image ? [payload.output_image] : []),
            ];
      for (const part of parts) {
        if (part.thought) continue;
        const inline = part.inlineData ?? part.inline_data;
        if (inline) images.push(encodedImage(inline.data, inline.mimeType ?? inline.mime_type));
        else if (part.type === 'image' && part.data)
          images.push(encodedImage(part.data, part.mime_type ?? part.mimeType));
        else if (typeof part.text === 'string') texts.push(part.text);
      }
      if (typeof payload.id === 'string') requestId = payload.id;
    }
    if (!images.length)
      throw new ImageGenerationError(
        '供应商未返回图片，请检查模型是否支持此生图协议及请求参数。',
        false,
        requestId,
      );
    return { images, requestId, text: texts.length ? texts.join('\n').slice(0, 8000) : null };
  } catch (error) {
    if (error instanceof ImageGenerationError) throw error;
    if (error instanceof ProviderHTTPError)
      throw new ImageGenerationError(
        error.message,
        error.status >= 500 || error.status === 408,
        error.requestId,
      );
    throw new ImageGenerationError(
      '生成请求或结果接收中断；供应商可能已处理，请核对供应商记录，勿盲目重复提交。',
      true,
      requestId,
    );
  }
}
