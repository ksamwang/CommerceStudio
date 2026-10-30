// Isolated real-Harness test host. The application entry has no test IPC handlers.
import { startHarness } from '../../apps/commerce/dist/runtime.js';

try {
  const runtime = await startHarness(['--no-open', '--port', process.env.FRAMEWORK_TEST_PORT]);
  const { ctx } = runtime;
  const core = ctx.get('commerceCore');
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
          meta: { cwd: process.cwd() },
        });
        await ctx.get('sessionPersistence').flush();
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
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
  if (process.connected) process.disconnect();
}
