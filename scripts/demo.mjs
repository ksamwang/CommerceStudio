import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { RustCoreClient } from '@commerce/core-client';

const dataDir = await mkdtemp(join(tmpdir(), 'commerce-studio-demo-'));
let core = new RustCoreClient({ dataDir });
try {
  const product = await core.request('product.create', {
    sku: 'CS-DEMO-001',
    name: '演示商品',
    priceMinor: 12900,
    currency: 'CNY',
  });
  const task = await core.request('task.create', { productId: product.id, storeId: 'demo-store' });
  const draft = await core.request('task.advance', { taskId: task.id });
  assert.equal(draft.status, 'waiting_for_review');
  await core.close();
  core = new RustCoreClient({ dataDir });
  const restored = await core.request('task.get', { taskId: task.id });
  assert.deepEqual(restored.draft, draft.draft);
  await core.request('task.approve', { taskId: task.id, expectedDraftHash: restored.draftHash });
  const completed = await core.request('task.advance', { taskId: task.id });
  const repeated = await core.request('task.advance', { taskId: task.id });
  assert.equal(completed.status, 'completed');
  assert.equal(repeated.submission.id, completed.submission.id);
  assert.equal(repeated.steps[0].attempts, 1);
  assert.equal(repeated.steps[1].attempts, 1);
  console.log(
    JSON.stringify(
      {
        result: 'passed',
        dataDir,
        taskId: task.id,
        restartedCore: true,
        status: completed.status,
        platform: completed.submission.platform,
        prepareAttempts: repeated.steps[0].attempts,
        submitAttempts: repeated.steps[1].attempts,
      },
      null,
      2,
    ),
  );
} finally {
  await core.close();
}
