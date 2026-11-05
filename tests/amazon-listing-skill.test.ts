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
