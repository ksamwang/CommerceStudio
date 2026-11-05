async function sellerspriteQuery(input) {
  if (location.origin !== 'https://www.sellersprite.com') {
    throw new Error('请在选定浏览器的 https://www.sellersprite.com 页面执行查询。');
  }
  const { action, asin, keyword, keywordList, month = '', params = {} } = input;
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('params 须为该接口原生参数对象。');
  }
  if (
    input.fields !== undefined &&
    (!Array.isArray(input.fields) || !input.fields.every((field) => typeof field === 'string'))
  ) {
    throw new Error('fields 须为原始字段名数组。');
  }
  const page = input.page ?? 1;
  const pageSize = input.pageSize ?? 50;
  if (!Number.isSafeInteger(page) || page < 1 || ![20, 50, 100].includes(pageSize)) {
    throw new Error('page 须从 1 开始，pageSize 须为 20、50 或 100。');
  }
  if (typeof month !== 'string' || (month !== '' && !/^\d{6}$/.test(month))) {
    throw new Error('month 须为 YYYYMM 或空字符串。');
  }
  let path;
  let body;
  if (action === 'reverse') {
    if (typeof asin !== 'string' || !/^[A-Z0-9]{10}$/i.test(asin)) {
      throw new Error('请提供实际核实的 10 位 ASIN。');
    }
    path = '/v3/api/relation/reversing?market=COM';
    body = {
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
      asin: asin.toUpperCase(),
      month,
      limit: pageSize,
      skip: (page - 1) * pageSize,
    };
  } else if (action === 'mine') {
    const single = typeof keyword === 'string' && keyword.trim().length > 0;
    const batch =
      Array.isArray(keywordList) &&
      keywordList.length > 0 &&
      keywordList.length <= 200 &&
      keywordList.every((value) => typeof value === 'string' && value.trim());
    if ((!single && !batch) || (keyword !== undefined && keywordList !== undefined)) {
      throw new Error('挖掘须提供 keyword 或 keywordList（二选一，批量最多 200 个）。');
    }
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
    path =
      '/v3/api/trends/keyword/history-trend-month/COM?' +
      new URLSearchParams({ q: keyword.trim(), aba: 'true' });
  } else {
    throw new Error('action 须为 reverse、mine 或 trend。');
  }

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
  if (result.code !== 'OK' || result.success === false) {
    throw new Error(
      `卖家精灵 ${action}: ${result.code ?? '缺少业务状态'}，停止查询并核对账号或接口。`,
    );
  }
  const data = result.data;
  if (typeof data === 'string' || data == null || data.guestVisited || data.unauthorized) {
    throw new Error(
      `卖家精灵 ${action}: ${typeof data === 'string' ? data : '登录或数据权限受限'}，未取得完整查询数据。`,
    );
  }
  const query = { action, market: 'US', ...(body ? { body } : { keyword: keyword.trim() }) };
  const collectedAt = new Date().toISOString();
  const previous = globalThis.__commerceSellerSpriteLastResult;
  globalThis.__commerceSellerSpriteLastResult = { query, collectedAt, data };
  if (action === 'trend') {
    if (
      !Array.isArray(data) ||
      !data.some((series) => series?.key === 'time' && Array.isArray(series.data))
    ) {
      throw new Error('卖家精灵 trend: 实际结构与月度序列文档不符，请保留缺口并停止该查询。');
    }
    return { query, collectedAt, series: data };
  }

  const rows = data.items ?? (data.total === 0 ? [] : null);
  if (!Array.isArray(rows)) throw new Error(`卖家精灵 ${action}: 缺少 items 数组。`);
  if (previous?.query.action === action && Array.isArray(previous.data.items) && rows.length) {
    const withoutPage = (value) => {
      const { skip, pageNum, ...rest } = value;
      return JSON.stringify(rest);
    };
    if (
      withoutPage(previous.query.body) === withoutPage(body) &&
      (previous.query.body.skip !== body.skip || previous.query.body.pageNum !== body.pageNum) &&
      JSON.stringify(previous.data.items.map((row) => row.keywords ?? row.keyword)) ===
        JSON.stringify(rows.map((row) => row.keywords ?? row.keyword))
    ) {
      throw new Error(`卖家精灵 ${action}: 相邻分页返回相同原词序列，停止查询，不能视为全量。`);
    }
  }
  const total = Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : null;
  const offset = (page - 1) * pageSize;
  const endReached = total !== null && offset + rows.length >= total;
  const canContinue = !endReached && total !== null && rows.length === pageSize;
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
    'bid',
    'latest7daysAds',
    'adProducts',
    'naturalRatio',
    'adRatio',
    'top3ClickingRate',
    'monopolyClickRate',
    'top3ConversionRate',
    'cvsShareRate',
    'avgPrice',
    'avgReviews',
    'trafficPercentage',
    'trafficKeywordTypes',
    'conversionKeywordTypes',
    'rankPosition',
    'adPosition',
    'updatedTime',
  ];
  return {
    query,
    collectedAt,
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
    items: rows.map((row) =>
      Object.fromEntries(
        fields.filter((field) => Object.hasOwn(row, field)).map((field) => [field, row[field]]),
      ),
    ),
  };
}
