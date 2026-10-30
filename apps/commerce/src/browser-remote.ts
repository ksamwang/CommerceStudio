import { z } from 'zod';
import type {
  TypertRemoteContribution,
  RemoteStreamHandle,
} from '@deepseek-ai/dsh-typert-protocol';
import {
  browserCommandSchema,
  browserReplySchema,
  type BrowserCommand,
  type BrowserReply,
} from './browser-protocol.js';

export const browserRemote: TypertRemoteContribution = {
  package: '@commerce/app',
  descriptors: [
    {
      id: '@commerce/app#commerceBrowser/connect',
      service: 'commerceBrowser',
      namespace: 'commerceBrowser',
      method: 'connect',
      invocation: { kind: 'direct' },
      mode: 'stream',
      cancellation: { parameter: 'signal' },
      parameters: [
        {
          name: 'sessionId',
          wire: 'sessionId',
          source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: '@commerce/app#BrowserSessionId',
            create: () => z.string().min(1).max(200),
          },
        },
      ],
      result: {
        mode: 'strict',
        typeSymbol: '@commerce/app#BrowserCommand',
        create: () => browserCommandSchema,
      },
      uplink: {
        codec: {
          mode: 'strict',
          typeSymbol: '@commerce/app#BrowserReply',
          create: () => browserReplySchema,
        },
      },
    },
  ],
};
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    commerceBrowser: {
      connect(sessionId: string): RemoteStreamHandle<BrowserCommand, BrowserReply>;
    };
  }
}
