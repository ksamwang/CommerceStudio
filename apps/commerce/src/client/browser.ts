import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-browser/client';
import {
  browserUrl,
  type BrowserCommand,
  type BrowserReply,
  type BrowserObservationBridge,
} from '../browser-protocol.js';
import { mountBrowserControls } from './browser-controls.js';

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
  const paused = new Set<string>();
  const listeners = new Set<() => void>();
  const viewFor = (tabId: string) =>
    document.querySelector(`[data-sidebar-right-tab="${CSS.escape(tabId)}"] webview`);
  ctx.effect(() =>
    bridge.onTakeover((state) => {
      const session = ctx.sidebarRight.mounted.getSnapshot();
      if (!session) return;
      const tab = ctx.sidebarRight
        .tabsIn(session)
        .find((tab) => viewFor(tab.id)?.getAttribute('name') === state.lease);
      if (!tab) return;
      if (state.paused) paused.add(tab.id);
      else paused.delete(tab.id);
      for (const listener of listeners) listener();
    }),
  );
  mountBrowserControls(ctx, {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    paused: (id) => paused.has(id),
    async takeover(id, value) {
      const lease = viewFor(id)?.getAttribute('name');
      if (!lease) throw new Error('浏览器尚未加载。');
      await bridge.takeover(lease, value);
      if (value) paused.add(id);
      else paused.delete(id);
      for (const listener of listeners) listener();
    },
  });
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
      command: Extract<BrowserCommand, { kind: 'open' | 'execute' }>,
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
        const external = await bridge.external(command);
        signal.throwIfAborted();
        if (external.handled) {
          if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId)
            throw new Error('用户已切换会话，操作结果待确认。');
          reply({ id: command.id, result: external.result });
          return;
        }
        if (command.kind === 'open' && command.background)
          throw new Error('后台 API 任务需要先通过 browser_use 选择已连接的 Chrome/Edge 浏览器。');
        if (command.kind === 'execute') {
          const action = command.action;
          if (action.action === 'connections' || action.action === 'use')
            throw new Error('浏览器执行端未处理管理命令。');
          const tabs = ctx.sidebarRight.tabsIn(sessionId).filter((tab) => tab.kind === 'browser');
          if (action.action === 'tabs') {
            const metadata = tabs.map((tab) => ({
              tab,
              lease: viewFor(tab.id)?.getAttribute('name'),
            }));
            const states = await bridge.describe(
              metadata.flatMap((item) => (item.lease ? [item.lease] : [])),
            );
            signal.throwIfAborted();
            reply({
              id: command.id,
              result: {
                status: 'ok',
                tabId: ctx.sidebarRight.active()?.id ?? 'none',
                data: JSON.stringify({
                  tabs: metadata.map(({ tab, lease }) => ({
                    tabId: tab.id,
                    active: ctx.sidebarRight.active()?.id === tab.id,
                    paused: paused.has(tab.id),
                    ...states.find((state) => state.lease === lease),
                    lease: undefined,
                  })),
                }),
              },
            });
            return;
          }
          const tabId = action.tabId ?? ctx.sidebarRight.active()?.id;
          const tab = tabs.find((tab) => tab.id === tabId);
          if (!tab)
            throw new Error('找不到该会话的浏览器标签，请先 browser_tabs 或 browser_open。');
          if (action.action === 'focus') {
            ctx.sidebarRight.focus(tab.id);
            if (!ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded();
            if (ctx.sidebarRight.active()?.id !== tab.id) throw new Error('标签未能切换。');
            reply({
              id: command.id,
              result: {
                status: 'ok',
                tabId: tab.id,
                data: JSON.stringify({ focused: ctx.sidebarRight.active()?.id === tab.id }),
              },
            });
            return;
          }
          if (paused.has(tab.id))
            throw new Error('用户已接管该浏览器，请等待用户通过标签菜单恢复 Agent 操作。');
          if (ctx.sidebarRight.active()?.id !== tab.id)
            throw new Error('目标不是当前标签，请先 browser_focus。');
          if (!ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded();
          if (action.action === 'close') {
            ctx.sidebarRight.close(tab.id);
            while (ctx.sidebarRight.tabsIn(sessionId).some((item) => item.id === tab.id)) {
              signal.throwIfAborted();
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            paused.delete(tab.id);
            reply({
              id: command.id,
              result: {
                status: 'ok',
                tabId: tab.id,
                data: JSON.stringify({
                  closed: !ctx.sidebarRight.tabsIn(sessionId).some((item) => item.id === tab.id),
                }),
              },
            });
            return;
          }
          const lease = await newBrowserLease(tab.id, signal);
          (viewFor(tab.id) as HTMLElement | null)?.focus();
          const guard = new MutationObserver(() => {
            if (
              ctx.sidebarRight.mounted.getSnapshot() !== sessionId ||
              ctx.sidebarRight.active()?.id !== tab.id ||
              !ctx.sidebarRight.isExpanded()
            )
              controller.abort();
          });
          guard.observe(document.body, { childList: true, subtree: true, attributes: true });
          try {
            const result = await bridge.execute({
              id: command.id,
              lease,
              action: { ...action, tabId: tab.id },
            });
            signal.throwIfAborted();
            if (
              ctx.sidebarRight.mounted.getSnapshot() !== sessionId ||
              ctx.sidebarRight.active()?.id !== tab.id ||
              !ctx.sidebarRight.isExpanded()
            )
              throw new Error('用户切换了会话或标签，操作结果无法确认。');
            reply({ id: command.id, result: { ...result, tabId: tab.id } });
          } finally {
            guard.disconnect();
          }
          return;
        }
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
            if (command.kind === 'open' || command.kind === 'execute')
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
