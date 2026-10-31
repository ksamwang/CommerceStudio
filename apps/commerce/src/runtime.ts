import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLayeredEnv } from '@deepseek-ai/dsh-app-boot';
import { runProfile } from '@deepseek-ai/dsh/profile-boot';
import type {} from '@deepseek-ai/dsh-workspace';
import { browserStreamInboxBytes } from './browser-protocol.js';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));

/** Reuse the official renderer/runtime composition inside the desktop Host. */
export async function startHarness(args: readonly string[] = []) {
  const home = resolve(process.env.COMMERCE_HARNESS_HOME ?? join(projectRoot, '.harness'));
  if (existsSync(join(home, 'workspace-migration.pending.json')))
    throw new Error('工作区迁移尚未完成，请先恢复迁移备份。');
  const workspaceDirectory =
    process.env.COMMERCE_WORKSPACE_DIR ||
    join(
      process.env.COMMERCE_DOCUMENTS_DIR ?? join(homedir(), 'Documents'),
      'CommerceStudio',
      'default-workspace',
    );
  if (!isAbsolute(workspaceDirectory)) throw new Error('COMMERCE_WORKSPACE_DIR 必须是绝对路径。');
  process.env.DSH_HOME = home;
  process.env.COMMERCE_DATA_DIR = resolve(
    process.env.COMMERCE_DATA_DIR ?? join(projectRoot, '.commerce-data'),
  );
  mkdirSync(home, { recursive: true });
  const patch = join(home, 'commerce.patch.yml');
  const pluginPath = fileURLToPath(new URL('./plugin.js', import.meta.url)).replaceAll('\\', '/');
  writeFileSync(
    patch,
    // Product composition only; preserve the profile's model settings and sessions.
    `- id: ui-brand-official\n  disabled: true\n` +
      `- id: ui-settings-account\n  disabled: true\n` +
      `- id: account-controller\n  disabled: true\n` +
      `- id: deepseek-account\n  disabled: true\n` +
      `- id: llm-deepseek-account\n  disabled: true\n` +
      `- id: ui-sidebar-browser\n  disabled: false\n` +
      `- id: ui-settings-models\n  config:\n    credentialOnboarding: false\n` +
      `- id: typert-gateway\n  config:\n    streamInboxBytes: ${browserStreamInboxBytes}\n` +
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
  if (!args.includes('--help') && !args.includes('-h')) {
    try {
      if (!runtime.ctx.get('commerceCore') || !runtime.ctx.get('commerceFramework'))
        throw new Error('CommerceStudio Rust service did not start.');
      // Initialize through the public registry before handing a renderer the Host URL.
      // The upstream controller then reuses this durable default instead of its branded path.
      await runtime.ctx.workspaceRegistry.initializeDefault(async () => workspaceDirectory);
    } catch (error) {
      await runtime.shutdown.shutdown(1);
      throw error;
    }
  }
  return runtime;
}
