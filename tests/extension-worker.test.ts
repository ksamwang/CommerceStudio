import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';

it('extension respects manual pause, explicit resume and disconnect cleanup without replay', async () => {
  const event = () => {
    const listeners: Function[] = [];
    return {
      addListener: (fn: Function) => listeners.push(fn),
      emit: (...args: any[]) => listeners.forEach((fn) => fn(...args)),
    };
  };
  const sent: any[] = [],
    calls: any[] = [],
    local: any = {},
    session: any = {};
  const port = {
    onMessage: event(),
    onDisconnect: event(),
    postMessage: (m: any) => sent.push(m),
    disconnect: () => {},
  };
  const store = (data: any) => ({
    get: async () => ({ ...data }),
    set: async (value: any) => Object.assign(data, value),
  });
  const chrome = {
    runtime: {
      connectNative: () => port,
      onMessage: event(),
      onStartup: event(),
      onInstalled: event(),
      lastError: undefined,
    },
    debugger: {
      onEvent: event(),
      onDetach: event(),
      attach: async (t: any) => {
        calls.push(['attach', t]);
      },
      detach: async (t: any) => {
        calls.push(['detach', t]);
      },
      sendCommand: async (t: any, m: string, p: any) => {
        calls.push([m, t, p]);
        return {};
      },
    },
    storage: { local: store(local), session: store(session) },
    downloads: {
      onCreated: event(),
      search: async () => [],
      cancel: async (id: number) => {
        calls.push(['cancel-download', id]);
      },
    },
    tabs: {
      query: async () => [{ id: 1, windowId: 7, active: true, url: 'https://example.test' }],
      onCreated: event(),
      onUpdated: event(),
      onRemoved: event(),
      onActivated: event(),
    },
    windows: { getLastFocused: async () => ({ id: 7, focused: true }) },
    alarms: { onAlarm: event(), create: () => {} },
  };
  runInNewContext(await readFile('extensions/chrome/background.js', 'utf8'), {
    chrome,
    crypto: webcrypto,
    navigator: { userAgent: 'Chrome' },
    console,
  });
  const wait = async (p: () => boolean) => {
    const end = Date.now() + 2000;
    while (!p()) {
      if (Date.now() > end) throw Error('Worker did not settle');
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  await wait(() => sent.some((m) => m.type === 'hello'));
  port.onMessage.emit({ type: 'welcome' });
  let id = 0;
  const request = async (op: string, args: any = { tabId: 1 }) => {
    const key = String(++id);
    port.onMessage.emit({ type: 'request', id: key, op, args });
    await wait(() => sent.some((m) => m.type === 'response' && m.id === key));
    return sent.find((m) => m.type === 'response' && m.id === key);
  };
  await request('attach');
  expect(calls.filter((c) => c[0] === 'attach')).toHaveLength(1);
  chrome.debugger.onDetach.emit({ tabId: 1 }, 'canceled_by_user');
  expect((await request('attach')).error).toContain('暂停');
  expect(sent.some((m) => m.event === 'paused' && m.paused)).toBe(true);
  const popup = (message: any) =>
    new Promise<any>((resolve) => chrome.runtime.onMessage.emit(message, {}, resolve));
  expect((await popup({ type: 'resume' })).paused).toBe(false);
  await request('attach');
  expect(calls.filter((c) => c[0] === 'attach')).toHaveLength(2);
  chrome.runtime.onMessage.emit({ type: 'user-input', kind: 'key' }, { tab: { id: 1 } }, () => {});
  expect(sent.some((m) => m.event === 'input' && m.kind === 'key')).toBe(true);
  await request('downloads', { tabId: 1, op: 'disable' });
  chrome.downloads.onCreated.emit({ id: 42 });
  expect(calls.some((c) => c[0] === 'cancel-download' && c[1] === 42)).toBe(true);
  port.onDisconnect.emit();
  await wait(() => calls.some((c) => c[0] === 'detach'));
  expect(calls.filter((c) => c[0] === 'attach')).toHaveLength(2);
});
