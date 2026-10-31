import { useState, useSyncExternalStore } from 'react';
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
export function mountBrowserControls(ctx: Context, controls: Controls) {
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
