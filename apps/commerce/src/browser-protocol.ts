import { z } from 'zod';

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
]);
export const browserReplySchema = z
  .object({
    id: identity,
    result: z.discriminatedUnion('status', [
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
export interface BrowserObservationBridge {
  observe(request: z.infer<typeof browserObservationSchema>): Promise<BrowserLoaded>;
  cancel(id: string): Promise<void>;
}
