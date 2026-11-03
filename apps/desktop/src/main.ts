import { app, BrowserWindow, dialog, ipcMain, shell, nativeImage } from 'electron';
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { dirname, delimiter, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { DesktopSelection } from '@commerce/contracts';
import { DesktopBrowserGuests } from './browser-guests.js';
import { BrowserFiles } from './browser-files.js';
import { ExtensionBrowser } from './extension-browser.js';

const require = createRequire(import.meta.url);
const root = app.isPackaged
  ? app.getAppPath()
  : fileURLToPath(new URL('../../../', import.meta.url));
const runtimeDir = join(process.resourcesPath, 'runtime');
const stateDir = resolve(
  process.env.COMMERCE_HARNESS_HOME ??
    (app.isPackaged ? join(app.getPath('appData'), 'CommerceStudio') : join(root, '.harness')),
);
mkdirSync(join(stateDir, 'electron'), { recursive: true });
app.setPath('userData', join(stateDir, 'electron'));
app.setName('CommerceStudio');
app.setAppUserModelId('commercestudio.desktop');
const primaryInstance = app.requestSingleInstanceLock();
let window: BrowserWindow | undefined;
let host: ChildProcess | undefined;
let origin = '';
let stopping = false;
let stopped = false;
let externalBrowser: ExtensionBrowser | undefined;
if (!primaryInstance) {
  stopped = true;
  app.quit();
}
let corePid: number | undefined;
const selections = new Map<string, DesktopSelection>();
const skillRequests = new Map<
  string,
  {
    resolve: (value: { id?: string; path?: string }) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }
>();
function requestSkill(
  action: 'import' | 'directory' | 'icon',
  view: {
    workspaceId: string | null;
    id?: string;
    revision?: string;
    iconRevision?: string | null;
  },
  source?: string,
) {
  return new Promise<{ id?: string; path?: string }>((resolve, reject) => {
    if (!host?.connected) {
      reject(new Error('本地服务未连接。'));
      return;
    }
    const id = randomUUID();
    const timer = setTimeout(() => {
      skillRequests.delete(id);
      reject(new Error('技能操作超时，请检查当前状态后再试。'));
    }, 30000);
    skillRequests.set(id, { resolve, reject, timer });
    host.send({ type: 'commerce-skill', id, action, view, source });
  });
}

const redact = (value: string) => value.replace(/([?&]token=)[^\s&]+/g, '$1[redacted]');
async function startHost(): Promise<string> {
  const node = app.isPackaged ? join(runtimeDir, 'node.exe') : process.env.COMMERCE_NODE_BIN;
  if (!node) throw new Error('请通过 pnpm start 启动桌面应用。');
  const entry = app.isPackaged
    ? join(dirname(require.resolve('@commerce/app/package.json')), 'dist/desktop-host.js')
    : join(root, 'apps/commerce/dist/desktop-host.js');
  host = fork(entry, [], {
    execPath: node,
    cwd: app.isPackaged ? stateDir : root,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...process.env,
      ...(app.isPackaged
        ? {
            COMMERCE_HARNESS_HOME: stateDir,
            COMMERCE_DATA_DIR: process.env.COMMERCE_DATA_DIR ?? join(stateDir, 'application-data'),
            COMMERCE_CORE_BIN: join(runtimeDir, 'commerce-rpc.exe'),
            PATH: runtimeDir + delimiter + (process.env.PATH ?? ''),
            npm_config_manage_package_manager_versions: 'false',
          }
        : {}),
      COMMERCE_DOCUMENTS_DIR: process.env.COMMERCE_DOCUMENTS_DIR ?? app.getPath('documents'),
      DSH_TELEMETRY_DISABLED: '1',
    },
  });
  const child = host;
  // Never forward the Host's authenticated launch URL to a terminal or log.
  child.stdout?.resume();
  child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(redact(chunk.toString())));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Harness 启动超时。')), 45_000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (!stopping) {
        reject(new Error(`Harness 已退出 (${code})。`));
        if (window) {
          dialog.showErrorBox('CommerceStudio', '本地服务已停止，请重新启动应用。');
          app.exit(1);
        }
      }
    });
    child.on('message', (message: unknown) => {
      if (
        message &&
        typeof message === 'object' &&
        'type' in message &&
        message.type === 'commerce-skill-result' &&
        'id' in message &&
        typeof message.id === 'string'
      ) {
        const waiter = skillRequests.get(message.id);
        if (waiter) {
          skillRequests.delete(message.id);
          clearTimeout(waiter.timer);
          if ('error' in message && typeof message.error === 'string')
            waiter.reject(new Error(message.error));
          else if ('result' in message && message.result && typeof message.result === 'object')
            waiter.resolve(message.result);
          else waiter.reject(new Error('无效的技能操作结果。'));
        }
        return;
      }
      if (
        typeof message !== 'object' ||
        message === null ||
        !('type' in message) ||
        message.type !== 'ready' ||
        !('url' in message) ||
        typeof message.url !== 'string'
      )
        return;
      const url = new URL(message.url);
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
        clearTimeout(timer);
        reject(new Error('无效的本地 Host 地址。'));
        return;
      }
      if ('corePid' in message && typeof message.corePid === 'number') corePid = message.corePid;
      clearTimeout(timer);
      origin = url.origin;
      resolve(url.href);
    });
  });
}

async function stopHost(): Promise<void> {
  const child = host;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
    }, 8000);
    child.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
    if (child.connected) child.send({ type: 'shutdown' });
    else child.kill();
  });
}

function registerDesktopIpc(browser: DesktopBrowserGuests) {
  const handle = (channel: string, action: (argument: unknown) => unknown) => {
    ipcMain.handle(channel, (event, argument: unknown) => {
      if (
        !window ||
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        new URL(event.senderFrame.url).origin !== origin
      )
        throw new Error('Untrusted desktop IPC sender.');
      return action(argument);
    });
  };
  let picker: Promise<DesktopSelection | null> | undefined;
  let pickerKind: DesktopSelection['kind'] | undefined;
  const pick = (kind: DesktopSelection['kind']) => {
    if (picker) {
      if (kind !== pickerKind) throw new Error('请先完成当前文件选择。');
      return picker;
    }
    pickerKind = kind;
    picker = (async () => {
      const result = await dialog.showOpenDialog(window!, {
        properties: kind === 'directory' ? ['openDirectory', 'createDirectory'] : ['openFile'],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      const path = await realpath(result.filePaths[0]);
      const selection = { id: randomUUID(), path, kind };
      selections.set(selection.id, selection);
      return selection;
    })().finally(() => {
      picker = undefined;
      pickerKind = undefined;
    });
    return picker;
  };
  const selected = async (id: unknown) => {
    const entry = typeof id === 'string' ? selections.get(id) : undefined;
    if (!entry) throw new Error('请先选择本地文件或目录。');
    if ((await realpath(entry.path)) !== entry.path)
      throw new Error('本地路径已改变，请重新选择。');
    await stat(entry.path);
    return entry;
  };
  handle('commerce:file:pick', () => pick('file'));
  const skillView = (
    value: unknown,
  ): { workspaceId: string | null; id?: string; kind?: 'file' | 'directory' } => {
    if (
      !value ||
      typeof value !== 'object' ||
      !('workspaceId' in value) ||
      (value.workspaceId !== null && typeof value.workspaceId !== 'string')
    )
      throw new Error('无效的技能操作。');
    return {
      workspaceId: value.workspaceId,
      ...('id' in value && typeof value.id === 'string' ? { id: value.id } : {}),
      ...('kind' in value && (value.kind === 'file' || value.kind === 'directory')
        ? { kind: value.kind }
        : {}),
    };
  };
  handle('commerce:skill:import', async (value) => {
    const view = skillView(value);
    if (!view.kind) throw new Error('请选择技能文件或目录。');
    const entry = await pick(view.kind);
    if (!entry) return null;
    const result = await requestSkill('import', { workspaceId: view.workspaceId }, entry.path);
    if (!result.id) throw new Error('技能导入未返回结果。');
    return { id: result.id };
  });
  handle('commerce:skill:directory', async (value) => {
    const view = skillView(value);
    if (!view.id) throw new Error('请选择技能。');
    const result = await requestSkill('directory', view);
    if (!result.path) throw new Error('技能目录不可用。');
    const error = await shell.openPath(result.path);
    if (error) throw new Error(error);
  });
  handle('commerce:skill:icon', async (value) => {
    const view = skillView(value);
    if (
      !view.id ||
      !value ||
      typeof value !== 'object' ||
      !('revision' in value) ||
      typeof value.revision !== 'string' ||
      !('iconRevision' in value) ||
      (value.iconRevision !== null && typeof value.iconRevision !== 'string')
    )
      throw new Error('无效的技能图标操作。');
    const result = await dialog.showOpenDialog(window!, {
      title: '选择技能图标',
      properties: ['openFile'],
      filters: [{ name: '技能图标', extensions: ['svg', 'png', 'webp'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const source = await realpath(result.filePaths[0]);
    if (!source.toLowerCase().endsWith('.svg') && nativeImage.createFromPath(source).isEmpty())
      throw new Error('无法读取这张图片，请选择有效的 PNG 或 WebP 图标。');
    return requestSkill(
      'icon',
      {
        workspaceId: view.workspaceId,
        id: view.id,
        revision: value.revision,
        iconRevision: value.iconRevision,
      },
      source,
    );
  });
  handle('commerce:browser:acquire', (workspace) =>
    browser.acquire(window!.webContents, workspace),
  );
  handle('commerce:browser:release', (lease) => browser.release(window!.webContents, lease));
  handle('commerce:browser:observe', (request) => browser.observe(window!.webContents, request));
  handle('commerce:browser:execute', (request) => browser.execute(window!.webContents, request));
  handle('commerce:browser:external', (request) => externalBrowser!.dispatch(request));
  handle('commerce:browser:pending-files', () => BrowserFiles.pending(window!.webContents));
  handle('commerce:browser:choose-files', (request) =>
    BrowserFiles.choose(window!.webContents, request),
  );
  handle('commerce:browser:describe', (leases) => browser.describe(window!.webContents, leases));
  handle('commerce:browser:takeover', (request) => browser.takeover(window!.webContents, request));
  handle('commerce:browser:cancel-observation', (id) => {
    browser.cancelObservation(window!.webContents, id);
    if (typeof id === 'string') externalBrowser?.cancel(id);
  });
  handle('commerce:directory:pick', () => pick('directory'));
  handle('commerce:path:reveal', async (id) => shell.showItemInFolder((await selected(id)).path));
  handle('commerce:directory:open', async (id) => {
    const entry = await selected(id);
    if (entry.kind !== 'directory' || !(await stat(entry.path)).isDirectory())
      throw new Error('请选择目录。');
    const error = await shell.openPath(entry.path);
    if (error) throw new Error(error);
  });
}

app.on('before-quit', (event) => {
  if (stopped) return;
  event.preventDefault();
  if (stopping) return;
  stopping = true;
  void Promise.all([stopHost(), externalBrowser?.close()]).finally(() => {
    stopped = true;
    app.quit();
  });
});
app.on('window-all-closed', () => app.quit());
app.on('second-instance', () => {
  if (window?.isMinimized()) window.restore();
  window?.show();
  window?.focus();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => app.quit());

export const desktopReady = !primaryInstance
  ? Promise.resolve(undefined)
  : app
      .whenReady()
      .then(async () => {
        const url = await startHost();
        if (stopping) return;
        console.log('[CommerceStudio] Desktop Host ready.');
        window = new BrowserWindow({
          title: 'CommerceStudio',
          icon: join(
            app.isPackaged ? process.resourcesPath : join(root, 'assets'),
            'brand/commerce-studio-app-icon.png',
          ),
          width: 1360,
          height: 900,
          minWidth: 1000,
          minHeight: 680,
          show: false,
          backgroundColor: '#fafafa',
          webPreferences: {
            preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webviewTag: true,
            backgroundThrottling: false,
          },
        });
        window.removeMenu();
        window.webContents.on('did-fail-load', (_event, code, description) =>
          console.error(`[CommerceStudio] Renderer load failed (${code}): ${description}`),
        );
        window.webContents.on('render-process-gone', (_event, details) =>
          console.error(`[CommerceStudio] Renderer stopped: ${details.reason}`),
        );
        // Harness copy actions use navigator.clipboard. Grant writes only to the
        // application main frame; clipboard reads and guest permissions stay denied.
        const canWriteClipboard = (
          contents: Electron.WebContents | null,
          permission: string,
          isMainFrame: boolean,
          requestingUrl: string,
        ) => {
          if (
            !window ||
            contents !== window.webContents ||
            permission !== 'clipboard-sanitized-write' ||
            !isMainFrame
          )
            return false;
          try {
            return (
              new URL(requestingUrl).origin === origin &&
              new URL(contents.getURL()).origin === origin
            );
          } catch {
            return false;
          }
        };
        window.webContents.session.setPermissionRequestHandler(
          (contents, permission, callback, details) =>
            callback(
              canWriteClipboard(contents, permission, details.isMainFrame, details.requestingUrl),
            ),
        );
        window.webContents.session.setPermissionCheckHandler(
          (contents, permission, requestingOrigin, details) =>
            canWriteClipboard(
              contents,
              permission,
              details.isMainFrame,
              details.requestingUrl ?? requestingOrigin,
            ),
        );
        const browser = new DesktopBrowserGuests(() => origin);
        browser.bind(window);
        externalBrowser = new ExtensionBrowser(window.webContents, () => origin);
        await externalBrowser.transport.listen();
        window.webContents.setWindowOpenHandler(({ url }) => {
          if (browser.allowedNavigation(url)) void shell.openExternal(url).catch(console.error);
          return { action: 'deny' };
        });
        window.webContents.on('will-navigate', (event, target) => {
          if (new URL(target).origin !== origin) event.preventDefault();
        });
        window.webContents.on('page-title-updated', (event) => {
          event.preventDefault();
          window?.setTitle('CommerceStudio');
        });
        registerDesktopIpc(browser);
        window.show();
        await window.loadURL(url);
        window.show();
        window.focus();
        console.log('[CommerceStudio] Desktop window loaded.');
        return { window, hostPid: host!.pid!, corePid: corePid! };
      })
      .catch(async (error: unknown) => {
        stopping = true;
        await stopHost();
        dialog.showErrorBox(
          'CommerceStudio 启动失败',
          redact(error instanceof Error ? error.message : String(error)),
        );
        app.exit(1);
      });
