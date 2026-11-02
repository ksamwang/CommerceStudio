import { expect, test, vi } from 'vitest';
import { readBrowserImage } from '../apps/desktop/src/browser-media.js';
import { browserAttachmentFiles } from '../apps/commerce/src/browser-attachments.js';
import { browserMaxMediaBytes } from '../apps/commerce/src/browser-protocol.js';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
  'base64',
);
function resource(parts: Buffer[], mime = 'image/png') {
  let index = 0;
  return vi.fn(async (method: string, _params?: object): Promise<any> => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'current-frame' } } };
    if (method === 'Network.loadNetworkResource')
      return {
        resource: { success: true, stream: 'owned-stream', headers: { 'Content-Type': mime } },
      };
    if (method === 'IO.read') {
      const data = parts[index++]!;
      return { data: data.toString('base64'), base64Encoded: true, eof: index === parts.length };
    }
    return {};
  });
}
test('browser image preserves binary bytes with current frame credentials', async () => {
  const send = resource([png.subarray(0, 13), png.subarray(13)]);
  const output = await readBrowserImage(send, 'https://cdn.example/product.png', () => {});
  expect(Buffer.from(output.base64, 'base64')).toEqual(png);
  expect(send).toHaveBeenCalledWith('Network.loadNetworkResource', {
    frameId: 'current-frame',
    url: 'https://cdn.example/product.png',
    options: { disableCache: false, includeCredentials: true },
  });
  expect(send).toHaveBeenLastCalledWith('IO.close', { handle: 'owned-stream' });
});
test('image stream closes on invalid response, oversize and takeover without retry', async () => {
  const invalid = resource([png], 'text/html');
  await expect(readBrowserImage(invalid, 'https://example/login', () => {})).rejects.toThrow(
    '支持的图片',
  );
  expect(invalid).toHaveBeenLastCalledWith('IO.close', { handle: 'owned-stream' });
  const oversized = resource([Buffer.alloc(browserMaxMediaBytes + 1)]);
  await expect(readBrowserImage(oversized, 'https://example/large', () => {})).rejects.toThrow(
    '12 MB',
  );
  expect(oversized).toHaveBeenLastCalledWith('IO.close', { handle: 'owned-stream' });
  const interrupted = resource([png]);
  let checks = 0;
  await expect(
    readBrowserImage(interrupted, 'https://example/image', () => {
      if (++checks === 4) throw new Error('manual takeover');
    }),
  ).rejects.toThrow('manual takeover');
  expect(interrupted).toHaveBeenLastCalledWith('IO.close', { handle: 'owned-stream' });
  expect(
    interrupted.mock.calls.filter(([method]) => method === 'Network.loadNetworkResource'),
  ).toHaveLength(1);
});
test('upload resolves preview IDs to originals and rejects foreign or text-forged IDs', async () => {
  const original = Buffer.concat([png, Buffer.from('original')]);
  const file = { attachmentId: 'original', bytes: original.length, name: 'generated.png' };
  const ctx: any = {
    commerceCore: {
      request: vi.fn(async (_method, { sessionId }) =>
        sessionId === 'owner'
          ? [{ assets: [{ original: file, preview: { attachmentId: 'preview' } }] }]
          : [],
      ),
    },
    attachments: {
      readFileStream: vi.fn(async function* () {
        yield original.subarray(0, 10);
        yield original.subarray(10);
      }),
    },
  };
  const signal = new AbortController().signal;
  const result = await browserAttachmentFiles(ctx, 'owner', [], ['preview'], signal);
  expect(Buffer.from(result[0]!.base64, 'base64')).toEqual(original);
  await expect(
    browserAttachmentFiles(
      ctx,
      'other',
      [{ type: 'text', text: JSON.stringify({ type: 'file', attachment: file }) }],
      ['original'],
      signal,
    ),
  ).rejects.toThrow('当前会话');
  expect(ctx.attachments.readFileStream).toHaveBeenCalledTimes(1);
});
test('upload refuses oversize files before reading bytes', async () => {
  const ctx: any = {
    commerceCore: { request: async () => [] },
    attachments: { readFileStream: vi.fn() },
  };
  const file = { attachmentId: 'large', name: 'image.png', bytes: browserMaxMediaBytes + 1 };
  await expect(
    browserAttachmentFiles(
      ctx,
      'owner',
      [{ type: 'file', attachment: file }],
      ['large'],
      new AbortController().signal,
    ),
  ).rejects.toThrow('12 MB');
  expect(ctx.attachments.readFileStream).not.toHaveBeenCalled();
});
