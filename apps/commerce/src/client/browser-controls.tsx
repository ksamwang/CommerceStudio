import { useEffect, useState, useSyncExternalStore } from 'react';
import type { BrowserObservationBridge, BrowserFileRequest } from '../browser-protocol.js';
import type { Context } from '@deepseek-ai/cordis';
import type { SidebarRightTabMenuOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar-right/client';

interface Controls {
  subscribe(listener: () => void): () => void;
  paused(tabId: string): boolean;
  takeover(tabId: string, paused: boolean): Promise<void>;
}
function BrowserControl({
  tabId,
  controls,
  dismiss,
}: {
  tabId: string;
  controls: Controls;
  dismiss: () => void;
}) {
  const paused = useSyncExternalStore(controls.subscribe, () => controls.paused(tabId));
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  return (
    <div className="commerce-browser-control">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          setPending(true);
          void controls
            .takeover(tabId, !paused)
            .then(dismiss)
            .catch((error) => setError(String(error)))
            .finally(() => setPending(false));
        }}
      >
        {paused ? '恢复 Agent 浏览器操作' : '接管浏览器 · 暂停 Agent'}
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
function BrowserFileRequests({ bridge }: { bridge: BrowserObservationBridge }) {
  const [requests, setRequests] = useState<BrowserFileRequest[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void bridge
        .pendingFiles()
        .then((rows) => {
          if (alive) setRequests(rows);
        })
        .catch((e) => {
          if (alive) setError(String(e));
        });
    };
    const dispose = bridge.onFilesChanged(refresh);
    refresh();
    return () => {
      alive = false;
      dispose();
    };
  }, [bridge]);
  if (!requests.length && !error) return null;
  const choose = async (id: string, accept: boolean) => {
    setBusy(true);
    setError('');
    try {
      await bridge.chooseFiles(id, accept);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="commerce-browser-file-requests">
      <summary>浏览器文件请求{requests.length ? ` · ${requests.length}` : ''}</summary>
      <div className="commerce-browser-file-popover">
        {requests.map((row) => (
          <div key={row.id} data-commerce-file-request={row.id}>
            <strong>{row.kind === 'upload' ? '选择上传文件' : '选择下载目录'}</strong>
            <span>{row.title || row.url}</span>
            <small>{row.url}</small>
            <div className="commerce-actions">
              <button disabled={busy} onClick={() => void choose(row.id, true)}>
                选择{row.kind === 'upload' ? '文件' : '目录'}
              </button>
              <button disabled={busy} onClick={() => void choose(row.id, false)}>
                取消
              </button>
            </div>
          </div>
        ))}
        {error && <span role="alert">{error}</span>}
      </div>
    </details>
  );
}

export function mountBrowserControls(ctx: Context, controls: Controls) {
  ctx.slots.inject('conversation.session.header.utilities', () =>
    ctx.slots.register(
      { name: 'conversation.session.header.utilities', id: 'commerce-browser-files' },
      () => <BrowserFileRequests bridge={window.commerceBrowserNavigation} />,
    ),
  );
  ctx.slots.inject('sidebar.right.tab.menu.item', () =>
    ctx.slots.register(
      { name: 'sidebar.right.tab.menu.item', id: 'commerce-browser-takeover' },
      ({ tab, dismiss }: SidebarRightTabMenuOwnerProps) =>
        tab.kind === 'browser' ? (
          <BrowserControl tabId={tab.id} controls={controls} dismiss={dismiss} />
        ) : null,
    ),
  );
}
