import { EventEmitter } from 'node:events';
import { createServer, type Socket, type Server } from 'node:net';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function browserPipeName() {
  if (process.env.COMMERCE_BROWSER_PIPE) return process.env.COMMERCE_BROWSER_PIPE;
  const user = (process.env.USERNAME ?? process.env.USER ?? 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\commercestudio-browser-${user}`
    : join(tmpdir(), `commercestudio-browser-${user}.sock`);
}
export interface ChromeTab {
  id: number;
  windowId: number;
  url: string;
  title: string;
  active: boolean;
  focused?: boolean;
  status?: string;
}
export interface ExtensionConnection {
  id: string;
  profileId: string;
  instanceId: string;
  name: string;
  browser: string;
  generation: string;
  tabs: ChromeTab[];
  socket: Socket;
}
interface Pending {
  connection: ExtensionConnection;
  resolve(value: any): void;
  reject(error: Error): void;
}

/** Chrome native-messaging framing over a local duplex pipe. Never retries an RPC. */
export class ExtensionTransport extends EventEmitter {
  readonly connections = new Map<string, ExtensionConnection>();
  private server: Server | undefined;
  private sockets = new Set<Socket>();
  private pending = new Map<string, Pending>();
  async listen(endpoint = browserPipeName()) {
    this.server = createServer((socket) => this.accept(socket));
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(endpoint, () => {
        this.server!.off('error', reject);
        resolve();
      });
    });
  }
  private send(socket: Socket, message: unknown) {
    const json = JSON.stringify(message);
    const sendFrame = (value: unknown) => {
      const body = Buffer.from(JSON.stringify(value));
      const size = Buffer.alloc(4);
      size.writeUInt32LE(body.length);
      socket.write(Buffer.concat([size, body]));
    };
    if (json.length < 60000) sendFrame(message);
    else {
      const id = randomUUID(),
        total = Math.ceil(json.length / 60000);
      for (let index = 0; index < total; index++)
        sendFrame({
          type: 'chunk',
          id,
          index,
          total,
          data: json.slice(index * 60000, (index + 1) * 60000),
        });
    }
  }
  private accept(socket: Socket) {
    this.sockets.add(socket);
    let buffer = Buffer.alloc(0);
    let connection: ExtensionConnection | undefined;
    const chunks = new Map<
      string,
      { parts: string[]; total: number; size: number; count: number }
    >();
    const receive = (message: any) => {
      if (message?.type === 'chunk') {
        if (
          !Number.isInteger(message.total) ||
          message.total < 1 ||
          message.total > 300 ||
          !Number.isInteger(message.index) ||
          message.index < 0 ||
          message.index >= message.total ||
          typeof message.id !== 'string' ||
          typeof message.data !== 'string' ||
          message.data.length > 60000
        )
          throw new Error('Invalid native message chunk.');
        let row = chunks.get(message.id);
        if (!row) {
          if (chunks.size >= 10) throw new Error('Too many incomplete native messages.');
          row = { parts: [], total: message.total, size: 0, count: 0 };
          chunks.set(message.id, row);
        }
        if (row.total !== message.total || row.parts[message.index] !== undefined)
          throw new Error('Invalid chunk sequence.');
        row.parts[message.index] = message.data;
        row.size += message.data.length;
        row.count++;
        if (row.size > 18000000) throw new Error('Native message too large.');
        if (row.count === row.total) {
          chunks.delete(message.id);
          receive(JSON.parse(row.parts.join('')));
        }
        return;
      }
      if (message?.type === 'hello') {
        if (
          connection ||
          message.protocol !== 1 ||
          !/^[\w-]{1,100}$/.test(message.profileId) ||
          !/^[\w-]{1,100}$/.test(message.instanceId) ||
          !Array.isArray(message.tabs)
        )
          throw new Error('Invalid browser handshake.');
        const id = `${message.profileId}.${message.instanceId}`;
        this.connections.get(id)?.socket.destroy();
        connection = {
          id,
          profileId: message.profileId,
          instanceId: message.instanceId,
          name: String(message.name ?? 'Chrome'),
          browser: String(message.browser ?? 'Chromium'),
          generation: randomUUID().slice(0, 8),
          tabs: message.tabs,
          socket,
        };
        this.connections.set(id, connection);
        this.send(socket, { type: 'welcome', protocol: 1 });
        this.emit('changed');
        return;
      }
      if (!connection) throw new Error('Browser handshake required.');
      if (message?.type === 'response') {
        const pending = this.pending.get(message.id);
        if (pending?.connection !== connection) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(String(message.error)));
        else pending.resolve(message.result);
      } else if (message?.type === 'tabs' && Array.isArray(message.tabs)) {
        connection.tabs = message.tabs;
        this.emit('changed');
      } else if (message?.type === 'name') {
        connection.name = String(message.name).slice(0, 80);
        this.emit('changed');
      } else if (message?.type === 'event') this.emit('event', connection, message);
      else if (message?.type === 'ping') this.send(socket, { type: 'pong' });
    };
    socket.on('data', (data) => {
      try {
        buffer = Buffer.concat([buffer, data]);
        while (buffer.length >= 4) {
          const size = buffer.readUInt32LE();
          if (size > 1000000) throw new Error('Native frame too large.');
          if (buffer.length < size + 4) break;
          const body = buffer.subarray(4, size + 4);
          buffer = buffer.subarray(size + 4);
          receive(JSON.parse(body.toString('utf8')));
        }
      } catch {
        socket.destroy();
      }
    });
    socket.on('error', () => {});
    socket.once('close', () => {
      this.sockets.delete(socket);
      if (!connection) return;
      if (this.connections.get(connection.id) === connection)
        this.connections.delete(connection.id);
      for (const [id, pending] of this.pending)
        if (pending.connection === connection) {
          this.pending.delete(id);
          pending.reject(new Error('浏览器扩展连接已断开；操作结果待确认，不得自动重放。'));
        }
      this.emit('disconnected', connection);
      this.emit('changed');
    });
  }
  async request(
    connection: ExtensionConnection,
    op: string,
    args: object = {},
    signal?: AbortSignal,
  ): Promise<any> {
    signal?.throwIfAborted();
    if (this.connections.get(connection.id) !== connection)
      throw new Error('浏览器连接已过期，请重新选择。');
    const id = randomUUID();
    let timer: ReturnType<typeof setTimeout>;
    const cancel = () => {
      this.send(connection.socket, { type: 'cancel', id });
      this.pending
        .get(id)
        ?.reject(new Error('浏览器请求已取消或超时；操作可能已发出，不得自动重放。'));
      this.pending.delete(id);
    };
    try {
      return await new Promise((resolve, reject) => {
        this.pending.set(id, { connection, resolve, reject });
        signal?.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(cancel, 18000);
        this.send(connection.socket, { type: 'request', id, op, args });
      });
    } finally {
      clearTimeout(timer!);
      signal?.removeEventListener('abort', cancel);
      this.pending.delete(id);
    }
  }
  async close() {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve(),
    );
  }
}
