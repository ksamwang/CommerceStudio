import { afterEach, expect, test } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RustCoreClient } from '@commerce/core-client';
const clients: RustCoreClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});
const raw = (name: string, extra = '') =>
  `---\nname: ${name}\ndescription: Test skill\n${extra}---\n\n# Instructions\nReturn a verified result.\n`;
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'commerce-skills-'));
  const client = new RustCoreClient({ dataDir: join(directory, 'data'), mode: 'framework' });
  clients.push(client);
  return { directory, client };
}
test('skill validation and optimistic revisions preserve existing files on invalid or conflicting writes', async () => {
  const { directory, client } = await fixture();
  const root = join(directory, 'skills');
  const path = join(root, 'review', 'SKILL.md');
  const doc = await client.request('skill.write', { path, raw: raw('review'), revision: null });
  expect(doc.entry.modelInvocable).toBe(true);
  await expect(
    client.request('skill.write', { path, raw: raw('review'), revision: null }),
  ).rejects.toThrow('存在');
  await expect(
    client.request('skill.write', { path, raw: raw('other'), revision: doc.entry.revision }),
  ).rejects.toThrow('名称');
  await expect(
    client.request('skill.write', {
      path,
      raw: '---\nname: review\n---\nbody',
      revision: doc.entry.revision,
    }),
  ).rejects.toThrow('description');
  const updated = await client.request('skill.write', {
    path,
    raw: raw('review') + 'Updated instructions.',
    revision: doc.entry.revision,
  });
  await expect(
    client.request('skill.remove', { path, revision: doc.entry.revision, enabled: null }),
  ).rejects.toThrow('改变');
  expect((await client.request('skill.read', { path })).raw).toBe(updated.raw);
  await mkdir(join(root, 'broken'));
  await writeFile(join(root, 'broken', 'SKILL.md'), 'invalid frontmatter');
  const scanned = await client.request('skill.scan', { roots: [root] });
  expect(scanned).toHaveLength(2);
  expect(scanned.find((item) => item.name === 'broken')?.error).toBeTruthy();
});
test('disable stops both invocation paths and enable after restart restores manual-only policy', async () => {
  const { directory, client } = await fixture();
  const path = join(directory, 'skills', 'manual', 'SKILL.md');
  const original = await client.request('skill.write', {
    path,
    raw: raw(
      'manual',
      'disable-model-invocation: true\nuser-invocable: true\nmetadata:\n  custom: preserved\n',
    ),
    revision: null,
  });
  const disabled = await client.request('skill.toggle', {
    path,
    revision: original.entry.revision,
    enabled: false,
  });
  expect(disabled.entry.modelInvocable).toBe(false);
  expect(disabled.entry.userInvocable).toBe(false);
  await client.close();
  const restored = new RustCoreClient({ dataDir: join(directory, 'data'), mode: 'framework' });
  clients.push(restored);
  const enabled = await restored.request('skill.toggle', {
    path,
    revision: disabled.entry.revision,
    enabled: true,
  });
  expect(enabled.entry.modelInvocable).toBe(false);
  expect(enabled.entry.userInvocable).toBe(true);
  expect(enabled.raw).toContain('custom: preserved');
});
test('import copies a complete resource bundle without overwriting and uninstall preserves files outside discovery', async () => {
  const { directory, client } = await fixture();
  const root = join(directory, 'skills');
  const source = join(directory, 'source');
  await mkdir(join(source, 'scripts'), { recursive: true });
  await writeFile(join(source, 'SKILL.md'), raw('imported'));
  await writeFile(join(source, 'scripts', 'run.py'), 'print("test")');
  const imported = await client.request('skill.import', { root, source });
  expect(imported.resources.map((item) => item.path)).toEqual(['SKILL.md', 'scripts/run.py']);
  expect(await readFile(join(root, 'imported', 'scripts', 'run.py'), 'utf8')).toBe('print("test")');
  await expect(client.request('skill.import', { root, source })).rejects.toThrow('同名');
  await client.request('skill.remove', {
    path: imported.entry.path,
    revision: imported.entry.revision,
    enabled: null,
  });
  expect(await client.request('skill.scan', { roots: [root] })).toEqual([]);
  const trash = await readdir(join(root, '.commerce-trash'));
  expect(
    await readFile(join(root, '.commerce-trash', trash[0]!, 'scripts', 'run.py'), 'utf8'),
  ).toBe('print("test")');
  expect(await readFile(join(source, 'SKILL.md'), 'utf8')).toBe(raw('imported'));
});
test('skill artwork persists, travels with imports and restores its original image without rewriting instructions', async () => {
  const { directory, client } = await fixture();
  const path = join(directory, 'skills', 'artwork', 'SKILL.md');
  const original = await client.request('skill.write', {
    path,
    raw: raw('artwork'),
    revision: null,
  });
  await mkdir(join(path, '..', 'assets'));
  const packaged =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12" fill="blue"/></svg>';
  const custom = packaged.replace('blue', 'red');
  await writeFile(join(path, '..', 'assets', 'icon.svg'), packaged);
  await mkdir(join(path, '..', 'agents'));
  await writeFile(
    join(path, '..', 'agents', 'openai.yaml'),
    'interface:\n  icon_large: ./assets/icon.svg\n',
  );
  const source = join(directory, 'custom.svg');
  await writeFile(source, custom);
  const inherited = await client.request('skill.iconInfo', { path });
  expect(inherited?.custom).toBe(false);
  const changed = await client.request('skill.iconSet', {
    path,
    source,
    revision: original.entry.revision,
    iconRevision: inherited!.revision,
  });
  expect(changed.raw).toBe(original.raw);
  expect(changed.entry.icon?.custom).toBe(true);
  await expect(
    client.request('skill.iconSet', {
      path,
      source: null,
      revision: original.entry.revision,
      iconRevision: inherited!.revision,
    }),
  ).rejects.toThrow('图标已被');
  const image = await client.request('skill.iconRead', { path });
  expect(Buffer.from(image.dataUrl!.split(',')[1]!, 'base64').toString()).toBe(custom);
  const imported = await client.request('skill.import', {
    root: join(directory, 'imported'),
    source: join(path, '..'),
  });
  expect((await client.request('skill.iconRead', { path: imported.entry.path })).dataUrl).toBe(
    image.dataUrl,
  );
  const invalid = join(directory, 'invalid.svg');
  await writeFile(invalid, '<not-an-image/>');
  await expect(
    client.request('skill.iconSet', {
      path,
      source: invalid,
      revision: original.entry.revision,
      iconRevision: changed.entry.icon!.revision,
    }),
  ).rejects.toThrow('SVG');
  expect((await client.request('skill.iconRead', { path })).dataUrl).toBe(image.dataUrl);
  await client.close();
  const restarted = new RustCoreClient({ dataDir: join(directory, 'data'), mode: 'framework' });
  clients.push(restarted);
  expect((await restarted.request('skill.iconRead', { path })).dataUrl).toBe(image.dataUrl);
  await restarted.request('skill.iconSet', {
    path,
    source: null,
    revision: original.entry.revision,
    iconRevision: changed.entry.icon!.revision,
  });
  expect(
    Buffer.from(
      (await restarted.request('skill.iconRead', { path })).dataUrl!.split(',')[1]!,
      'base64',
    ).toString(),
  ).toBe(packaged);
  expect(await readFile(path, 'utf8')).toBe(original.raw);
  const flat = join(directory, 'flat.md');
  await writeFile(flat, raw('flat'));
  await restarted.request('skill.iconSet', {
    path: flat,
    source,
    revision: (await restarted.request('skill.read', { path: flat })).entry.revision,
    iconRevision: null,
  });
  const flatImport = await restarted.request('skill.import', {
    source: flat,
    root: join(directory, 'flat-import'),
  });
  expect((await restarted.request('skill.iconRead', { path: flatImport.entry.path })).dataUrl).toBe(
    image.dataUrl,
  );
});
