import type { Context } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService, type RemoteStream } from '@deepseek-ai/dsh-typert-protocol';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-host-webserver';
import { BrowserBroker } from './browser-broker.js';
import { browserUrl, type BrowserCommand, type BrowserReply } from './browser-protocol.js';
import { registerBrowserTools } from './browser-tools.js';
import { TaobaoController } from './taobao-controller.js';

export class BrowserController extends TypertRemoteService {
  private readonly broker = new BrowserBroker();
  constructor(ctx: Context) {
    super(ctx, 'commerceBrowser');
    const controller = this;
    registerBrowserTools(ctx, this.broker);
    new TaobaoController(ctx, this.broker);
    ctx.effect(() =>
      ctx.tools.register(
        defineTool({
          name: 'browser_open',
          description:
            'Open a URL in a new background task tab without activating tabs or windows in this conversation’s selected browser executor (embedded right sidebar by default, or a user browser selected with browser_use). Waits for actual page loading. Call browser_focus only when the user asks to see the page, never as preparation for automation. Use browser_tabs/read to observe, then browser tools to interact. Never substitute shell or external HTTP fetching. Failure/cancellation must not be reported as success or automatically retried.',
          parameters: {
            url: {
              type: 'string',
              required: true,
              description: 'The complete HTTP(S) URL requested by the user.',
            },
          },
          output: {
            schema: {
              type: 'object',
              properties: {
                status: { type: 'string', enum: ['loaded'], required: true },
                url: { type: 'string', required: true },
                title: { type: 'string', required: true },
              },
              additionalProperties: false,
            },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
          },
          timeoutMs: 30_000,
          async execute({ url }, exec) {
            if (!exec.agent) throw new Error('打开浏览器需要发起指令的会话。');
            const normalized = browserUrl(url, ctx.webServer.getOrigin());
            return controller.broker.open(exec.agent.session.id, normalized, exec.signal);
          },
        }),
      ),
    );
  }
  isConnected(sessionId: string): boolean {
    return this.broker.isConnected(sessionId);
  }
  get connectedSessions(): readonly string[] {
    return this.broker.connectedSessions;
  }
  @Remote({ mode: 'stream' })
  connect(sessionId: string, signal: AbortSignal): RemoteStream<BrowserCommand, BrowserReply> {
    const invocation = this.ctx.invocation;
    if (!invocation) throw new Error('浏览器控制需要认证的桌面连接。');
    return this.broker.connect(sessionId, invocation.uplink<BrowserReply>(), signal);
  }
}
