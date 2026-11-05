import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { checkCopy, renderCopy } from '../skills/amazon-listing-draft/scripts/check-copy.mjs';

const source = await readFile(
  new URL('../skills/amazon-listing-draft/scripts/sellersprite-query.js', import.meta.url),
  'utf8',
);
const asin = 'B0C3V6VWVQ';
const rows = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    keywords: `candidate ${index}`,
    purchaseRate: 0.0285,
    searchesGrowth: 4.12,
    conversionKeywordTypes: null,
    searchesTrend: [{ month: '202609', searches: 3543 }],
  }));
function browser(data: unknown, status = 'OK') {
  const fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({ code: status, success: status === 'OK', data }),
  }));
  const context = {
    URL,
    URLSearchParams,
    AbortSignal,
    fetch,
    location: {
      origin: 'https://www.sellersprite.com',
      href: 'https://www.sellersprite.com/v3/keyword-reverse?_sign=test-sign&PARTNER_TOKEN=test-partner',
    },
  };
  const query = runInNewContext(`(${source})`, context);
  return { query, fetch, context };
}

describe('Amazon Listing skill API helper', () => {
  it('reads variant source counts without converting overlapping keywords into traffic shares', async () => {
    const items = [{ asin, keywords: 135, counter: { NATURAL_SEARCHING: 118, ADS: 38 } }];
    const { query, fetch } = browser({
      total: 8,
      missing: 1,
      calculating: 0,
      pager: { page: 0, total: 7, hasNextPage: null, items },
    });
    const result = await query({ action: 'source', asin });
    expect(result).toMatchObject({
      total: 8,
      missing: 1,
      page: { returned: 0, total: 7, hasNextPage: null },
      items,
    });
    const url = new URL((fetch.mock.calls[0] as any)[0], 'https://www.sellersprite.com');
    expect(url.pathname).toBe('/v3/api/relation/ta/source');
    expect(url.searchParams.get('keywordOrAsin')).toBe(asin);
    expect(url.searchParams.get('market')).toBe('COM');
  });

  it('uses the recorded frequency-new endpoint and preserves the frequency denominator', async () => {
    const { query, fetch } = browser([
      { keyword: 'light', frequency: 67, percentage: 0.1714 },
      { keyword: 'other', frequency: 324, percentage: 0.8286 },
    ]);
    const result = await query({ action: 'frequency', asin });
    expect((fetch.mock.calls[0] as any)[0]).toBe(
      '/v3/api/relation/ta/high-frequency-words-new?market=COM',
    );
    expect(result.frequencyTotal).toBe(391);
    expect(result.items[0].percentage).toBe(0.1714);
    expect(JSON.parse((fetch.mock.calls[0] as any)[1].body).groupNum).toBe(1);
  });

  it('summarizes ranking observations and calendar windows without filling missing or zero ranks', async () => {
    const start = Date.UTC(2026, 9, 5);
    const points = Array.from({ length: 31 }, (_, index) => ({
      date: start + index * 86400000,
      rank: index < 7 ? 40 : index >= 24 ? 50 : null,
      adRank: 0,
    }));
    points[0]!.rank = 0;
    const { query, fetch } = browser({ 'ebike light': points });
    const result = await query({ action: 'rankings', asin, keywords: ['ebike light', 'no data'] });
    expect((fetch.mock.calls[0] as any)[0]).toBe('/v3/api/relation/US/ranking-trends');
    expect(result.items[0]).toMatchObject({
      natural: { total: 31, observed: 13, nulls: 17, zeros: 1, median: 50 },
      first7: { observed: 6, median: 40 },
      last7: { observed: 7, median: 50 },
      advertising: { observed: 0, zeros: 31, median: null },
    });
    expect(result.items[1]).toEqual({ keyword: 'no data', returned: false });
  });

  it('retains exact missing metrics and earlier raw evidence without another network request', async () => {
    const { query, fetch } = browser({
      total: 1,
      items: [
        {
          keywords: '1200 lumen bike light',
          searches: null,
          purchases: null,
          purchaseRate: null,
          searchesTrend: [{ month: '202609', searches: null }],
          gkDatas: [{ asin: 'B0B8WZDG6T', asinTitle: 'USB Rechargeable Bike Light' }],
        },
      ],
    });
    const first = await query({ action: 'reverse', asin, runId: 'product-a' });
    await query({ action: 'reverse', asin: 'B0B8WZDG6T', runId: 'product-a' });
    const read = await query({
      action: 'read',
      runId: 'product-a',
      resultId: first.resultId,
      keywords: ['1200 lumen bike light'],
      fields: ['keywords', 'searches', 'purchases', 'gkDatas', 'absent'],
    });
    expect(read.items[0]).toMatchObject({
      searches: null,
      purchases: null,
      gkDatas: [{ asinTitle: 'USB Rechargeable Bike Light' }],
    });
    expect(read.items[0]).not.toHaveProperty('absent');
    expect(first.items[0].evidence.searchesPeriod).toBe('202609');
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(
      query({ action: 'read', runId: 'another-task', resultId: first.resultId }),
    ).rejects.toThrow('runId');
  });

  it('starts independent requests concurrently and retains partial success without replay', async () => {
    const { query, fetch } = browser(null);
    const pending: { resolve: (value: any) => void }[] = [];
    fetch.mockImplementation(() => new Promise((resolve) => pending.push({ resolve })) as any);
    const result = query({
      action: 'batch',
      runId: 'batch-a',
      queries: [
        { action: 'reverse', asin },
        { action: 'frequency', asin },
      ],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    pending[0]!.resolve({
      ok: true,
      json: async () => ({ code: 'OK', data: { total: 1, items: rows(1) } }),
    });
    pending[1]!.resolve({ ok: true, json: async () => ({ code: 'ERR_PAID_ONLY', data: null }) });
    expect((await result).results).toMatchObject([
      { index: 0, status: 'ok', value: { page: { total: 1 } } },
      { index: 1, status: 'error', error: expect.stringContaining('ERR_PAID_ONLY') },
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('requires contiguous pages and stops on changed totals or overlapping terms', async () => {
    const { query, fetch } = browser(null);
    fetch.mockImplementation(async (_url: any, options: any) => {
      const { skip } = JSON.parse(options.body);
      return {
        ok: true,
        json: async () => ({
          code: 'OK',
          data: {
            total: 134,
            items: rows(Math.min(50, 134 - skip)).map((row, index) => ({
              ...row,
              keywords: `candidate ${skip + index}`,
            })),
          },
        }),
      } as any;
    });
    await query({ action: 'reverse', asin, page: 1 });
    const last = await query({ action: 'reverse', asin, page: 3 });
    expect(last.page.endReached).toBe(true);
    expect(last.coverage).toEqual({ contiguousRows: 50, complete: false });
    expect((await query({ action: 'reverse', asin, page: 2 })).coverage).toEqual({
      contiguousRows: 134,
      complete: true,
    });
    fetch.mockImplementation(
      async () =>
        ({
          ok: true,
          json: async () => ({ code: 'OK', data: { total: 135, items: rows(35) } }),
        }) as any,
    );
    await expect(query({ action: 'reverse', asin, page: 3 })).rejects.toThrow('total');
    const other = browser({ total: 100, items: rows(50) });
    await other.query({ action: 'reverse', asin });
    other.fetch.mockImplementation(
      async () =>
        ({
          ok: true,
          json: async () => ({
            code: 'OK',
            data: {
              total: 100,
              items: rows(50).map((row, index) => ({
                ...row,
                keywords: `candidate ${index + 25}`,
              })),
            },
          }),
        }) as any,
    );
    await expect(other.query({ action: 'reverse', asin, page: 2 })).rejects.toThrow('重叠');
  });

  it('detects a repeated page instead of allowing endless collection', async () => {
    const { query, fetch } = browser({ total: 134, items: rows(50) });
    await query({ action: 'reverse', asin, page: 1 });
    await expect(query({ action: 'reverse', asin, page: 2 })).rejects.toThrow('相邻分页');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('keeps a 50-of-134 first page incomplete and preserves metric units and null labels', async () => {
    const { query, fetch, context } = browser({ total: 134, items: rows(50) });
    const result = await query({ action: 'reverse', asin, page: 1 });
    expect(result.page).toMatchObject({ total: 134, received: 50, endReached: false, nextPage: 2 });
    expect(result.items[0]).toMatchObject({
      purchaseRate: 0.0285,
      searchesGrowth: 4.12,
      conversionKeywordTypes: null,
    });
    const [url, request] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/v3/api/relation/reversing?market=COM');
    expect(request.credentials).toBe('include');
    expect(request.headers).toMatchObject({
      'Auth-Sign': 'test-sign',
      'PARTNER-TOKEN': 'test-partner',
    });
    expect(JSON.stringify(result)).not.toMatch(/test-sign|test-partner/);
    expect(
      (context as any).__commerceSellerSpriteLastResult.data.items[0].searchesTrend,
    ).toHaveLength(1);
  });

  it('reaches the final reverse page using the requested offset and distinguishes a short restricted page', async () => {
    const end = browser({ total: 134, items: rows(34) });
    const result = await end.query({ action: 'reverse', asin, page: 3 });
    expect(result.page).toMatchObject({ offset: 100, endReached: true, nextPage: null });
    expect(JSON.parse((end.fetch.mock.calls[0] as any)[1].body).skip).toBe(100);
    const partial = browser({ total: 134, items: rows(10) });
    const limited = await partial.query({ action: 'reverse', asin });
    expect(limited.page).toMatchObject({
      endReached: false,
      nextPage: null,
      stopReason: 'incomplete-page-or-total',
    });
  });

  it('uses miner market/page/filter semantics and does not allow params to change the seed', async () => {
    const { query, fetch } = browser({ total: 0, items: [] });
    await query({
      action: 'mine',
      keyword: 'light for ebike',
      month: '202609',
      page: 2,
      params: { keyword: 'wrong seed', market: 6, minPurchasesRate: 5, orderBy: 7 },
    });
    expect(JSON.parse((fetch.mock.calls[0] as any)[1].body)).toMatchObject({
      keyword: 'light for ebike',
      market: 1,
      pageNum: 2,
      pageSize: 50,
      historyDate: '202609',
      minPurchasesRate: 5,
      orderBy: 7,
    });
  });

  it('URL-encodes trend keywords and keeps percentage series as returned', async () => {
    const { query, fetch } = browser([
      { key: 'time', data: ['202609'] },
      { key: 'rate', data: [2.85] },
    ]);
    const result = await query({ action: 'trend', keyword: 'e bike light & mount' });
    const url = new URL((fetch.mock.calls[0] as any)[0], 'https://www.sellersprite.com');
    expect(url.searchParams.get('q')).toBe('e bike light & mount');
    expect(result.series[1].data[0]).toBe(2.85);
    expect((fetch.mock.calls[0] as any)[1].method).toBe('GET');
  });

  it.each([
    ['ERR_USER_NOT_LOGIN', null],
    ['OK', 'ERR_PAID_ONLY'],
    ['OK', { guestVisited: true }],
  ])('stops once on an account restriction (%s)', async (status, data) => {
    const { query, fetch } = browser(data, status);
    await expect(query({ action: 'reverse', asin })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('stops on an undocumented trend shape and preserves it for inspection', async () => {
    const { query, context } = browser({ changedSchema: [] });
    await expect(query({ action: 'trend', keyword: 'bike light' })).rejects.toThrow('实际结构');
    expect((context as any).__commerceSellerSpriteLastResult.data).toEqual({ changedSchema: [] });
  });
});

describe('Amazon Listing final copy', () => {
  const listing = {
    itemName: 'A'.repeat(75),
    itemHighlights: 'B'.repeat(125),
    productDescription: 'A product description',
    bulletPoints: ['First point', 'Second point', 'Third point', 'Fourth point', 'Fifth point'],
    searchTerms: 'a'.repeat(249),
  };
  it('writes listing.md identical to the displayed copy and preserves it when revised input is invalid', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'commerce-listing-file-'));
    const input = join(directory, 'listing.json');
    const output = join(directory, 'listing.md');
    const script = fileURLToPath(
      new URL('../skills/amazon-listing-draft/scripts/check-copy.mjs', import.meta.url),
    );
    try {
      await writeFile(input, JSON.stringify(listing));
      const valid = spawnSync(process.execPath, [script, input, '--render', '--output', output], {
        encoding: 'utf8',
      });
      expect(valid.status).toBe(0);
      const saved = await readFile(output, 'utf8');
      expect(saved).toBe(valid.stdout);
      expect(saved).toBe(`${renderCopy(listing)}\n`);
      await writeFile(input, JSON.stringify({ ...listing, itemName: 'A'.repeat(76) }));
      const invalid = spawnSync(process.execPath, [script, input, '--render', '--output', output], {
        encoding: 'utf8',
      });
      expect(invalid.status).toBe(1);
      expect(invalid.stdout).toBe('');
      expect(await readFile(output, 'utf8')).toBe(saved);
    } finally {
      await unlink(input);
      await unlink(output).catch(() => {});
      await rmdir(directory);
    }
  });
  it('renders the same validated five fields with exact boundary counts', () => {
    expect(checkCopy(listing).valid).toBe(true);
    const copy = renderCopy(listing);
    const blocks = [...copy.matchAll(/```text\n([^]*?)\n```/g)].map((match) => match[1]);
    expect(blocks).toEqual([
      listing.itemName,
      listing.itemHighlights,
      listing.productDescription,
      ...listing.bulletPoints,
      listing.searchTerms,
    ]);
    expect(copy).toContain('75/75');
    expect(copy).toContain('125/125');
    expect(copy).toContain('249/250');
  });
  it.each([
    { itemName: 'A'.repeat(76) },
    { itemHighlights: 'B'.repeat(126) },
    { searchTerms: 'a'.repeat(250) },
    { itemHighlights: '' },
  ])('refuses to render an invalid deliverable', (patch) => {
    expect(() => renderCopy({ ...listing, ...patch })).toThrow();
  });
});
