async function sellerspriteQuery(input) {
  if (location.origin !== 'https://www.sellersprite.com')
    throw new Error('请在选定浏览器的 https://www.sellersprite.com 页面执行查询。');
  if (!input || typeof input !== 'object') throw new Error('须提供查询对象。');
  const cache = (globalThis.__commerceSellerSpriteResults ??= new Map());
  const runId = input.runId ?? 'default';
  const number = (value) => typeof value === 'number' && Number.isFinite(value);
  const project = (row, fields) =>
    Object.fromEntries(
      fields.filter((field) => Object.hasOwn(row, field)).map((field) => [field, row[field]]),
    );
  const canonical = (value) => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, canonical(value[key])]),
      );
    return value;
  };
  const { action, asin, keyword, keywordList, month = '', params = {} } = input;
  if (action === 'batch') {
    // Parallel only: serial waves of 12s fetches would exceed the 15s browser deadline.
    if (!Array.isArray(input.queries) || !input.queries.length || input.queries.length > 2)
      throw new Error('每批 1–2 个独立查询；更多查询分批执行，避免超过浏览器执行时限。');
    if (input.queries.some((query) => !query || ['batch', 'read'].includes(query.action)))
      throw new Error('batch 仅接受独立接口查询。');
    const settled = await Promise.allSettled(
      input.queries.map((query) => sellerspriteQuery({ ...query, runId })),
    );
    return {
      runId,
      results: settled.map((result, index) =>
        result.status === 'fulfilled'
          ? { index, status: 'ok', value: result.value }
          : { index, status: 'error', error: String(result.reason?.message ?? result.reason) },
      ),
    };
  }
  if (action === 'read') {
    const stored = cache.get(input.resultId);
    if (!stored || stored.runId !== runId)
      throw new Error('结果不存在、已淘汰或不属于本次 runId。');
    if (input.view === 'raw') return stored;
    const rows = stored.data.items ?? stored.data.pager?.items;
    if (!Array.isArray(rows)) return stored;
    if (input.keywords !== undefined && !Array.isArray(input.keywords))
      throw new Error('keywords 须为原词数组。');
    if (
      input.fields !== undefined &&
      (!Array.isArray(input.fields) || !input.fields.every((x) => typeof x === 'string'))
    )
      throw new Error('fields 须为原始字段名数组。');
    return {
      resultId: input.resultId,
      query: stored.query,
      collectedAt: stored.collectedAt,
      items: rows
        .filter((row) => !input.keywords || input.keywords.includes(row.keywords ?? row.keyword))
        .map((row) => (input.fields ? project(row, input.fields) : row)),
    };
  }
  if (!params || typeof params !== 'object' || Array.isArray(params))
    throw new Error('params 须为该接口原生参数对象。');
  if (
    input.fields !== undefined &&
    (!Array.isArray(input.fields) || !input.fields.every((x) => typeof x === 'string'))
  )
    throw new Error('fields 须为原始字段名数组。');
  const page = input.page ?? 1;
  const pageSize = input.pageSize ?? (action === 'source' ? 20 : 50);
  if (!Number.isSafeInteger(page) || page < 1 || ![20, 50, 100].includes(pageSize))
    throw new Error('page 须从 1 开始，pageSize 须为 20、50 或 100。');
  if (typeof month !== 'string' || (month !== '' && !/^\d{6}$/.test(month)))
    throw new Error('month 须为 YYYYMM 或空字符串。');
  const targetAsin = () => {
    if (typeof asin !== 'string' || !/^[A-Z0-9]{10}$/i.test(asin))
      throw new Error('请提供实际核实的 10 位 ASIN。');
    return asin.toUpperCase();
  };
  const reverseBody = () => ({
    badges: [],
    conversionKeywordTypes: [],
    trafficKeywordTypes: [],
    order: 12,
    desc: true,
    exactly: false,
    ac: false,
    keywordBidMatchType: 'exact',
    filterDeletedKeywords: false,
    ...params,
    asin: targetAsin(),
    month,
  });
  let path;
  let body;
  let queryParams;
  if (action === 'reverse') {
    path = '/v3/api/relation/reversing?market=COM';
    body = { ...reverseBody(), limit: pageSize, skip: (page - 1) * pageSize };
  } else if (action === 'source') {
    const seed = input.keywordOrAsin ?? targetAsin();
    if (typeof seed !== 'string' || !seed.trim())
      throw new Error('keywordOrAsin 须为 ASIN 或原词。');
    queryParams = {
      order: 1,
      desc: true,
      ...params,
      keywordOrAsin: seed.trim(),
      market: 'COM',
      pageNo: page,
      pageSize,
      month,
    };
    path = '/v3/api/relation/ta/source?' + new URLSearchParams(queryParams);
  } else if (action === 'frequency') {
    const groupNum = input.groupNum ?? 1;
    if (!Number.isSafeInteger(groupNum) || groupNum < 1) throw new Error('groupNum 须为正整数。');
    path = '/v3/api/relation/ta/high-frequency-words-new?market=COM';
    body = { ...reverseBody(), groupNum };
  } else if (action === 'rankings') {
    if (
      !Array.isArray(input.keywords) ||
      !input.keywords.length ||
      !input.keywords.every((x) => typeof x === 'string' && x.trim())
    )
      throw new Error('排名趋势须提供关键词原文数组。');
    path = '/v3/api/relation/US/ranking-trends';
    body = {
      asin: targetAsin(),
      month,
      keywords: [...new Set(input.keywords.map((x) => x.trim()))],
    };
  } else if (action === 'mine') {
    const single = typeof keyword === 'string' && keyword.trim().length > 0;
    const batch =
      Array.isArray(keywordList) &&
      keywordList.length > 0 &&
      keywordList.length <= 200 &&
      keywordList.every((x) => typeof x === 'string' && x.trim());
    if ((!single && !batch) || (keyword !== undefined && keywordList !== undefined))
      throw new Error('挖掘须提供 keyword 或 keywordList（二选一，批量最多 200 个）。');
    path = '/v3/api/keyword-miner';
    body = {
      orderBy: 21,
      desc: true,
      exactly: 0,
      filterRootWord: 0,
      amazonChoice: false,
      keywordBidMatchType: 'exact',
      ...params,
      market: 1,
      pageNum: page,
      pageSize,
      historyDate: month,
    };
    delete body.keyword;
    delete body.keywordList;
    Object.assign(body, single ? { keyword: keyword.trim() } : { keywordList });
  } else if (action === 'trend') {
    if (typeof keyword !== 'string' || !keyword.trim()) throw new Error('趋势须提供关键词原文。');
    queryParams = { q: keyword.trim(), aba: 'true' };
    path = '/v3/api/trends/keyword/history-trend-month/COM?' + new URLSearchParams(queryParams);
  } else
    throw new Error(
      'action 须为 source、reverse、frequency、rankings、mine、trend、batch 或 read。',
    );

  const query = { action, market: 'US', path, ...(body ? { body } : { params: queryParams }) };
  const headers = { Accept: 'application/json, text/plain, */*' };
  if (body) headers['Content-Type'] = 'application/json;charset=UTF-8';
  const search = new URL(location.href).searchParams;
  if (search.get('_sign')) headers['Auth-Sign'] = search.get('_sign');
  if (search.get('PARTNER_TOKEN')) headers['PARTNER-TOKEN'] = search.get('PARTNER_TOKEN');
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    credentials: 'include',
    redirect: 'error',
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`卖家精灵 ${action}: HTTP ${response.status}`);
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`卖家精灵 ${action}: 响应不是 JSON，请核对登录态与页面。`);
  }
  if (result.code !== 'OK' || result.success === false)
    throw new Error(
      `卖家精灵 ${action}: ${result.code ?? '缺少业务状态'}，停止查询并核对账号或接口。`,
    );
  const data = result.data;
  if (
    typeof data === 'string' ||
    data == null ||
    data.guestVisited ||
    data.unauthorized ||
    data.pager?.guestVisited
  )
    throw new Error(
      `卖家精灵 ${action}: ${typeof data === 'string' ? data : '登录或数据权限受限'}，未取得完整查询数据。`,
    );
  const collectedAt = new Date().toISOString();
  const resultId = `${runId}:${Date.now()}:${(globalThis.__commerceSellerSpriteSequence = (globalThis.__commerceSellerSpriteSequence ?? 0) + 1)}`;
  const stored = { resultId, runId, query, collectedAt, data };
  const prior = [...cache.values()].filter((entry) => entry.runId === runId);
  cache.set(resultId, stored);
  while (cache.size > 40) cache.delete(cache.keys().next().value);
  globalThis.__commerceSellerSpriteLastResult = stored;
  const meta = { resultId, runId, query, collectedAt };
  if (action === 'trend') {
    if (!Array.isArray(data) || !data.some((x) => x?.key === 'time' && Array.isArray(x.data)))
      throw new Error('卖家精灵 trend: 实际结构与月度序列文档不符，请保留缺口并停止该查询。');
    return { ...meta, series: data };
  }
  if (action === 'source') {
    if (!Array.isArray(data.pager?.items)) throw new Error('卖家精灵 source: 缺少 pager.items。');
    return {
      ...meta,
      total: data.total,
      missing: data.missing,
      calculating: data.calculating,
      page: {
        requested: page,
        returned: data.pager.page,
        total: data.pager.total,
        hasNextPage: data.pager.hasNextPage,
      },
      items: data.pager.items,
    };
  }
  if (action === 'frequency') {
    if (
      !Array.isArray(data) ||
      data.some(
        (x) => typeof x?.keyword !== 'string' || !number(x.frequency) || !number(x.percentage),
      )
    )
      throw new Error('卖家精灵 frequency: 实际结构与词频数组不符。');
    return {
      ...meta,
      groupNum: body.groupNum,
      frequencyTotal: data.reduce((sum, x) => sum + x.frequency, 0),
      items: data,
    };
  }
  if (action === 'rankings') {
    if (
      Array.isArray(data) ||
      typeof data !== 'object' ||
      Object.values(data).some(
        (points) => !Array.isArray(points) || points.some((x) => !x || !number(x.date)),
      )
    )
      throw new Error('卖家精灵 rankings: 实际结构与关键词日期点映射不符。');
    const stats = (points, field) => {
      const observed = points.filter((x) => number(x[field]) && x[field] > 0);
      const sorted = observed.map((x) => x[field]).sort((a, b) => a - b);
      return {
        total: points.length,
        observed: observed.length,
        nulls: points.filter((x) => x[field] === null).length,
        zeros: points.filter((x) => x[field] === 0).length,
        missing: points.filter((x) => !Object.hasOwn(x, field)).length,
        median: sorted.length
          ? (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2
          : null,
        firstObserved: observed.length
          ? { date: observed[0].date, value: observed[0][field] }
          : null,
        lastObserved: observed.length
          ? { date: observed.at(-1).date, value: observed.at(-1)[field] }
          : null,
      };
    };
    return {
      ...meta,
      items: body.keywords.map((word) => {
        const points = data[word];
        if (!points) return { keyword: word, returned: false };
        const sorted = [...points].sort((a, b) => a.date - b.date);
        const end = sorted.at(-1)?.date;
        const first = sorted[0]?.date;
        const window = 7 * 86400000;
        return {
          keyword: word,
          returned: true,
          from: first ?? null,
          to: end ?? null,
          natural: stats(sorted, 'rank'),
          advertising: stats(sorted, 'adRank'),
          first7: stats(
            sorted.filter((x) => x.date < first + window),
            'rank',
          ),
          last7: stats(
            sorted.filter((x) => x.date > end - window),
            'rank',
          ),
        };
      }),
    };
  }

  const rows = data.items ?? (data.total === 0 ? [] : null);
  if (!Array.isArray(rows)) throw new Error(`卖家精灵 ${action}: 缺少 items 数组。`);
  if (rows.some((row) => typeof (row.keywords ?? row.keyword) !== 'string'))
    throw new Error(`卖家精灵 ${action}: 原词字段缺失，不能合并分页。`);
  if (action === 'reverse' && data.asin && data.asin !== body.asin)
    throw new Error('卖家精灵 reverse: 返回 ASIN 与请求不同。');
  const withoutPage = (value) => {
    const { skip, pageNum, ...rest } = value;
    return JSON.stringify(canonical(rest));
  };
  for (const previous of prior.filter(
    (x) => x.query.action === action && withoutPage(x.query.body) === withoutPage(body),
  )) {
    if (previous.data.total !== data.total)
      throw new Error('卖家精灵: 同一查询 total 已变化，保留各页并停止，不能合并为全量。');
    if (
      rows.length &&
      (previous.query.body.skip !== body.skip || previous.query.body.pageNum !== body.pageNum) &&
      JSON.stringify(previous.data.items?.map((x) => x.keywords ?? x.keyword)) ===
        JSON.stringify(rows.map((x) => x.keywords ?? x.keyword))
    )
      throw new Error(`卖家精灵 ${action}: 相邻分页返回相同原词序列，停止查询，不能视为全量。`);
    if (previous.query.body.skip !== body.skip || previous.query.body.pageNum !== body.pageNum) {
      const words = new Set(previous.data.items?.map((x) => x.keywords ?? x.keyword));
      if (rows.some((row) => words.has(row.keywords ?? row.keyword)))
        throw new Error('卖家精灵: 分页原词重叠，停止合并，不能视为全量。');
    }
  }
  if (new Set(rows.map((row) => row.keywords ?? row.keyword)).size !== rows.length)
    throw new Error('卖家精灵: 单页原词重复，停止合并。');
  const total = Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : null;
  const offset = (page - 1) * pageSize;
  const endReached = total !== null && offset + rows.length === total;
  const canContinue =
    !endReached && total !== null && offset + rows.length < total && rows.length === pageSize;
  const fields = input.fields ?? [
    'keywords',
    'keyword',
    'keywordCn',
    'searches',
    'purchases',
    'purchaseRate',
    'searchesGrowth',
    'yearlyGrowthRate',
    'latestMonth',
    'searchesRank',
    'searchRank',
    'searchWeeklyRank',
    'relevancy',
    'impressions',
    'clicks',
    'products',
    'supplyDemandRatio',
    'titleDensityExact',
    'titleDensity',
    'cprExact',
    'spr',
    'exactPpc',
    'phrasePpc',
    'broadPpc',
    'latest7daysAds',
    'adProducts',
    'naturalRatio',
    'recommendRatio',
    'adRatio',
    'top3ClickingRate',
    'monopolyClickRate',
    'top3ConversionRate',
    'cvsShareRate',
    'avgPrice',
    'avgReviews',
    'trafficPercentage',
    'calculatedWeeklySearches',
    'trafficKeywordTypes',
    'conversionKeywordTypes',
    'rankPosition',
    'adPosition',
    'updatedTime',
  ];
  const pages = [...prior, stored].filter(
    (x) => x.query.action === action && withoutPage(x.query.body) === withoutPage(body),
  );
  const offsets = new Map(
    pages.map((x) => [x.query.body.skip ?? (x.query.body.pageNum - 1) * pageSize, x.data.items]),
  );
  let contiguousRows = 0;
  for (let start = 0; offsets.has(start); start += pageSize) {
    const items = offsets.get(start);
    if (!Array.isArray(items)) break;
    contiguousRows += items.length;
    if (items.length < pageSize) break;
  }
  return {
    ...meta,
    page: {
      number: page,
      size: pageSize,
      offset,
      received: rows.length,
      total,
      endReached,
      nextPage: canContinue ? page + 1 : null,
      stopReason: endReached ? 'end' : canContinue ? null : 'incomplete-page-or-total',
    },
    coverage: { contiguousRows, complete: total !== null && contiguousRows === total },
    items: rows.map((row) => {
      const history = Array.isArray(row.searchesTrend) ? row.searchesTrend : [];
      const ordered = history
        .filter((x) => /^\d{6}$/.test(x.month))
        .sort((a, b) => a.month.localeCompare(b.month));
      return {
        ...project(row, fields),
        evidence: {
          searchesPeriod: row.latestMonth ?? ordered.at(-1)?.month ?? null,
          searchHistory: { points: history.length, recent: ordered.slice(-6) },
          productSnapshots: row.gkDatas?.length ?? 0,
          clickLeaders: row.araClickTop3?.length ?? 0,
        },
      };
    }),
  };
}
