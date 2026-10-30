import type { WebContents } from 'electron';
import type { BrowserLoaded } from '@commerce/app/browser-protocol';

interface Navigation {
  readonly targets: Set<string>;
  loaded: boolean;
  error?: string;
}

/** Observe Chromium's own navigation events; never infer success from a submitted URL. */
export class BrowserNavigation {
  private navigation: Navigation | undefined;
  private readonly listeners = new Set<() => void>();
  private closed = false;

  constructor(
    private readonly guest: WebContents,
    private readonly allowed: (url: string) => boolean,
  ) {
    const changed = () => {
      for (const listener of this.listeners) listener();
    };
    const fail = (message: string) => {
      if (this.navigation) this.navigation.error = message;
      changed();
    };
    guest.on('did-start-navigation', (_event, url, inPlace, mainFrame) => {
      if (!mainFrame || inPlace || url.startsWith('about:blank')) return;
      this.navigation = { targets: new Set([url]), loaded: false };
      if (!allowed(url)) this.navigation.error = '浏览器拒绝了该地址。';
      changed();
    });
    guest.on('will-redirect', (_event, url, _inPlace, mainFrame) => {
      if (!mainFrame) return;
      this.navigation?.targets.add(url);
      if (!allowed(url)) fail('网页重定向到了不允许的地址。');
    });
    guest.on('did-navigate', (_event, _url, status) => {
      if (status >= 400) fail(`网页加载失败：HTTP ${status}。`);
    });
    guest.on('did-fail-load', (_event, code, description, url, mainFrame) => {
      if (!mainFrame || !this.navigation?.targets.has(url)) return;
      fail(`网页加载失败：${description} (${code})。`);
    });
    guest.on('did-finish-load', () => {
      if (this.navigation) this.navigation.loaded = true;
      changed();
    });
    guest.on('render-process-gone', () => fail('浏览器页面进程已停止。'));
    guest.once('destroyed', () => {
      this.closed = true;
      changed();
    });
  }

  observe(url: string, signal: AbortSignal): Promise<BrowserLoaded> {
    return new Promise((resolve, reject) => {
      const finish = (result?: BrowserLoaded, error?: Error) => {
        this.listeners.delete(check);
        signal.removeEventListener('abort', abort);
        if (error) reject(error);
        else resolve(result!);
      };
      const abort = () =>
        finish(undefined, new Error('等待浏览器加载已取消或超时；页面可能已开始导航。'));
      const check = () => {
        if (signal.aborted) return abort();
        if (this.closed || this.guest.isDestroyed())
          return finish(undefined, new Error('浏览器标签已关闭。'));
        const state = this.navigation;
        if (!state) return;
        if (!state.targets.has(url))
          return finish(undefined, new Error('浏览器已导航到其他地址，无法确认本次打开结果。'));
        if (state.error) return finish(undefined, new Error(state.error));
        if (state.loaded) {
          const current = this.guest.getURL();
          if (!this.allowed(current))
            return finish(undefined, new Error('浏览器当前地址不被允许。'));
          finish({ status: 'loaded', url: current, title: this.guest.getTitle().slice(0, 1000) });
        }
      };
      this.listeners.add(check);
      signal.addEventListener('abort', abort, { once: true });
      check();
    });
  }
}
