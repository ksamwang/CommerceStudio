import { z } from 'zod';
import type {
  RemoteResult,
  RemoteStreamHandle,
  TypertRemoteContribution,
} from '@deepseek-ai/dsh-typert-protocol';

export const skillViewSchema = z.object({ workspaceId: z.string().nullable() }).strict();
const iconSchema = z.object({
  path: z.string(),
  revision: z.string(),
  custom: z.boolean(),
  error: z.string().nullable(),
});
export const skillItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  revision: z.string(),
  source: z.string(),
  scope: z.enum(['application', 'workspace', 'external']),
  provider: z.string(),
  path: z.string().nullable(),
  editable: z.boolean(),
  effective: z.boolean(),
  modelInvocable: z.boolean(),
  userInvocable: z.boolean(),
  error: z.string().nullable(),
  icon: iconSchema.nullable(),
});
export const skillCatalogSchema = z.object({
  workspaces: z.array(z.object({ id: z.string(), title: z.string() })),
  items: z.array(skillItemSchema),
  incomplete: z.boolean(),
});
export const skillDetailSchema = z.object({
  item: skillItemSchema,
  raw: z.string(),
  resources: z.array(z.object({ path: z.string(), bytes: z.number() })),
});
const target = skillViewSchema.extend({ id: z.string().min(1) }).strict();
export const skillMutationSchema = z.discriminatedUnion('action', [
  skillViewSchema
    .extend({
      action: z.literal('create'),
      name: z.string().min(1).max(128),
      raw: z.string().max(512_000),
    })
    .strict(),
  target
    .extend({ action: z.literal('save'), revision: z.string(), raw: z.string().max(512_000) })
    .strict(),
  target
    .extend({ action: z.literal('toggle'), revision: z.string(), enabled: z.boolean() })
    .strict(),
  target.extend({ action: z.literal('remove'), revision: z.string() }).strict(),
  target
    .extend({
      action: z.literal('icon-reset'),
      revision: z.string(),
      iconRevision: z.string().nullable(),
    })
    .strict(),
]);
export type SkillView = z.infer<typeof skillViewSchema>;
export type SkillItem = z.infer<typeof skillItemSchema>;
export type SkillCatalog = z.infer<typeof skillCatalogSchema>;
export type SkillDetail = z.infer<typeof skillDetailSchema>;
export type SkillMutation = z.infer<typeof skillMutationSchema>;
const definitions = [
  ['catalog', skillViewSchema, skillCatalogSchema],
  ['detail', target, skillDetailSchema],
  ['mutate', skillMutationSchema, z.object({ id: z.string().nullable() })],
  ['icon', target, z.object({ dataUrl: z.string().nullable(), error: z.string().nullable() })],
] as const;
export const skillRemote: TypertRemoteContribution = {
  package: '@commerce/app',
  descriptors: [
    ...definitions.map(
      ([method, input, output]): TypertRemoteContribution['descriptors'][number] => ({
        id: `@commerce/app#commerceSkills/${method}`,
        service: 'commerceSkills',
        namespace: 'commerceSkills',
        method,
        invocation: { kind: 'direct' },
        parameters: [
          {
            name: 'request',
            wire: 'request',
            source: 'json',
            codec: {
              mode: 'strict',
              typeSymbol: `@commerce/app#Skill${method}Request`,
              create: () => input,
            },
          },
        ],
        result: {
          mode: 'strict',
          typeSymbol: `@commerce/app#Skill${method}Result`,
          create: () => output,
        },
      }),
    ),
    {
      id: '@commerce/app#commerceSkills/watch',
      service: 'commerceSkills',
      namespace: 'commerceSkills',
      method: 'watch',
      invocation: { kind: 'direct' },
      mode: 'stream',
      cancellation: { parameter: 'signal' },
      parameters: [],
      result: {
        mode: 'strict',
        typeSymbol: '@commerce/app#SkillRevision',
        create: () => z.number(),
      },
    },
  ],
};
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    commerceSkills: {
      watch(): RemoteStreamHandle<number, never>;
      catalog(request: SkillView): Promise<RemoteResult<SkillCatalog>>;
      detail(request: SkillView & { id: string }): Promise<RemoteResult<SkillDetail>>;
      mutate(request: SkillMutation): Promise<RemoteResult<{ id: string | null }>>;
      icon(
        request: SkillView & { id: string },
      ): Promise<RemoteResult<{ dataUrl: string | null; error: string | null }>>;
    };
  }
}
