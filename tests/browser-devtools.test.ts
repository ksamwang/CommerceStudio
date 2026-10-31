import { expect, test } from 'vitest';
import { browserActionSchema } from '../apps/commerce/src/browser-protocol.js';
import { browserPayload, browserRedact } from '../apps/desktop/src/browser-devtools.js';
import { BrowserRuntimeResults } from '../apps/desktop/src/browser-runtime.js';

test('DevTools actions keep bounded domain capabilities and reject transport/path injection', () => {
  for (const action of [
    { action: 'network', tabId: 'a', op: 'sendCommand', method: 'Runtime.evaluate' },
    { action: 'cookies', tabId: 'a', op: 'list', domain: 'unrelated.test' },
    { action: 'upload', tabId: 'a', ref: 'b', files: ['C:/private.txt'] },
    { action: 'downloads', tabId: 'a', op: 'configure', path: 'C:/Windows' },
    { action: 'sources', tabId: 'a', op: 'read', code: 'alert(1)' },
    { action: 'performance', tabId: 'a', op: 'trace_start', categories: '*' },
    { action: 'dom', tabId: 'a', op: 'tree', depth: 100 },
    { action: 'emulate', tabId: 'a', op: 'set', cpuRate: 1000 },
  ])
    expect(browserActionSchema.safeParse(action).success).toBe(false);
  expect(browserActionSchema.parse({ action: 'network', tabId: 'a', op: 'list' })).toMatchObject({
    body: 'none',
    bodyOffset: 0,
    revealValues: false,
    offset: 0,
    limit: 50,
  });
  expect(browserActionSchema.safeParse({ action: 'dom', tabId: 'a', op: 'tree' }).success).toBe(
    true,
  );
});

test('large network payloads can be paged without losing content or splitting secret redaction', () => {
  const body = JSON.stringify({
    text: 'x'.repeat(60000),
    access_token: 'do-not-disclose',
    nested: { apiKey: 'private-key' },
  });
  const safe = browserPayload(body);
  const pages = [];
  for (let offset = 0; offset < safe.length; offset += 40000)
    pages.push(safe.slice(offset, offset + 40000));
  expect(JSON.parse(pages.join(''))).toEqual({
    text: 'x'.repeat(60000),
    access_token: '[redacted]',
    nested: { apiKey: '[redacted]' },
  });
  expect(browserPayload(body, true)).toBe(body);
  expect(() => browserPayload('x'.repeat(1000001))).toThrow('1 MB');
});

test('redaction covers property descriptors, authorization headers, JSON and form URLs', () => {
  expect(browserRedact({ name: 'access_token', value: 'secret' })).toEqual({
    name: 'access_token',
    value: '[redacted]',
  });
  expect(
    browserRedact({
      authorization: 'Bearer credential',
      body: '{"password":"secret","product":"demo"}',
    }),
  ).toEqual({ authorization: '[redacted]', body: '{"password":"[redacted]","product":"demo"}' });
  expect(browserPayload('https://example.test/?token=credential&sku=123')).not.toContain(
    'credential',
  );
});

test('raw CDP responses retain complete JSON across pages and expire explicitly', () => {
  const results = new BrowserRuntimeResults(160000);
  const value = { result: { value: 'x'.repeat(90000), access_token: 'fixture-raw-value' } };
  results.set('large', value);
  const first = results.response('large');
  expect(first).toHaveProperty('nextOffset', 12000);
  let json = '',
    offset = 0;
  do {
    const page = results.read('large', offset, 40000);
    json += page.resultJson;
    if (page.nextOffset === null) break;
    offset = page.nextOffset;
  } while (true);
  expect(JSON.parse(json)).toEqual(value);
  results.set('new', { value: 'y'.repeat(90000) });
  expect(() => results.read('large')).toThrow('过期');
  expect(() => results.set('oversized', 'z'.repeat(160001))).toThrow('缓冲容量');
});
