import { expect, test } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { migrateWorkspace, restoreWorkspaceMigration } from '../scripts/migrate-workspace.mjs';

async function fixture(version = 4) {
  const root = await mkdtemp(join(tmpdir(), 'commerce-relocation-'));
  const home = join(root, 'home');
  const from = join(root, 'deepseek-harness', 'default-workspace');
  const to = join(root, 'CommerceStudio', 'default-workspace');
  const directory = join(home, 'sessions', 'old-group', 'session-history');
  await mkdir(directory, { recursive: true });
  await mkdir(join(home, 'storages', 'session_projcache'), { recursive: true });
  await writeFile(join(home, 'storages', 'session_projcache', 'derived.json'), 'derived cache');
  await mkdir(from, { recursive: true });
  await writeFile(join(from, 'work.txt'), 'Keep my work.');
  const registry = JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: ['workspace'], defaultWorkspaceId: 'workspace' },
    tables: {
      workspaces: {
        workspace: { path: from, title: 'My workspace', sessionIds: ['session-history'] },
      },
    },
  });
  await writeFile(join(home, 'storages', 'workspace.json'), registry);
  const header = JSON.stringify({ type: 'session', version, id: 'session-history', cwd: from });
  const event = JSON.stringify({ type: 'message', seq: 0, data: { text: from } });
  const compress = (text: string) =>
    zstdCompressSync(text + '\n', { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  const body = compress(event);
  const bytes = Buffer.concat([compress(header), body]);
  const artifact = join(directory, `session.v${version}.jsonl.zstd`);
  await writeFile(artifact, bytes);
  return { home, from, to, artifact, bytes, body, registry };
}

test('relocation preserves IDs, event bytes, user files and original artifacts in a backup', async () => {
  const f = await fixture();
  const result = await migrateWorkspace(f);
  expect(result.sessions).toBe(1);
  const files = await readdir(join(f.home, 'sessions'), { recursive: true });
  const moved = await readFile(
    join(
      f.home,
      'sessions',
      files.find((file) => file.endsWith('.zstd'))!,
    ),
  );
  const decoded = zstdDecompressSync(moved, { info: true });
  expect(JSON.parse(decoded.buffer.toString()).cwd).toBe(f.to);
  expect(moved.subarray(decoded.engine.bytesWritten)).toEqual(f.body);
  expect(await readFile(join(f.from, 'work.txt'), 'utf8')).toBe('Keep my work.');
  expect(await readFile(join(f.to, 'work.txt'), 'utf8')).toBe('Keep my work.');
  expect(existsSync(join(f.home, 'storages', 'session_projcache'))).toBe(false);
  expect(
    await readFile(
      join(
        result.backup,
        'retired',
        'sessions',
        'old-group',
        'session-history',
        'session.v4.jsonl.zstd',
      ),
    ),
  ).toEqual(f.bytes);
  expect((await migrateWorkspace(f)).migrated).toBe(false);
});

test('an interrupted commit can restore its original registry, sessions and derived cache', async () => {
  const f = await fixture();
  const result = await migrateWorkspace(f);
  // Simulate termination after the registry commit and before removing the pending marker.
  await writeFile(
    join(f.home, 'workspace-migration.pending.json'),
    JSON.stringify({ backup: result.backup }),
  );
  await restoreWorkspaceMigration(f.home);
  expect(await readFile(join(f.home, 'storages', 'workspace.json'), 'utf8')).toBe(f.registry);
  expect(await readFile(f.artifact)).toEqual(f.bytes);
  expect(
    await readFile(join(f.home, 'storages', 'session_projcache', 'derived.json'), 'utf8'),
  ).toBe('derived cache');
  expect(existsSync(join(f.home, 'workspace-migration.pending.json'))).toBe(false);
});

test('destination conflicts are refused without changing files or registry', async () => {
  const f = await fixture();
  await mkdir(f.to, { recursive: true });
  await writeFile(join(f.to, 'work.txt'), 'Existing work.');
  await expect(migrateWorkspace(f)).rejects.toThrow('Destination must be empty');
  expect(await readFile(join(f.to, 'work.txt'), 'utf8')).toBe('Existing work.');
  expect(await readFile(join(f.home, 'storages', 'workspace.json'), 'utf8')).toBe(f.registry);
});

test('unknown storage generations and damaged frames fail before changing active state', async () => {
  const unknown = await fixture(5);
  await expect(migrateWorkspace(unknown)).rejects.toThrow('Unsupported session generation');
  const damaged = await fixture();
  damaged.bytes[damaged.bytes.length - 1]! ^= 1;
  await writeFile(damaged.artifact, damaged.bytes);
  await expect(migrateWorkspace(damaged)).rejects.toThrow();
  for (const f of [unknown, damaged]) {
    expect(existsSync(f.to)).toBe(false);
    expect(await readFile(join(f.home, 'storages', 'workspace.json'), 'utf8')).toBe(f.registry);
  }
});
