// Offline relocation for the pinned Harness 0.2.1-rc.5 storage formats.
// The public registry and session APIs intentionally expose immutable paths.
// Close CommerceStudio before running; never edit event payloads or credentials.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  cp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';

const pendingName = 'workspace-migration.pending.json';
const samePath = (a, b) =>
  process.platform === 'win32'
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b);
const contains = (root, path) => {
  const part = relative(root, path);
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`));
};
const inside = (root, path) => {
  const absolute = resolve(root, path);
  const part = relative(root, absolute);
  assert(
    part && !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`),
    'Migration path must stay inside its root.',
  );
  return absolute;
};
async function atomicWrite(path, content) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
  await rename(temporary, path);
}
async function files(root) {
  if (!existsSync(root)) return [];
  const result = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    assert(
      !entry.isSymbolicLink(),
      'Relocation refuses symbolic links; resolve them explicitly first.',
    );
    const path = join(root, entry.name);
    if (entry.isDirectory()) result.push(...(await files(path)));
    else result.push(path);
  }
  return result;
}
// Match the pinned provider's documented readable project-directory encoding.
function projectKey(cwd) {
  let result = '';
  let separator = false;
  for (let i = 0; i < cwd.length; i++) {
    const ch = cwd[i];
    if ('/\\:'.includes(ch)) {
      if (!separator) result += '-';
      separator = true;
    } else {
      result += /^[A-Za-z0-9._-]$/.test(ch)
        ? ch
        : `~${cwd.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}`;
      separator = false;
    }
  }
  return `--${(result.replace(/^-+/, '') || 'root').slice(0, 251)}--`;
}
function relocateHeader(bytes, path, from, to) {
  const compressed = path.endsWith('.zstd');
  const first = compressed ? zstdDecompressSync(bytes, { info: true }) : undefined;
  const plaintext = first ? first.buffer : bytes;
  const newline = plaintext.indexOf(10);
  assert(newline >= 0, 'Session header must end with a newline.');
  const header = JSON.parse(plaintext.subarray(0, newline).toString('utf8'));
  if (!header.cwd || !samePath(header.cwd, from)) return undefined;
  assert(
    header.type === 'session' && header.version === 4 && path.includes('session.v4.jsonl'),
    'Unsupported session generation; refusing relocation.',
  );
  const consumed = first ? first.engine.bytesWritten : newline + 1;
  if (first) {
    assert.equal(plaintext.length, newline + 1, 'Header must occupy its own Zstandard frame.');
    // Validate every frame, including its checksum, without changing replayable events.
    for (let offset = consumed; offset < bytes.length;) {
      const frame = zstdDecompressSync(bytes.subarray(offset), { info: true });
      assert(frame.engine.bytesWritten > 0);
      offset += frame.engine.bytesWritten;
    }
  }
  header.cwd = to;
  const line = Buffer.from(JSON.stringify(header) + '\n');
  const replacement = compressed
    ? zstdCompressSync(line, { params: { [constants.ZSTD_c_checksumFlag]: 1 } })
    : line;
  return { id: header.id, bytes: Buffer.concat([replacement, bytes.subarray(consumed)]) };
}

/** Restore an interrupted transaction before allowing the Host to load its state. */
export async function restoreWorkspaceMigration(home) {
  home = resolve(home);
  const marker = join(home, pendingName);
  const { backup } = JSON.parse(await readFile(marker, 'utf8'));
  inside(join(home, 'backups'), backup);
  const plan = JSON.parse(await readFile(join(backup, 'plan.json'), 'utf8'));
  assert.equal(plan.version, 1);
  for (const move of [...plan.moves].reverse()) {
    const source = inside(home, move.source);
    const target = move.target ? inside(home, move.target) : undefined;
    const retired = inside(backup, join('retired', move.source));
    if (!existsSync(retired)) continue;
    if (target && existsSync(target)) {
      const discarded = inside(backup, join('rolled-back', move.target));
      await mkdir(dirname(discarded), { recursive: true });
      await rename(target, discarded);
    }
    assert(!existsSync(source), 'Restore source unexpectedly exists.');
    await mkdir(dirname(source), { recursive: true });
    await rename(retired, source);
  }
  await atomicWrite(
    join(home, 'storages/workspace.json'),
    await readFile(join(backup, 'workspace.json')),
  );
  await unlink(marker);
  return { restored: true, backup };
}

/** Relocate one registered workspace and its sessions, keeping IDs and event bytes. */
export async function migrateWorkspace({ home, from, to, copyFiles = true }) {
  home = await realpath(resolve(home));
  assert(isAbsolute(from) && isAbsolute(to), 'Workspace paths must be absolute.');
  from = resolve(from);
  to = resolve(to);
  assert(!samePath(from, to), 'Source and destination must differ.');
  assert(!existsSync(join(home, pendingName)), 'Restore the pending migration first.');
  const registryPath = join(home, 'storages/workspace.json');
  const original = await readFile(registryPath);
  const registry = JSON.parse(original.toString('utf8'));
  assert(
    registry.unit?.name === 'workspace' &&
      registry.unit.version === 2 &&
      !registry.global?.pendingMutation,
    'Unsupported or unfinished workspace registry.',
  );
  const entries = Object.values(registry.tables.workspaces);
  const matches = entries.filter((item) => samePath(item.path, from));
  if (!matches.length && entries.some((item) => samePath(item.path, to)))
    return { migrated: false, sessions: 0 };
  assert.equal(matches.length, 1, 'Exactly one source workspace must be registered.');
  assert(
    !entries.some((item) => samePath(item.path, to)),
    'Destination workspace is already registered.',
  );
  // Refuse nested directories, aliases and overwrites before copying any user files.
  assert(!contains(from, to) && !contains(to, from), 'Workspace directories must not be nested.');
  if (copyFiles && existsSync(to))
    assert.equal(
      (await readdir(to)).length,
      0,
      'Destination must be empty; existing files are never overwritten.',
    );
  const material = copyFiles ? await files(from) : [];
  const prepared = [];
  const ids = new Set();
  for (const path of await files(join(home, 'sessions'))) {
    if (!/session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(path)) continue;
    const result = relocateHeader(await readFile(path), path, from, to);
    if (!result) continue;
    assert(!ids.has(result.id), 'Duplicate session generation.');
    ids.add(result.id);
    const source = relative(home, dirname(path));
    const target = join(
      'sessions',
      projectKey(to),
      relative(dirname(dirname(path)), dirname(path)),
    );
    assert(!existsSync(inside(home, target)), 'Destination session already exists.');
    prepared.push({ source, target, file: path, bytes: result.bytes });
  }
  for (const id of matches[0].sessionIds) assert(ids.has(id), `Missing session artifact: ${id}`);
  const backup = join(home, 'backups', `workspace-${randomUUID()}`);
  await mkdir(backup, { recursive: true });
  await writeFile(join(backup, 'workspace.json'), original, { mode: 0o600 });
  const moves = prepared.map(({ source, target }) => ({ source, target }));
  if (existsSync(join(home, 'storages/session_projcache')))
    moves.push({ source: 'storages/session_projcache' });
  for (const item of prepared) {
    const stage = inside(backup, join('staged', item.target));
    await cp(inside(home, item.source), stage, {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
    await writeFile(
      join(stage, 'session.v4.jsonl' + (item.file.endsWith('.zstd') ? '.zstd' : '')),
      item.bytes,
    );
  }
  await writeFile(
    join(backup, 'plan.json'),
    JSON.stringify({ version: 1, from, to, moves }, null, 2),
    { mode: 0o600 },
  );
  await mkdir(to, { recursive: true });
  assert(samePath(await realpath(to), to), 'Destination must not resolve through an alias.');
  if (copyFiles && existsSync(from)) {
    for (const entry of await readdir(from))
      await cp(join(from, entry), join(to, entry), {
        recursive: true,
        force: false,
        errorOnExist: true,
        preserveTimestamps: true,
      });
  }
  to = await realpath(to);
  matches[0].path = to;
  matches[0].updatedAt = new Date().toISOString();
  await writeFile(join(home, pendingName), JSON.stringify({ backup }), { flag: 'wx', mode: 0o600 });
  try {
    for (const move of moves) {
      const retired = inside(backup, join('retired', move.source));
      await mkdir(dirname(retired), { recursive: true });
      await rename(inside(home, move.source), retired);
      if (move.target) {
        const target = inside(home, move.target);
        await mkdir(dirname(target), { recursive: true });
        await rename(inside(backup, join('staged', move.target)), target);
      }
    }
    await atomicWrite(registryPath, JSON.stringify(registry, null, 2) + '\n');
    await unlink(join(home, pendingName));
  } catch (error) {
    await restoreWorkspaceMigration(home);
    throw error;
  }
  return {
    migrated: true,
    sessions: ids.size,
    copiedFiles: material.length,
    directory: to,
    backup,
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [home, from, to] = process.argv.slice(2);
  if (!home || !from || (from !== '--restore' && !to))
    throw new Error(
      'Close the app, then: node scripts/migrate-workspace.mjs <home> <from> <to> | <home> --restore',
    );
  console.log(
    JSON.stringify(
      from === '--restore'
        ? await restoreWorkspaceMigration(home)
        : await migrateWorkspace({ home, from, to }),
      null,
      2,
    ),
  );
}
