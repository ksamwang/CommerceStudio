import electron = require('electron');
import type { DesktopBridge } from '@commerce/contracts';
import type { BrowserObservationBridge } from '@commerce/app/browser-protocol';
import type {
  DesktopBrowserBridge,
  DesktopBrowserLeaseId,
} from '@deepseek-ai/dsh-client-ui-sidebar-browser/types';
const { contextBridge, ipcRenderer } = electron;

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('commerceBrowserNavigation', {
    observe: (request) => ipcRenderer.invoke('commerce:browser:observe', request),
    cancel: (id) => ipcRenderer.invoke('commerce:browser:cancel-observation', id),
  } satisfies BrowserObservationBridge);
  const listeners = new Map<DesktopBrowserLeaseId, Set<(url: string) => void>>();
  ipcRenderer.on('commerce:browser:open-requested', (_event, request: unknown) => {
    if (
      typeof request !== 'object' ||
      request === null ||
      !('lease' in request) ||
      !('url' in request) ||
      typeof request.lease !== 'string' ||
      typeof request.url !== 'string'
    )
      return;
    for (const listener of listeners.get(request.lease as DesktopBrowserLeaseId) ?? []) {
      try {
        listener(request.url);
      } catch (error) {
        console.error('Browser tab link failed', error);
      }
    }
  });
  contextBridge.exposeInMainWorld('dshDesktop', {
    protocolVersion: 1,
    browser: {
      acquire: (workspace) => ipcRenderer.invoke('commerce:browser:acquire', workspace),
      release: (lease) => ipcRenderer.invoke('commerce:browser:release', lease),
      onOpenRequested: (lease, listener) => {
        let callbacks = listeners.get(lease);
        if (!callbacks) {
          callbacks = new Set();
          listeners.set(lease, callbacks);
        }
        callbacks.add(listener);
        return () => {
          callbacks.delete(listener);
          if (callbacks.size === 0) listeners.delete(lease);
        };
      },
    } satisfies DesktopBrowserBridge,
  });
  contextBridge.exposeInMainWorld('commerceDesktop', {
    version: 1,
    chooseFile: () => ipcRenderer.invoke('commerce:file:pick'),
    chooseDirectory: () => ipcRenderer.invoke('commerce:directory:pick'),
    reveal: (id: string) => ipcRenderer.invoke('commerce:path:reveal', id),
    openDirectory: (id: string) => ipcRenderer.invoke('commerce:directory:open', id),
  } satisfies DesktopBridge);
  // Public compatibility bridge consumed by Harness's native workspace picker.
  contextBridge.exposeInMainWorld('__DSH_DIRECTORY_PICKER__', {
    pick: async () => (await ipcRenderer.invoke('commerce:directory:pick'))?.path ?? null,
  });
}
