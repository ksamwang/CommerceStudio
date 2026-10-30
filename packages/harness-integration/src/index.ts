import type { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type { RustCoreClient } from '@commerce/core-client';

export function commerceToolDefinitions(core: RustCoreClient) {
  return [
    defineTool({
      name: 'commerce_create_mock_listing_task',
      description:
        'Create a product and prepare a local mock listing draft for seller review. Does not publish to any real platform.',
      parameters: {
        sku: { type: 'string', required: true, description: 'Verified seller SKU.' },
        name: { type: 'string', required: true, description: 'Verified product name.' },
        priceMinor: {
          type: 'integer',
          required: true,
          description: 'Price in minor currency units, e.g. cents.',
        },
        currency: {
          type: 'string',
          required: true,
          description: 'Three-letter uppercase currency code.',
        },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args) {
        const product = await core.request('product.create', args);
        const task = await core.request('task.create', {
          productId: product.id,
          storeId: 'demo-store',
        });
        return JSON.stringify(await core.request('task.advance', { taskId: task.id }));
      },
    }),
    defineTool({
      name: 'commerce_get_task',
      description: 'Read the authoritative persisted state of a CommerceStudio task from Rust.',
      parameters: {
        taskId: { type: 'string', required: true, description: 'CommerceStudio task ID.' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(args) {
        return JSON.stringify(await core.request('task.get', args));
      },
    }),
  ];
}
export function registerCommerceTools(ctx: Context, core: RustCoreClient): void {
  for (const definition of commerceToolDefinitions(core)) ctx.tools.register(definition);
}
