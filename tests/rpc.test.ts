import { afterEach, expect, test } from 'vitest';
import { mkdtemp, access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RustCoreClient } from '@commerce/core-client';
import { commerceToolDefinitions } from '@commerce/harness-integration';

const clients: RustCoreClient[] = [];
async function open(dataDir?: string) {
  const directory = dataDir ?? (await mkdtemp(join(tmpdir(), 'commerce-rpc-test-')));
  const client = new RustCoreClient({ dataDir: directory });
  clients.push(client);
  return { client, directory };
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

test('TypeScript drives Rust, reopens SQLite and resumes only unfinished work', async () => {
  const { client, directory } = await open();
  const product = await client.request('product.create', {
    sku: 'RPC-001',
    name: '测试商品',
    priceMinor: 1000,
    currency: 'USD',
  });
  const task = await client.request('task.create', {
    productId: product.id,
    storeId: 'test-store',
  });
  const draft = await client.request('task.advance', { taskId: task.id });
  expect(draft.status).toBe('waiting_for_review');
  await client.close();
  const { client: restarted } = await open(directory);
  const restored = await restarted.request('task.get', { taskId: task.id });
  expect(restored.draft).toEqual(draft.draft);
  await restarted.request('task.approve', {
    taskId: task.id,
    expectedDraftHash: restored.draftHash!,
  });
  const completed = await restarted.request('task.advance', { taskId: task.id });
  expect(completed.status).toBe('completed');
  expect(completed.steps.map((step) => step.attempts)).toEqual([1, 1]);
});

test('domain failures cross RPC without being mistaken for success', async () => {
  const { client } = await open();
  await expect(
    client.request('product.create', { sku: '', name: 'test', priceMinor: 100, currency: 'USD' }),
  ).rejects.toMatchObject({ domainCode: 'INVALID_PRODUCT' });
  await expect(client.request('task.get', { taskId: 'missing' })).rejects.toMatchObject({
    domainCode: 'TASK_NOT_FOUND',
  });
  const health = await Promise.all(
    Array.from({ length: 8 }, () => client.request('core.health', {})),
  );
  expect(health.every((item) => item.protocolVersion === 1)).toBe(true);
});

test('actual Harness tool definitions prepare a Rust-owned task without publishing', async () => {
  const { client } = await open();
  const definitions = commerceToolDefinitions(client);
  const create = definitions.find((item) => item.name === 'commerce_create_mock_listing_task')!;
  const result = await create.execute(
    { sku: 'HARNESS-001', name: '工具测试商品', priceMinor: 12900, currency: 'CNY' },
    {} as never,
  );
  const task = JSON.parse(result as string);
  expect(task.status).toBe('waiting_for_review');
  expect(task.submission).toBeNull();
  const persisted = await client.request('task.get', { taskId: task.id });
  expect(persisted.input.sku).toBe('HARNESS-001');
  expect(definitions.some((item) => item.name.includes('approve'))).toBe(false);
});

test('missing Rust executable rejects the request and shuts down cleanly', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'commerce-rpc-missing-'));
  const client = new RustCoreClient({
    dataDir: directory,
    binary: join(directory, 'missing-core'),
  });
  clients.push(client);
  await expect(client.request('core.health', {})).rejects.toThrow();
  await client.close();
});

test('framework mode exposes health without enabling business methods or databases', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'commerce-framework-'));
  const dataDir = join(directory, 'unused-business-data');
  const client = new RustCoreClient({ dataDir, mode: 'framework' });
  clients.push(client);
  await expect(client.request('core.health', {})).resolves.toMatchObject({
    protocolVersion: 1,
    mode: 'framework',
    connector: null,
  });
  await expect(client.request('task.list', {})).rejects.toMatchObject({ rpcCode: -32601 });
  await client.close();
  await expect(access(dataDir)).rejects.toMatchObject({ code: 'ENOENT' });
});
