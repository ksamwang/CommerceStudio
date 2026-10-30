import { startHarness } from './runtime.js';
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
