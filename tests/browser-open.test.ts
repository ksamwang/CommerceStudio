import { expect, test } from 'vitest';
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { BrowserBroker } from '../apps/commerce/src/browser-broker.js';
import {
  browserUrl,
  browserActionSchema,
  type BrowserCommand,
  type BrowserReply,
} from '../apps/commerce/src/browser-protocol.js';
import { BrowserNavigation } from '../apps/desktop/src/browser-navigation.js';

class Queue<T> implements AsyncIterable<T> {
  private values: T[] = [];
  private wake = () => {};
  private closed = false;
  push(value: T) {
    this.values.push(value);
    this.wake();
  }
  close() {
    this.closed = true;
    this.wake();
  }
  async *[Symbol.asyncIterator]() {
    while (!this.closed) {
      if (this.values.length) yield this.values.shift()!;
      else
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
    }
  }
}
async function connection(broker: BrowserBroker, sessionId = 'session-a') {
  const input = new Queue<BrowserReply>();
  const output = new Queue<BrowserCommand>();
  const abort = new AbortController();
  const pump = (async () => {
    for await (const item of broker.connect(sessionId, input, abort.signal)) output.push(item);
  })();
  const reader = output[Symbol.asyncIterator]();
  expect((await reader.next()).value).toEqual({ kind: 'ready' });
  return {
    input,
    next: () => reader.next(),
    async close() {
      abort.abort();
      input.close();
      output.close();
      await pump;
    },
  };
}

test('browser tool requests wait for the matching acknowledgement and never cross sessions', async () => {
  const broker = new BrowserBroker();
  const channel = await connection(broker);
  try {
    await expect(
      broker.open('session-b', 'https://example.test/', new AbortController().signal),
    ).rejects.toThrow('未连接');
    const signal = new AbortController().signal;
    let settled = false;
    const result = broker.open('session-a', 'https://example.test/', signal).finally(() => {
      settled = true;
    });
    const command = (await channel.next()).value!;
    expect(command.kind).toBe('open');
    if (command.kind !== 'open') throw new Error('Missing command');
    await expect(broker.open('session-a', 'https://duplicate.test/', signal)).rejects.toThrow(
      '正在进行',
    );
    channel.input.push({
      id: 'another-request',
      result: { status: 'loaded', url: 'https://wrong.test/', title: 'Wrong' },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    channel.input.push({
      id: command.id,
      result: { status: 'loaded', url: 'https://example.test/', title: 'Example' },
    });
    await expect(result).resolves.toMatchObject({ status: 'loaded', title: 'Example' });
  } finally {
    await channel.close();
  }
});

test('cancellation and timeout remove queued opens and do not report success', async () => {
  const broker = new BrowserBroker(25);
  const channel = await connection(broker);
  try {
    const abort = new AbortController();
    const cancelled = expect(
      broker.open('session-a', 'https://example.test/', abort.signal),
    ).rejects.toThrow('取消');
    abort.abort();
    await cancelled;
    expect((await channel.next()).value?.kind).toBe('cancel');
    const timedOut = expect(
      broker.open('session-a', 'https://example.test/', new AbortController().signal),
    ).rejects.toThrow('超时');
    expect((await channel.next()).value?.kind).toBe('open');
    await timedOut;
    expect((await channel.next()).value?.kind).toBe('cancel');
  } finally {
    await channel.close();
  }
});

test('renderer loss rejects in-flight requests and a fresh connection never replays them', async () => {
  const broker = new BrowserBroker();
  const old = await connection(broker);
  const failed = expect(
    broker.open('session-a', 'https://example.test/', new AbortController().signal),
  ).rejects.toThrow('断开');
  expect((await old.next()).value?.kind).toBe('open');
  await old.close();
  await failed;
  const fresh = await connection(broker);
  try {
    const result = broker.open('session-a', 'https://new.test/', new AbortController().signal);
    const command = (await fresh.next()).value!;
    expect(command.kind).toBe('open');
    if (command.kind !== 'open') throw new Error('Missing new command');
    expect(command.url).toBe('https://new.test/');
    fresh.input.push({
      id: command.id,
      result: { status: 'failed', message: 'Native navigation failed' },
    });
    await expect(result).rejects.toThrow('Native navigation failed');
  } finally {
    await fresh.close();
  }
});

test('browser addresses reject credentials, non-web schemes and application Host aliases', () => {
  expect(browserUrl('https://loshin.org')).toBe('https://loshin.org/');
  const host = 'http://127.0.0.1:12345';
  for (const value of [
    'javascript:alert(1)',
    'file:///C:/secret',
    'https://user:pass@example.test',
    'http://localhost:12345',
    'http://[::1]:12345',
    host,
  ])
    expect(() => browserUrl(value, host)).toThrow();
  expect(browserUrl('http://127.0.0.1:23456/test', host)).toBe('http://127.0.0.1:23456/test');
});

test('browser operations accept only bounded capabilities, never arbitrary scripts or transports', () => {
  for (const action of [
    { action: 'evaluate', code: 'process.exit()' },
    { action: 'fill', tabId: 'a', ref: 'b', text: 'x', script: 'alert(1)' },
    { action: 'read', limit: 100000 },
    { action: 'wait', tabId: 'a', text: 'x', timeoutMs: 60000 },
    { action: 'pointer', tabId: 'a', screenshotId: 'b', kind: 'click', x: -1, y: 0 },
  ])
    expect(browserActionSchema.safeParse(action).success).toBe(false);
  expect(browserActionSchema.parse({ action: 'read' })).toEqual({
    action: 'read',
    offset: 0,
    limit: 200,
  });
});

test('browser actions use the same session-bound broker, matched results and cancellation', async () => {
  const broker = new BrowserBroker();
  const channel = await connection(broker);
  try {
    const result = broker.execute(
      'session-a',
      browserActionSchema.parse({ action: 'read' }),
      new AbortController().signal,
    );
    const command = (await channel.next()).value!;
    if (command.kind !== 'execute') throw new Error('Missing action command');
    expect(command.action.action).toBe('read');
    channel.input.push({
      id: command.id,
      result: { status: 'ok', tabId: 'tab-a', data: '{"elements":[]}' },
    });
    await expect(result).resolves.toMatchObject({ status: 'ok', tabId: 'tab-a' });
    const abort = new AbortController();
    const cancelled = expect(
      broker.execute('session-a', { action: 'click', tabId: 'tab-a', ref: 'ref-a' }, abort.signal),
    ).rejects.toThrow('取消');
    abort.abort();
    await cancelled;
    expect((await channel.next()).value?.kind).toBe('cancel');
  } finally {
    await channel.close();
  }
});

function navigationFixture() {
  let url = 'about:blank';
  const guest = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getURL: () => url,
    getTitle: () => 'Native title',
  });
  const navigation = new BrowserNavigation(guest as unknown as WebContents, (value) =>
    value.startsWith('https://'),
  );
  return {
    guest,
    navigation,
    start(value: string) {
      url = value;
      guest.emit('did-start-navigation', {}, value, false, true);
    },
    url(value: string) {
      url = value;
    },
  };
}
test('a blank frame or requested URL is insufficient; success requires native load completion', async () => {
  const f = navigationFixture();
  let settled = false;
  const result = f.navigation
    .observe('https://example.test/', new AbortController().signal)
    .finally(() => {
      settled = true;
    });
  f.guest.emit('did-finish-load');
  f.start('https://example.test/');
  await new Promise((resolve) => setImmediate(resolve));
  expect(settled).toBe(false);
  f.guest.emit('will-redirect', {}, 'https://example.test/redirected', false, true);
  f.url('https://example.test/redirected');
  f.guest.emit('did-finish-load');
  await expect(result).resolves.toEqual({
    status: 'loaded',
    url: 'https://example.test/redirected',
    title: 'Native title',
  });
});
test('HTTP errors, native errors and closed tabs are observable failures', async () => {
  for (const event of ['http', 'network', 'closed']) {
    const f = navigationFixture();
    f.start('https://example.test/');
    const result = expect(
      f.navigation.observe('https://example.test/', new AbortController().signal),
    ).rejects.toThrow();
    if (event === 'http') f.guest.emit('did-navigate', {}, 'https://example.test/', 404);
    else if (event === 'network')
      f.guest.emit(
        'did-fail-load',
        {},
        -105,
        'ERR_NAME_NOT_RESOLVED',
        'https://example.test/',
        true,
      );
    else f.guest.emit('destroyed');
    await result;
  }
});
