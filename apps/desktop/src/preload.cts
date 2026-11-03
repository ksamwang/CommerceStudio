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
    pendingFiles: () => ipcRenderer.invoke('commerce:browser:pending-files'),
    chooseFiles: (id, accept) =>
      ipcRenderer.invoke('commerce:browser:choose-files', { id, accept }),
    onFilesChanged: (listener) => {
      const receive = () => listener();
      ipcRenderer.on('commerce:browser:files-changed', receive);
      return () => {
        ipcRenderer.removeListener('commerce:browser:files-changed', receive);
      };
    },
    external: (command) => ipcRenderer.invoke('commerce:browser:external', command),
    observe: (request) => ipcRenderer.invoke('commerce:browser:observe', request),
    execute: (request) => ipcRenderer.invoke('commerce:browser:execute', request),
    describe: (leases) => ipcRenderer.invoke('commerce:browser:describe', leases),
    takeover: (lease, paused) => ipcRenderer.invoke('commerce:browser:takeover', { lease, paused }),
    onTakeover: (listener) => {
      const receive = (_event: unknown, state: unknown) => {
        if (
          state &&
          typeof state === 'object' &&
          'lease' in state &&
          typeof state.lease === 'string' &&
          'paused' in state &&
          typeof state.paused === 'boolean'
        )
          listener({ lease: state.lease, paused: state.paused });
      };
      ipcRenderer.on('commerce:browser:takeover-changed', receive);
      return () => {
        ipcRenderer.removeListener('commerce:browser:takeover-changed', receive);
      };
    },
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
    importSkill: (request) => ipcRenderer.invoke('commerce:skill:import', request),
    openSkillDirectory: (request) => ipcRenderer.invoke('commerce:skill:directory', request),
    chooseSkillIcon: (request) => ipcRenderer.invoke('commerce:skill:icon', request),
  } satisfies DesktopBridge);
  // Public compatibility bridge consumed by Harness's native workspace picker.
  contextBridge.exposeInMainWorld('__DSH_DIRECTORY_PICKER__', {
    pick: async () => (await ipcRenderer.invoke('commerce:directory:pick'))?.path ?? null,
  });
}
