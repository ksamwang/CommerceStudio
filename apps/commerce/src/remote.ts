import { z } from 'zod';
import type { CommerceProtocol } from '@commerce/contracts';
import type { TypertRemoteContribution, RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import { browserRemote } from './browser-remote.js';
import { imageRemote } from './image-remote.js';
import { skillRemote } from './skill-remote.js';

export type FrameworkHealth = CommerceProtocol['core.health']['result'];
// One shared wire descriptor for Host registration and renderer mounting.
const healthSchema = z.object({
  applicationVersion: z.string(),
  protocolVersion: z.number().int(),
  mode: z.string(),
  connector: z.string().nullable(),
}) satisfies z.ZodType<FrameworkHealth>;

export const frameworkRemote: TypertRemoteContribution = {
  package: '@commerce/app',
  descriptors: [
    ...browserRemote.descriptors,
    ...imageRemote.descriptors,
    ...skillRemote.descriptors,
    {
      id: '@commerce/app#commerceFramework/health',
      service: 'commerceFramework',
      namespace: 'commerceFramework',
      method: 'health',
      invocation: { kind: 'direct' },
      parameters: [],
      result: {
        mode: 'strict',
        typeSymbol: '@commerce/contracts#Health',
        create: () => healthSchema,
      },
    },
  ],
};

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    commerceFramework: { health(): Promise<RemoteResult<FrameworkHealth>> };
  }
}
