import type { Context } from '@deepseek-ai/cordis';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconPinOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  IconSparkleRegular,
  Input,
  MenuGroup,
  MenuSurface,
  Tooltip,
  useAnchoredPosition,
  useDismissOnOutsidePointer,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client';
import type {} from '@deepseek-ai/dsh-client-ui-commands/client';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type {} from '@deepseek-ai/dsh-api-remotes/client';
import type { CommandClaim } from '@deepseek-ai/dsh-client-ui-input-trigger/client';
import type {} from '@deepseek-ai/dsh-client-ui-chat/client';
import type {
  UseChat,
  TurnTailOwnerProps,
  ChatSnapshot,
  ToolChatData,
} from '@deepseek-ai/dsh-client-ui-chat/client';
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { ToolCallBlock } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { MessageImageLoader } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots';
import type {} from '@deepseek-ai/dsh-client-ui-attachment/client';
import type { ImageModel, ImagePreferences, SetImageModel } from '@commerce/contracts';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import type { ImageCatalog } from '../image-catalog.js';
import type {} from '../image-remote.js';

const unwrap = <T,>(result: RemoteResult<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};
const identity = (model: ImageModel) =>
  JSON.stringify({ provider: model.provider, model: model.model, protocol: model.protocol });
interface ImageModelActions {
  load(refresh: boolean): Promise<{ preferences: ImagePreferences; catalog: ImageCatalog }>;
  select(request: SetImageModel): Promise<ImagePreferences>;
  watch(listener: () => void): () => void;
}

/** Keep image outputs visible when Harness folds the completed tool process. */
function ImageTurnResult(
  props: TurnTailOwnerProps &
    PropsRenderFactories & { loadImage: MessageImageLoader; useChat: UseChat },
) {
  const tools = props.useChat((snapshot: ChatSnapshot) =>
    snapshot.nodes.turnDataSource(props.turn.turn, 'tool-call').getSnapshot(),
  );
  const images: { attachment: ImageAttachmentRef }[] = [];
  let hasSoutuPreview = false;
  const collect = (block: ToolCallBlock) => {
    if (!('kind' in block)) return;
    if (block.name === 'taobao_soutu_preview' && !block.isError) hasSoutuPreview = true;
    if (block.name === 'imagen' && !block.isError)
      for (const part of block.content)
        if (part.type === 'image') images.push({ attachment: part.attachment });
    block.subCalls.forEach(collect);
  };
  tools.forEach((tool: ToolChatData) => collect(tool.root));
  if (!images.length || hasSoutuPreview) return null;
  return (
    <div className="commerce-imagen-result">
      {props.renderFactorySlot('conversation.images.content', {
        images,
        loadImage: props.loadImage,
        align: 'start',
      })}
    </div>
  );
}

/** One auxiliary control; generation and result rendering belong to Harness. */
function ImageModelControl({
  sessionId,
  actions,
}: {
  sessionId: string;
  actions: ImageModelActions;
}) {
  const [preferences, setPreferences] = useState<ImagePreferences>({ sessions: {} });
  const [catalog, setCatalog] = useState<ImageCatalog>({ providers: [], models: [], warnings: [] });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const loadVersion = useRef(0);
  const preferenceVersion = useRef(0);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const position = useAnchoredPosition({
    open,
    anchorRef: triggerRef,
    panelRef,
    side: 'top',
    align: 'end',
    gap: 8,
    margin: 12,
  });
  useDismissOnOutsidePointer(rootRef, open, setOpen, panelRef);
  useEffect(() => {
    if (open) searchRef.current?.focus();
  }, [open]);
  const load = useCallback(
    async (refresh: boolean) => {
      const version = ++loadVersion.current;
      const selectionVersion = preferenceVersion.current;
      setLoading(true);
      setError('');
      try {
        const value = await actions.load(refresh);
        if (version === loadVersion.current) {
          if (selectionVersion === preferenceVersion.current) setPreferences(value.preferences);
          setCatalog(value.catalog);
        }
      } catch (error) {
        if (version === loadVersion.current) setError(String(error));
      } finally {
        if (version === loadVersion.current) setLoading(false);
      }
    },
    [actions],
  );
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unwatch = actions.watch(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(false), 150);
    });
    void load(false);
    return () => {
      loadVersion.current++;
      clearTimeout(timer);
      unwatch();
    };
  }, [actions, load]);
  const run = async (operation: () => Promise<void>) => {
    preferenceVersion.current++;
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      preferenceVersion.current++;
      setBusy(false);
    }
  };
  const selection = preferences.sessions[sessionId];
  const current = selection ?? preferences.defaultModel;
  const models = [...catalog.models];
  if (current && !models.some((model) => identity(model) === identity(current)))
    models.unshift({ ...current, label: current.model, source: 'configured' });
  const visible = models.filter((model) =>
    `${model.provider} ${model.label} ${model.model}`
      .toLowerCase()
      .includes(query.toLowerCase().trim()),
  );
  const groups = Map.groupBy(visible, (model) => model.provider);
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };
  const choose = (model: ImageModel | null) =>
    void run(async () => {
      setPreferences(
        await actions.select({
          sessionId,
          selection: model
            ? { provider: model.provider, model: model.model, protocol: model.protocol }
            : null,
        }),
      );
      close();
    });
  const optionId = (model: ImageModel) =>
    `${id}-${models.findIndex((item) => identity(item) === identity(model))}`;
  const activeModel = visible[Math.min(active, Math.max(0, visible.length - 1))];
  const defaultIsCurrent = Boolean(
    current && preferences.defaultModel && identity(current) === identity(preferences.defaultModel),
  );
  return (
    <div className="commerce-image-model" ref={rootRef}>
      <Tooltip
        label={current ? `生图模型：${current.model}` : '选择生图模型'}
        side="top"
        portal
        disabled={open}
      >
        <button
          ref={triggerRef}
          type="button"
          className="commerce-image-trigger"
          aria-label="生图模型"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-busy={busy || loading}
          onClick={() => {
            setQuery('');
            setActive(0);
            setOpen(!open);
            if (!open) void load(false);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setOpen(true);
            }
          }}
        >
          <IconSparkleRegular size={16} />
          <span>{current?.model ?? '生图模型'}</span>
          <IconChevronDownOutlineRegular
            size={12}
            className={open ? 'commerce-image-chevron-open' : ''}
          />
        </button>
      </Tooltip>
      {open &&
        createPortal(
          <MenuSurface
            ref={panelRef}
            id={id}
            role="dialog"
            aria-label="选择生图模型"
            className="commerce-image-menu"
            style={position ?? { visibility: 'hidden', position: 'fixed' }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close();
              }
            }}
          >
            <div className="commerce-image-menu-heading">
              <span>生图模型</span>
              <Tooltip label="从现有提供商识别生图模型" side="top" portal>
                <button
                  type="button"
                  aria-label="识别生图模型"
                  disabled={busy || loading}
                  className="commerce-image-icon-button"
                  onClick={() => void load(true)}
                >
                  <IconRefreshOutlineRegular size={14} />
                </button>
              </Tooltip>
            </div>
            <Input
              ref={searchRef}
              className="commerce-image-search"
              icon={<IconSearchOutlineRegular size={14} />}
              placeholder="搜索模型"
              aria-label="搜索生图模型"
              value={query}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded
              aria-controls={`${id}-models`}
              aria-activedescendant={activeModel ? optionId(activeModel) : undefined}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault();
                  const next =
                    (active + (event.key === 'ArrowDown' ? 1 : -1) + visible.length) %
                    (visible.length || 1);
                  setActive(next);
                  if (visible[next])
                    document
                      .getElementById(optionId(visible[next]))
                      ?.scrollIntoView({ block: 'nearest' });
                } else if (event.key === 'Enter' && activeModel) {
                  event.preventDefault();
                  if (!busy) choose(activeModel);
                }
              }}
            />
            <div
              className="commerce-image-options scrollable"
              id={`${id}-models`}
              role="listbox"
              aria-label="可用生图模型"
              aria-busy={busy || loading}
            >
              {[...groups].map(([provider, entries]) => (
                <MenuGroup
                  key={provider}
                  label={catalog.providers.find((item) => item.id === provider)?.name ?? provider}
                >
                  {entries.map((model) => (
                    <button
                      type="button"
                      key={identity(model)}
                      id={optionId(model)}
                      role="option"
                      aria-selected={Boolean(current && identity(current) === identity(model))}
                      className="commerce-image-option"
                      data-active={activeModel === model || undefined}
                      disabled={busy}
                      onMouseMove={() => setActive(visible.indexOf(model))}
                      onClick={() => choose(model)}
                    >
                      <span>{model.label === model.model ? model.model : model.label}</span>
                      {current && identity(current) === identity(model) && (
                        <IconCheckOutlineRegular size={14} />
                      )}
                    </button>
                  ))}
                </MenuGroup>
              ))}
              {!visible.length && (
                <p className="commerce-image-empty">
                  {loading
                    ? '正在识别生图模型…'
                    : query
                      ? '没有匹配的模型'
                      : '现有提供商未返回生图模型'}
                </p>
              )}
            </div>
            {error && (
              <p className="commerce-image-notice" role="alert">
                {error}
              </p>
            )}
            {!error && catalog.warnings.length > 0 && (
              <p className="commerce-image-notice">{catalog.warnings.join('；')}</p>
            )}
            <div className="commerce-image-menu-footer">
              <button
                type="button"
                className="commerce-image-option"
                disabled={busy || !selection}
                onClick={() => choose(null)}
              >
                <span>使用默认模型</span>
                <span className="commerce-image-secondary">
                  {preferences.defaultModel?.model ?? '未设置'}
                </span>
                {!selection && <IconCheckOutlineRegular size={14} />}
              </button>
              <button
                type="button"
                className="commerce-image-option"
                aria-label="设为默认生图模型"
                disabled={busy || !current || defaultIsCurrent}
                onClick={() =>
                  current &&
                  void run(async () =>
                    setPreferences(await actions.select({ sessionId: null, selection: current })),
                  )
                }
              >
                <IconPinOutlineRegular size={14} />
                <span>{defaultIsCurrent ? '当前模型已设为默认' : '将当前模型设为默认'}</span>
              </button>
            </div>
          </MenuSurface>,
          document.body,
        )}
    </div>
  );
}

export function mountImages(ctx: Context) {
  // Capture the root-addressed Remote before entering any Session callback.
  const sendPrompt = ctx.remote.session.prompt;
  // Host and Client share this TS project; the runtime here is the Client registry.
  const sessions = ctx.sessions as unknown as ISessions;
  ctx.slots.inject('conversation.chat.turnTail', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.turnTail',
        id: 'commerce-imagen-output',
        inject: (sessionId) => ({
          loadImage: Object.assign(
            (attachment: ImageAttachmentRef) => ctx.uiConversation.imageUrl(sessionId, attachment),
            {
              peek: (attachment: ImageAttachmentRef) =>
                ctx.uiConversation.peekImageUrl(sessionId, attachment),
            },
          ),
        }),
      },
      ImageTurnResult,
    ),
  );
  const remote = ctx.remote.commerceImages;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  ctx.remote.$on('settings/document-updated', changed);
  ctx.remote.$on('credentials/record-updated', changed);
  ctx.remote.$on('credentials/reference-updated', changed);
  ctx.remote.$on('llm/adapters-updated', changed);
  ctx.on('connection/reset', changed);
  const controls = new Map<string, ImageModelActions>();
  const actionsFor = (sessionId: string) => {
    let actions = controls.get(sessionId);
    if (!actions) {
      actions = {
        load: async (refresh) => {
          const [preferences, catalog] = await Promise.all([
            remote.preferences({}).then(unwrap),
            remote.catalog({ refresh }).then(unwrap),
          ]);
          return { preferences, catalog };
        },
        select: (request) => remote.select(request).then(unwrap),
        watch: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      };
      controls.set(sessionId, actions);
    }
    return actions;
  };
  ctx.slots.inject('conversation.input.right', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.right',
        id: 'commerce-image-model',
        order: 10,
        inject: (sessionId) => ({ actions: actionsFor(sessionId) }),
      },
      (props) => <ImageModelControl sessionId={props.sessionId} actions={props.actions} />,
    ),
  );

  // A single localized command source uses the native Harness prompt admission.
  // Both spellings enter the same Agent loop with native attachment handling.
  const claim = (sessionId: SessionId): CommandClaim => ({
    name: '创建图像',
    token: '/创建图像 ',
    hint: '描述要生成或修改的图片，可附加参考图',
    attachments: true,
    submit: async (args, _scope, attachments) => {
      if (!args.trim()) return { kind: 'error', text: '请描述要生成或修改的图片。' };
      if (attachments.some((item) => item.type !== 'image'))
        return { kind: 'error', text: '创建图像仅接受图片附件。' };
      unwrap(
        await sendPrompt({
          requestId: crypto.randomUUID() as Parameters<typeof sendPrompt>[0]['requestId'],
          sessionId,
          mode: 'queue',
          content: [
            { type: 'text', text: `请使用 imagen 工具生成或编辑图像。\n${args.trim()}` },
            ...attachments.filter((item) => item.type === 'image'),
          ],
        }),
      );
      return { kind: 'success' };
    },
  });
  ctx.effect(() =>
    ctx.commandUi.register({
      name: 'imagen',
      label: () => '创建图像',
      description: () => '使用生图模型生成或编辑图片',
      icon: IconSparkleRegular,
      available: () => true,
      ui: {
        kind: 'action',
        run: ({ sessionId }) => {
          const scope = sessions.scope(sessionId);
          if (!scope) return;
          const input = ctx.conversation.input.for(scope);
          input.beginCommand(claim(sessionId), {
            start: 0,
            end: 0,
            draftRev: input.state.getSnapshot().draftRev,
          });
          input.focus();
        },
      },
    }),
  );
  ctx.effect(() =>
    ctx.inputTriggers.registerSource({
      trigger: '/',
      name: 'commerce-image-command',
      order: 1,
      showGroupTitle: false,
      candidates: async () => [],
      lexicon: () => ['创建图像', 'imagen'],
      onPick: (pick) => ({ claim: claim(pick.session.sessionId) }),
      matchSpace: (session, token) =>
        ['/创建图像', '/imagen'].includes(token)
          ? { claim: { ...claim(session.sessionId), token: `${token} ` } }
          : undefined,
      matchEnter: async (session, line) =>
        /^\/(创建图像|imagen)(?=\s|$)/u.test(line)
          ? { claim: { ...claim(session.sessionId), token: `${line.split(/\s/u)[0]} ` } }
          : undefined,
      matchClaim: async (session, token) =>
        ['/创建图像', '/imagen'].includes(token)
          ? { ...claim(session.sessionId), token: `${token} ` }
          : undefined,
    }),
  );
}
