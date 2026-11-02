import type { Context } from '@deepseek-ai/cordis';
import {
  AttachmentId,
  type FileAttachmentRef,
  type ImageAttachmentRef,
} from '@deepseek-ai/dsh-attachment';
import type {} from '@commerce/harness-integration/framework';
import { z } from 'zod';
import { browserMaxMediaBytes, type BrowserMediaFile } from './browser-protocol.js';

const id = z.string().min(1).max(200);
const fileRef = z.object({ attachmentId: id, name: z.string(), bytes: z.number().int().min(0) });
const imageRef = fileRef.omit({ name: true }).extend({
  name: z.string().optional(),
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

/** Only structured references admitted to this session or its image jobs may be uploaded.
 * Text, page content, guessed IDs and provider paths never grant attachment ownership. */
export async function browserAttachmentFiles(
  ctx: Context,
  sessionId: string,
  messages: unknown[],
  ids: string[],
  signal: AbortSignal,
  maxBytes = browserMaxMediaBytes,
): Promise<BrowserMediaFile[]> {
  const tooLarge =
    maxBytes === browserMaxMediaBytes
      ? '本次上传合计超过 12 MB，请分批上传。'
      : `本次图片合计超过 ${maxBytes} 字节，请分批上传。`;
  const known = new Map<string, { file?: FileAttachmentRef; image?: ImageAttachmentRef }>();
  const collect = (value: any): void => {
    if (!value || typeof value !== 'object') return;
    if (value.type === 'file' || value.type === 'image') {
      const parsed = (value.type === 'file' ? fileRef : imageRef).safeParse(value.attachment);
      if (parsed.success) {
        const ref = { ...parsed.data, attachmentId: AttachmentId(parsed.data.attachmentId) };
        known.set(
          ref.attachmentId,
          value.type === 'file'
            ? { file: ref as FileAttachmentRef }
            : { image: ref as ImageAttachmentRef },
        );
      }
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) child.forEach(collect);
      else if (child && typeof child === 'object') collect(child);
    }
  };
  messages.forEach(collect);
  // Generated originals are persisted by Rust even when older tool output was compacted.
  for (let offset = 0; ; offset += 10) {
    signal.throwIfAborted();
    const jobs = await ctx.commerceCore.request('image.list', { sessionId, offset, limit: 10 });
    for (const job of jobs)
      for (const asset of job.assets) {
        const file = { ...asset.original, attachmentId: AttachmentId(asset.original.attachmentId) };
        known.set(file.attachmentId, { file });
        // A preview ID also resolves to the original, never a reduced display rendition.
        known.set(asset.preview.attachmentId, { file });
      }
    if (jobs.length < 10) break;
  }
  const output: BrowserMediaFile[] = [];
  let total = 0;
  for (const value of ids) {
    signal.throwIfAborted();
    const ref = known.get(value);
    if (!ref) throw new Error(`图片附件未出现在当前会话中：${value}`);
    const recorded = ref.file ?? ref.image!;
    if (total + recorded.bytes > maxBytes) throw new Error(tooLarge);
    let data: Buffer;
    if (ref.file) {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of ctx.attachments.readFileStream(ref.file, signal)) {
        bytes += chunk.length;
        if (total + bytes > maxBytes) throw new Error(tooLarge);
        chunks.push(Buffer.from(chunk));
      }
      data = Buffer.concat(chunks);
    } else data = Buffer.from((await ctx.attachments.readImage(ref.image!, signal)).data);
    total += data.length;
    const mediaType = rasterType(data);
    if (!mediaType) throw new Error('浏览器附件上传仅支持 PNG、JPEG、WebP、GIF 图片。');
    output.push({
      name: (recorded.name ?? `image.${mediaType.split('/')[1]}`).split(/[\\/]/).pop()!,
      mediaType,
      base64: data.toString('base64'),
    });
  }
  return output;
}

export function rasterType(bytes: Buffer): BrowserMediaFile['mediaType'] | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp';
  return undefined;
}
