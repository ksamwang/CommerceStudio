import { browserMaxMediaBytes, type BrowserMediaFile } from '@commerce/app/browser-protocol';

type Send = (method: string, params?: object) => Promise<any>;

/** Fetch through the selected Chromium page's network stack, including its credentials.
 * CDP streams avoid page CORS and never copy cookies into the Host. */
export async function readBrowserImage(send: Send, url: string, check: () => void) {
  const { frameTree } = await send('Page.getFrameTree');
  check();
  const { resource } = await send('Network.loadNetworkResource', {
    frameId: frameTree.frame.id,
    url,
    options: { disableCache: false, includeCredentials: true },
  });
  const stream = resource.stream;
  try {
    check();
    if (!resource.success || !stream)
      throw new Error(`浏览器读取图片失败（HTTP ${resource.httpStatusCode ?? 'unknown'}）。`);
    const headers = resource.headers ?? {};
    const mediaType = (
      String(
        Object.entries(headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1] ?? '',
      ).split(';')[0] ?? ''
    )
      .trim()
      .toLowerCase();
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mediaType))
      throw new Error('该网址没有返回支持的图片，可能需要登录或已被重定向。');
    const chunks: Buffer[] = [];
    let size = 0;
    while (true) {
      check();
      const part = await send('IO.read', { handle: stream, size: 48000 });
      check();
      const bytes = Buffer.from(part.data, part.base64Encoded ? 'base64' : 'utf8');
      size += bytes.length;
      if (size > browserMaxMediaBytes) throw new Error('图片超过 12 MB，请选择较小的原图。');
      chunks.push(bytes);
      if (part.eof) break;
    }
    const ext = mediaType.split('/')[1];
    return {
      name: `browser-image.${ext}`,
      mediaType,
      base64: Buffer.concat(chunks).toString('base64'),
    } as BrowserMediaFile;
  } finally {
    if (stream) await send('IO.close', { handle: stream }).catch(() => {});
  }
}

/** Runs in an isolated world on an already resolved file input; no host paths. */
export function setBrowserImages(this: HTMLInputElement, files: BrowserMediaFile[]) {
  if (!this.isConnected || this.disabled || this.type !== 'file')
    throw new Error('file input unavailable');
  if (files.length > 1 && !this.multiple)
    throw new Error('file input does not accept multiple files');
  const transfer = new DataTransfer();
  for (const file of files) {
    const binary = atob(file.base64);
    const data = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    transfer.items.add(new File([data], file.name, { type: file.mediaType }));
  }
  this.files = transfer.files;
  const accepted = [...this.files].map(({ name, size, type }) => ({
    name,
    bytes: size,
    mediaType: type,
  }));
  this.dispatchEvent(new Event('input', { bubbles: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  const retained = [...(this.files ?? [])];
  return {
    uploaded: true,
    files: accepted,
    inputEventsDispatched: true,
    inputFilesRetained:
      this.isConnected &&
      retained.length === accepted.length &&
      retained.every(
        (file, index) =>
          file.name === accepted[index]!.name && file.size === accepted[index]!.bytes,
      ),
    submissionConfirmed: false,
  };
}
