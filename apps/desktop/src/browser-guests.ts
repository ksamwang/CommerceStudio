/** Adapted from DeepSeek Harness desktop/browser-guests.ts (MIT); see THIRD_PARTY_NOTICES.md. */
import { randomUUID } from 'node:crypto';
import { normalize } from 'node:path';
import { session, type BrowserWindow, type Session, type WebContents } from 'electron';
import type {
  DesktopBrowserLeaseId,
  DesktopBrowserOpenRequest,
  DesktopBrowserReservation,
} from '@deepseek-ai/dsh-client-ui-sidebar-browser/types';
import {
  browserObservationSchema,
  browserUrl,
  browserExecutionSchema,
  type BrowserSuccess,
  type BrowserLoaded,
} from '@commerce/app/browser-protocol';
import { BrowserNavigation } from './browser-navigation.js';
import { BrowserAutomation } from './browser-automation.js';
import { BrowserFiles } from './browser-files.js';

interface GuestLease {
  readonly owner: WebContents;
  readonly partition: string;
  attached: boolean;
  guest?: WebContents;
  automation?: BrowserAutomation;
  readonly ready: Promise<BrowserNavigation>;
  resolveNavigation(navigation: BrowserNavigation): void;
}

/** Own every browser guest in the main process; partitions never contain Harness credentials. */
export class DesktopBrowserGuests {
  private readonly partitions = new Map<string, string>();
  private readonly leases = new Map<DesktopBrowserLeaseId, GuestLease>();
  private readonly observations = new Map<
    string,
    { owner: WebContents; lease: DesktopBrowserLeaseId; abort: AbortController }
  >();

  constructor(private readonly hostOrigin: () => string) {}

  acquire(owner: WebContents, workspace: unknown): DesktopBrowserReservation {
    if (typeof workspace !== 'string' || workspace.length === 0 || workspace.length > 4096)
      throw new Error('Browser requires a workspace identity.');
    const key = workspace.startsWith('cwd:')
      ? `cwd:${process.platform === 'win32' ? normalize(workspace.slice(4)).toLowerCase() : normalize(workspace.slice(4))}`
      : workspace;
    let partition = this.partitions.get(key);
    if (!partition) {
      // No persist: prefix: cookies and site storage last only for this application run.
      partition = `commerce-browser-${randomUUID()}`;
      this.configureSession(session.fromPartition(partition));
      this.partitions.set(key, partition);
    }
    const lease = randomUUID() as DesktopBrowserLeaseId;
    const ready = Promise.withResolvers<BrowserNavigation>();
    this.leases.set(lease, {
      owner,
      partition,
      attached: false,
      ready: ready.promise,
      resolveNavigation: ready.resolve,
    });
    return { lease, partition };
  }

  async release(owner: WebContents, id: unknown): Promise<void> {
    if (typeof id !== 'string') throw new Error('Invalid browser lease.');
    const key = id as DesktopBrowserLeaseId;
    const lease = this.leases.get(key);
    if (!lease) return;
    if (lease.owner !== owner) throw new Error('Browser belongs to another window.');
    this.leases.delete(key);
    for (const observation of this.observations.values())
      if (observation.lease === key) observation.abort.abort();
    if (lease.guest && !lease.guest.isDestroyed()) {
      const destroyed = new Promise<void>((done) => lease.guest!.once('destroyed', done));
      lease.guest.close({ waitForBeforeUnload: false });
      await destroyed;
    }
  }

  bind(window: BrowserWindow): void {
    const owner = window.webContents;
    owner.on('will-attach-webview', (event, preferences, params) => {
      const id = params.src?.startsWith('about:blank#')
        ? params.src.slice('about:blank#'.length)
        : '';
      const lease = this.leases.get(id as DesktopBrowserLeaseId);
      if (
        !lease ||
        lease.owner !== owner ||
        lease.attached ||
        params.partition !== lease.partition
      ) {
        event.preventDefault();
        return;
      }
      lease.attached = true;
      // Discard every renderer-supplied privilege, preload and policy override.
      // Retain only Electron's popup dispatch flag, then deny native windows below.
      for (const key of Object.keys(preferences))
        if (key !== 'disablePopups') Reflect.deleteProperty(preferences, key);
      Object.assign(preferences, {
        partition: lease.partition,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        plugins: false,
        navigateOnDragDrop: false,
        disableDialogs: false,
        devTools: false,
      });
      params.httpreferrer = '';
    });
    owner.on('did-attach-webview', (_event, guest) => {
      const navigation = new BrowserNavigation(guest, (url) => this.allowedNavigation(url));
      let attachedLease: DesktopBrowserLeaseId | undefined;
      const automation = new BrowserAutomation(
        guest,
        (url) => this.allowedNavigation(url),
        async () => {
          if (owner.isDestroyed() || !attachedLease) return false;
          return owner.executeJavaScript(
            `document.activeElement?.tagName === 'WEBVIEW' && document.activeElement?.getAttribute('name') === ${JSON.stringify(attachedLease)}`,
          );
        },
        (paused) => {
          if (attachedLease && !owner.isDestroyed())
            owner.send('commerce:browser:takeover-changed', { lease: attachedLease, paused });
        },
        new BrowserFiles(guest),
      );
      // Attach Page/Network before the placeholder is navigated to a real site.
      // This also lets the Agent handle JavaScript dialogs raised during loading.
      const prepared = automation.prepare();
      prepared.catch(() => {});
      guest.once('dom-ready', () => {
        const url = guest.getURL();
        const id = (
          url.startsWith('about:blank#') ? url.slice('about:blank#'.length) : ''
        ) as DesktopBrowserLeaseId;
        const lease = this.leases.get(id);
        if (!lease || lease.owner !== owner || lease.guest) {
          guest.close({ waitForBeforeUnload: false });
          return;
        }
        lease.guest = guest;
        lease.automation = automation;
        attachedLease = id;
        void prepared
          .then(() => lease.resolveNavigation(navigation))
          .catch(() => {
            if (!guest.isDestroyed()) guest.close({ waitForBeforeUnload: false });
          });
        guest.once('destroyed', () => this.leases.delete(id));
      });
      guest.setWindowOpenHandler(({ url, postBody }) => {
        const lease = attachedLease && this.leases.get(attachedLease);
        if (
          attachedLease &&
          lease &&
          lease.guest === guest &&
          lease.owner === owner &&
          !owner.isDestroyed() &&
          postBody === undefined &&
          this.allowedNavigation(url)
        ) {
          const request: DesktopBrowserOpenRequest = {
            lease: attachedLease,
            url: new URL(url).href,
          };
          owner.send('commerce:browser:open-requested', request);
        }
        return { action: 'deny' };
      });
      guest.on('will-frame-navigate', (event) => {
        if (event.isMainFrame && !this.allowedNavigation(event.url)) event.preventDefault();
      });
      guest.on('will-redirect', (event, url, _inPlace, mainFrame) => {
        if (mainFrame && !this.allowedNavigation(url)) event.preventDefault();
      });
      guest.on('will-attach-webview', (event) => event.preventDefault());
      guest.on('login', (event, _details, _authInfo, callback) => {
        event.preventDefault();
        callback();
      });
    });
    const releaseAll = () => {
      for (const [id, lease] of this.leases)
        if (lease.owner === owner) void this.release(owner, id).catch(console.error);
    };
    owner.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) releaseAll();
    });
    owner.on('render-process-gone', releaseAll);
    owner.once('destroyed', releaseAll);
  }

  async observe(owner: WebContents, value: unknown): Promise<BrowserLoaded> {
    const request = browserObservationSchema.parse(value);
    const url = browserUrl(request.url, this.hostOrigin());
    const leaseId = request.lease as DesktopBrowserLeaseId;
    const lease = this.leases.get(leaseId);
    if (!lease || lease.owner !== owner) throw new Error('浏览器标签不属于当前窗口。');
    if (this.observations.has(request.id)) throw new Error('浏览器请求正在处理中。');
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20_000)]);
    this.observations.set(request.id, { owner, lease: leaseId, abort });
    let interrupted!: () => void;
    try {
      const navigation = await Promise.race([
        lease.ready,
        new Promise<never>((_resolve, reject) => {
          interrupted = () => reject(new Error('等待浏览器挂载已取消或超时。'));
          signal.addEventListener('abort', interrupted, { once: true });
          if (signal.aborted) interrupted();
        }),
      ]);
      return await navigation.observe(url, signal);
    } finally {
      signal.removeEventListener('abort', interrupted);
      this.observations.delete(request.id);
    }
  }

  cancelObservation(owner: WebContents, id: unknown): void {
    if (typeof id !== 'string') throw new Error('无效的浏览器请求。');
    const observation = this.observations.get(id);
    if (observation?.owner === owner) observation.abort.abort();
  }

  describe(owner: WebContents, value: unknown) {
    if (!Array.isArray(value) || value.length > 100 || !value.every((id) => typeof id === 'string'))
      throw new Error('无效的标签列表。');
    return value.map((id) => {
      const lease = this.leases.get(id as DesktopBrowserLeaseId);
      if (!lease || lease.owner !== owner) throw new Error('浏览器标签不属于当前窗口。');
      return {
        lease: id,
        url: lease.guest?.getURL() ?? '',
        title: lease.guest?.getTitle() ?? '',
        paused: lease.automation?.isPaused ?? false,
      };
    });
  }

  takeover(owner: WebContents, value: unknown): void {
    if (
      !value ||
      typeof value !== 'object' ||
      !('lease' in value) ||
      typeof value.lease !== 'string' ||
      !('paused' in value) ||
      typeof value.paused !== 'boolean'
    )
      throw new Error('无效的接管请求。');
    const lease = this.leases.get(value.lease as DesktopBrowserLeaseId);
    if (!lease || lease.owner !== owner || !lease.automation)
      throw new Error('浏览器标签不属于当前窗口或尚未挂载。');
    lease.automation.takeover(value.paused);
    if (value.paused)
      for (const pending of this.observations.values())
        if (pending.lease === value.lease) pending.abort.abort();
  }

  async execute(owner: WebContents, value: unknown): Promise<BrowserSuccess> {
    const request = browserExecutionSchema.parse(value);
    const leaseId = request.lease as DesktopBrowserLeaseId;
    const lease = this.leases.get(leaseId);
    if (!lease || lease.owner !== owner || !lease.automation)
      throw new Error('浏览器标签不属于当前窗口或尚未挂载。');
    if (this.observations.has(request.id)) throw new Error('浏览器请求正在处理中。');
    if (request.action.action === 'navigate') browserUrl(request.action.url, this.hostOrigin());
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20_000)]);
    this.observations.set(request.id, { owner, lease: leaseId, abort });
    try {
      const result = await lease.automation.execute(request.action, signal);
      return {
        status: 'ok',
        tabId: 'tabId' in request.action ? (request.action.tabId ?? leaseId) : leaseId,
        data: JSON.stringify(result.data),
        ...(result.png ? { png: result.png } : {}),
        ...(result.image ? { image: result.image } : {}),
      };
    } finally {
      this.observations.delete(request.id);
    }
  }

  allowedNavigation(value: string): boolean {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !this.isApplicationHost(url)
    );
  }

  private configureSession(browserSession: Session): void {
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    browserSession.setPermissionCheckHandler(() => false);
    browserSession.setDevicePermissionHandler(() => false);
    browserSession.setDisplayMediaRequestHandler((_request, callback) => callback({}));
    browserSession.on('will-download', (event, item, contents) => {
      const lease = [...this.leases.values()].find((lease) => lease.guest === contents);
      if (lease?.automation) lease.automation.acceptDownload(event, item);
      else event.preventDefault();
    });
    browserSession.webRequest.onBeforeRequest((details, callback) => {
      if (!URL.canParse(details.url)) return callback({ cancel: true });
      const url = new URL(details.url);
      const network = ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol);
      const inert = ['about:', 'data:', 'blob:'].includes(url.protocol);
      callback({
        cancel: network
          ? Boolean(url.username || url.password || this.isApplicationHost(url))
          : !inert || (details.resourceType === 'mainFrame' && url.protocol !== 'about:'),
      });
    });
  }

  private isApplicationHost(url: URL): boolean {
    const value = this.hostOrigin();
    if (!value) return true;
    const host = new URL(value);
    return (
      url.port === host.port &&
      (url.hostname === host.hostname || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    );
  }
}
