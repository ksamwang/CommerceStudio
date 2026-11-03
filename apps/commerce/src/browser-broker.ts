import { randomUUID } from 'node:crypto';
import type {
  BrowserAction,
  BrowserCommand,
  BrowserLoaded,
  BrowserReply,
  BrowserSuccess,
} from './browser-protocol.js';
type Success = BrowserLoaded | BrowserSuccess;

interface Endpoint {
  readonly queue: BrowserCommand[];
  wake(): void;
  pending?: { id: string; resolve(result: Success): void; reject(error: Error): void };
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
          if (reply.result.status === 'failed') pending.reject(new Error(reply.result.message));
          else pending.resolve(reply.result);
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

  async open(
    sessionId: string,
    url: string,
    signal: AbortSignal,
    background = false,
  ): Promise<BrowserLoaded> {
    const result = await this.send(
      sessionId,
      { kind: 'open', url, ...(background ? { background } : {}) },
      signal,
    );
    if (result.status !== 'loaded') throw new Error('浏览器返回了不匹配的结果。');
    return result;
  }

  async execute(
    sessionId: string,
    action: BrowserAction,
    signal: AbortSignal,
  ): Promise<BrowserSuccess> {
    const result = await this.send(sessionId, { kind: 'execute', action }, signal);
    if (result.status !== 'ok') throw new Error('浏览器返回了不匹配的结果。');
    return result;
  }

  private async send(
    sessionId: string,
    payload:
      | { kind: 'open'; url: string; background?: boolean }
      | { kind: 'execute'; action: BrowserAction },
    signal: AbortSignal,
  ): Promise<Success> {
    signal.throwIfAborted();
    const endpoint = this.endpoints.get(sessionId);
    if (!endpoint)
      throw new Error('发起指令的会话当前未连接桌面浏览器，请在桌面打开该会话后重试。');
    if (endpoint.pending) throw new Error('当前会话已有打开浏览器的操作正在进行。');
    const id = randomUUID();
    const removeQueuedOpen = () => {
      const queued = endpoint.queue.findIndex(
        (item) => (item.kind === 'open' || item.kind === 'execute') && item.id === id,
      );
      if (queued !== -1) endpoint.queue.splice(queued, 1);
    };
    let cancel!: () => void;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Success>((resolve, reject) => {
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
        endpoint.queue.push({ ...payload, id, sessionId });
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
