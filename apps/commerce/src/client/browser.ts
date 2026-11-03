import { flushSync } from 'react-dom';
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

function browserView(sessionId: string, tabId: string) {
  return document.querySelector(
    `[data-sidebar-right-session="${CSS.escape(sessionId)}"] [data-sidebar-right-tab="${CSS.escape(tabId)}"] webview`,
  );
}

/** Resolve the exact Harness tab's native lease; never inspect site content. */
function newBrowserLease(sessionId: string, tabId: string, signal: AbortSignal): Promise<string> {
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
      const view = browserView(sessionId, tabId);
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
  const sessions = new Map<string, () => void>();
  const targets = new Map<string, string>();
  let disposed = false;
  const paused = new Set<string>();
  const listeners = new Set<() => void>();
  const pauseKey = (sessionId: string, tabId: string) => `${sessionId}:${tabId}`;
  const viewFor = (tabId: string) => {
    const session = ctx.sidebarRight.mounted.getSnapshot();
    return session ? browserView(session, tabId) : null;
  };
  ctx.effect(() =>
    bridge.onTakeover((state) => {
      for (const item of ctx.sidebarRight.openTabs.getSnapshot()) {
        if (browserView(item.sessionId, item.tabId)?.getAttribute('name') !== state.lease) continue;
        const key = pauseKey(item.sessionId, item.tabId);
        if (state.paused) paused.add(key);
        else paused.delete(key);
      }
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
    paused: (id) => paused.has(pauseKey(ctx.sidebarRight.mounted.getSnapshot() ?? '', id)),
    async takeover(id, value) {
      const lease = viewFor(id)?.getAttribute('name');
      if (!lease) throw new Error('浏览器尚未加载。');
      await bridge.takeover(lease, value);
      const key = pauseKey(ctx.sidebarRight.mounted.getSnapshot() ?? '', id);
      if (value) paused.add(key);
      else paused.delete(key);
      for (const listener of listeners) listener();
    },
  });
  const update = () => {
    const sessionId = ctx.sidebarRight.mounted.getSnapshot();
    if (!sessionId || disposed || sessions.has(sessionId)) return;
    const lifetime = new AbortController();
    let stream: ReturnType<typeof ctx.remote.commerceBrowser.connect> | undefined;
    const active = new Map<string, AbortController>();
    sessions.set(sessionId, () => {
      lifetime.abort();
      stream?.dispose();
      for (const [id, abort] of active) {
        abort.abort();
        void bridge.cancel(id).catch(() => {});
      }
      active.clear();
    });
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
        if (command.sessionId !== sessionId) throw new Error('浏览器指令的会话不匹配。');
        const external = await bridge.external(command);
        signal.throwIfAborted();
        if (external.handled) {
          reply({ id: command.id, result: external.result });
          return;
        }
        if (command.kind === 'execute') {
          const action = command.action;
          if (action.action === 'connections' || action.action === 'use')
            throw new Error('浏览器执行端未处理管理命令。');
          const tabs = ctx.sidebarRight.tabsIn(sessionId).filter((tab) => tab.kind === 'browser');
          if (action.action === 'tabs') {
            const metadata = tabs.map((tab) => ({
              tab,
              lease: browserView(sessionId, tab.id)?.getAttribute('name'),
            }));
            const states = await bridge.describe(
              metadata.flatMap((item) => (item.lease ? [item.lease] : [])),
            );
            signal.throwIfAborted();
            reply({
              id: command.id,
              result: {
                status: 'ok',
                tabId: targets.get(sessionId) ?? 'none',
                data: JSON.stringify({
                  tabs: metadata.map(({ tab, lease }) => ({
                    tabId: tab.id,
                    active:
                      ctx.sidebarRight.mounted.getSnapshot() === sessionId &&
                      ctx.sidebarRight.active()?.id === tab.id,
                    selected: targets.get(sessionId) === tab.id,
                    paused: paused.has(pauseKey(sessionId, tab.id)),
                    ...states.find((state) => state.lease === lease),
                    lease: undefined,
                  })),
                }),
              },
            });
            return;
          }
          const tabId = action.tabId ?? targets.get(sessionId) ?? tabs[0]?.id;
          const tab = tabs.find((tab) => tab.id === tabId);
          if (!tab)
            throw new Error('找不到该会话的浏览器标签，请先 browser_tabs 或 browser_open。');
          targets.set(sessionId, tab.id);
          if (action.action === 'focus') {
            if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId)
              throw new Error('请先回到该会话再展示浏览器；后台操作无需 browser_focus。');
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
          if (paused.has(pauseKey(sessionId, tab.id)))
            throw new Error('用户已接管该浏览器，请等待用户通过标签菜单恢复 Agent 操作。');
          if (action.action === 'close') {
            ctx.sidebarRight.closeIn(sessionId, tab.id);
            while (ctx.sidebarRight.tabsIn(sessionId).some((item) => item.id === tab.id)) {
              signal.throwIfAborted();
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            paused.delete(pauseKey(sessionId, tab.id));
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
          const lease = await newBrowserLease(sessionId, tab.id, signal);
          const guard = new MutationObserver(() => {
            if (!ctx.sidebarRight.tabsIn(sessionId).some((item) => item.id === tab.id))
              controller.abort();
          });
          guard.observe(document.body, { childList: true, subtree: true });
          try {
            const result = await bridge.execute({
              id: command.id,
              lease,
              action: { ...action, tabId: tab.id },
            });
            signal.throwIfAborted();
            reply({ id: command.id, result: { ...result, tabId: tab.id } });
          } finally {
            guard.disconnect();
          }
          return;
        }
        const url = browserUrl(command.url, window.location.origin);
        if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId)
          throw new Error(
            '内置浏览器新建标签需要该会话处于打开状态；已有页面可继续后台操作。也可以通过 browser_use 使用 Chrome/Edge 执行端后台新建标签。',
          );
        const before = new Set(ctx.sidebarRight.tabsIn(sessionId).map((tab) => tab.id));
        const onScreen = ctx.sidebarRight.mounted.getSnapshot() === sessionId;
        const previous = onScreen ? ctx.sidebarRight.active()?.id : undefined;
        const expanded = onScreen && ctx.sidebarRight.isExpanded();
        // Public Harness navigation commits synchronously. Restore presentation
        // in the same turn, before React paints; no webview/window focus calls.
        flushSync(() =>
          ctx.sidebarRight.openTabIn(sessionId, 'browser', {
            params: { url },
            revealIfOpened: false,
          }),
        );
        const tab = ctx.sidebarRight
          .tabsIn(sessionId)
          .find((item) => !before.has(item.id) && item.kind === 'browser');
        if (onScreen)
          flushSync(() => {
            if (previous) ctx.sidebarRight.focus(previous);
            if (!expanded && ctx.sidebarRight.isExpanded()) ctx.sidebarRight.toggleExpanded();
          });
        if (!tab) throw new Error('浏览器标签未能打开。');
        targets.set(sessionId, tab.id);
        const lease = await newBrowserLease(sessionId, tab.id, signal);
        signal.throwIfAborted();
        const result = await bridge.observe({ id: command.id, lease, url });
        signal.throwIfAborted();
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
      for (const dispose of sessions.values()) dispose();
      sessions.clear();
    };
  });
}
