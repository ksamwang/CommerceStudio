import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import type { CommerceProtocol } from '@commerce/contracts';

type Method = keyof CommerceProtocol;
type Pending = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};
export class CoreRpcError extends Error {
  constructor(
    message: string,
    public readonly rpcCode: number,
    public readonly domainCode?: string,
  ) {
    super(message);
    this.name = 'CoreRpcError';
  }
}
export interface CoreClientOptions {
  dataDir: string;
  binary?: string;
  timeoutMs?: number;
  mode?: 'framework' | 'listing-example';
}

export class RustCoreClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private failure: Error | undefined;
  private closing = false;
  private readonly exited: Promise<void>;
  private readonly timeoutMs: number;

  /** Process identity for host lifecycle diagnostics. */
  get processId(): number | undefined {
    return this.child.pid;
  }

  constructor(options: CoreClientOptions) {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const binary =
      options.binary ??
      process.env.COMMERCE_CORE_BIN ??
      resolve(
        root,
        'target/debug',
        process.platform === 'win32' ? 'commerce-rpc.exe' : 'commerce-rpc',
      );
    this.timeoutMs = options.timeoutMs ?? 30_000;
    const args = ['--data-dir', resolve(options.dataDir)];
    if (options.mode === 'framework') args.push('--framework-only');
    this.child = spawn(binary, args, {
      stdio: 'pipe',
      windowsHide: true,
    });
    this.child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    this.child.on('error', (error) => this.fail(error));
    this.child.stdin.on('error', (error) => this.fail(error));
    this.exited = new Promise((done) =>
      this.child.once('close', (code, signal) => {
        this.fail(
          new CoreRpcError(
            `Rust core exited (${signal ?? code}). Query persisted task state before retrying.`,
            -32098,
          ),
        );
        done();
      }),
    );
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      try {
        if (line.length > 1_048_576) throw new Error('RPC response is too large.');
        const response = JSON.parse(line) as {
          jsonrpc?: string;
          id?: number;
          result?: unknown;
          error?: { code: number; message: string; data?: { code?: string } };
        };
        if (
          response.jsonrpc !== '2.0' ||
          typeof response.id !== 'number' ||
          'result' in response === 'error' in response
        )
          throw new Error('Malformed Rust RPC response.');
        const pending = this.pending.get(response.id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(response.id);
        if (response.error)
          pending.reject(
            new CoreRpcError(
              response.error.message,
              response.error.code,
              response.error.data?.code,
            ),
          );
        else pending.resolve(response.result);
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        this.child.kill();
      }
    });
  }

  request<M extends Method>(
    method: M,
    params: CommerceProtocol[M]['params'],
  ): Promise<CommerceProtocol[M]['result']> {
    if (this.failure || this.closing)
      return Promise.reject(this.failure ?? new Error('Rust client is closing.'));
    const id = ++this.nextId;
    return new Promise((resolveResult, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new CoreRpcError(
            'RPC timeout; execution may still finish. Query the task before retrying.',
            -32097,
          ),
        );
      }, this.timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolveResult(value as CommerceProtocol[M]['result']),
        reject,
        timer,
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  private fail(error: Error): void {
    this.failure ??= error;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(this.failure);
    }
    this.pending.clear();
  }

  async close(): Promise<void> {
    if (!this.closing) {
      this.closing = true;
      this.child.stdin.end();
    }
    const timer = setTimeout(() => this.child.kill(), 5000);
    try {
      await this.exited;
    } finally {
      clearTimeout(timer);
    }
  }
}
