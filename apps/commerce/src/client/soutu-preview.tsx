import type { Context } from '@deepseek-ai/cordis';
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment';
import type { ChatNodeViewProps } from '@deepseek-ai/dsh-client-ui-chat/client';
import type {
  ConversationNodeDefinition,
  ConversationStartMatch,
} from '@deepseek-ai/dsh-client-ui-conversation/client';

interface SoutuPreview {
  taskId: string;
  itemId: string;
  productTitle: string;
  title: string;
  body: string;
  images: ImageAttachmentRef[];
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'commerce-soutu-preview': SoutuPreview;
  }
}

function readPreview(event: ConversationStartMatch['event']): SoutuPreview | null {
  if (event.type !== 'tool/result' || event.data.message.isError) return null;
  const content = event.data.message.content;
  for (const part of content) {
    if (part.type !== 'text') continue;
    try {
      const value = JSON.parse(part.text);
      if (
        value.kind !== 'commerce.soutu.preview' ||
        !['taskId', 'itemId', 'productTitle', 'title', 'body'].every(
          (key) => typeof value[key] === 'string',
        ) ||
        !Array.isArray(value.attachments)
      )
        continue;
      const images = content.flatMap((p) => (p.type === 'image' ? [p.attachment] : []));
      if (!images.length || images.length !== value.attachments.length) return null;
      return { ...value, images };
    } catch {
      // Other tool text is not a preview record.
    }
  }
  return null;
}

/** A result is visible immediately, outside the folded process and before any question. */
const definition: ConversationNodeDefinition<SoutuPreview | null> = {
  kind: 'commerce-soutu-preview',
  target: 'chat',
  match: (event) =>
    readPreview(event) && event.type === 'tool/result'
      ? { id: event.data.message.toolCallId, role: 'start' }
      : null,
  start: (_context, match) => readPreview(match.event),
  update: (_context, match) => readPreview(match.event),
  buildViewNode: (context) => {
    if (!context.state || !context.start) return null;
    return {
      key: context.key,
      id: context.id,
      kind: 'commerce-soutu-preview',
      target: 'chat',
      data: context.state,
      anchorSeq: context.start.event.seq,
      location: context.start.location,
      visibility: 'visible',
      groupTree: 'turn',
    };
  },
};

function SoutuPreviewView({
  node,
  loadImage,
  renderFactorySlot,
}: ChatNodeViewProps<'commerce-soutu-preview'>) {
  const { images, title, body, itemId, productTitle } = node.data;
  return (
    <section className="commerce-soutu-preview" aria-label="搜推图文预览">
      <header>
        <strong>搜推图文预览</strong>
        <span>
          商品 {itemId} · {productTitle}
        </span>
      </header>
      <div className="commerce-soutu-preview-images">
        {images.map((attachment, i) => (
          <figure key={`${attachment.attachmentId}-${i}`}>
            <figcaption>{i === 0 ? '1 · 封面' : `${i + 1} · 配图`}</figcaption>
            {renderFactorySlot('conversation.images.content', {
              images: [{ attachment, label: i === 0 ? '封面' : `配图 ${i + 1}` }],
              loadImage,
              align: 'start',
            })}
          </figure>
        ))}
      </div>
      <div className="commerce-soutu-preview-copy">
        <span>添加标题 · {title.length}/20 字符</span>
        <p>{title}</p>
        <span>内容描述 · {body.length}/1000 字符</span>
        <p>{body}</p>
      </div>
    </section>
  );
}

export function mountSoutuPreview(ctx: Context) {
  ctx.effect(() => ctx.uiConversation.events.register(definition));
  ctx.slots.inject('conversation.chat.node', () =>
    ctx.slots.register(
      { name: 'conversation.chat.node', key: 'commerce-soutu-preview' },
      SoutuPreviewView,
    ),
  );
}
