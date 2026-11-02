import { startHarness } from './runtime.js';
import { z } from 'zod';
import { skillViewSchema } from './skill-remote.js';
import type {} from '@deepseek-ai/dsh-host-webserver';
import type {} from '@deepseek-ai/dsh-client-connection';
import { pathToFileURL } from 'node:url';

// Private Electron lifecycle channel. No endpoint/token is printed by this entry.
export async function runDesktopHost(
  onReady?: (runtime: Awaited<ReturnType<typeof startHarness>>) => void,
) {
  try {
    if (!process.send) throw new Error('Desktop Host requires its parent IPC channel.');
    const runtime = await startHarness(['--no-open', '--port', '0']);
    process.on('message', (message) => {
      if (
        !message ||
        typeof message !== 'object' ||
        !('type' in message) ||
        message.type !== 'commerce-skill'
      )
        return;
      void (async () => {
        try {
          const request = z
            .discriminatedUnion('action', [
              z.object({
                type: z.literal('commerce-skill'),
                id: z.string(),
                action: z.literal('import'),
                view: skillViewSchema,
                source: z.string().min(1),
              }),
              z.object({
                type: z.literal('commerce-skill'),
                id: z.string(),
                action: z.literal('directory'),
                view: skillViewSchema.extend({ id: z.string() }),
                source: z.unknown().optional(),
              }),
              z.object({
                type: z.literal('commerce-skill'),
                id: z.string(),
                action: z.literal('icon'),
                view: skillViewSchema.extend({
                  id: z.string(),
                  revision: z.string(),
                  iconRevision: z.string().nullable(),
                }),
                source: z.string().min(1),
              }),
            ])
            .parse(message);
          const controller = runtime.ctx.commerceSkills;
          const result =
            request.action === 'import'
              ? await controller.importSelected(request.view, request.source)
              : request.action === 'directory'
                ? { path: await controller.directory(request.view) }
                : await controller.selectIcon(request.view, request.source);
          if (!result) throw new Error('未知技能操作。');
          process.send?.({ type: 'commerce-skill-result', id: request.id, result });
        } catch (error) {
          process.send?.({
            type: 'commerce-skill-result',
            id: 'id' in message ? message.id : undefined,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      })();
    });
    const stop = async () => {
      await runtime.shutdown.shutdown(0);
      if (process.connected) process.disconnect();
    };
    process.on('message', (message) => {
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'shutdown'
      )
        void stop();
    });
    process.on('disconnect', () => void runtime.shutdown.shutdown(0));
    const server = runtime.ctx.webServer;
    if (server.host !== '127.0.0.1') throw new Error('Desktop Host must bind to loopback.');
    process.send({
      type: 'ready',
      url: runtime.ctx.connection.authenticatedUrl(server.getOrigin() + '/'),
      corePid: runtime.ctx.commerceCore.processId,
    });
    onReady?.(runtime);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    if (process.connected) process.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  void runDesktopHost();
