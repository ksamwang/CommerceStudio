import { EventEmitter } from 'node:events';
import { nativeImage, type WebContents } from 'electron';
import { BrowserAutomation } from './browser-automation.js';
import { BrowserFiles } from './browser-files.js';
import type { BrowserPage } from './browser-page.js';
import {
  ExtensionTransport,
  type ExtensionConnection,
  type ChromeTab,
} from './extension-transport.js';
import {
  browserCommandSchema,
  browserUrl,
  type BrowserAction,
  type BrowserLoaded,
  type BrowserSuccess,
} from '@commerce/app/browser-protocol';

class ExtensionPage extends EventEmitter implements BrowserPage {
  readonly debugger = Object.assign(new EventEmitter(), {
    isAttached: () => this.attached,
    attach: async (_version: string) => {
      await this.rpc('attach');
      this.attached = true;
    },
    sendCommand: (method: string, params: object = {}, session?: string) =>
      this.rpc('cdp', { method, params, sessionId: session }),
  });
  private attached = false;
  private destroyed = false;
  private loading = false;
  private frameId = '';
  mainStatus: number | undefined;
  constructor(
    readonly transport: ExtensionTransport,
    readonly connection: ExtensionConnection,
    public tab: ChromeTab,
  ) {
    super();
  }
  rpc(op: string, args: object = {}, signal?: AbortSignal) {
    return this.transport.request(this.connection, op, { tabId: this.tab.id, ...args }, signal);
  }
  event(event: any) {
    if (event.event === 'closed') {
      this.destroyed = true;
      this.emit('destroyed');
      return;
    }
    if (event.event === 'detach') {
      this.attached = false;
      this.debugger.emit('detach', {}, event.reason);
      return;
    }
    if (event.event === 'input') {
      if (event.kind === 'key') this.emit('before-input-event');
      else
        this.emit(
          'before-mouse-event',
          {},
          { type: event.kind === 'wheel' ? 'mouseWheel' : 'mouseDown' },
        );
      return;
    }
    if (event.event !== 'cdp') return;
    const { method, params = {}, sessionId = '' } = event;
    if (!sessionId) {
      if (method === 'Page.frameNavigated' && !params.frame.parentId) {
        this.frameId = params.frame.id;
        this.tab.url = params.frame.url;
        this.emit('did-navigate', {}, this.tab.url, 200);
      }
      if (method === 'Page.frameStartedLoading' && params.frameId === this.frameId) {
        this.loading = true;
        this.emit('did-start-navigation', {}, this.tab.url, false, true);
      }
      if (method === 'Page.navigatedWithinDocument' && params.frameId === this.frameId) {
        this.tab.url = params.url;
        this.emit('did-navigate-in-page');
      }
      if (
        method === 'Page.loadEventFired' ||
        (method === 'Page.frameStoppedLoading' && params.frameId === this.frameId)
      )
        this.loading = false;
      if (
        method === 'Network.responseReceived' &&
        params.type === 'Document' &&
        params.frameId === this.frameId
      ) {
        this.mainStatus = params.response.status;
        this.emit('did-navigate', {}, params.response.url, params.response.status);
      }
    }
    this.debugger.emit('message', {}, method, params, sessionId);
  }
  destroy() {
    if (!this.destroyed) {
      this.destroyed = true;
      this.emit('destroyed');
      this.debugger.emit('detach');
    }
  }
  getURL() {
    return this.tab.url;
  }
  getTitle() {
    return this.tab.title;
  }
  getOSProcessId() {
    return undefined;
  }
  isDestroyed() {
    return this.destroyed;
  }
  isLoadingMainFrame() {
    return this.loading;
  }
  focus() {
    /* Target selection is explicit in browser_focus, not a side effect of text input. */
  }
  isFocused() {
    return this.tab.active;
  }
  stop() {
    this.loading = false;
    void this.debugger.sendCommand('Page.stopLoading').catch(() => {});
  }
  async loadURL(url: string) {
    this.mainStatus = undefined;
    this.loading = true;
    const result = await this.debugger.sendCommand('Page.navigate', { url });
    if (result.errorText) {
      this.loading = false;
      throw new Error(result.errorText);
    }
    this.frameId = result.frameId;
    this.tab.url = url;
  }
  async reload() {
    this.loading = true;
    await this.debugger.sendCommand('Page.reload');
  }
  private async history(delta: number, execute: boolean) {
    const state = await this.debugger.sendCommand('Page.getNavigationHistory');
    const entry = state.entries[state.currentIndex + delta];
    if (!execute) return Boolean(entry);
    if (!entry) throw new Error('没有可用的浏览历史。');
    this.loading = true;
    await this.debugger.sendCommand('Page.navigateToHistoryEntry', { entryId: entry.id });
    return true;
  }
  readonly navigationHistory = {
    canGoBack: () => this.history(-1, false),
    canGoForward: () => this.history(1, false),
    goBack: () => this.history(-1, true),
    goForward: () => this.history(1, true),
  };
  async capturePage() {
    const { data } = await this.debugger.sendCommand('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: false,
    });
    return nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
  }
  async refresh() {
    const tab = await this.rpc('tab');
    this.tab = { ...this.tab, ...tab };
    const state = await this.debugger.sendCommand('Page.getFrameTree');
    this.frameId = state.frameTree.frame.id;
    if (state.frameTree.frame.unreachableUrl) throw new Error('Chrome 页面加载失败。');
  }
}

type Binding = { connectionId: string; generation: string; tabId?: string };
type Record = { page: ExtensionPage; automation: BrowserAutomation };

/** Unified action dispatcher; the same automation engine runs on each page transport. */
export class ExtensionBrowser {
  readonly transport = new ExtensionTransport();
  private bindings = new Map<string, Binding>();
  private pages = new Map<string, Record>();
  private pending = new Map<string, { abort: AbortController; sessionId: string }>();
  private nativeFiles: BrowserFiles;
  constructor(
    private owner: WebContents,
    private hostOrigin: () => string,
  ) {
    this.nativeFiles = new BrowserFiles(owner);
    this.transport.on('event', (connection, event) => {
      const row = this.pages.get(this.key(connection, event.tabId));
      if (!row) return;
      if (event.event === 'paused') row.automation.takeover(Boolean(event.paused));
      else row.page.event(event);
      if (event.event === 'closed') this.pages.delete(this.key(connection, event.tabId));
    });
    this.transport.on('changed', () => {
      for (const row of this.pages.values()) {
        const tab = row.page.connection.tabs.find((tab) => tab.id === row.page.tab.id);
        if (tab) row.page.tab = { ...row.page.tab, ...tab };
      }
    });
    this.transport.on('disconnected', (connection: ExtensionConnection) => {
      for (const [key, row] of this.pages)
        if (row.page.connection === connection) {
          row.page.destroy();
          this.pages.delete(key);
        }
    });
  }
  private key(connection: ExtensionConnection, tabId: number) {
    return `chrome:${connection.id}:${connection.generation}:${tabId}`;
  }
  cancel(id: string) {
    this.pending.get(id)?.abort.abort();
  }
  async close() {
    await this.transport.close();
  }
  private allowed(url: string) {
    try {
      browserUrl(url, this.hostOrigin());
      return true;
    } catch {
      return false;
    }
  }
  private connection(binding: Binding) {
    const connection = this.transport.connections.get(binding.connectionId);
    if (!connection || connection.generation !== binding.generation)
      throw new Error(
        '所选用户浏览器已断开或重新连接，请 browser_connections 后 browser_use 重新选择；旧操作不会重放。',
      );
    return connection;
  }
  private async page(connection: ExtensionConnection, tab: ChromeTab) {
    const key = this.key(connection, tab.id);
    let row = this.pages.get(key);
    if (row) return row;
    const page = new ExtensionPage(this.transport, connection, tab);
    const automation = new BrowserAutomation(
      page,
      (url) => this.allowed(url),
      async () => {
        const tabs = await page.rpc('tabs');
        const current = tabs.find((item: ChromeTab) => item.id === tab.id);
        if (current) page.tab = current;
        if (!current?.active || !current?.focused) return false;
        const focused = await page.debugger.sendCommand('Runtime.evaluate', {
          expression: 'document.hasFocus()',
          returnByValue: true,
        });
        return focused.result?.value === true;
      },
      (paused) => {
        void page.rpc('takeover', { paused }).catch(() => {});
      },
      {
        pickUpload: (check) => this.nativeFiles.pickUpload(check),
        accept: (event) => event.preventDefault(),
        execute: async (op, downloadId, check) => {
          check();
          const result = await page.rpc('downloads', { op, downloadId });
          check();
          return result;
        },
      },
    );
    row = { page, automation };
    this.pages.set(key, row);
    if ((tab as ChromeTab & { paused?: boolean }).paused) automation.takeover(true);
    return row;
  }
  private success(tabId: string, data: object): BrowserSuccess {
    return { status: 'ok', tabId, data: JSON.stringify(data) };
  }
  async dispatch(
    value: unknown,
  ): Promise<{ handled: false } | { handled: true; result: BrowserSuccess | BrowserLoaded }> {
    const command = browserCommandSchema.parse(value);
    if (command.kind !== 'execute' && command.kind !== 'open')
      throw new Error('无效的浏览器执行请求。');
    const { sessionId, id } = command;
    const action = command.kind === 'execute' ? command.action : undefined;
    if (action?.action === 'connections') {
      const selected = this.bindings.get(sessionId);
      return {
        handled: true,
        result: this.success('none', {
          selected: selected
            ? {
                ...selected,
                stale:
                  this.transport.connections.get(selected.connectionId)?.generation !==
                  selected.generation,
              }
            : { connectionId: 'embedded', stale: false },
          connections: [
            {
              connectionId: 'embedded',
              name: 'CommerceStudio 内置浏览器',
              kind: 'embedded',
              connected: true,
            },
            ...[...this.transport.connections.values()].map((c) => ({
              connectionId: c.id,
              generation: c.generation,
              name: c.name,
              browser: c.browser,
              profileId: c.profileId,
              instanceId: c.instanceId,
              kind: 'extension',
              connected: true,
              tabs: c.tabs.length,
            })),
          ],
        }),
      };
    }
    if (action?.action === 'use') {
      for (const pending of this.pending.values())
        if (pending.sessionId === sessionId) pending.abort.abort();
      if (action.connectionId === 'embedded') this.bindings.delete(sessionId);
      else {
        const connection = this.transport.connections.get(action.connectionId);
        if (!connection) throw new Error('找不到该浏览器连接，请先 browser_connections。');
        this.bindings.set(sessionId, {
          connectionId: connection.id,
          generation: connection.generation,
        });
      }
      return {
        handled: true,
        result: this.success('none', {
          selected: this.bindings.get(sessionId) ?? { connectionId: 'embedded' },
        }),
      };
    }
    const binding = this.bindings.get(sessionId);
    if (!binding) return { handled: false };
    if (this.pending.has(id)) throw new Error('浏览器请求正在执行。');
    const connection = this.connection(binding);
    const abort = new AbortController();
    this.pending.set(id, { abort, sessionId });
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]);
    try {
      connection.tabs = await this.transport.request(connection, 'tabs', {}, signal);
      if (command.kind === 'open') {
        const tab = await this.transport.request(
          connection,
          'open',
          { url: 'about:blank', background: command.background === true },
          signal,
        );
        binding.tabId = this.key(connection, tab.id);
        const row = await this.page(connection, tab);
        await row.automation.prepare();
        await row.page.refresh();
        await row.page.loadURL(browserUrl(command.url, this.hostOrigin()));
        while (true) {
          signal.throwIfAborted();
          const current = await row.page.rpc('tab', {}, signal);
          row.page.tab = { ...row.page.tab, ...current };
          if (current.status === 'complete') break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        await row.page.refresh();
        browserUrl(row.page.getURL(), this.hostOrigin());
        if (row.page.mainStatus !== undefined && row.page.mainStatus >= 400)
          throw new Error(`浏览器加载失败：HTTP ${row.page.mainStatus}。`);
        return {
          handled: true,
          result: { status: 'loaded', url: row.page.getURL(), title: row.page.getTitle() },
        };
      }
      const task = command.action;
      if (task.action === 'tabs')
        return {
          handled: true,
          result: this.success(binding.tabId ?? 'none', {
            connectionId: connection.id,
            profileId: connection.profileId,
            instanceId: connection.instanceId,
            tabs: connection.tabs.map((tab) => ({
              ...tab,
              tabId: this.key(connection, tab.id),
              browserTabId: tab.id,
              paused:
                this.pages.get(this.key(connection, tab.id))?.automation.isPaused ??
                Boolean((tab as any).paused),
            })),
          }),
        };
      const tabId = 'tabId' in task && task.tabId ? task.tabId : binding.tabId;
      const tab = tabId
        ? connection.tabs.find((tab) => this.key(connection, tab.id) === tabId)
        : (connection.tabs.find((tab) => tab.active && (tab as any).focused) ?? connection.tabs[0]);
      if (!tab) throw new Error('标签已过期，请 browser_tabs 后重新选择。');
      binding.tabId = this.key(connection, tab.id);
      if (task.action === 'focus') {
        await this.transport.request(connection, 'focus', { tabId: tab.id }, signal);
        return { handled: true, result: this.success(binding.tabId, { focused: true }) };
      }
      if (task.action === 'close') {
        await this.transport.request(connection, 'close', { tabId: tab.id }, signal);
        delete binding.tabId;
        return { handled: true, result: this.success(tabId!, { closed: true }) };
      }
      // Site API requests and original-image reads do not dispatch native input.
      const backgroundApi =
        task.action === 'evaluate' ||
        task.action === 'image' ||
        (task.action === 'cdp' && task.op === 'result');
      if (!backgroundApi && (!tab.active || !(tab as any).focused))
        throw new Error('目标不是用户浏览器当前标签，请先 browser_focus。');
      const row = await this.page(connection, tab);
      await row.automation.prepare();
      // Resume Chromium's page lifecycle without activating the user's tab or
      // window. An attached debugger alone does not thaw an already frozen page.
      if (task.action === 'evaluate' && !tab.active) {
        signal.throwIfAborted();
        if (row.automation.isPaused || (tab as any).paused)
          throw new Error('用户已接管浏览器，请等待用户恢复 Agent 操作。');
        await row.page.rpc(
          'cdp',
          {
            method: 'Page.setWebLifecycleState',
            params: { state: 'active' },
          },
          signal,
        );
      }
      await row.page.refresh();
      const result = await row.automation.execute(
        { ...task, tabId: binding.tabId } as BrowserAction,
        signal,
      );
      signal.throwIfAborted();
      return {
        handled: true,
        result: {
          status: 'ok',
          tabId: binding.tabId,
          data: JSON.stringify({
            ...result.data,
            executor: 'extension',
            connectionId: connection.id,
            ...(task.action === 'capabilities'
              ? {
                  downloadsScope: 'browser-profile',
                  downloadsLocation: 'Chrome 设置中的下载目录',
                  traceScope: 'Chromium protocol events',
                }
              : {}),
          }),
          ...(result.png ? { png: result.png } : {}),
          ...(result.image ? { image: result.image } : {}),
        },
      };
    } finally {
      this.pending.delete(id);
    }
  }
}
