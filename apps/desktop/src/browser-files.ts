import { BrowserWindow, dialog, shell, type DownloadItem, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { realpath, stat } from 'node:fs/promises';

type FileChoice = { path: string; name: string; bytes: number };

/** User-selected files and a per-tab download directory; never accepts model-supplied paths. */
export class BrowserFiles {
  private static requests = new Map<
    string,
    { files: BrowserFiles; kind: 'upload' | 'directory'; choosing?: boolean }
  >();
  private selectedUploads: FileChoice[] | undefined;
  private readonly ownerContents: WebContents;
  private owner() {
    return this.ownerContents;
  }
  private notify() {
    const owner = this.owner();
    if (!owner.isDestroyed()) owner.send('commerce:browser:files-changed');
  }
  static pending(owner: WebContents) {
    return [...this.requests].flatMap(([id, row]) =>
      row.files.owner() === owner && !row.files.target.isDestroyed()
        ? [
            {
              id,
              kind: row.kind,
              title: row.files.target.getTitle(),
              url: row.files.target.getURL().split(/[?#]/)[0],
            },
          ]
        : [],
    );
  }
  static async choose(owner: WebContents, request: unknown) {
    if (!request || typeof request !== 'object' || !('id' in request) || !('accept' in request))
      throw new Error('无效的文件选择请求。');
    const { id, accept } = request;
    if (typeof id !== 'string' || typeof accept !== 'boolean')
      throw new Error('无效的文件选择请求。');
    const row = this.requests.get(id);
    if (!row || row.files.owner() !== owner) throw new Error('文件选择请求已失效。');
    if (row.choosing) throw new Error('正在选择文件。');
    row.choosing = true;
    try {
      if (!accept || row.files.target.isDestroyed()) return;
      if (row.kind === 'upload') row.files.selectedUploads = await row.files.selectUploads();
      else {
        const result = await dialog.showOpenDialog(row.files.window(), {
          title: '允许当前浏览器标签下载到此目录',
          properties: ['openDirectory', 'createDirectory'],
        });
        if (!result.canceled && result.filePaths[0] && !row.files.target.isDestroyed()) {
          const directory = await realpath(result.filePaths[0]);
          if (!(await stat(directory)).isDirectory()) throw new Error('请选择下载目录。');
          row.files.directory = directory;
        }
      }
    } finally {
      this.requests.delete(id);
      row.files.notify();
    }
  }

  private request(kind: 'upload' | 'directory') {
    const existing = [...BrowserFiles.requests].find(
      ([, row]) => row.files === this && row.kind === kind,
    );
    const id = existing?.[0] ?? randomUUID();
    if (!existing) BrowserFiles.requests.set(id, { files: this, kind });
    this.notify();
    return {
      requiresUserAction: true,
      requestId: id,
      uploaded: false,
      message:
        '请点击会话顶部“浏览器文件请求”选择文件或下载目录；选择后重新读取页面再继续。本次没有上传文件，也没有打开系统窗口。',
    };
  }

  private directory: string | undefined;
  private downloads = new Map<
    string,
    { item: DownloadItem; name: string; path: string; state: string; bytes: number; total: number }
  >();
  constructor(
    private guest: WebContents,
    private target: Pick<WebContents, 'getTitle' | 'getURL' | 'isDestroyed'> & {
      once(event: string, listener: () => void): unknown;
    } = guest,
  ) {
    this.ownerContents = guest.hostWebContents ?? guest;
    const cleanup = () => {
      for (const [id, row] of BrowserFiles.requests)
        if (row.files === this) BrowserFiles.requests.delete(id);
      this.selectedUploads = undefined;
      this.notify();
      for (const record of this.downloads.values())
        if (record.state === 'progressing') record.item.cancel();
    };
    guest.once('destroyed', cleanup);
    if (target !== guest) target.once('destroyed', cleanup);
  }
  private window() {
    const window = BrowserWindow.fromWebContents(this.ownerContents);
    if (!window || window.isDestroyed()) throw new Error('所属桌面窗口已关闭。');
    return window;
  }
  async pickUpload(check: () => void) {
    check();
    const selected = this.selectedUploads;
    this.selectedUploads = undefined;
    return selected ?? this.request('upload');
  }
  private async selectUploads() {
    const result = await dialog.showOpenDialog(this.window(), {
      title: '选择要上传到当前网页的文件',
      properties: ['openFile', 'multiSelections'],
    });
    if (this.target.isDestroyed()) throw new Error('浏览器标签已关闭。');
    if (result.canceled || !result.filePaths.length) return [];
    if (result.filePaths.length > 20) throw new Error('一次最多选择 20 个文件。');
    const files = [];
    for (const path of result.filePaths) {
      const actual = await realpath(path);
      if (this.target.isDestroyed()) throw new Error('浏览器标签已关闭。');
      const info = await stat(actual);
      if (this.target.isDestroyed()) throw new Error('浏览器标签已关闭。');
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
    check();
    if (op === 'configure' && !this.directory) return this.request('directory');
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
