// Test-only private IPC. The production Host has no tool-execution test handler.
import { runDesktopHost } from '../../apps/commerce/dist/desktop-host.js';
import { browserToolNames } from '../../apps/commerce/dist/browser-tools.js';

void runDesktopHost(({ ctx }) => {
  const imageSessions = new Set();
  let imageCall = 0;
  let previewDraft;
  ctx.on('agent/request', async ({ agent }, next) =>
    imageSessions.has(agent.session.id)
      ? { provider: 'image-mock', model: 'text-existing' }
      : next(),
  );
  ctx.on('llm/stream', async function* (options, next) {
    if (options.provider !== 'image-mock') {
      yield* next();
      return;
    }
    const lastUser = options.messages.findLastIndex(
      (message) =>
        message.role === 'user' &&
        message.content.some(
          (part) => part.type === 'text' && part.text.startsWith('请使用 imagen'),
        ),
    );
    const results = options.messages.slice(lastUser + 1).filter((m) => m.role === 'tool');
    const hasResult = results.length > 0;
    const prompt = options.messages[lastUser]?.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    if (previewDraft && prompt?.includes('mock soutu review') && results.length < 2) {
      const name = hasResult ? 'ask_user_question' : 'taobao_soutu_preview';
      const args = JSON.stringify(
        hasResult
          ? {
              questions: [
                {
                  id: 'publish',
                  header: '确认发布',
                  question: '请核对上方图片和文案，是否发布？',
                  options: [
                    { label: '确认发布', description: '继续发布' },
                    { label: '先不发布', description: '保留预览' },
                  ],
                },
              ],
            }
          : previewDraft,
      );
      const id = `mock-review-${results.length}`;
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args };
      yield {
        type: 'block-end',
        index: 0,
        block: { type: 'tool-call', id, name, arguments: args },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (hasResult) {
      const text = '图片已生成，结果见上方 imagen 工具调用。';
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    const id = `mock-imagen-${++imageCall}`;
    const args = JSON.stringify({ action: 'generate', prompt, waitSeconds: 5 });
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    yield { type: 'tool-call-delta', index: 0, id, name: 'imagen', argumentsDelta: args };
    yield {
      type: 'block-end',
      index: 0,
      block: { type: 'tool-call', id, name: 'imagen', arguments: args },
    };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  });
  process.on('message', async (request) => {
    if (request?.test !== 'browser-tool') return;
    const { id, action } = request;
    try {
      if (action === 'status') {
        process.send({
          test: 'browser-tool',
          id,
          result: {
            toolRegistered: Boolean(ctx.get('tools').get('browser_open')),
            allToolsRegistered: browserToolNames.every((name) =>
              Boolean(ctx.get('tools').get(name)),
            ),
            connected: ctx.get('commerceBrowser').connectedSessions,
          },
        });
        return;
      }
      if (action === 'skill-catalog') {
        process.send({
          test: 'browser-tool',
          id,
          result: await ctx
            .get('commerceSkills')
            .catalog({ workspaceId: request.workspaceId ?? null }),
        });
        return;
      }
      if (action === 'skill-mutate') {
        process.send({
          test: 'browser-tool',
          id,
          result: await ctx.get('commerceSkills').mutate(request.value),
        });
        return;
      }
      if (action === 'image-config') {
        imageSessions.add(request.sessionId);
        const directory = ctx
          .get('llm')
          .listConfigurableProviders()
          .find((entry) => entry.settingsPath[0] === 'providers');
        assertDirectory(directory);
        await ctx.get('credentials').set('COMMERCE_IMAGE_TEST_KEY', 'commerce-mock-only');
        await ctx.get('settings').mutate(directory.settingsNs, [
          {
            op: 'set',
            path: ['providers', 'image-mock'],
            value: {
              api: 'openai-responses',
              baseURL: request.endpoint,
              apiKeyEnv: 'COMMERCE_IMAGE_TEST_KEY',
              models: [{ id: 'text-existing' }],
            },
          },
        ]);
        process.send({
          test: 'browser-tool',
          id,
          result: {
            configured: true,
            imageTool: Boolean(ctx.get('tools').get('imagen')),
          },
        });
        return;
      }
      if (action === 'soutu-preview-config') {
        const jobs = await ctx.get('commerceImages').list({ sessionId: request.sessionId });
        const ref = jobs.find((job) => job.assets.length).assets[0].preview;
        const task = await ctx.get('commerceCore').request('soutu.create', {
          sessionId: request.sessionId,
          operationKey: 'desktop-preview',
          binding: { connectionId: 'fixture-only', generation: 'fixture-only' },
          product: {
            itemId: '793937033910',
            sellerId: 'fixture-only',
            title: '艾锐伦自行车咖啡杯支架',
            mainImages: ['https://fixture.invalid/main.png'],
            detailImages: ['https://fixture.invalid/detail.png'],
          },
          references: [ref],
        });
        previewDraft = {
          taskId: task.id,
          title: '艾锐伦折叠车车把咖啡杯架',
          body: '通勤途中也能带上喜欢的饮品。\n车把旁的杯架，让停车取杯更方便。',
          attachments: Array(4).fill(ref.attachmentId),
        };
        process.send({ test: 'browser-tool', id, result: previewDraft });
        return;
      }
      if (
        ![
          'open',
          'tool',
          'clipboard-fixture',
          'image-jobs',
          'image-preferences',
          'image-transcript',
          'media-remember',
        ].includes(action)
      )
        throw new Error('Unknown browser test action.');
      const sessionId = request.sessionId;
      let handle;
      let agent = ctx.get('agents').get(sessionId);
      if (!agent) {
        handle = (await ctx.get('sessionPersistence').stat(sessionId))
          ? await ctx.get('agents').resume({ resumeSessionId: sessionId })
          : await ctx
              .get('agents')
              .create({ sessionId, meta: { cwd: ctx.get('workspaceRegistry').list()[0].path } });
        agent = handle.agent;
      }
      const abort = new AbortController();
      try {
        if (action === 'media-remember') {
          agent.session.append(
            'user/message',
            {
              id: `media-fixture-${id}`,
              role: 'user',
              source: { kind: 'user' },
              content: request.content,
            },
            { surfaceOp: 'append' },
          );
          process.send({ test: 'browser-tool', id, result: { remembered: true } });
          return;
        }
        if (
          action === 'image-jobs' ||
          action === 'image-preferences' ||
          action === 'image-transcript'
        ) {
          const result =
            action === 'image-jobs'
              ? await ctx.get('commerceImages').list({ sessionId })
              : action === 'image-transcript'
                ? agent.session
                    .deriveMessages()
                    .filter(
                      (m) =>
                        m.role === 'assistant' || m.role === 'tool' || m.source?.kind === 'user',
                    )
                : await ctx.get('commerceImages').preferences({});
          process.send({ test: 'browser-tool', id, result });
          return;
        }
        if (action === 'clipboard-fixture') {
          const session = ctx.get('sessions').get(sessionId);
          session.append('turn/start', { turn: 1 });
          session.append(
            'user/message',
            {
              id: 'clipboard-user-message',
              role: 'user',
              source: { kind: 'user' },
              content: [{ type: 'text', text: request.text }],
            },
            { surfaceOp: 'append' },
          );
          session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
          await ctx.get('sessionPersistence').flush();
          await ctx.get('workspaceRegistry').list()[0].attachSession(sessionId);
          process.send({ test: 'browser-tool', id, result: { sessionId } });
          return;
        }
        const toolResult = await ctx.get('tools').execute({
          callId: `browser-smoke-${id}`,
          name: action === 'open' ? 'browser_open' : request.name,
          arguments: action === 'open' ? { url: request.url } : request.args,
          agent,
          signal: abort.signal,
        });
        process.send({ test: 'browser-tool', id, result: toolResult });
      } finally {
        await handle?.dispose();
      }
    } catch (error) {
      process.send({
        test: 'browser-tool',
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
});

function assertDirectory(directory) {
  if (!directory) throw new Error('Harness configurable provider directory missing.');
}
