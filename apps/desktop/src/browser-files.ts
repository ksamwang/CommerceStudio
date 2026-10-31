import { BrowserWindow, dialog, shell, type DownloadItem, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { realpath, stat } from 'node:fs/promises';

/** User-selected files and a per-tab download directory; never accepts model-supplied paths. */
export class BrowserFiles {
  private directory: string | undefined;
  private downloads = new Map<
    string,
    { item: DownloadItem; name: string; path: string; state: string; bytes: number; total: number }
  >();
  constructor(private guest: WebContents) {
    guest.once('destroyed', () => {
      for (const record of this.downloads.values())
        if (record.state === 'progressing') record.item.cancel();
    });
  }
  private window() {
    const window = BrowserWindow.fromWebContents(this.guest.hostWebContents ?? this.guest);
    if (!window || window.isDestroyed()) throw new Error('所属桌面窗口已关闭。');
    return window;
  }
  async pickUpload(check: () => void) {
    check();
    const result = await dialog.showOpenDialog(this.window(), {
      title: '选择要上传到当前网页的文件',
      properties: ['openFile', 'multiSelections'],
    });
    check();
    if (result.canceled || !result.filePaths.length) return [];
    if (result.filePaths.length > 20) throw new Error('一次最多选择 20 个文件。');
    const files = [];
    for (const path of result.filePaths) {
      const actual = await realpath(path);
      check();
      const info = await stat(actual);
      check();
      if (!info.isFile()) throw new Error('只能上传用户选中的普通文件。');
      files.push({ path: actual, name: basename(actual), bytes: info.size });
    }
    return files;
  }
  accept(event: Electron.Event, item: DownloadItem, active: boolean) {
    if (!active || !this.directory || this.downloads.size >= 100) {
      event.preventDefault();
      return;
    }
    const id = randomUUID();
    const name =
      basename(item.getFilename())
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .slice(0, 180) || 'download';
    const path = join(this.directory, `${id}-${name}`);
    const row = { item, name, path, state: 'progressing', bytes: 0, total: item.getTotalBytes() };
    this.downloads.set(id, row);
    item.setSavePath(path);
    item.on('updated', (_event, state) => {
      row.state = state;
      row.bytes = item.getReceivedBytes();
      row.total = item.getTotalBytes();
    });
    item.once('done', (_event, state) => {
      row.state = state;
      row.bytes = item.getReceivedBytes();
    });
  }
  async execute(op: string, id: string | undefined, check: () => void) {
    if (op === 'configure') {
      const result = await dialog.showOpenDialog(this.window(), {
        title: '允许当前浏览器标签下载到此目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      check();
      if (result.canceled || !result.filePaths[0])
        return { canceled: true, enabled: Boolean(this.directory) };
      const directory = await realpath(result.filePaths[0]);
      check();
      if (!(await stat(directory)).isDirectory()) throw new Error('请选择下载目录。');
      check();
      this.directory = directory;
    }
    if (op === 'disable') this.directory = undefined;
    if (op === 'cancel' || op === 'reveal') {
      const row = id ? this.downloads.get(id) : undefined;
      if (!row) throw new Error('下载记录不存在或不属于当前标签。');
      if (op === 'cancel') {
        if (row.state !== 'progressing') throw new Error('该下载已结束。');
        row.item.cancel();
      } else {
        if (row.state !== 'completed' || !(await stat(row.path)).isFile())
          throw new Error('下载尚未完成或文件已移走。');
        check();
        shell.showItemInFolder(row.path);
      }
    }
    return {
      enabled: Boolean(this.directory),
      directoryName: this.directory ? basename(this.directory) : null,
      downloads: [...this.downloads.entries()].map(([downloadId, row]) => ({
        downloadId,
        name: row.name,
        state: row.state,
        bytes: row.bytes,
        total: row.total,
      })),
    };
  }
}
