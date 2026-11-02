// Bundled at build time; no external Node modules are required by the installer.
const { mkdir, rename, rm } = require('node:fs/promises');
const { join, dirname, resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const tar = require('tar');

void (async () => {
  const resources = resolve(__dirname);
  const target = join(resources, 'application');
  const stage = join(resources, `.application-${randomUUID()}`);
  const previous = join(resources, `.application-previous-${randomUUID()}`);
  for (const path of [target, stage, previous]) {
    if (dirname(resolve(path)) !== resources)
      throw new Error('Invalid application resource directory.');
  }
  const action = process.argv[2];
  if (action === 'uninstall') {
    await rm(target, { recursive: true, force: true });
    return;
  }
  if (action !== 'install') throw new Error('Expected install or uninstall.');
  let moved = false;
  try {
    await mkdir(stage);
    await tar.x({ file: join(resources, 'application.tar.gz'), cwd: stage, strict: true });
    try {
      await rename(target, previous);
      moved = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    try {
      await rename(stage, target);
    } catch (error) {
      if (moved) await rename(previous, target);
      throw error;
    }
    if (moved) await rm(previous, { recursive: true, force: true });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
