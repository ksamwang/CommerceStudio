import type { Context } from '@deepseek-ai/cordis';
import { credentialRef, credentialKey, isCredentialKeySegment } from '@deepseek-ai/dsh-credentials';
import type {} from '@deepseek-ai/dsh-settings';
import type {} from '@deepseek-ai/dsh-llm';
import type { ImageModel, ImageProtocol } from '@commerce/contracts';

export interface ImageRoute {
  provider: string;
  name: string;
  endpoint: string;
  api: string;
  headers: Record<string, string>;
  models: { id: string; name?: string }[];
  revision: number;
}
export interface ImageCatalogEntry extends ImageModel {
  label: string;
  source: 'configured' | 'discovered';
}
export interface ImageCatalog {
  providers: { id: string; name: string; protocol: ImageProtocol }[];
  models: ImageCatalogEntry[];
  warnings: string[];
}

const object = (value: unknown): Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};

/** Output capability, not input/vision capability. Match families, not versions. */
export function identifyImageModel(
  id: string,
  metadata: unknown,
  nativeGemini: boolean,
): ImageProtocol | undefined {
  const model = id.replace(/^models\//, '').toLowerCase();
  if (/(?:^|\/)(?:gpt-image(?:-|$)|dall-e(?:-|$))/.test(model)) return 'openai_images';
  if (/(?:^|\/)imagen(?:-|$)/.test(model)) return nativeGemini ? 'gemini_imagen' : 'openai_images';
  if (/(?:gemini[^/]*image|nano[-_]?banana)/.test(model)) {
    return nativeGemini
      ? model.includes('nano-banana-2.1')
        ? 'gemini_interactions'
        : 'gemini_content'
      : 'openai_images';
  }
  const info = object(metadata);
  const outputs =
    info.output_modalities ?? info.outputModalities ?? object(info.architecture).output_modalities;
  if (Array.isArray(outputs) && outputs.some((v) => String(v).toLowerCase() === 'image')) {
    return nativeGemini ? 'gemini_content' : 'openai_images';
  }
  if (info.type === 'image-generation' || info.type === 'image_generation')
    return nativeGemini ? 'gemini_content' : 'openai_images';
  return undefined;
}

export function routeProtocol(route: Pick<ImageRoute, 'api' | 'endpoint'>): ImageProtocol {
  return route.api.includes('google') || /generativelanguage\.googleapis\.com/.test(route.endpoint)
    ? 'gemini_content'
    : 'openai_images';
}

export function endpointURL(base: string, path: string): string {
  const url = new URL(base.endsWith('/') ? base : `${base}/`);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('提供商 API 地址需要是不含凭据或查询参数的 HTTP(S) 地址。');
  return new URL(path, url).href;
}

/** Resolve only through Harness public directory, settings and credential APIs. */
export async function configuredImageRoutes(ctx: Context): Promise<ImageRoute[]> {
  const descriptors = ctx.settings.describe();
  const routes: ImageRoute[] = [];
  for (const entry of ctx.llm.listConfigurableProviders()) {
    const descriptor = descriptors.find((item) => item.ns === entry.settingsNs);
    let profile: unknown = descriptor?.value;
    for (const key of entry.settingsPath) profile = object(profile)[key];
    const config = object(profile);
    const reference = typeof config.apiKeyEnv === 'string' ? config.apiKeyEnv : undefined;
    const record =
      entry.settingsPath[0] === 'providers' && isCredentialKeySegment(entry.provider)
        ? await ctx.credentials.readRecord(credentialKey('llm-pi-ai', entry.provider))
        : undefined;
    const stored = record?.kind === 'api-key' ? record : undefined;
    const nativeValues = await Promise.all(
      (entry.nativeAuth?.env ?? []).map(
        async (key) =>
          stored?.env?.[key] ?? (await ctx.credentials.resolve(credentialRef(key)))?.value,
      ),
    );
    const nativeKey = nativeValues.find(Boolean);
    // The directory includes dormant vendor routes. Do not probe those.
    if (!reference && !stored && !nativeKey && !config.baseURL && !config.models) continue;
    let endpoint = config.baseURL ?? entry.defaultBaseURL;
    if (!endpoint) {
      const env = entry.baseURLEnv?.find((key) => process.env[key]);
      if (env) endpoint = stored?.env?.[env] ?? process.env[env];
    }
    if (typeof endpoint !== 'string' || !endpoint) continue;
    const api =
      typeof config.api === 'string'
        ? config.api
        : /generativelanguage\.googleapis\.com/.test(endpoint)
          ? 'google-generative-ai'
          : entry.provider === 'openai'
            ? 'openai-responses'
            : '';
    if (!api.includes('openai') && !api.includes('google')) continue;
    const credential = reference
      ? await ctx.credentials.resolve(credentialRef(reference))
      : undefined;
    const key = reference ? credential?.value : (stored?.key ?? nativeKey);
    const native = routeProtocol({ api, endpoint }) !== 'openai_images';
    const headers: Record<string, string> = {};
    if (key) headers[native ? 'x-goog-api-key' : 'authorization'] = native ? key : `Bearer ${key}`;
    for (const [name, value] of Object.entries(object(config.headers))) {
      if (typeof value === 'string') headers[name.toLowerCase()] = value;
    }
    endpointURL(endpoint, 'models'); // Validate without disclosing it in renderer data.
    const models = Array.isArray(config.models) ? config.models : [];
    routes.push({
      provider: entry.provider,
      name: entry.displayName,
      endpoint,
      api,
      headers,
      models: models
        .filter((m: any) => typeof m?.id === 'string')
        .map((m: any) => ({ id: m.id, ...(m.name ? { name: m.name } : {}) })),
      revision: descriptor?.revision ?? 0,
    });
  }
  return routes;
}

/** Bounded JSON reader shared by discovery and generation. */
export async function readProviderJSON(response: Response, limit = 100_000_000): Promise<any> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new ProviderHTTPError(
      response.status,
      response.headers.get('x-request-id') ?? response.headers.get('x-goog-request-id'),
    );
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('供应商返回了空响应。');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > limit) throw new Error('供应商响应超过可处理大小。');
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export class ProviderHTTPError extends Error {
  constructor(
    readonly status: number,
    readonly requestId: string | null,
  ) {
    super(
      `生图接口返回 HTTP ${status}${requestId ? `（请求 ${requestId.replace(/[^\w-]/g, '').slice(0, 128)}）` : ''}。`,
    );
  }
}

export class ImageCatalogService {
  private readonly cache = new Map<string, { revision: number; entries: ImageCatalogEntry[] }>();
  constructor(private readonly ctx: Context) {}
  async routes() {
    return configuredImageRoutes(this.ctx);
  }
  async route(selection: ImageModel): Promise<ImageRoute> {
    const route = (await this.routes()).find((route) => route.provider === selection.provider);
    if (!route) throw new Error('生图提供商不可用，请在现有「设置 → 模型」中检查配置。');
    return route;
  }
  async catalog(refresh: boolean): Promise<ImageCatalog> {
    const routes = await this.routes();
    const result: ImageCatalog = {
      providers: routes.map((r) => ({ id: r.provider, name: r.name, protocol: routeProtocol(r) })),
      models: [],
      warnings: [],
    };
    await Promise.all(
      routes.map(async (route) => {
        const native = routeProtocol(route) !== 'openai_images';
        const entries = new Map<string, ImageCatalogEntry>();
        const add = (id: string, info: any, source: ImageCatalogEntry['source']) => {
          const protocol = identifyImageModel(id, info, native);
          if (protocol)
            entries.set(id.replace(/^models\//, ''), {
              provider: route.provider,
              model: id.replace(/^models\//, ''),
              protocol,
              label: info.displayName ?? info.name ?? id,
              source,
            });
        };
        for (const model of route.models) add(model.id, model, 'configured');
        const cached = this.cache.get(route.provider);
        if (cached?.revision === route.revision)
          for (const entry of cached.entries) entries.set(entry.model, entry);
        if (refresh) {
          try {
            let pageToken = '';
            const discovered: ImageCatalogEntry[] = [];
            for (let page = 0; page < 100; page++) {
              const url = new URL(endpointURL(route.endpoint, 'models'));
              if (pageToken) url.searchParams.set('pageToken', pageToken);
              const payload = await readProviderJSON(
                await fetch(url, { headers: route.headers, signal: AbortSignal.timeout(15000) }),
                4_000_000,
              );
              const list = Array.isArray(payload.data)
                ? payload.data
                : Array.isArray(payload.models)
                  ? payload.models
                  : Object.values(object(payload.models));
              for (const info of list) {
                const id = info?.id ?? info?.name;
                if (typeof id === 'string') {
                  add(id, info, 'discovered');
                  const entry = entries.get(id.replace(/^models\//, ''));
                  if (entry) discovered.push(entry);
                }
              }
              pageToken = typeof payload.nextPageToken === 'string' ? payload.nextPageToken : '';
              if (!pageToken) break;
              if (page === 99) throw new Error('模型分页过多。');
            }
            this.cache.set(route.provider, { revision: route.revision, entries: discovered });
          } catch {
            result.warnings.push(
              `${route.name}：未能读取模型列表，可检查提供商地址/凭据，或手动指定模型 ID 和协议。`,
            );
          }
        }
        result.models.push(...entries.values());
      }),
    );
    result.models.sort((a, b) =>
      `${a.provider}/${a.model}`.localeCompare(`${b.provider}/${b.model}`),
    );
    return result;
  }
}
