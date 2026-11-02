import type { Context } from '@deepseek-ai/cordis';
import { useEffect, useState } from 'react';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-api-gateway/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type { DesktopBridge, DesktopSelection } from '@commerce/contracts';
import { frameworkRemote, type FrameworkHealth } from '../remote.js';
import { mountBrand } from './brand.js';
import css from './style.css';
import { mountBrowserCommands } from './browser.js';
import { mountImages } from './images.js';
import { mountSoutuPreview } from './soutu-preview.js';
import { mountSkills } from './skills.js';
import { BrowserConnections, type BrowserConnectionsProps } from './browser-connections.js';

declare global {
  interface Window {
    commerceDesktop: DesktopBridge;
  }
}
const PANEL = 'commerce-workbench' as MainPanelId;
export const inject = ['slots', 'layout', 'remote'];

interface WorkbenchProps {
  browsers: BrowserConnectionsProps;
  health(): Promise<FrameworkHealth>;
  chooseFile(): Promise<DesktopSelection | null>;
  chooseDirectory(): Promise<DesktopSelection | null>;
  reveal(id: string): Promise<void>;
  openDirectory(id: string): Promise<void>;
  conversation(): void;
}

function Workbench(props: WorkbenchProps) {
  const [health, setHealth] = useState<FrameworkHealth>();
  const [selection, setSelection] = useState<DesktopSelection | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void props.health().then(
      (value) => {
        if (active) setHealth(value);
      },
      (error: unknown) => {
        if (active) setError(String(error));
      },
    );
    return () => {
      active = false;
    };
  }, [props.health]);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="commerce-workbench">
      <div className="commerce-toolbar">
        <span>工作台</span>
      </div>
      <div className="commerce-content">
        <div className="commerce-eyebrow">COMMERCE STUDIO</div>
        <h1>本地工作，从这里开始。</h1>
        <p className="commerce-intro">连接本地文件与 AI 助手，建立你的工作空间。</p>
        <section className="commerce-card" aria-labelledby="files-title">
          <div className="commerce-card-heading">
            <div>
              <h2 id="files-title">本地文件</h2>
              <p>选择文件或目录，在系统中直接定位和打开。</p>
            </div>
            <FolderIcon />
          </div>
          <div className="commerce-actions">
            <button
              className="commerce-primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const value = await props.chooseDirectory();
                  if (value) setSelection(value);
                })
              }
            >
              选择目录
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const value = await props.chooseFile();
                  if (value) setSelection(value);
                })
              }
            >
              选择文件
            </button>
          </div>
          {selection ? (
            <div className="commerce-selection">
              <span>{selection.kind === 'directory' ? '目录' : '文件'}</span>
              <code>{selection.path}</code>
              <div className="commerce-actions">
                <button disabled={busy} onClick={() => void run(() => props.reveal(selection.id))}>
                  在资源管理器中显示
                </button>
                {selection.kind === 'directory' && (
                  <button
                    disabled={busy}
                    onClick={() => void run(() => props.openDirectory(selection.id))}
                  >
                    打开目录
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="commerce-empty">还未选择文件或目录</div>
          )}
        </section>
        <BrowserConnections {...props.browsers} />
        <section className="commerce-card commerce-assistant">
          <div>
            <h2>AI 助手</h2>
            <p>整理工作内容，与 AI 协作。模型与 API Key 在左下角「设置 → 模型」中配置。</p>
          </div>
          <button onClick={props.conversation}>进入会话 →</button>
        </section>
        <section className="commerce-runtime" aria-label="本地服务状态">
          <div>
            <span className={health ? 'commerce-dot ready' : 'commerce-dot'} />
            <strong>{health ? '本地服务已连接' : '正在连接本地服务'}</strong>
            {health && (
              <span>
                Rust {health.applicationVersion} · 协议 {health.protocolVersion}
              </span>
            )}
          </div>
          <button
            disabled={busy}
            onClick={() => void run(async () => setHealth(await props.health()))}
          >
            刷新状态
          </button>
        </section>
        {error && (
          <p className="commerce-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </main>
  );
}
function FolderIcon({ size = 22 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden="true"
    >
      <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3Z" />
    </svg>
  );
}

export async function apply(ctx: Context) {
  mountBrand(ctx);
  await ctx.remote.$mount(frameworkRemote);
  ctx.inject(['remote.commerceBrowser', 'sidebarRight'], mountBrowserCommands);
  ctx.inject(['remote.commerceFramework', 'sidebarRight'], mountWorkbench);
  ctx.inject(['remote.commerceSkills', 'pluginNavigation'], mountSkills);
  ctx.inject(
    [
      'remote.commerceImages',
      'remote.session',
      'inputTriggers',
      'uiConversation',
      'commandUi',
      'conversation',
      'sessions',
    ],
    mountImages,
  );
  ctx.inject(['uiConversation'], mountSoutuPreview);
}

function mountWorkbench(ctx: Context) {
  const style = document.createElement('style');
  style.textContent = css;
  ctx.effect(() => {
    document.head.appendChild(style);
    return () => style.remove();
  });
  const desktop = window.commerceDesktop;
  // This renderer is shipped only in the desktop application. No Web fallback.
  if (!desktop || desktop.version !== 1)
    throw new Error('CommerceStudio requires its desktop shell.');
  let lastSession: string | undefined;
  ctx.effect(() => {
    const update = () => {
      lastSession = ctx.sidebarRight.mounted.getSnapshot() ?? lastSession;
    };
    update();
    return ctx.sidebarRight.mounted.subscribe(update);
  });
  const actions: WorkbenchProps = {
    browsers: {
      status: async () => {
        const sessionId = ctx.sidebarRight.mounted.getSnapshot() ?? lastSession;
        const response = await window.commerceBrowserNavigation.external({
          kind: 'execute',
          id: crypto.randomUUID(),
          sessionId: sessionId ?? 'desktop-overview',
          action: { action: 'connections' },
        });
        if (!response.handled || response.result.status !== 'ok')
          throw new Error('浏览器连接状态不可用。');
        return { ...JSON.parse(response.result.data), sessionId };
      },
      choose: async (connectionId) => {
        const sessionId = ctx.sidebarRight.mounted.getSnapshot() ?? lastSession;
        if (!sessionId) throw new Error('请先进入一个会话，再为该会话选择浏览器。');
        await window.commerceBrowserNavigation.external({
          kind: 'execute',
          id: crypto.randomUUID(),
          sessionId,
          action: { action: 'use', connectionId },
        });
      },
    },
    health: async () => {
      const result = await ctx.remote.commerceFramework.health();
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    },
    chooseFile: () => desktop.chooseFile(),
    chooseDirectory: () => desktop.chooseDirectory(),
    reveal: (id) => desktop.reveal(id),
    openDirectory: (id) => desktop.openDirectory(id),
    conversation: () => ctx.layout.selectPanel(null),
  };
  ctx.slots.inject('main', () => {
    const dispose = ctx.slots.register(
      { name: 'main', key: PANEL, inject: () => actions },
      Workbench,
    );
    ctx.layout.selectPanel(PANEL);
    return dispose;
  });
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      { name: 'sidebar.panellist', id: PANEL, order: -100, label: () => '工作台' },
      FolderIcon,
    ),
  );
}
