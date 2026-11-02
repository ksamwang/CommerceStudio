// Explicit, non-destructive artwork backfill for the user's existing local skills.
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { readdir } from 'node:fs/promises';
import { RustCoreClient } from '@commerce/core-client';
const root = fileURLToPath(new URL('../', import.meta.url));
const assets = join(root, 'assets/skill-icons');
const names = new Set(
  (await readdir(assets)).filter((name) => name.endsWith('.svg')).map((name) => name.slice(0, -4)),
);
const client = new RustCoreClient({
  dataDir: resolve(process.env.COMMERCE_DATA_DIR ?? join(root, '.commerce-data')),
  mode: 'framework',
});
try {
  const skills = await client.request('skill.scan', {
    roots: [
      join(process.env.COMMERCE_HARNESS_HOME ?? join(root, '.harness'), 'skills'),
      join(process.env.DSH_AGENTS_HOME ?? join(homedir(), '.agents'), 'skills'),
      join(homedir(), '.dsh', 'skills'),
      join(root, '.dsh', 'skills'),
      join(root, '.agents', 'skills'),
    ],
  });
  const filled = [];
  const preserved = [];
  const missing = [];
  for (const skill of skills) {
    if (skill.icon || skill.error) {
      preserved.push(skill.name);
      continue;
    }
    if (!names.has(skill.name)) {
      missing.push(skill.name);
      continue;
    }
    await client.request('skill.iconSet', {
      path: skill.path,
      source: join(assets, `${skill.name}.svg`),
      revision: skill.revision,
      iconRevision: null,
    });
    filled.push(skill.name);
  }
  console.log(JSON.stringify({ filled, preserved, missing }, null, 2));
} finally {
  await client.close();
}
