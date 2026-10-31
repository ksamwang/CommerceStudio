import { useEffect, useState } from 'react';

export interface BrowserConnectionsProps {
  status(): Promise<{
    sessionId?: string;
    selected: { connectionId: string; stale?: boolean };
    connections: { connectionId: string; name: string; kind: string; tabs?: number }[];
  }>;
  choose(connectionId: string): Promise<void>;
}
export function BrowserConnections(props: BrowserConnectionsProps) {
  const [state, setState] = useState<Awaited<ReturnType<typeof props.status>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    try {
      setState(await props.status());
      setError('');
    } catch (error) {
      setError(String(error));
    }
  };
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [props.status]);
  return (
    <section
      className="commerce-card commerce-browser-connections"
      aria-labelledby="browser-connections-title"
    >
      <div className="commerce-card-heading">
        <div>
          <h2 id="browser-connections-title">浏览器连接</h2>
          <p>为当前会话选择执行浏览器，使用现有标签和账号状态。</p>
        </div>
        <button onClick={() => void refresh()}>刷新连接</button>
      </div>
      <p>
        {state?.sessionId
          ? `设置会话：${state.sessionId}`
          : '先进入一个会话，再回到工作台选择执行浏览器。'}
      </p>
      <div className="commerce-actions">
        {state?.connections.map((connection) => (
          <button
            key={connection.connectionId}
            className={
              !state.selected.stale && state.selected.connectionId === connection.connectionId
                ? 'commerce-primary'
                : ''
            }
            disabled={busy || !state.sessionId}
            aria-pressed={
              !state.selected.stale && state.selected.connectionId === connection.connectionId
            }
            onClick={() => {
              setBusy(true);
              void props
                .choose(connection.connectionId)
                .then(refresh, (error) => setError(String(error)))
                .finally(() => setBusy(false));
            }}
          >
            {connection.name}
            {connection.kind === 'extension' ? ` · ${connection.tabs} 个标签` : ''}
          </button>
        ))}
      </div>
      {!state?.connections.some((c) => c.kind === 'extension') && (
        <p className="commerce-empty">
          未连接用户浏览器。在 Chrome 扩展管理页加载项目中的 extensions/chrome，运行 pnpm
          browser:install 安装通信组件，再点击扩展中的连接。
        </p>
      )}
      {state &&
        (state.selected.stale ||
          !state.connections.some((c) => c.connectionId === state.selected.connectionId)) && (
          <p role="status">所选浏览器已断开；重新连接后请再次选择。</p>
        )}
      {error && (
        <p className="commerce-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
