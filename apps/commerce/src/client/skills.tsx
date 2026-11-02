import type { Context } from '@deepseek-ai/cordis';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  Input,
  Switch,
  Modal,
  MarkdownText,
  IconSkillOutlineRegular,
  IconPlusOutlineRegular,
  IconSearchOutlineRegular,
  IconRefreshOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconEditOutlineRegular,
  IconTrashOutlineRegular,
  IconDownloadOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client';
import type {
  SkillView,
  SkillCatalog,
  SkillDetail,
  SkillMutation,
  SkillItem,
} from '../skill-remote.js';
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import css from './skills.css';
import { SkillIcon } from './skill-icon.js';
import * as upstreamSkillUi from '@deepseek-ai/dsh-client-ui-skill/client';

const PANEL = 'commerce-skills' as MainPanelId;
const sourceLabel = (source: string) =>
  ({
    bundled: '内置技能',
    runtime: '插件技能',
    custom: '扩展技能',
    'project-dsh': '工作区技能',
    'project-agents': '工作区共享技能',
    'user-dsh': '应用技能',
    'user-agents': '用户技能',
  })[source] ?? source;
const labels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' };
const empty: SkillCatalog = { items: [], workspaces: [], incomplete: false };
const unwrap = <T,>(result: RemoteResult<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};
interface SkillActions {
  drafts: Map<string, { raw: string; revision: string }>;
  selection: { workspaceId: string | null; id: string | null; detailOpen: boolean };
  catalog(view: SkillView): Promise<SkillCatalog>;
  detail(view: SkillView & { id: string }): Promise<SkillDetail>;
  mutate(request: SkillMutation): Promise<{ id: string | null }>;
  import(view: SkillView, kind: 'file' | 'directory'): Promise<{ id: string } | null>;
  directory(view: SkillView & { id: string }): Promise<void>;
  icon(view: SkillView & { id: string }): Promise<{ dataUrl: string | null; error: string | null }>;
  chooseIcon(
    view: SkillView & { id: string; revision: string; iconRevision: string | null },
  ): Promise<{ id: string } | null>;
  plugins(): void;
  watch(listener: () => void): () => void;
}
const status = (item: SkillItem) =>
  item.error
    ? '格式错误'
    : !item.effective
      ? '被同名技能覆盖'
      : !item.modelInvocable && !item.userInvocable
        ? '已停用'
        : !item.modelInvocable
          ? '仅手动调用'
          : !item.userInvocable
            ? '仅 Agent 调用'
            : '已启用';

function SkillsPage({ actions }: { actions: SkillActions }) {
  const [catalog, setCatalog] = useState(empty);
  const [workspaceId, setWorkspaceId] = useState<string | null>(actions.selection.workspaceId);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<string | null>(actions.selection.id);
  const [detailOpen, setDetailOpen] = useState(actions.selection.detailOpen);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [raw, setRaw] = useState('');
  const [tab, setTab] = useState('description');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<'create' | 'import' | 'remove' | 'icon' | null>(null);
  const [iconTarget, setIconTarget] = useState<SkillItem | null>(null);
  const [artwork, setArtwork] = useState<
    Record<string, { dataUrl: string | null; error: string | null }>
  >({});
  const iconKey = (item: SkillItem) => `${item.id}:${item.icon?.revision ?? ''}`;
  const iconSource = (item: SkillItem) => artwork[iconKey(item)]?.dataUrl ?? null;
  const currentIcon =
    iconTarget && (catalog.items.find((item) => item.id === iconTarget.id) ?? iconTarget);
  useEffect(() => {
    let active = true;
    const items = detailOpen && detail ? [detail.item] : catalog.items;
    for (const item of items) {
      if (!item.icon || artwork[iconKey(item)]) continue;
      void actions
        .icon({ workspaceId, id: item.id })
        .catch((error) => ({ dataUrl: null, error: String(error) }))
        .then((value) => {
          if (active) setArtwork((previous) => ({ ...previous, [iconKey(item)]: value }));
        });
    }
    return () => {
      active = false;
    };
  }, [
    actions,
    workspaceId,
    catalog.items,
    detail?.item.id,
    detail?.item.icon?.revision,
    detailOpen,
  ]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [body, setBody] = useState('');
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const version = useRef(0);
  const catalogVersion = useRef(0);
  const dirty = editing && Boolean(detail) && raw !== detail!.raw;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const current = catalog.items.find((item) => item.id === selected);
  const selectedRevision = current?.revision;
  const refresh = useCallback(async () => {
    const request = ++catalogVersion.current;
    const value = await actions.catalog({ workspaceId });
    if (request !== catalogVersion.current) return;
    setCatalog(value);
    setSelected((current) =>
      current && value.items.some((item) => item.id === current)
        ? current
        : (value.items[0]?.id ?? null),
    );
    setLoading(false);
  }, [actions, workspaceId]);
  useEffect(() => {
    let active = true;
    const request = ++catalogVersion.current;
    setLoading(true);
    setError('');
    setDetail(null);
    setEditing(false);
    void actions.catalog({ workspaceId }).then(
      (value) => {
        if (!active || request !== catalogVersion.current) return;
        setCatalog(value);
        setSelected((current) =>
          current && value.items.some((item) => item.id === current)
            ? current
            : (value.items[0]?.id ?? null),
        );
        setLoading(false);
      },
      (error) => {
        if (active) {
          setError(String(error));
          setLoading(false);
        }
      },
    );
    return () => {
      active = false;
      catalogVersion.current++;
    };
  }, [actions, workspaceId]);
  useEffect(() => {
    actions.selection.workspaceId = workspaceId;
    actions.selection.id = selected;
    actions.selection.detailOpen = detailOpen;
    if (!detail) return;
    if (dirty) actions.drafts.set(detail.item.id, { raw, revision: detail.item.revision });
    else if (!editing) actions.drafts.delete(detail.item.id);
  }, [actions, workspaceId, selected, detailOpen, detail, dirty, editing, raw]);
  useEffect(() => {
    const focus = () => {
      if (!dirtyRef.current) void refresh().catch((error) => setError(String(error)));
    };
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [refresh]);
  useEffect(
    () =>
      actions.watch(() => {
        if (dirtyRef.current) {
          setNotice('技能目录已变化，当前未保存内容已保留。');
          return;
        }
        void refresh().catch((error) => setError(String(error)));
      }),
    [actions, refresh],
  );
  useEffect(() => {
    if (!selected || !detailOpen) {
      setDetail(null);
      return;
    }
    if (dirtyRef.current) {
      setNotice('技能文件已变化。当前编辑内容已保留，保存前请重新核对。');
      return;
    }
    const request = ++version.current;
    setDetail(null);
    setEditing(false);
    void actions.detail({ workspaceId, id: selected }).then(
      (value) => {
        if (request !== version.current) return;
        const draft = actions.drafts.get(value.item.id);
        setDetail(draft ? { ...value, item: { ...value.item, revision: draft.revision } } : value);
        setRaw(draft?.raw ?? value.raw);
        setEditing(Boolean(draft));
        if (draft) {
          setTab('source');
          setNotice(
            value.item.revision !== draft.revision
              ? '文件已变更，未保存内容已保留。请先核对外部修改。'
              : '已恢复未保存的编辑内容。',
          );
        }
      },
      (error) => {
        if (request === version.current) setError(String(error));
      },
    );
    return () => {
      version.current++;
    };
  }, [actions, selected, workspaceId, selectedRevision, current?.icon?.revision, detailOpen]);
  const navigate = (action: () => void) => {
    if (dirty) setDiscard(() => action);
    else action();
  };
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const loadDetail = async (id: string) => {
    const value = await actions.detail({ workspaceId, id });
    setDetail(value);
    setRaw(value.raw);
    setEditing(false);
    setSelected(id);
    setDetailOpen(true);
  };
  const mutate = async (request: SkillMutation) => {
    const result = await actions.mutate(request);
    if ('id' in request) actions.drafts.delete(request.id);
    setEditing(false);
    dirtyRef.current = false;
    await refresh();
    if (result.id) {
      setSelected(result.id);
      await loadDetail(result.id);
    } else {
      setDetailOpen(false);
      setDetail(null);
    }
    setDialog(null);
    setNotice(
      request.action === 'remove'
        ? '技能已卸载，原文件保留在原目录的 .commerce-trash 中。'
        : '已保存，后续技能调用使用最新配置。',
    );
  };
  const items = catalog.items.filter((item) => {
    if (
      filter === 'enabled' &&
      ((!item.modelInvocable && !item.userInvocable) || !item.effective || item.error)
    )
      return false;
    if (filter === 'disabled' && (item.modelInvocable || item.userInvocable)) return false;
    if (filter === 'errors' && !item.error) return false;
    return `${item.name} ${item.description} ${item.source}`
      .toLowerCase()
      .includes(query.trim().toLowerCase());
  });
  const importSkill = (kind: 'file' | 'directory') =>
    void run(async () => {
      const result = await actions.import({ workspaceId }, kind);
      if (!result) return;
      setDialog(null);
      await refresh();
      await loadDetail(result.id);
      setNotice('技能和附带资源已导入，可在会话中调用。');
    });
  const openIcon = (item: SkillItem) => {
    setIconTarget(item);
    setError('');
    setNotice('');
    setDialog('icon');
  };
  const changeIcon = (reset: boolean) =>
    void run(async () => {
      if (!currentIcon) return;
      const target = {
        workspaceId,
        id: currentIcon.id,
        revision: currentIcon.revision,
        iconRevision: currentIcon.icon?.revision ?? null,
      };
      const result = reset
        ? await actions.mutate({ ...target, action: 'icon-reset' })
        : await actions.chooseIcon(target);
      if (!result) return;
      await refresh();
      if (detailOpen && selected === target.id) await loadDetail(target.id);
      setNotice(reset ? '已恢复默认图标。' : '图标已更新，并随技能目录保存。');
    });
  return (
    <main className="commerce-skills">
      <header className="commerce-skills-header">
        <div>
          <h1>技能</h1>
          <p>管理 Agent 可以发现和调用的技能。</p>
        </div>
        <div className="commerce-skills-actions">
          <Button
            variant="outline"
            disabled={busy}
            icon={<IconDownloadOutlineRegular size={16} />}
            onClick={() => navigate(() => setDialog('import'))}
          >
            导入技能
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            icon={<IconPlusOutlineRegular size={16} />}
            onClick={() =>
              navigate(() => {
                setName('');
                setDescription('');
                setBody('');
                setDialog('create');
              })
            }
          >
            新建技能
          </Button>
        </div>
      </header>
      {!detailOpen && (
        <div className="commerce-skills-controls">
          <Input
            aria-label="搜索技能"
            placeholder="搜索技能名称或说明"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            icon={<IconSearchOutlineRegular size={16} />}
          />
          <select
            aria-label="技能适用范围"
            disabled={busy || loading}
            value={workspaceId ?? ''}
            onChange={(e) => {
              const id = e.target.value || null;
              navigate(() => {
                setEditing(false);
                dirtyRef.current = false;
                setWorkspaceId(id);
              });
            }}
          >
            <option value="">应用技能</option>
            {catalog.workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.title}
              </option>
            ))}
          </select>
          <select
            aria-label="技能状态筛选"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">全部状态</option>
            <option value="enabled">已启用</option>
            <option value="disabled">已停用</option>
            <option value="errors">格式错误</option>
          </select>
          <Button
            aria-label="刷新技能"
            variant="toolbar"
            disabled={busy || loading}
            icon={<IconRefreshOutlineRegular size={16} />}
            onClick={() => void run(refresh)}
          />
        </div>
      )}
      {error && !dialog && (
        <div className="commerce-skills-notice commerce-skills-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="commerce-skills-notice" role="status">
          {notice}
        </div>
      )}
      {catalog.incomplete && (
        <div className="commerce-skills-notice">部分技能来源尚未完成读取，请稍后刷新。</div>
      )}
      <div className="commerce-skills-body">
        {!detailOpen ? (
          <section className="commerce-skills-list" aria-label="技能列表">
            <div className="commerce-skills-count">
              {loading ? '正在加载技能…' : `${items.length} 个技能`}
            </div>
            <div className="commerce-skills-grid">
              {items.map((item) => (
                <div className="commerce-skill-card" key={item.id}>
                  <button
                    type="button"
                    key={item.id}
                    className="commerce-skill-row"
                    aria-label={`查看技能 ${item.name}`}
                    onClick={() =>
                      navigate(() => {
                        setEditing(false);
                        dirtyRef.current = false;
                        if (detail) actions.drafts.delete(detail.item.id);
                        setSelected(item.id);
                        setDetailOpen(true);
                        setTab('description');
                        setError('');
                        setNotice('');
                      })
                    }
                  >
                    <span className="commerce-skill-card-heading">
                      <SkillIcon name={item.name} src={iconSource(item)} />
                      <span className={`commerce-skill-state ${item.error ? 'is-error' : ''}`}>
                        {status(item)}
                      </span>
                    </span>
                    <strong className="commerce-skill-row-title" title={item.name}>
                      {item.name}
                    </strong>
                    <span
                      className="commerce-skill-row-description"
                      title={item.description || item.error || undefined}
                    >
                      {item.description || item.error}
                    </span>
                    <span
                      className="commerce-skill-row-source"
                      title={
                        item.scope === 'workspace'
                          ? catalog.workspaces.find((workspace) => workspace.id === workspaceId)
                              ?.title
                          : item.provider
                      }
                    >
                      {sourceLabel(item.source)}
                      {item.scope === 'workspace'
                        ? ` · ${catalog.workspaces.find((workspace) => workspace.id === workspaceId)?.title ?? ''}`
                        : !item.editable
                          ? ' · 只读'
                          : ''}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="commerce-skill-card-icon-trigger"
                    aria-label={`${item.editable ? '修改' : '查看'} ${item.name} 的图标`}
                    title={item.editable ? '修改图标' : '查看图标'}
                    disabled={busy}
                    onClick={() => openIcon(item)}
                  >
                    <span className="commerce-skill-icon-edit">
                      <IconEditOutlineRegular size={11} />
                    </span>
                  </button>
                </div>
              ))}
            </div>
            {!loading && !items.length && (
              <div className="commerce-skills-empty">
                <IconSkillOutlineRegular size={28} />
                <h2>{query || filter !== 'all' ? '没有匹配的技能' : '这里还没有技能'}</h2>
                <p>
                  {query || filter !== 'all'
                    ? '试试其它关键词或调整状态筛选。'
                    : '新建技能或导入本地技能目录，让 Agent 复用你的工作方法。'}
                </p>
              </div>
            )}
          </section>
        ) : (
          <section className="commerce-skill-detail" aria-label="技能详情">
            <div className="commerce-skill-back">
              <Button
                variant="toolbar"
                disabled={busy}
                onClick={() =>
                  navigate(() => {
                    if (detail) actions.drafts.delete(detail.item.id);
                    setEditing(false);
                    dirtyRef.current = false;
                    setDetailOpen(false);
                    setError('');
                    setNotice('');
                  })
                }
              >
                ← 返回技能列表
              </Button>
            </div>
            {!detail ? (
              <div className="commerce-skills-empty">
                {selected ? (
                  error ? (
                    <>
                      <p>暂时无法读取技能。</p>
                      <Button onClick={() => void run(() => loadDetail(selected))}>重新读取</Button>
                    </>
                  ) : (
                    '正在读取技能…'
                  )
                ) : (
                  '选择技能查看说明与资源'
                )}
              </div>
            ) : (
              <>
                <div className="commerce-skill-detail-heading">
                  <div className="commerce-skill-detail-identity">
                    <button
                      type="button"
                      className="commerce-skill-icon-button"
                      aria-label="设置技能图标"
                      title="设置技能图标"
                      disabled={busy || dirty}
                      onClick={() => openIcon(detail.item)}
                    >
                      <SkillIcon name={detail.item.name} size={48} src={iconSource(detail.item)} />
                      <span className="commerce-skill-icon-edit">
                        <IconEditOutlineRegular size={11} />
                      </span>
                    </button>
                    <div>
                      <h2>{detail.item.name}</h2>
                      <p>{detail.item.description}</p>
                    </div>
                  </div>
                  {detail.item.editable && (
                    <Switch
                      label="启用技能"
                      checked={detail.item.modelInvocable || detail.item.userInvocable}
                      disabled={busy || dirty || Boolean(detail.item.error)}
                      onChange={(enabled) =>
                        void run(() =>
                          mutate({
                            action: 'toggle',
                            workspaceId,
                            id: detail.item.id,
                            revision: detail.item.revision,
                            enabled,
                          }),
                        )
                      }
                    />
                  )}
                </div>
                <div className="commerce-skill-metadata">
                  <span>{sourceLabel(detail.item.source)}</span>
                  <span>{status(detail.item)}</span>
                </div>
                {detail.item.path && (
                  <p className="commerce-skill-path" title={detail.item.path}>
                    {detail.item.path}
                  </p>
                )}
                {detail.item.error && (
                  <p className="commerce-skills-error" role="alert">
                    {detail.item.error}
                  </p>
                )}
                {!detail.item.effective && !detail.item.error && (
                  <p className="commerce-skills-muted">
                    当前范围使用优先级更高的同名技能，此文件的修改不会替换生效项。
                  </p>
                )}
                {!detail.item.editable && (
                  <p className="commerce-skills-muted">
                    此技能由内置组件或插件提供，请通过所属来源管理。
                  </p>
                )}
                <div className="commerce-skills-actions commerce-skill-detail-actions">
                  {detail.item.editable ? (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        icon={<IconEditOutlineRegular size={15} />}
                        onClick={() => {
                          setEditing(true);
                          setTab('source');
                        }}
                      >
                        编辑技能
                      </Button>
                      <Button
                        size="sm"
                        disabled={busy}
                        icon={<IconFolderOpenOutlineRegular size={15} />}
                        onClick={() =>
                          void run(() => actions.directory({ workspaceId, id: detail.item.id }))
                        }
                      >
                        打开目录
                      </Button>
                      <Button
                        size="sm"
                        disabled={busy}
                        icon={<IconTrashOutlineRegular size={15} />}
                        onClick={() => navigate(() => setDialog('remove'))}
                      >
                        卸载
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" variant="outline" onClick={actions.plugins}>
                      插件管理
                    </Button>
                  )}
                </div>
                <div className="commerce-skill-tabs" role="tablist" aria-label="技能内容">
                  {[
                    ['description', '说明'],
                    ['source', 'SKILL.md'],
                    ['resources', `资源 (${detail.resources.length})`],
                  ].map(([value, label]) => (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={tab === value}
                      key={value}
                      onClick={() => setTab(value!)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="commerce-skill-content" role="tabpanel">
                  {tab === 'description' && (
                    <MarkdownText
                      labels={labels}
                      text={detail.raw.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')}
                    />
                  )}
                  {tab === 'source' && (
                    <>
                      <textarea
                        className="commerce-skill-editor"
                        aria-label="技能文件内容"
                        spellCheck={false}
                        readOnly={!editing || !detail.item.editable || busy}
                        value={raw}
                        onChange={(e) => setRaw(e.target.value)}
                      />
                      {editing && (
                        <div className="commerce-skills-actions commerce-skill-save">
                          <span>{dirty ? '有未保存的修改' : '编辑 SKILL.md 与元数据'}</span>
                          <Button
                            disabled={busy}
                            onClick={() => {
                              actions.drafts.delete(detail.item.id);
                              setRaw(detail.raw);
                              setEditing(false);
                            }}
                          >
                            取消
                          </Button>
                          <Button
                            variant="primary"
                            disabled={busy || !dirty}
                            onClick={() =>
                              void run(() =>
                                mutate({
                                  action: 'save',
                                  workspaceId,
                                  id: detail.item.id,
                                  revision: detail.item.revision,
                                  raw,
                                }),
                              )
                            }
                          >
                            保存修改
                          </Button>
                        </div>
                      )}
                    </>
                  )}
                  {tab === 'resources' && (
                    <>
                      {detail.resources.length ? (
                        <ul className="commerce-skill-resources">
                          {detail.resources.map((resource) => (
                            <li key={resource.path}>
                              <code>{resource.path}</code>
                              <span>
                                {resource.bytes < 1024
                                  ? `${resource.bytes} B`
                                  : `${(resource.bytes / 1024).toFixed(1)} KB`}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="commerce-skills-muted">没有附带的本地资源。</p>
                      )}
                    </>
                  )}
                </div>
              </>
            )}
          </section>
        )}
      </div>
      <Modal
        open={dialog === 'icon'}
        title="技能图标"
        closeLabel="关闭"
        className="commerce-skill-dialog"
        contentClassName="commerce-skill-dialog-content"
        onClose={() => {
          if (!busy) setDialog(null);
        }}
        footer={
          <Button disabled={busy} onClick={() => setDialog(null)}>
            完成
          </Button>
        }
      >
        {currentIcon && (
          <div className="commerce-skill-form">
            <div className="commerce-skill-icon-preview">
              <SkillIcon name={currentIcon.name} size={80} src={iconSource(currentIcon)} />
              <div>
                <strong>{currentIcon.name}</strong>
                <p className="commerce-skills-muted">
                  {currentIcon.icon?.custom
                    ? '自定义图标'
                    : currentIcon.icon
                      ? '技能自带图标'
                      : '默认图标'}
                </p>
              </div>
            </div>
            {currentIcon.editable ? (
              <>
                <p className="commerce-skills-muted">
                  选择 SVG、PNG 或 WebP，最大 256
                  KB，建议使用方形图片。图标保存在技能目录中，导入和迁移时一并保留。
                </p>
                <div className="commerce-skills-actions">
                  <Button
                    variant="outline"
                    icon={<IconFolderOpenOutlineRegular size={16} />}
                    disabled={busy}
                    onClick={() => changeIcon(false)}
                  >
                    {busy ? '正在更新…' : '选择本地图标'}
                  </Button>
                  <Button
                    disabled={busy || !currentIcon.icon?.custom}
                    onClick={() => changeIcon(true)}
                  >
                    恢复默认
                  </Button>
                </div>
                <p className="commerce-skills-muted">
                  恢复默认后使用技能自带图标；没有自带图标时使用自动图标。
                </p>
              </>
            ) : (
              <p className="commerce-skills-muted">此技能由内置组件或插件提供，图标由来源管理。</p>
            )}
            {(error || currentIcon.icon?.error || artwork[iconKey(currentIcon)]?.error) && (
              <p className="commerce-skills-error" role="alert">
                {error || currentIcon.icon?.error || artwork[iconKey(currentIcon)]?.error}
              </p>
            )}
            {notice && (
              <p role="status" className="commerce-skills-muted">
                {notice}
              </p>
            )}
          </div>
        )}
      </Modal>
      <Modal
        open={dialog === 'create'}
        className="commerce-skill-dialog commerce-skill-create-dialog"
        contentClassName="commerce-skill-dialog-content"
        title="新建技能"
        closeLabel="关闭"
        onClose={() => {
          if (!busy) setDialog(null);
        }}
        footer={
          <>
            <Button disabled={busy} onClick={() => setDialog(null)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={busy || !name.trim() || !description.trim() || !body.trim()}
              onClick={() =>
                void run(() =>
                  mutate({
                    action: 'create',
                    workspaceId,
                    name,
                    raw: `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`,
                  }),
                )
              }
            >
              {busy ? '正在创建…' : '创建技能'}
            </Button>
          </>
        }
      >
        <div className="commerce-skill-form">
          <p className="commerce-skills-muted">
            保存到{workspaceId ? '当前工作区' : '应用技能库'}，创建后即可在会话中使用。
          </p>
          <label>
            技能名称
            <Input
              data-modal-autofocus
              aria-label="技能名称"
              placeholder="例如 product-photo-review"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <small>使用小写英文字母、数字和连字符，创建后名称不可修改。</small>
          </label>
          <label>
            说明
            <Input
              aria-label="技能说明"
              placeholder="说明技能用途，以及何时应该调用"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <label>
            技能指令
            <textarea
              aria-label="技能指令"
              placeholder="写下执行步骤、输入要求和预期结果…"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </label>
          {error && (
            <p role="alert" className="commerce-skills-error">
              {error}
            </p>
          )}
        </div>
      </Modal>
      <Modal
        open={dialog === 'import'}
        className="commerce-skill-dialog"
        contentClassName="commerce-skill-dialog-content"
        title="导入技能"
        closeLabel="关闭"
        onClose={() => {
          if (!busy) setDialog(null);
        }}
      >
        <div className="commerce-skill-form">
          <p className="commerce-skills-muted">
            导入到{workspaceId ? '当前工作区' : '应用技能库'}。原始文件会保留，同名技能不会被覆盖。
          </p>
          <div className="commerce-skill-import-option">
            <div>
              <strong>完整技能目录</strong>
              <p>目录需包含 SKILL.md，将一并导入脚本、模板和参考资料。</p>
            </div>
            <Button
              variant="outline"
              disabled={busy}
              icon={<IconFolderOpenOutlineRegular size={16} />}
              onClick={() => importSkill('directory')}
            >
              选择技能目录
            </Button>
          </div>
          <div className="commerce-skill-import-option">
            <div>
              <strong>Markdown 技能文件</strong>
              <p>导入带有技能元数据和执行指令的 .md 文件。</p>
            </div>
            <Button
              variant="outline"
              disabled={busy}
              icon={<IconDownloadOutlineRegular size={16} />}
              onClick={() => importSkill('file')}
            >
              选择 Markdown 文件
            </Button>
          </div>
          {busy && (
            <p role="status" className="commerce-skills-muted">
              正在导入技能和附带资源…
            </p>
          )}
          {error && (
            <p role="alert" className="commerce-skills-error">
              {error}
            </p>
          )}
        </div>
      </Modal>
      <Modal
        open={dialog === 'remove'}
        className="commerce-skill-dialog commerce-skill-confirm-dialog"
        contentClassName="commerce-skill-dialog-content"
        title="卸载技能"
        closeLabel="关闭"
        onClose={() => {
          if (!busy) setDialog(null);
        }}
        footer={
          <>
            <Button disabled={busy} onClick={() => setDialog(null)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() =>
                detail &&
                void run(() =>
                  mutate({
                    action: 'remove',
                    workspaceId,
                    id: detail.item.id,
                    revision: detail.item.revision,
                  }),
                )
              }
            >
              卸载技能
            </Button>
          </>
        }
      >
        <p>
          从技能目录卸载「{detail?.item.name}」。后续 Agent 调用不再使用该文件，已有会话记录保留。
        </p>
        {error && (
          <p role="alert" className="commerce-skills-error">
            {error}
          </p>
        )}
      </Modal>
      <Modal
        open={Boolean(discard)}
        className="commerce-skill-dialog commerce-skill-confirm-dialog"
        title="放弃未保存的修改？"
        closeLabel="关闭"
        onClose={() => setDiscard(null)}
        footer={
          <>
            <Button onClick={() => setDiscard(null)}>继续编辑</Button>
            <Button
              variant="primary"
              onClick={() => {
                const action = discard;
                setDiscard(null);
                setEditing(false);
                dirtyRef.current = false;
                if (detail) actions.drafts.delete(detail.item.id);
                action?.();
              }}
            >
              放弃修改
            </Button>
          </>
        }
      >
        <p>当前技能有未保存的内容。</p>
      </Modal>
    </main>
  );
}

export function mountSkills(ctx: Context) {
  ctx.effect(() => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    return () => style.remove();
  });
  const remote = ctx.remote.commerceSkills;
  const listeners = new Set<() => void>();
  ctx.effect(() => {
    let active = true;
    let stream: ReturnType<typeof remote.watch> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        // Reload only the native skill UI through Cordis's public lifecycle API.
        // Its private session cache has no public invalidation method in rc.5.
        const runtime = ctx.registry.get(upstreamSkillUi);
        if (!runtime) console.error('Harness skill UI is unavailable for catalog refresh.');
        void Promise.all([...(runtime?.fibers ?? [])].map((fiber) => fiber.restart())).catch(
          (error) => console.error('Skill UI refresh failed:', error),
        );
        for (const listener of listeners) listener();
      }, 300);
    };
    const connect = async () => {
      try {
        stream = remote.watch();
        let initial = true;
        for await (const _revision of stream) {
          if (!active) break;
          if (initial) {
            initial = false;
            continue;
          }
          update();
        }
      } catch (error) {
        if (active) console.error('Skill catalog subscription disconnected:', error);
      } finally {
        stream?.dispose();
        if (active) retry = setTimeout(() => void connect(), 1000);
      }
    };
    void connect();
    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(retry);
      stream?.dispose();
    };
  });
  const actions: SkillActions = {
    drafts: new Map(),
    selection: { workspaceId: null, id: null, detailOpen: false },
    catalog: (view) => remote.catalog(view).then(unwrap),
    detail: (view) => remote.detail(view).then(unwrap),
    mutate: (request) => remote.mutate(request).then(unwrap),
    import: (view, kind) => window.commerceDesktop.importSkill({ ...view, kind }),
    directory: (view) => window.commerceDesktop.openSkillDirectory(view),
    icon: (view) => remote.icon(view).then(unwrap),
    chooseIcon: (view) => window.commerceDesktop.chooseSkillIcon(view),
    plugins: () => ctx.pluginNavigation.openList(),
    watch: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: PANEL, inject: () => ({ actions }) }, SkillsPage),
  );
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      { name: 'sidebar.panellist', id: PANEL, order: -90, label: () => '技能' },
      ({ size }) => <IconSkillOutlineRegular size={size} />,
    ),
  );
}
