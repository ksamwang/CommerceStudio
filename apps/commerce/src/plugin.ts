import { resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { provideFrameworkCore } from '@commerce/harness-integration/framework';
import { FrameworkController } from './framework-controller.js';
import { BrowserController } from './browser-controller.js';
import { ImageController } from './image-controller.js';
import { SkillController } from './skill-controller.js';

export const name = 'commerce-studio';
export const inject = ['typert', 'tools', 'webServer', 'attachments', 'skills'];
export async function apply(ctx: Context): Promise<void> {
  await provideFrameworkCore(ctx, {
    dataDir: resolve(process.env.COMMERCE_DATA_DIR ?? '.commerce-data'),
  });
  ctx.inject(['commerceCore'], (coreCtx) => {
    new FrameworkController(coreCtx);
    new BrowserController(coreCtx);
    coreCtx.inject(['skills', 'workspaceRegistry'], (skillCtx) => {
      new SkillController(skillCtx);
    });
    coreCtx.inject(['llm', 'settings', 'credentials'], (imageCtx) => {
      new ImageController(imageCtx);
    });
  });
  console.log(
    '[CommerceStudio] Harness framework ready; Rust core connected; business examples disabled',
  );
}
