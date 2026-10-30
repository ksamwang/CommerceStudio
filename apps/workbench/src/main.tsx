import { useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import type { ListingTask } from '@commerce/contracts';
import { rpc } from './api.js';
import './style.css';

const labels: Record<ListingTask['status'], string> = {
  pending: '待准备',
  running: '执行中',
  waiting_for_review: '待审阅',
  submitted: '平台处理中',
  completed: '已完成',
  rejected: '平台拒绝',
  needs_reconciliation: '待核查',
};
const money = (value: number, currency: string) =>
  new Intl.NumberFormat('zh-CN', { style: 'currency', currency }).format(value / 100);

function App() {
  const [tasks, setTasks] = useState<ListingTask[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [online, setOnline] = useState(false);
  const task = tasks.find((item) => item.id === selected) ?? tasks[0];
  async function refresh() {
    setTasks(await rpc('task.list', {}));
  }
  useEffect(() => {
    let active = true;
    void rpc('core.health', {})
      .then(() => {
        if (active) {
          setOnline(true);
          void refresh().catch((e) => setError(String(e)));
        }
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    const timer = setInterval(() => {
      if (active) void refresh().catch((e) => setError(String(e)));
    }, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void perform(async () => {
      const product = await rpc('product.create', {
        sku: String(data.get('sku')),
        name: String(data.get('name')),
        priceMinor: Math.round(Number(data.get('price')) * 100),
        currency: String(data.get('currency')),
      });
      const created = await rpc('task.create', { productId: product.id, storeId: 'demo-store' });
      await rpc('task.advance', { taskId: created.id });
      setSelected(created.id);
    });
  }
  function advance() {
    if (!task) return;
    void perform(async () => {
      if (task.status === 'waiting_for_review') {
        if (!task.draftHash) throw new Error('草稿尚未准备完成。');
        await rpc('task.approve', { taskId: task.id, expectedDraftHash: task.draftHash });
      }
      await rpc('task.advance', { taskId: task.id });
    });
  }

  return (
    <div className="shell">
      <aside>
        <a className="brand" href="/">
          C
          <span>
            CommerceStudio<small>电商工作台</small>
          </span>
        </a>
        <div className="nav active">商品上架</div>
        <div className="aside-foot">
          <span className={`dot ${online ? 'online' : ''}`} />
          {online ? '本地服务已连接' : '正在连接服务'}
        </div>
      </aside>
      <main>
        <header>
          <div>
            <div className="eyebrow">COMMERCE WORKSPACE</div>
            <h1>从商品资料，到上架任务。</h1>
            <p>准备内容、审阅草稿，随时查看每一步的结果。</p>
          </div>
          <span className="environment">本地模拟平台</span>
        </header>
        <div className="notice">当前为工程验证版本。所有发布操作仅写入本地模拟平台。</div>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="grid">
          <section className="card">
            <div className="section-title">
              <h2>创建上架任务</h2>
              <span>01 / 商品资料</span>
            </div>
            <form onSubmit={create}>
              <label>
                商品名称
                <input name="name" placeholder="输入准确的商品名称" required maxLength={200} />
              </label>
              <label>
                商品 SKU
                <input name="sku" placeholder="例如 CS-001" required maxLength={80} />
              </label>
              <div className="price-row">
                <label>
                  售价
                  <input
                    name="price"
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    required
                  />
                </label>
                <label>
                  货币
                  <select name="currency">
                    <option value="CNY">CNY · 人民币</option>
                    <option value="USD">USD · 美元</option>
                  </select>
                </label>
              </div>
              <button disabled={busy || !online} type="submit">
                {busy ? '正在处理…' : '准备上架草稿'}
                <span>↗</span>
              </button>
            </form>
          </section>
          <section className="card">
            <div className="section-title">
              <h2>任务记录</h2>
              <span>{tasks.length} 项任务</span>
            </div>
            <div className="task-list">
              {tasks.length === 0 ? (
                <div className="empty">
                  <div>＋</div>
                  <h3>第一件商品，从这里开始</h3>
                  <p>填写左侧资料后，草稿与执行记录将显示在这里。</p>
                </div>
              ) : (
                tasks.map((item) => (
                  <button
                    type="button"
                    className={`task-item ${task?.id === item.id ? 'selected' : ''}`}
                    key={item.id}
                    onClick={() => setSelected(item.id)}
                  >
                    <div>
                      <strong>{item.input.name}</strong>
                      <small>{item.input.sku}</small>
                    </div>
                    <span className={`status ${item.status}`}>{labels[item.status]}</span>
                  </button>
                ))
              )}
            </div>
          </section>
        </div>
        {task && (
          <section className="card detail">
            <div className="section-title">
              <h2>草稿与执行进度</h2>
              <span>{task.input.sku}</span>
            </div>
            <div className="detail-grid">
              <div>
                <h3>{task.draft?.title ?? task.input.name}</h3>
                <p className="amount">{money(task.input.priceMinor, task.input.currency)}</p>
                <p>目标店铺：本地演示店铺</p>
                <small className="task-id">任务 {task.id}</small>
              </div>
              <div className="steps">
                {task.steps.map((step, i) => (
                  <div className="step" key={step.id}>
                    <span className={step.status === 'completed' ? 'done' : ''}>
                      {step.status === 'completed' ? '✓' : i + 1}
                    </span>
                    <div>
                      <strong>
                        {step.id === 'prepare' ? '准备上架草稿' : '提交并核实发布结果'}
                      </strong>
                      <small>
                        {step.status === 'completed'
                          ? '已完成'
                          : step.status === 'running'
                            ? '正在处理或等待核查'
                            : '等待执行'}
                      </small>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            {task.lastError && (
              <p className="error" role="status">
                {task.lastError}
              </p>
            )}
            <div className="detail-footer">
              <span>
                {task.status === 'completed'
                  ? '模拟发布完成，执行记录已保存。'
                  : '确认草稿后，可继续执行此任务。'}
              </span>
              {!['completed', 'rejected'].includes(task.status) && (
                <button disabled={busy} type="button" onClick={advance}>
                  {task.status === 'waiting_for_review'
                    ? '确认草稿并模拟发布'
                    : '继续处理 / 查询结果'}
                </button>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
