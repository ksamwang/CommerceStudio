import { randomUUID } from 'node:crypto';
import type { BrowserCommand, BrowserLoaded, BrowserReply } from './browser-protocol.js';

interface Endpoint {
  readonly queue: BrowserCommand[];
  wake(): void;
  pending?: { id: string; resolve(result: BrowserLoaded): void; reject(error: Error): void };
}

/** Process-local, session-bound UI requests. Nothing is replayed after a renderer reconnect. */
export class BrowserBroker {
  private readonly endpoints = new Map<string, Endpoint>();

  constructor(private readonly timeoutMs = 25_000) {}
  isConnected(sessionId: string): boolean {
    return this.endpoints.has(sessionId);
  }
  get connectedSessions(): readonly string[] {
    return [...this.endpoints.keys()];
  }

  async *connect(
    sessionId: string,
    replies: AsyncIterable<BrowserReply>,
    signal: AbortSignal,
  ): AsyncIterable<BrowserCommand> {
    if (this.endpoints.has(sessionId)) throw new Error('当前会话已有浏览器控制连接。');
    let wake = () => {};
    const endpoint: Endpoint = { queue: [], wake: () => wake() };
    const lifetime = new AbortController();
    const stop = () => {
      lifetime.abort();
      wake();
    };
    const abort = AbortSignal.any([signal, lifetime.signal]);
    this.endpoints.set(sessionId, endpoint);
    const receiver = (async () => {
      try {
        for await (const reply of replies) {
          const pending = endpoint.pending;
          if (!pending || reply.id !== pending.id) continue;
          if (reply.result.status === 'loaded') pending.resolve(reply.result);
          else pending.reject(new Error(reply.result.message));
        }
      } finally {
        stop();
      }
    })();
    // The carrier owns uplink cancellation. Observe failures while the downlink drains.
    receiver.catch(() => {});
    signal.addEventListener('abort', stop, { once: true });
    try {
      yield { kind: 'ready' };
      while (!abort.aborted) {
        if (endpoint.queue.length) yield endpoint.queue.shift()!;
        else
          await new Promise<void>((resolve) => {
            wake = resolve;
            if (abort.aborted || endpoint.queue.length) resolve();
          });
      }
    } finally {
      stop();
      signal.removeEventListener('abort', stop);
      if (this.endpoints.get(sessionId) === endpoint) this.endpoints.delete(sessionId);
      endpoint.pending?.reject(new Error('浏览器控制连接已断开，请回到发起指令的会话后重试。'));
    }
  }

  async open(sessionId: string, url: string, signal: AbortSignal): Promise<BrowserLoaded> {
    signal.throwIfAborted();
    const endpoint = this.endpoints.get(sessionId);
    if (!endpoint)
      throw new Error('发起指令的会话当前未连接桌面浏览器，请在桌面打开该会话后重试。');
    if (endpoint.pending) throw new Error('当前会话已有打开浏览器的操作正在进行。');
    const id = randomUUID();
    const removeQueuedOpen = () => {
      const queued = endpoint.queue.findIndex((item) => item.kind === 'open' && item.id === id);
      if (queued !== -1) endpoint.queue.splice(queued, 1);
    };
    let cancel!: () => void;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<BrowserLoaded>((resolve, reject) => {
        endpoint.pending = { id, resolve, reject };
        cancel = () => {
          removeQueuedOpen();
          endpoint.queue.push({ kind: 'cancel', id });
          endpoint.wake();
          reject(new Error('打开浏览器已取消；页面可能已经开始导航，请勿自动重试。'));
        };
        signal.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => {
          removeQueuedOpen();
          endpoint.queue.push({ kind: 'cancel', id });
          endpoint.wake();
          reject(new Error('等待浏览器打开结果超时，无法确认页面已加载；请勿自动重试。'));
        }, this.timeoutMs);
        endpoint.queue.push({ kind: 'open', id, sessionId, url });
        endpoint.wake();
        if (signal.aborted) cancel();
      });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      delete endpoint.pending;
      // A cancelled request must never be delivered later.
      removeQueuedOpen();
    }
  }
}
