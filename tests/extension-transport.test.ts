import { afterEach, describe, expect, it } from 'vitest';
import { connect, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ExtensionTransport } from '../apps/desktop/src/extension-transport.js';

const resources: { transport: ExtensionTransport; sockets: Socket[] }[] = [];
afterEach(async () => {
  for (const item of resources.splice(0)) {
    item.sockets.forEach((s) => s.destroy());
    await item.transport.close();
  }
});
function frame(message: unknown) {
  const body = Buffer.from(JSON.stringify(message));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([size, body]);
}
async function setup() {
  const transport = new ExtensionTransport(),
    sockets: Socket[] = [];
  resources.push({ transport, sockets });
  const path =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\commerce-transport-${randomUUID()}`
      : join(tmpdir(), `${randomUUID()}.sock`);
  await transport.listen(path);
  const client = async () => {
    const socket = connect(path);
    sockets.push(socket);
    await once(socket, 'connect');
    let buffer = Buffer.alloc(0);
    const messages: any[] = [];
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data]);
      while (buffer.length >= 4 && buffer.length >= buffer.readUInt32LE() + 4) {
        const size = buffer.readUInt32LE();
        messages.push(JSON.parse(buffer.subarray(4, 4 + size).toString()));
        buffer = buffer.subarray(4 + size);
      }
    });
    const changed = once(transport, 'changed');
    const hello = frame({
      type: 'hello',
      protocol: 1,
      profileId: 'profile-a',
      instanceId: 'instance-a',
      tabs: [],
    });
    socket.write(hello.subarray(0, 2));
    socket.write(hello.subarray(2));
    await changed;
    return { socket, messages, connection: [...transport.connections.values()][0]! };
  };
  return { transport, client };
}
async function wait(predicate: () => boolean) {
  const end = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() > end) throw Error('Transport did not settle');
    await new Promise((r) => setTimeout(r, 5));
  }
}
describe('Extension Native Messaging transport', () => {
  it('reassembles fragmented Unicode chunks and ignores late replies after cancellation', async () => {
    const { transport, client } = await setup();
    const { socket, messages, connection } = await client();
    const abort = new AbortController();
    const first = transport.request(connection, 'cdp', {}, abort.signal);
    const rejected = expect(first).rejects.toThrow('取消');
    await wait(() => messages.some((m) => m.type === 'request'));
    const old = messages.find((m) => m.type === 'request');
    abort.abort();
    await rejected;
    const second = transport.request(connection, 'tabs');
    await wait(() => messages.filter((m) => m.type === 'request').length === 2);
    const next = messages.filter((m) => m.type === 'request')[1];
    socket.write(frame({ type: 'response', id: old.id, result: 'stale' }));
    const json = JSON.stringify({
      type: 'response',
      id: next.id,
      result: '浏览器🛍️'.repeat(20000),
    });
    const total = Math.ceil(json.length / 60000);
    for (let index = total - 1; index >= 0; index--)
      socket.write(
        frame({
          type: 'chunk',
          id: 'chunk-test',
          index,
          total,
          data: json.slice(index * 60000, (index + 1) * 60000),
        }),
      );
    expect(await second).toBe('浏览器🛍️'.repeat(20000));
  });
  it('rejects pending RPC on disconnect and rejects a previous connection generation', async () => {
    const { transport, client } = await setup();
    const first = await client();
    const pending = transport.request(first.connection, 'cdp');
    const rejected = expect(pending).rejects.toThrow('断开');
    const gone = once(transport, 'disconnected');
    first.socket.destroy();
    await gone;
    await rejected;
    const second = await client();
    expect(second.connection.id).toBe(first.connection.id);
    expect(second.connection.generation).not.toBe(first.connection.generation);
    await expect(transport.request(first.connection, 'tabs')).rejects.toThrow('过期');
    expect(second.messages.filter((m) => m.type === 'request')).toHaveLength(0);
  });
});
