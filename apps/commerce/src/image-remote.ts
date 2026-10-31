import { z } from 'zod';
import type { ImagePreferences, SetImageModel } from '@commerce/contracts';
import type { TypertRemoteContribution, RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import type { ImageCatalog } from './image-catalog.js';

export const imageProtocolSchema = z.enum([
  'openai_images',
  'gemini_content',
  'gemini_interactions',
  'gemini_imagen',
]);
export const imageModelSchema = z
  .object({
    provider: z.string().min(1).max(256),
    model: z.string().min(1).max(256),
    protocol: imageProtocolSchema,
  })
  .strict();
export const imageRefSchema = z
  .object({
    attachmentId: z.string().min(1),
    mediaType: z.string(),
    bytes: z.number(),
    width: z.number(),
    height: z.number(),
    name: z.string().nullish().default(null),
  })
  .strict();
export const imageOptionsSchema = z
  .object({
    size: z.string().max(80).nullish().default(null),
    aspectRatio: z.string().max(80).nullish().default(null),
    quality: z.string().max(80).nullish().default(null),
    background: z.string().max(80).nullish().default(null),
    outputFormat: z.string().max(80).nullish().default(null),
    count: z.number().int().min(1).max(10).nullish().default(null),
  })
  .strict();
export const imagePreferencesSchema = z
  .object({
    defaultModel: imageModelSchema.nullish().default(null),
    sessions: z.record(z.string(), imageModelSchema),
  })
  .strict() satisfies z.ZodType<ImagePreferences>;
const catalogSchema = z.object({
  providers: z.array(z.object({ id: z.string(), name: z.string(), protocol: imageProtocolSchema })),
  models: z.array(
    imageModelSchema.extend({ label: z.string(), source: z.enum(['configured', 'discovered']) }),
  ),
  warnings: z.array(z.string()),
}) satisfies z.ZodType<ImageCatalog>;
const selectSchema = z
  .object({
    sessionId: z.string().min(1).max(200).nullish().default(null),
    selection: imageModelSchema.nullish().default(null),
  })
  .strict();
const definitions = [
  ['catalog', z.object({ refresh: z.boolean() }).strict(), catalogSchema],
  ['preferences', z.object({}).strict(), imagePreferencesSchema],
  ['select', selectSchema, imagePreferencesSchema],
] as const;
export const imageRemote: TypertRemoteContribution = {
  package: '@commerce/app',
  descriptors: definitions.map(([method, input, output]) => ({
    id: `@commerce/app#commerceImages/${method}`,
    service: 'commerceImages',
    namespace: 'commerceImages',
    method,
    invocation: { kind: 'direct' },
    parameters: [
      {
        name: 'request',
        wire: 'request',
        source: 'json',
        codec: {
          mode: 'strict',
          typeSymbol: `@commerce/app#Image${method}Request`,
          create: () => input,
        },
      },
    ],
    result: {
      mode: 'strict',
      typeSymbol: `@commerce/app#Image${method}Result`,
      create: () => output,
    },
  })),
};

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    commerceImages: {
      catalog(request: { refresh: boolean }): Promise<RemoteResult<ImageCatalog>>;
      preferences(request: Record<string, never>): Promise<RemoteResult<ImagePreferences>>;
      select(request: SetImageModel): Promise<RemoteResult<ImagePreferences>>;
    };
  }
}
