import { createServer, type IncomingMessage } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RustCoreClient, CoreRpcError } from '@commerce/core-client';
import type { CommerceProtocol } from '@commerce/contracts';

const allowed = new Set<keyof CommerceProtocol>([
  'core.health',
  'product.create',
  'task.create',
  'task.get',
  'task.list',
  'task.advance',
  'task.approve',
]);
async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 65_536) throw new Error('请求过大。');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}
const core = new RustCoreClient({
  dataDir: resolve(process.env.COMMERCE_DATA_DIR ?? '.commerce-data'),
});
await core.request('core.health', {});
const port = Number(process.env.COMMERCE_PORT ?? 4310);
const webRoot = fileURLToPath(new URL('../../workbench/dist/', import.meta.url));
const server = createServer(async (request, response) => {
  const json = (status: number, data: unknown) => {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(JSON.stringify(data));
  };
  const host = request.headers.host;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
    json(403, { error: { message: 'Invalid host.' } });
    return;
  }
  if (request.url === '/api/commerce') {
    if (request.method !== 'POST' || request.headers['x-commerce-client'] !== 'workbench') {
      json(403, { error: { message: 'Invalid request.' } });
      return;
    }
    const origin = request.headers.origin;
    if (
      origin &&
      ![`http://127.0.0.1:${port}`, `http://localhost:${port}`, 'http://127.0.0.1:5173'].includes(
        origin,
      )
    ) {
      json(403, { error: { message: 'Invalid origin.' } });
      return;
    }
    try {
      const value = JSON.parse(await body(request)) as {
        method: keyof CommerceProtocol;
        params: CommerceProtocol[keyof CommerceProtocol]['params'];
      };
      if (!allowed.has(value.method)) throw new Error('未知操作。');
      json(200, { result: await core.request(value.method, value.params) });
    } catch (error) {
      json(error instanceof CoreRpcError && error.rpcCode !== -32000 ? 503 : 400, {
        error: {
          message: error instanceof Error ? error.message : '请求失败。',
          code: error instanceof CoreRpcError ? error.domainCode : 'INVALID_REQUEST',
        },
      });
    }
    return;
  }
  if (!process.argv.includes('--serve-ui') || request.method !== 'GET') {
    json(404, { error: { message: 'Not found.' } });
    return;
  }
  try {
    const pathname = decodeURIComponent(
      new URL(request.url ?? '/', `http://127.0.0.1:${port}`).pathname,
    );
    const filename = resolve(webRoot, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (!filename.startsWith(resolve(webRoot) + sep)) throw new Error('Invalid path.');
    const types: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript',
      '.css': 'text/css',
    };
    const content = await readFile(filename);
    response.writeHead(200, {
      'content-type': types[extname(filename)] ?? 'application/octet-stream',
    });
    response.end(content);
  } catch {
    if (!response.headersSent) json(404, { error: { message: 'Not found.' } });
    else response.end();
  }
});
server.listen(port, '127.0.0.1', () => console.log(`CommerceStudio: http://127.0.0.1:${port}`));
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await new Promise<void>((done) => server.close(() => done()));
  await core.close();
}
server.on('error', (error) => {
  console.error(error.message);
  void core.close().then(() => {
    process.exitCode = 1;
  });
});
process.on('SIGINT', () => {
  void stop();
});
process.on('SIGTERM', () => {
  void stop();
});
