import { z } from 'zod';
import { browserDevtoolsSchemas } from './browser-devtools-protocol.js';

export const browserMaxPngBytes = 6_000_000;
export const browserMaxMediaBytes = 12_000_000;
const mediaBase64 = z.string().max(Math.ceil(browserMaxMediaBytes / 3) * 4);
export const browserMediaFileSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^\\/\x00-\x1f]+$/),
    mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
    base64: mediaBase64,
  })
  .strict();
export type BrowserMediaFile = z.infer<typeof browserMediaFileSchema>;
const browserMaxPngBase64Length = Math.ceil(browserMaxPngBytes / 3) * 4;
// The Gateway counts the complete JSON uplink frame before the receiver reads
// it. Reserve room for the largest supported image plus escaped metadata.
export const browserStreamInboxBytes = Math.ceil(browserMaxMediaBytes / 3) * 4 + 2_000_000;

export function browserUrl(value: string, applicationOrigin?: string): string {
  if (value.length > 4096 || !URL.canParse(value)) throw new Error('请提供完整的 HTTP(S) 网址。');
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('浏览器只支持 HTTP(S) 网址。');
  if (url.username || url.password) throw new Error('网址不能包含用户名或密码。');
  if (applicationOrigin) {
    const host = new URL(applicationOrigin);
    if (
      url.port === host.port &&
      [host.hostname, 'localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    )
      throw new Error('不能打开应用内部服务地址。');
  }
  return url.href;
}

const identity = z.string().min(1).max(200);
const tab = { tabId: identity.optional() };
const target = { tabId: identity, ref: identity };
export const browserActionSchema = z.discriminatedUnion('action', [
  ...browserDevtoolsSchemas,
  z.object({ action: z.literal('image'), tabId: identity, url: z.string().max(4096) }).strict(),
  // Host resolves session-owned attachment IDs; only bytes cross the desktop bridge.
  z
    .object({
      action: z.literal('upload_attachment'),
      ...target,
      files: z.array(browserMediaFileSchema).min(1).max(9),
    })
    .strict(),
  z.object({ action: z.literal('connections') }).strict(),
  z.object({ action: z.literal('use'), connectionId: identity }).strict(),
  z.object({ action: z.literal('tabs') }).strict(),
  z
    .object({
      action: z.literal('read'),
      ...tab,
      frameId: identity.optional(),
      offset: z.number().int().min(0).max(100000).default(0),
      limit: z.number().int().min(1).max(450).default(200),
    })
    .strict(),
  z.object({ action: z.literal('screenshot'), ...tab }).strict(),
  z.object({ action: z.literal('focus'), tabId: identity }).strict(),
  z.object({ action: z.literal('close'), tabId: identity }).strict(),
  z.object({ action: z.literal('navigate'), tabId: identity, url: z.string().max(4096) }).strict(),
  z
    .object({
      action: z.literal('history'),
      tabId: identity,
      direction: z.enum(['back', 'forward', 'reload']),
    })
    .strict(),
  z
    .object({
      action: z.literal('click'),
      ...target,
      button: z.enum(['left', 'right']).optional(),
      count: z.number().int().min(1).max(2).optional(),
    })
    .strict(),
  z.object({ action: z.literal('hover'), ...target }).strict(),
  z
    .object({
      action: z.literal('fill'),
      ...target,
      text: z.string().max(20000),
      commit: z.boolean().default(true),
    })
    .strict(),
  z
    .object({
      action: z.literal('select'),
      ...target,
      values: z.array(z.string().max(1000)).min(1).max(100),
    })
    .strict(),
  z.object({ action: z.literal('press'), ...target, key: z.string().min(1).max(80) }).strict(),
  z
    .object({
      action: z.literal('scroll'),
      tabId: identity,
      ref: identity.optional(),
      x: z.number().int().min(-10000).max(10000).default(0),
      y: z.number().int().min(-10000).max(10000),
    })
    .strict(),
  z.object({ action: z.literal('drag'), ...target, toRef: identity }).strict(),
  z
    .object({
      action: z.literal('pointer'),
      tabId: identity,
      screenshotId: identity,
      kind: z.enum(['click', 'hover', 'drag']),
      x: z.number().min(0).max(20000),
      y: z.number().min(0).max(20000),
      toX: z.number().min(0).max(20000).optional(),
      toY: z.number().min(0).max(20000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('wait'),
      tabId: identity,
      text: z.string().min(1).max(1000),
      timeoutMs: z.number().int().min(100).max(15000).default(10000),
    })
    .strict(),
]);
export type BrowserAction = z.infer<typeof browserActionSchema>;
export const browserSuccessSchema = z
  .object({
    status: z.literal('ok'),
    tabId: identity,
    data: z.string().max(150000),
    png: z.string().max(browserMaxPngBase64Length).optional(),
    image: browserMediaFileSchema.optional(),
  })
  .strict();
export type BrowserSuccess = z.infer<typeof browserSuccessSchema>;
export const browserCommandSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ready') }).strict(),
  z
    .object({
      kind: z.literal('open'),
      id: identity,
      sessionId: identity,
      url: z.string().max(4096),
    })
    .strict(),
  z.object({ kind: z.literal('cancel'), id: identity }).strict(),
  z
    .object({
      kind: z.literal('execute'),
      id: identity,
      sessionId: identity,
      action: browserActionSchema,
    })
    .strict(),
]);
export const browserReplySchema = z
  .object({
    id: identity,
    result: z.discriminatedUnion('status', [
      browserSuccessSchema,
      z
        .object({
          status: z.literal('loaded'),
          url: z.string().max(4096),
          title: z.string().max(1000),
        })
        .strict(),
      z.object({ status: z.literal('failed'), message: z.string().min(1).max(1000) }).strict(),
    ]),
  })
  .strict();
export type BrowserCommand = z.infer<typeof browserCommandSchema>;
export type BrowserReply = z.infer<typeof browserReplySchema>;
export type BrowserLoaded = Extract<BrowserReply['result'], { status: 'loaded' }>;
export const browserObservationSchema = z
  .object({ id: identity, lease: identity, url: z.string().max(4096) })
  .strict();
export interface BrowserFileRequest {
  id: string;
  kind: 'upload' | 'directory';
  title: string;
  url: string;
}
export interface BrowserObservationBridge {
  pendingFiles(): Promise<BrowserFileRequest[]>;
  chooseFiles(id: string, accept: boolean): Promise<void>;
  onFilesChanged(listener: () => void): () => void;
  external(
    command: Extract<BrowserCommand, { kind: 'open' | 'execute' }>,
  ): Promise<{ handled: false } | { handled: true; result: BrowserSuccess | BrowserLoaded }>;
  observe(request: z.infer<typeof browserObservationSchema>): Promise<BrowserLoaded>;
  cancel(id: string): Promise<void>;
  execute(request: { id: string; lease: string; action: BrowserAction }): Promise<BrowserSuccess>;
  takeover(lease: string, paused: boolean): Promise<void>;
  describe(
    leases: string[],
  ): Promise<{ lease: string; url: string; title: string; paused: boolean }[]>;
  onTakeover(listener: (state: { lease: string; paused: boolean }) => void): () => void;
}
export const browserExecutionSchema = z
  .object({ id: identity, lease: identity, action: browserActionSchema })
  .strict();
