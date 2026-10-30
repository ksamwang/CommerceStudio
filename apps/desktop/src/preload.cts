import electron = require('electron');
import type { DesktopBridge } from '@commerce/contracts';
const { contextBridge, ipcRenderer } = electron;

if (process.isMainFrame) {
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
