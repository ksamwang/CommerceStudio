import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';
import { migrateWorkspace } from './migrate-workspace.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), 'commerce-framework-smoke-'));
const home = join(temporary, 'harness');
const data = join(temporary, 'business-data');
const listener = createServer();
await new Promise((done) => listener.listen(0, '127.0.0.1', done));
const { port } = listener.address();
await new Promise((done) => listener.close(done));
const redact = (text) => text.replace(/([?&]token=)[^\s&]+/g, '$1[redacted]');
const hosts = [];

function launch(extraEnv = {}) {
  const child = fork(fileURLToPath(new URL('./fixtures/framework-host.mjs', import.meta.url)), [], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
    env: {
      ...process.env,
      COMMERCE_HARNESS_HOME: home,
      COMMERCE_DATA_DIR: data,
      COMMERCE_DOCUMENTS_DIR: join(temporary, 'Documents'),
      COMMERCE_WORKSPACE_DIR: '',
      DSH_TELEMETRY_DISABLED: '1',
      FRAMEWORK_TEST_PORT: String(port),
      ...extraEnv,
    },
  });
  let output = '';
  let nextId = 0;
  const pending = new Map();
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // Attach immediately so a failure before the caller awaits readiness is observed.
  ready.catch(() => {});
  const timer = setTimeout(() => rejectReady(new Error('Harness startup timed out.')), 30_000);
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  child.on('error', rejectReady);
  child.on('message', (message) => {
    if (message.ready) {
      clearTimeout(timer);
      resolveReady(message);
      return;
    }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error));
    else waiter.resolve(message.result);
  });
  const closed = new Promise((resolve) =>
    child.on('close', (code) => {
      clearTimeout(timer);
      const error = new Error(`Harness exited (${code}).\n${redact(output)}`);
      rejectReady(error);
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      pending.clear();
      resolve(code);
    }),
  );
  const host = {
    child,
    ready,
    closed,
    bootstrapUrl() {
      return output.match(/dsh web: (http:\/\/\S+)/)?.[1];
    },
    request(action) {
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Timed out: ${action}`));
        }, 20_000);
        pending.set(id, { resolve, reject, timer });
        child.send({ id, action });
      });
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return closed;
      child.send({ action: 'shutdown' });
      const timer = setTimeout(() => child.kill(), 7000);
      try {
        return await closed;
      } finally {
        clearTimeout(timer);
      }
    },
  };
  hosts.push(host);
  return host;
}

try {
  const first = launch();
  const status = await first.ready;
  const workspacePath = join(temporary, 'Documents', 'CommerceStudio', 'default-workspace');
  assert.equal(status.workspace.path, workspacePath);
  assert.equal(existsSync(join(temporary, 'Documents', 'deepseek-harness')), false);
  assert.equal(status.health.mode, 'framework');
  assert.equal(status.health.connector, null);
  assert.equal(status.businessToolsRegistered, false);
  assert.equal(status.browserToolRegistered, true, 'Desktop browser tool must be registered.');
  assert.equal(status.taobaoToolsRegistered, true, 'Taobao API tools must reuse the Harness Host.');
  assert.equal(status.accountModelDisabled, true, 'Account-only model provider must be disabled.');
  assert(
    Object.values(status.services).every(Boolean),
    'Required Harness services must be mounted.',
  );
  const bootstrap = first.bootstrapUrl();
  assert(bootstrap, 'Harness must provide its authenticated internal renderer entry.');
  const handoff = await fetch(bootstrap, { redirect: 'manual' });
  assert([302, 303].includes(handoff.status), 'Harness must redirect after token exchange.');
  const cookie = handoff.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert(cookie, 'Harness must establish its internal renderer session.');
  const page = await fetch(`http://127.0.0.1:${port}/`, { headers: { cookie } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert(html.includes('<html'), 'Harness must serve its actual renderer.');
  assert(html.includes('@commerce/app'), 'CommerceStudio client extension must be mounted.');
  assert(
    html.includes('@deepseek-ai/dsh-client-ui-sidebar-browser'),
    'Harness Browser panel must be enabled.',
  );
  assert(
    !html.includes('@deepseek-ai/dsh-client-ui-settings-account'),
    'Official account UI must be disabled.',
  );
  assert(
    !html.includes('@deepseek-ai/dsh-client-ui-brand-official'),
    'Official brand must be disabled.',
  );
  const remote = await fetch(`http://127.0.0.1:${port}/api/commerceFramework/health`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: 'framework-health',
      method: 'commerceFramework/health',
      payload: { args: {} },
    }),
  });
  assert.equal(remote.status, 200);
  const remoteResult = await remote.json();
  assert.equal(remoteResult.result.ok, true, JSON.stringify(remoteResult));
  assert.equal(remoteResult.result.value.mode, 'framework');
  const invalidRemote = await fetch(`http://127.0.0.1:${port}/api/commerceFramework/health`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: 'framework-invalid',
      method: 'commerceFramework/health',
      payload: { args: { unexpected: true } },
    }),
  });
  assert.equal(
    (await invalidRemote.json()).result.ok,
    false,
    'Gateway must reject undeclared inputs.',
  );
  const untrusted = await fetch(`http://127.0.0.1:${port}/api/unknown`, { method: 'POST' });
  assert.equal(untrusted.status, 401);
  const saved = await first.request('save');
  assert.equal(saved.sessionCwd, workspacePath);
  assert.equal(saved.sessionRestored, true);
  assert.equal(saved.modelEndpoint, 'http://127.0.0.1:1/anthropic');
  assert.equal(await first.stop(), 0);
  assert.throws(() => process.kill(status.corePid, 0), 'Rust must exit with its Harness owner.');

  const second = launch();
  await second.ready;
  const restored = await second.request('resume');
  assert.equal(restored.sessionRestored, true);
  assert.equal(restored.modelEndpoint, saved.modelEndpoint);
  assert.deepEqual(restored.workspace, saved.workspace);
  assert.equal(restored.sessionCwd, workspacePath);
  assert.equal(await second.stop(), 0);
  assert.equal(existsSync(data), false, 'Framework boot must not create business databases.');

  // Exercise relocation against actual Harness artifacts, then resume the same session.
  const legacyHome = join(temporary, 'legacy-home');
  const legacyPath = join(temporary, 'legacy-Documents', 'deepseek-harness', 'default-workspace');
  const newPath = join(temporary, 'legacy-Documents', 'CommerceStudio', 'default-workspace');
  const legacy = launch({ COMMERCE_HARNESS_HOME: legacyHome, COMMERCE_WORKSPACE_DIR: legacyPath });
  const legacyStatus = await legacy.ready;
  const legacySaved = await legacy.request('save');
  await legacy.stop();
  await writeFile(join(legacyPath, 'working-file.txt'), 'Keep the workspace file.');
  const artifactPath = async () => {
    const files = await readdir(join(legacyHome, 'sessions'), { recursive: true });
    return join(
      legacyHome,
      'sessions',
      files.find((path) => path.endsWith('.zstd')),
    );
  };
  const before = await readFile(await artifactPath());
  const eventBytes = (buffer) =>
    buffer.subarray(zstdDecompressSync(buffer, { info: true }).engine.bytesWritten);
  const moved = await migrateWorkspace({ home: legacyHome, from: legacyPath, to: newPath });
  assert.equal(moved.sessions, 1);
  assert.deepEqual(
    eventBytes(await readFile(await artifactPath())),
    eventBytes(before),
    'Event history must remain byte-identical.',
  );
  assert.equal(
    await readFile(join(newPath, 'working-file.txt'), 'utf8'),
    'Keep the workspace file.',
  );
  assert.equal(
    await readFile(join(legacyPath, 'working-file.txt'), 'utf8'),
    'Keep the workspace file.',
  );
  assert.equal(
    (await migrateWorkspace({ home: legacyHome, from: legacyPath, to: newPath })).migrated,
    false,
  );
  const migrated = launch({ COMMERCE_HARNESS_HOME: legacyHome, COMMERCE_WORKSPACE_DIR: newPath });
  const migratedStatus = await migrated.ready;
  const migratedSession = await migrated.request('resume');
  assert.equal(migratedStatus.workspace.id, legacyStatus.workspace.id);
  assert.equal(migratedSession.sessionCwd, newPath);
  assert.deepEqual(migratedSession.workspace.sessionIds, legacySaved.workspace.sessionIds);
  assert.equal(migratedSession.modelEndpoint, legacySaved.modelEndpoint);
  assert.equal(await migrated.stop(), 0);

  const missing = launch({ COMMERCE_CORE_BIN: join(temporary, 'missing-core') });
  await assert.rejects(missing.ready);
  assert.equal(await missing.closed, 1);
  console.log(
    JSON.stringify(
      {
        result: 'passed',
        harnessRenderer: true,
        frameworkGatewayToRust: true,
        modelSettingsPersisted: true,
        sessionResumedAfterRestart: true,
        commerceWorkspaceDefault: true,
        workspaceRelocationAndResume: true,
        sessionEventHistoryPreserved: true,
        rustLifecycle: true,
        businessExamplesDisabled: true,
        missingCoreFailsStartup: true,
        modelCalls: 0,
      },
      null,
      2,
    ),
  );
} finally {
  await Promise.allSettled(hosts.map((host) => host.stop()));
}
