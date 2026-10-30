import type { Context } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { frameworkRemote, type FrameworkHealth } from './remote.js';
import type {} from '@commerce/harness-integration/framework';

declare module '@deepseek-ai/cordis' {
  interface Context {
    commerceFramework: FrameworkController;
  }
}

export class FrameworkController extends TypertRemoteService {
  constructor(ctx: Context) {
    super(ctx, 'commerceFramework');
    ctx.effect(() => ctx.typert.remotes.register(frameworkRemote));
  }
  @Remote
  async health(): Promise<FrameworkHealth> {
    return this.ctx.commerceCore.request('core.health', {});
  }
}
