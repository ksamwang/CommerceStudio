import { afterEach, expect, test, vi } from 'vitest';
import { createServer, type IncomingMessage } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RustCoreClient } from '@commerce/core-client';
import type { ImageJob, ImageProtocol } from '@commerce/contracts';
import {
  configuredImageRoutes,
  identifyImageModel,
  ImageCatalogService,
  type ImageRoute,
} from '../apps/commerce/src/image-catalog.js';
import { generateImages } from '../apps/commerce/src/image-provider.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0).reverse()) await close();
});
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
  'base64',
);
async function server(
  handler: (
    request: IncomingMessage,
    body: Buffer,
  ) => { status?: number; value?: unknown; drop?: boolean },
) {
  const http = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const result = handler(req, Buffer.concat(chunks));
    if (result.drop) {
      res.destroy();
      return;
    }
    res.writeHead(result.status ?? 200, {
      'content-type': 'application/json',
      'x-request-id': 'mock-request',
    });
    res.end(JSON.stringify(result.value ?? {}));
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  );
  const address = http.address() as { port: number };
  return `http://127.0.0.1:${address.port}/v1`;
}
function job(protocol: ImageProtocol, model: string): ImageJob {
  return {
    id: 'job',
    definitionVersion: 1,
    input: {
      sessionId: 's',
      operationKey: 'o',
      endpoint: 'unused',
      prompt: 'test image',
      references: [],
      options: {},
    },
    selection: { provider: 'mock', model, protocol },
    status: 'running',
    assets: [],
    createdAt: 1,
    updatedAt: 1,
  };
}
const route = (endpoint: string): ImageRoute => ({
  provider: 'mock',
  name: 'Mock',
  api: 'openai-responses',
  endpoint,
  headers: { authorization: 'Bearer mock-key' },
  models: [],
  revision: 1,
});

test('image detection recognizes families/output metadata and never confuses vision input with image generation', () => {
  for (const id of ['gpt-image-2.5-sunburst', 'vendor/gpt-image-future', 'dall-e-3'])
    expect(identifyImageModel(id, {}, false)).toBe('openai_images');
  for (const id of [
    'models/gemini-3.1-flash-image',
    'gemini-2.5-flash-image-preview',
    'gemini-99-pro-image',
  ])
    expect(identifyImageModel(id, {}, true)).toBe('gemini_content');
  expect(identifyImageModel('gemini-nano-banana-2.1', {}, true)).toBe('gemini_interactions');
  expect(identifyImageModel('imagen-4.0-generate-001', {}, true)).toBe('gemini_imagen');
  expect(identifyImageModel('alias', { output_modalities: ['image'] }, false)).toBe(
    'openai_images',
  );
  expect(
    identifyImageModel(
      'gemini-pro',
      { inputModalities: ['image'], supportedGenerationMethods: ['generateContent'] },
      true,
    ),
  ).toBeUndefined();
  expect(identifyImageModel('gpt-vision', { input: ['image'] }, false)).toBeUndefined();
});

test('OpenAI generates once, edits multipart with multiple references/mask, and returns exact bytes', async () => {
  const seen: { path: string; type?: string; body: Buffer }[] = [];
  const endpoint = await server((req, body) => {
    expect(req.headers.authorization).toBe('Bearer mock-key');
    seen.push({
      path: req.url!,
      ...(req.headers['content-type'] ? { type: req.headers['content-type'] } : {}),
      body,
    });
    return { value: { data: [{ b64_json: png.toString('base64') }] } };
  });
  const request = job('openai_images', 'gpt-image-future');
  request.input.options = { count: 2, quality: 'high', size: '1536x1024' };
  expect(
    Buffer.from(
      (await generateImages(route(endpoint), request, [], undefined, new AbortController().signal))
        .images[0]!.data,
    ),
  ).toEqual(png);
  expect(JSON.parse(seen[0]!.body.toString())).toMatchObject({
    model: 'gpt-image-future',
    n: 2,
    size: '1536x1024',
  });
  const reference = { data: png, mediaType: 'image/png' as const };
  request.input.references = [
    { attachmentId: 'ref', mediaType: 'image/png', bytes: png.length, width: 1, height: 1 },
  ];
  await generateImages(
    route(endpoint),
    request,
    [reference, reference],
    reference,
    new AbortController().signal,
  );
  expect(seen.map((r) => r.path)).toEqual(['/v1/images/generations', '/v1/images/edits']);
  expect(seen[1]!.type).toContain('multipart/form-data; boundary=');
  expect(seen[1]!.body.toString()).toContain('name="image[]"');
  expect(seen[1]!.body.toString()).toContain('name="mask"');
});

test.each(['gemini_content', 'gemini_interactions', 'gemini_imagen'] as const)(
  '%s constructs the native request and reads image results',
  async (protocol) => {
    let body: any;
    let path: string | undefined;
    const endpoint = await server((req, bytes) => {
      path = req.url;
      body = JSON.parse(bytes.toString());
      expect(req.headers['x-goog-api-key']).toBe('mock-gemini-key');
      return {
        value:
          protocol === 'gemini_content'
            ? {
                candidates: [
                  {
                    content: {
                      parts: [
                        { text: 'done' },
                        { inlineData: { mimeType: 'image/png', data: png.toString('base64') } },
                      ],
                    },
                  },
                ],
              }
            : protocol === 'gemini_interactions'
              ? {
                  id: 'interaction-1',
                  outputs: [
                    { type: 'image', mime_type: 'image/png', data: png.toString('base64') },
                  ],
                }
              : {
                  predictions: [
                    { bytesBase64Encoded: png.toString('base64'), mimeType: 'image/png' },
                  ],
                },
      };
    });
    const request = job(
      protocol,
      protocol === 'gemini_imagen' ? 'imagen-future' : 'gemini-future-image',
    );
    request.input.options = { aspectRatio: '16:9', size: '2K' };
    const output = await generateImages(
      { ...route(endpoint), headers: { 'x-goog-api-key': 'mock-gemini-key' } },
      request,
      protocol === 'gemini_imagen' ? [] : [{ data: png, mediaType: 'image/png' }],
      undefined,
      new AbortController().signal,
    );
    expect(output.images).toHaveLength(1);
    expect(Buffer.from(output.images[0]!.data)).toEqual(png);
    if (protocol === 'gemini_content') {
      expect(path).toContain(':generateContent');
      expect(body.contents[0].parts[1].inlineData.mimeType).toBe('image/png');
      expect(body.generationConfig.imageConfig).toEqual({ aspectRatio: '16:9', imageSize: '2K' });
    } else if (protocol === 'gemini_interactions') {
      expect(path).toBe('/v1/interactions');
      expect(body.input[1].type).toBe('image');
      expect(body.response_format.image_size).toBe('2K');
      expect(output.requestId).toBe('interaction-1');
    } else {
      expect(path).toContain(':predict');
      expect(body.parameters.sampleCount).toBe(1);
    }
  },
);

test('provider errors distinguish rejected and ambiguous submissions without any retries', async () => {
  let calls = 0;
  const endpoint = await server(() => {
    calls++;
    return calls === 1 ? { status: 400 } : calls === 2 ? { status: 503 } : { drop: true };
  });
  const request = job('openai_images', 'gpt-image-future');
  await expect(
    generateImages(route(endpoint), request, [], undefined, new AbortController().signal),
  ).rejects.toMatchObject({ uncertain: false });
  await expect(
    generateImages(route(endpoint), request, [], undefined, new AbortController().signal),
  ).rejects.toMatchObject({ uncertain: true });
  await expect(
    generateImages(route(endpoint), request, [], undefined, new AbortController().signal),
  ).rejects.toMatchObject({ uncertain: true });
  expect(calls).toBe(3);
});

test('catalog reuses Harness configuration and stored credentials, paginates Gemini, and leaves chat settings untouched', async () => {
  let requests = 0;
  const endpoint = await server((req) => {
    requests++;
    expect(req.headers.authorization).toBe('Bearer existing-key');
    return { value: { data: [{ id: 'gpt-image-new' }, { id: 'text-model', input: ['image'] }] } };
  });
  const settings = {
    providers: {
      gateway: {
        api: 'openai-responses',
        baseURL: endpoint,
        apiKeyEnv: 'EXISTING_KEY',
        models: [{ id: 'text-model' }],
      },
    },
  };
  const before = JSON.stringify(settings);
  const ctx: any = {
    commerceCore: await frameworkCore(),
    settings: { describe: () => [{ ns: 'llm-pi-ai', value: settings, revision: 1 }] },
    llm: {
      listConfigurableProviders: () => [
        {
          provider: 'gateway',
          displayName: 'Gateway',
          settingsNs: 'llm-pi-ai',
          settingsPath: ['providers', 'gateway'],
        },
      ],
    },
    credentials: {
      resolve: async (ref: string) =>
        ref === 'EXISTING_KEY' ? { value: 'existing-key', source: 'stored' } : undefined,
      readRecord: async () => undefined,
    },
  };
  const catalog = await new ImageCatalogService(ctx).catalog(true);
  expect(catalog.models.map((m) => m.model)).toEqual(['gpt-image-new']);
  expect(JSON.stringify(catalog)).not.toContain('existing-key');
  expect(JSON.stringify(settings)).toBe(before);
  expect(requests).toBe(1);
  settings.providers.gateway.apiKeyEnv = '';
  ctx.credentials.readRecord = async () => ({ kind: 'api-key', key: 'record-key' });
  expect((await configuredImageRoutes(ctx))[0]?.headers.authorization).toBe('Bearer record-key');
});

async function frameworkCore(dataDir?: string) {
  const core = new RustCoreClient({
    dataDir: dataDir ?? (await mkdtemp(join(tmpdir(), 'commerce-image-catalog-'))),
    mode: 'framework',
  });
  cleanups.push(() => core.close());
  return core;
}

test('catalog automatically discovers once, persists across Host/Rust restarts, and invalidates changed credentials', async () => {
  let requests = 0;
  let status = 200;
  let models = [{ id: 'gpt-image-original' }];
  const endpoint = await server(() => {
    requests++;
    return { status, value: { data: models } };
  });
  const dataDir = await mkdtemp(join(tmpdir(), 'commerce-image-catalog-'));
  const core = await frameworkCore(dataDir);
  const ctx: any = { commerceCore: core };
  let routes = [route(endpoint)];
  const directory = new ImageCatalogService(ctx);
  directory.routes = async () => routes;
  const initial = await Promise.all([directory.catalog(false), directory.catalog(false)]);
  expect(initial.map((catalog) => catalog.models[0]?.model)).toEqual([
    'gpt-image-original',
    'gpt-image-original',
  ]);
  expect(requests).toBe(1);
  const persisted = await readFile(join(dataDir, 'media', 'images.json'), 'utf8');
  expect(persisted).not.toContain('mock-key');
  expect(persisted).not.toContain(endpoint);
  await core.close();
  const restoredCore = await frameworkCore(dataDir);
  const restored = new ImageCatalogService({ commerceCore: restoredCore } as any);
  restored.routes = async () => routes;
  expect((await restored.catalog(false)).models[0]?.model).toBe('gpt-image-original');
  expect(requests).toBe(1);
  routes[0]!.revision++;
  await restored.catalog(false);
  expect(requests).toBe(1); // Unrelated settings namespace revision is not a route change.
  models = [{ id: 'gpt-image-replacement' }];
  expect((await restored.catalog(true)).models.map((model) => model.model)).toEqual([
    'gpt-image-replacement',
  ]);
  status = 503;
  const failed = await restored.catalog(true);
  expect(failed.models[0]?.model).toBe('gpt-image-replacement');
  expect(failed.warnings).toHaveLength(1);
  const beforeRetry = requests;
  await restored.catalog(false);
  expect(requests).toBe(beforeRetry); // Automatic callers back off; manual refresh can retry.
  routes = [{ ...routes[0]!, headers: { authorization: 'Bearer changed-key' } }];
  expect((await restored.catalog(false)).models).toEqual([]); // Never reuse another account's catalog.
  status = 200;
  expect((await restored.catalog(true)).models[0]?.model).toBe('gpt-image-replacement');
  routes = [];
  expect((await restored.catalog(false)).models).toEqual([]);
});

test('automatic catalog expiry and empty snapshots avoid repeated discovery and preserve last good data offline', async () => {
  let requests = 0;
  let status = 200;
  let models: { id: string }[] = [];
  const endpoint = await server(() => {
    requests++;
    return { status, value: { data: models } };
  });
  const directory = new ImageCatalogService({ commerceCore: await frameworkCore() } as any);
  directory.routes = async () => [route(endpoint)];
  expect((await directory.catalog(false)).models).toEqual([]);
  await directory.catalog(false);
  expect(requests).toBe(1);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 3600_000);
  models = [{ id: 'gpt-image-new' }];
  expect((await directory.catalog(false)).models[0]?.model).toBe('gpt-image-new');
  expect(requests).toBe(2);
  clock.mockReturnValue(Date.now() + 25 * 3600_000);
  status = 503;
  const offline = await directory.catalog(false);
  expect(offline.models[0]?.model).toBe('gpt-image-new');
  expect(offline.warnings).toHaveLength(1);
});

test('framework jobs freeze selection, prefer session over default, preserve results, and reconcile interruptions after restart', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'commerce-images-rpc-'));
  const core = new RustCoreClient({ dataDir, mode: 'framework' });
  cleanups.push(() => core.close());
  const selection = {
    provider: 'mock',
    model: 'gpt-image-default',
    protocol: 'openai_images' as const,
  };
  await core.request('image.select', { sessionId: null, selection });
  await core.request('image.select', {
    sessionId: 's',
    selection: { ...selection, model: 'gpt-image-session' },
  });
  const input = {
    sessionId: 's',
    operationKey: 'o',
    endpoint: 'http://localhost/v1',
    prompt: 'test',
    references: [],
    options: {},
  };
  const task = await core.request('image.create', input);
  expect(task.selection.model).toBe('gpt-image-session');
  await core.request('image.select', {
    sessionId: 's',
    selection: { ...selection, model: 'other' },
  });
  expect(
    (await core.request('image.get', { sessionId: 's', jobId: task.id })).selection.model,
  ).toBe('gpt-image-session');
  expect((await core.request('image.create', input)).id).toBe(task.id);
  await core.request('image.claim', { sessionId: 's', jobId: task.id });
  await expect(core.request('image.claim', { sessionId: 's', jobId: task.id })).rejects.toThrow();
  await core.close();
  const restored = new RustCoreClient({ dataDir, mode: 'framework' });
  cleanups.push(() => restored.close());
  expect((await restored.request('image.get', { sessionId: 's', jobId: task.id })).status).toBe(
    'needs_reconciliation',
  );
  await expect(
    restored.request('image.get', { sessionId: 'other', jobId: task.id }),
  ).rejects.toThrow();
  await expect(
    restored.request('image.claim', { sessionId: 's', jobId: task.id }),
  ).rejects.toThrow();
});
