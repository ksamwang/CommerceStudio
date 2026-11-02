import { AttachmentId, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { ImageReference } from '@commerce/contracts';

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
