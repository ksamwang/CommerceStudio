import type { Context } from '@deepseek-ai/cordis';
import { RustCoreClient, type CoreClientOptions } from '@commerce/core-client';

declare module '@deepseek-ai/cordis' {
  interface Context {
    commerceCore: RustCoreClient;
  }
}

/** Publish only a connected service; Cordis owns its process lifetime. */
export async function provideFrameworkCore(
  ctx: Context,
  options: Omit<CoreClientOptions, 'mode'>,
): Promise<void> {
  const core = new RustCoreClient({ ...options, mode: 'framework' });
  ctx.effect(() => () => core.close());
  try {
    const health = await core.request('core.health', {});
    if (health.protocolVersion !== 1 || health.mode !== 'framework') {
      throw new Error('Unsupported Rust core protocol or runtime mode.');
    }
    ctx.provide('commerceCore', core);
  } catch (error) {
    await core.close();
    throw error;
  }
}
