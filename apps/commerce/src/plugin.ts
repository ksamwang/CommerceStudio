import { resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { provideFrameworkCore } from '@commerce/harness-integration/framework';
import { FrameworkController } from './framework-controller.js';

export const name = 'commerce-studio';
export const inject = ['typert'];
export async function apply(ctx: Context): Promise<void> {
  await provideFrameworkCore(ctx, {
    dataDir: resolve(process.env.COMMERCE_DATA_DIR ?? '.commerce-data'),
  });
  ctx.inject(['commerceCore'], (coreCtx) => {
    new FrameworkController(coreCtx);
  });
  console.log(
    '[CommerceStudio] Harness framework ready; Rust core connected; business examples disabled',
  );
}
