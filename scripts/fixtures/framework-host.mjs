// Isolated real-Harness test host. The application entry has no test IPC handlers.
import { startHarness } from '../../apps/commerce/dist/runtime.js';
import { browserToolNames } from '../../apps/commerce/dist/browser-tools.js';

try {
  const runtime = await startHarness(['--no-open', '--port', process.env.FRAMEWORK_TEST_PORT]);
  const { ctx } = runtime;
  const core = ctx.get('commerceCore');
  const workspace = ctx.get('workspaceRegistry').list()[0];
  const describeModel = () =>
    ctx
      .get('settings')
      .describe({ redactSecrets: true })
      .find((item) => item.ns === 'llm-deepseek');
  process.on('message', async ({ id, action }) => {
    try {
      if (action === 'shutdown') {
        await runtime.shutdown.shutdown(0);
        process.disconnect();
        return;
      }
      if (action === 'save') {
        const descriptor = describeModel();
        if (!descriptor) throw new Error('Harness model settings namespace is missing.');
        await ctx
          .get('settings')
          .update(descriptor.ns, { baseURL: 'http://127.0.0.1:1/anthropic' }, descriptor.revision);
        await ctx.get('agents').create({
          sessionId: 'framework-smoke-session',
          meta: { cwd: workspace.path },
        });
        await ctx.get('sessionPersistence').flush();
        await workspace.attachSession('framework-smoke-session');
      }
      if (action === 'resume') {
        const handle = await ctx.get('agents').resume({
          resumeSessionId: 'framework-smoke-session',
        });
        await handle.dispose();
      }
      const sessions = await ctx.get('sessionPersistence').list();
      process.send({
        id,
        result: {
          modelEndpoint: describeModel()?.value?.baseURL,
          sessionRestored: sessions.some((item) => item.header.id === 'framework-smoke-session'),
          sessionCwd: sessions.find((item) => item.header.id === 'framework-smoke-session')?.header
            .cwd,
          workspace: { id: workspace.id, path: workspace.path, sessionIds: workspace.sessionIds },
        },
      });
    } catch (error) {
      process.send({ id, error: error instanceof Error ? error.message : String(error) });
    }
  });
  process.send({
    ready: true,
    health: await core.request('core.health', {}),
    corePid: core.processId,
    workspace: { id: workspace.id, path: workspace.path },
    services: Object.fromEntries(
      [
        'settings',
        'credentials',
        'llm',
        'tools',
        'agents',
        'sessionPersistence',
        'connection',
        'typertGateway',
      ].map((key) => [key, Boolean(ctx.get(key))]),
    ),
    businessToolsRegistered: ['commerce_create_mock_listing_task', 'commerce_get_task'].some(
      (name) => Boolean(ctx.get('tools').get(name)),
    ),
    browserToolRegistered: browserToolNames.every((name) => Boolean(ctx.get('tools').get(name))),
    taobaoToolsRegistered: [
      'taobao_product_search',
      'taobao_soutu_prepare',
      'taobao_soutu_preview',
      'taobao_soutu_publish',
      'taobao_soutu_status',
    ].every((name) => Boolean(ctx.get('tools').get(name))),
    accountModelDisabled: !ctx
      .get('settings')
      .describe({ redactSecrets: true })
      .some((item) => item.ns === 'llm-deepseek-account'),
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}
