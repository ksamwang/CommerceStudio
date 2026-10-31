// Test-only private IPC. The production Host has no tool-execution test handler.
import { runDesktopHost } from '../../apps/commerce/dist/desktop-host.js';
import { browserToolNames } from '../../apps/commerce/dist/browser-tools.js';

void runDesktopHost(({ ctx }) => {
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
      if (!['open', 'tool'].includes(action)) throw new Error('Unknown browser test action.');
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
