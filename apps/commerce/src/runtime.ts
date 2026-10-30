import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLayeredEnv } from '@deepseek-ai/dsh-app-boot';
import { runProfile } from '@deepseek-ai/dsh/profile-boot';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));

/** Reuse the official renderer/runtime composition inside the desktop Host. */
export async function startHarness(args: readonly string[] = []) {
  const home = resolve(process.env.COMMERCE_HARNESS_HOME ?? join(projectRoot, '.harness'));
  process.env.DSH_HOME = home;
  process.env.COMMERCE_DATA_DIR = resolve(
    process.env.COMMERCE_DATA_DIR ?? join(projectRoot, '.commerce-data'),
  );
  mkdirSync(home, { recursive: true });
  const patch = join(home, 'commerce.patch.yml');
  const pluginPath = fileURLToPath(new URL('./plugin.js', import.meta.url)).replaceAll('\\', '/');
  writeFileSync(
    patch,
    `- insert:\n    - id: commerce-studio\n      name: ${JSON.stringify(pluginPath)}\n`,
  );
  const runtime = await runProfile({
    environment: loadLayeredEnv('CommerceStudio'),
    profile: 'commerce',
    fromDefaultProfile: existsSync(join(home, 'profiles', 'commerce', 'package.json'))
      ? undefined
      : 'web',
    patchFiles: [patch],
    args,
  });
  if (
    !args.includes('--help') &&
    !args.includes('-h') &&
    (!runtime.ctx.get('commerceCore') || !runtime.ctx.get('commerceFramework'))
  ) {
    await runtime.shutdown.shutdown(1);
    throw new Error('CommerceStudio Rust service did not start.');
  }
  return runtime;
}
