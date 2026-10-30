import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-browser/client';
import {
  browserUrl,
  type BrowserCommand,
  type BrowserReply,
  type BrowserObservationBridge,
} from '../browser-protocol.js';

declare global {
  interface Window {
    commerceBrowserNavigation: BrowserObservationBridge;
  }
}

/** Resolve the exact Harness tab's native lease; never inspect site content. */
function newBrowserLease(tabId: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const finish = (lease?: string, error?: Error) => {
      observer.disconnect();
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(lease!);
    };
    const abort = () => finish(undefined, new Error('打开浏览器已取消。'));
    const check = () => {
      if (signal.aborted) return abort();
      const view = document.querySelector(
        `[data-sidebar-right-tab="${CSS.escape(tabId)}"] webview`,
      );
      const lease = view?.getAttribute('name');
      if (lease) finish(lease);
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['name'],
    });
    signal.addEventListener('abort', abort, { once: true });
    check();
  });
}

export function mountBrowserCommands(ctx: Context): void {
  const bridge = window.commerceBrowserNavigation;
  if (!bridge) throw new Error('浏览器控制需要 CommerceStudio 桌面宿主。');
  let disposeCurrent = () => {};
  let disposed = false;
  const update = () => {
    disposeCurrent();
    const sessionId = ctx.sidebarRight.mounted.getSnapshot();
    if (!sessionId || disposed) return;
    const lifetime = new AbortController();
    let stream: ReturnType<typeof ctx.remote.commerceBrowser.connect> | undefined;
    const active = new Map<string, AbortController>();
    disposeCurrent = () => {
      lifetime.abort();
      stream?.dispose();
      for (const [id, abort] of active) {
        abort.abort();
        void bridge.cancel(id).catch(() => {});
      }
      active.clear();
    };
    const open = async (
      command: Extract<BrowserCommand, { kind: 'open' }>,
      reply: (item: BrowserReply) => void,
      connection: AbortSignal,
    ) => {
      const controller = new AbortController();
      active.set(command.id, controller);
      const signal = AbortSignal.any([
        lifetime.signal,
        connection,
        controller.signal,
        AbortSignal.timeout(22_000),
      ]);
      const cancel = () => {
        void bridge.cancel(command.id).catch(() => {});
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        if (command.sessionId !== sessionId || ctx.sidebarRight.mounted.getSnapshot() !== sessionId)
          throw new Error('发起指令的会话已切换。');
        const url = browserUrl(command.url, window.location.origin);
        ctx.sidebarRight.openTab('browser', { params: { url }, revealIfOpened: false });
        const tab = ctx.sidebarRight.active();
        if (!tab || tab.kind !== 'browser' || !ctx.sidebarRight.isExpanded())
          throw new Error('浏览器标签未能打开。');
        const lease = await newBrowserLease(tab.id, signal);
        signal.throwIfAborted();
        const result = await bridge.observe({ id: command.id, lease, url });
        signal.throwIfAborted();
        if (
          ctx.sidebarRight.mounted.getSnapshot() !== sessionId ||
          ctx.sidebarRight.active()?.id !== tab.id ||
          !ctx.sidebarRight.isExpanded()
        )
          throw new Error('浏览器所在会话或标签已切换，无法确认页面仍在右侧显示。');
        reply({ id: command.id, result });
      } catch (error) {
        if (!lifetime.signal.aborted && !connection.aborted)
          reply({
            id: command.id,
            result: {
              status: 'failed',
              message: (error instanceof Error ? error.message : String(error)).slice(0, 1000),
            },
          });
      } finally {
        signal.removeEventListener('abort', cancel);
        active.delete(command.id);
      }
    };
    void (async () => {
      while (!lifetime.signal.aborted) {
        const connection = new AbortController();
        try {
          stream = ctx.remote.commerceBrowser.connect(sessionId);
          const current = stream;
          for await (const command of current) {
            if (lifetime.signal.aborted) break;
            if (command.kind === 'open')
              void open(
                command,
                (item) => {
                  if (!lifetime.signal.aborted && !connection.signal.aborted) {
                    try {
                      current.send(item);
                    } catch {
                      connection.abort();
                      current.dispose();
                    }
                  }
                },
                connection.signal,
              );
            else if (command.kind === 'cancel') {
              active.get(command.id)?.abort();
              void bridge.cancel(command.id).catch(() => {});
            }
          }
        } catch (error) {
          if (!lifetime.signal.aborted)
            console.error(
              'Browser control stream disconnected:',
              error instanceof Error ? error.message : String(error),
            );
        } finally {
          connection.abort();
          stream?.dispose();
          for (const [id, abort] of active) {
            abort.abort();
            void bridge.cancel(id).catch(() => {});
          }
        }
        if (!lifetime.signal.aborted)
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              lifetime.signal.removeEventListener('abort', done);
              resolve();
            };
            const timer = setTimeout(done, 1000);
            lifetime.signal.addEventListener('abort', done, { once: true });
          });
      }
    })();
  };
  ctx.effect(() => {
    const unsubscribe = ctx.sidebarRight.mounted.subscribe(update);
    update();
    return () => {
      disposed = true;
      unsubscribe();
      disposeCurrent();
    };
  });
}
