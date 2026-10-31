import type { Context } from '@deepseek-ai/cordis';
import { useEffect, useState } from 'react';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client';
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
  const collect = (block: ToolCallBlock) => {
    if (!('kind' in block)) return;
    if (block.name === 'imagen' && !block.isError)
      for (const part of block.content)
        if (part.type === 'image') images.push({ attachment: part.attachment });
    block.subCalls.forEach(collect);
  };
  tools.forEach((tool: ToolChatData) => collect(tool.root));
  if (!images.length) return null;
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
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void actions.load(false).then(
      (value) => {
        if (active) {
          setPreferences(value.preferences);
          setCatalog(value.catalog);
        }
      },
      (error: unknown) => {
        if (active) setError(String(error));
      },
    );
    return () => {
      active = false;
    };
  }, [actions]);
  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const selection = preferences.sessions[sessionId];
  const current = selection ?? preferences.defaultModel;
  return (
    <div className="commerce-image-model">
      <select
        aria-label="生图模型"
        title={catalog.warnings.join('\n') || '生图模型'}
        disabled={busy}
        value={selection ? identity(selection) : ''}
        onChange={(event) => {
          const chosen = event.target.value ? (JSON.parse(event.target.value) as ImageModel) : null;
          void run(async () =>
            setPreferences(await actions.select({ sessionId, selection: chosen })),
          );
        }}
      >
        <option value="">
          {preferences.defaultModel ? `生图：${preferences.defaultModel.model}` : '生图模型'}
        </option>
        {selection && !catalog.models.some((model) => identity(model) === identity(selection)) && (
          <option value={identity(selection)}>{selection.model}</option>
        )}
        {catalog.models.map((model) => (
          <option key={identity(model)} value={identity(model)}>
            {model.provider} / {model.model}
          </option>
        ))}
      </select>
      <button
        aria-label="识别生图模型"
        title="从现有提供商识别生图模型"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            const value = await actions.load(true);
            setCatalog(value.catalog);
            setPreferences(value.preferences);
            if (!value.catalog.models.length)
              setError(value.catalog.warnings.join('；') || '现有提供商未返回生图模型。');
          })
        }
      >
        ↻
      </button>
      <button
        aria-label="设为默认生图模型"
        title="将当前选择设为默认生图模型"
        disabled={busy || !current}
        onClick={() =>
          current &&
          void run(async () =>
            setPreferences(await actions.select({ sessionId: null, selection: current })),
          )
        }
      >
        ☆
      </button>
      {error && (
        <span role="alert" title={error}>
          {error}
        </span>
      )}
    </div>
  );
}

export function mountImages(ctx: Context) {
  // Capture the root-addressed Remote before entering any Session callback.
  const executeCommand = ctx.remote.commands.execute;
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

  // The pinned Host command parser accepts ASCII names. This alias delegates to
  // its existing command Remote so lifecycle, attachments and errors stay native.
  const claim = (sessionId: SessionId): CommandClaim => ({
    name: 'imagen',
    token: '/创建图像 ',
    hint: '描述要生成或修改的图片，可附加参考图',
    attachments: true,
    submit: async (args, _scope, attachments) => {
      const execution = unwrap(await executeCommand(sessionId, `/imagen ${args}`, attachments));
      if (!execution) return { kind: 'error', text: '创建图像命令不可用。' };
      return execution.result.kind === 'error'
        ? { kind: 'error', text: execution.result.text }
        : { kind: 'success' };
    },
  });
  ctx.effect(() =>
    ctx.inputTriggers.registerSource({
      trigger: '/',
      name: 'commerce-image-command',
      order: -10,
      showGroupTitle: false,
      candidates: async (_session, request) =>
        '创建图像'.includes(request.query)
          ? [{ name: '创建图像', description: '使用 imagen 工具生成或编辑图片' }]
          : [],
      lexicon: () => ['创建图像'],
      onPick: (pick) => ({ claim: claim(pick.session.sessionId) }),
      matchSpace: (session, token) =>
        token === '/创建图像' ? { claim: claim(session.sessionId) } : undefined,
      matchEnter: async (session, line) =>
        /^\/创建图像(?=\s|$)/u.test(line) ? { claim: claim(session.sessionId) } : undefined,
      matchClaim: async (session, token) =>
        token === '/创建图像' ? claim(session.sessionId) : undefined,
    }),
  );
}
