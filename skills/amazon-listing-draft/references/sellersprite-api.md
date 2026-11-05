# 卖家精灵接口取数

## 来源与适用范围

本参考根据用户整理的 `E:\AIDEV\卖家精灵_分析\dest_api` 中 `docs/00_conventions.md`、`01_relation.md`、`05_keyword_miner.md`、`08_trends.md` 及反查响应样本整理。该目录是开发证据，技能的日常查询不依赖它存在，也不读取其中的私有环境文件。

反查结构有 HAR 响应样本；挖掘结构来自前端消费代码；月度趋势结构由前端推断、没有真实响应样本。本参考不把静态整理当成当前接口可用的证明。查询时核对实际返回；结构不符就报告具体缺口，不反复猜参数。

## 浏览器登录与调用

用 `browser_connections`／`browser_use` 选择用户 Chrome／Edge，再以 `browser_tabs` 找到或打开 `https://www.sellersprite.com/v3/keyword-reverse`。在选定的卖家精灵页面执行同源请求，浏览器自动携带当前 Cookie，无需让用户复制 Cookie。页面 URL 中有 `_sign` 或 `PARTNER_TOKEN` 时，请求函数按原前端方式附带对应请求头；返回的工作记录不含这些值。

读取 [请求函数](../scripts/sellersprite-query.js) 全文。它是一段可独立执行的页面函数，不依赖 Node、其他技能或额外的专用工具。通过 `browser_evaluate` 将函数源包在括号中并传入请求 JSON：

```js
(完整的 async function sellerspriteQuery 源码)({
  action: 'reverse',
  asin: '实际核实的竞品ASIN',
  page: 1,
  pageSize: 50,
  month: ''
})
```

这里的“完整源码”须替换为文件实际内容，不能把占位文字交给工具执行。`awaitPromise: true`，`timeoutMs: 15000`；函数内单次请求上限 12 秒，不自动重试。可以先将函数定义赋给页面全局，再调用它以避免重复传源码；导航或页面重载后重新定义。

返回 `query`、采集时间、`page` 和保留原字段与单位的 `items`。默认投影核心指标以控制上下文大小；`fields` 可指定原始字段，如 `['keywords', 'searchesTrend', 'gkDatas']`。完整响应暂存在该页面的 `globalThis.__commerceSellerSpriteLastResult.data`，下一次查询会覆盖，所需证据在翻页前保存。默认指标投影本身也可作为原始候选记录，不声称保存了全部响应字段。

## 核心请求

| action    | 接口                                                                   | 站点与分页                                                                 |
| --------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `reverse` | `POST /v3/api/relation/reversing?market=COM`                           | 美国站 `COM` 在 query；body 为 `asin`、`limit`、`skip` 等                  |
| `mine`    | `POST /v3/api/keyword-miner`                                           | 美国站 `market: 1` 在 body；`pageNum` 从 1 开始，`pageSize` 为 20／50／100 |
| `trend`   | `GET /v3/api/trends/keyword/history-trend-month/COM?q=关键词&aba=true` | 关键词在 query，返回多指标月度序列                                         |

反查用 `asin`，挖掘用 `keyword` 或 `keywordList`（二选一），趋势用 `keyword`。`month` 为 `YYYYMM` 或空字符串；反查映射为 `month`，挖掘映射为 `historyDate`。参数 `params` 接受该接口原生筛选和排序字段，平铺进 body，不发送嵌套的 `filters` 对象；站点、种子和分页由函数的具名输入确定。

空月份表示“最新可用期”，不代表当前自然月。从返回的 `latestMonth`、原始 `searchesTrend` 或趋势接口核对指标所属期；无法确认时记为周期未知，不能把采集日期当成搜索量月份。

```json
{
  "action": "mine",
  "keyword": "由本品确定的细分种子",
  "page": 1,
  "pageSize": 50,
  "month": "",
  "params": { "orderBy": 21, "desc": true }
}
```

```json
{ "action": "trend", "keyword": "筛选出的实际原词" }
```

反查默认 `order:12, desc:true` 是流量占比，不是机会评分。挖掘默认 `orderBy:21` 为相关度；需要补看购买需求时可比较 `orderBy:6`（购买量）或 `7`（购买率）结果。增长排序 `28/29` 文档标为管理员功能，普通账号使用返回增长字段和趋势，不预设有权限。

## 分页、证据与中断

每次只取一页，保存 `query`、`collectedAt`、`page.total` 及 `items`，再以相同种子、月份、筛选、排序和页大小请求 `page.nextPage`。逐页追加记录；`page.endReached` 仅表示当前页已到末尾，不能证明此前所有页都已读取。跨 ASIN 去重时保留来源，不把市场搜索量相加。

`nextPage` 为空且 `endReached` 为假，表示空页、短页或总数缺失，覆盖尚不完整。相邻分页原词序列完全重复、total 变化或累计行数与 total 不符时停止并报告，不循环翻同一页，不声称全量。缩小页大小或改变条件属于新的取样，需独立记录，不能拼成原查询的完整覆盖。

精简投影遗漏了需要核查的细节时，先读取同一页缓存中的原始行，避免为同一数据重复扣查询次数：

```js
globalThis.__commerceSellerSpriteLastResult.data.items.find(
  (row) => (row.keywords ?? row.keyword) === '实际候选原词',
);
```

实际请求可能消耗账户查询额度；查询范围围绕当前产品，不自动导出、刷新后台数据、删除关键词或创建竞价任务。登录失效、套餐限制、超时、人工接管或断开时，保留已取得的数据，报告接口与错误阶段，停止该查询；等待用户处理或明确采用部分数据后再继续。不要借执行商品任务排查应用源码、重启应用或改浏览器配置。

## 指标口径

| 字段                                                      | 含义及使用方式                                                                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `searches`／`purchases`                                   | 对应周期的市场搜索量／估算购买量，保留所属月份；不等于本品订单                                                    |
| `purchaseRate`                                            | 反查、挖掘响应为小数，如 `0.0285 = 2.85%`；是搜索购买口径，不是本品点击转化率                                     |
| `searchesGrowth`／`yearlyGrowthRate`                      | 反查与挖掘为百分数值，`4.12 = 4.12%`，不是 `412%`                                                                 |
| `searchesTrend`                                           | 反查的逐月搜索量，可用于历史、季节性及低基数判断；保留月份与原值                                                  |
| `exactPpc`／`phrasePpc`／`broadPpc`                       | 不同匹配方式的建议竞价；同口径比较，不拿旧 `bid` 混比或称为实际点击成本                                           |
| `titleDensityExact`／`titleDensity`                       | 不同接口的标题密度字段，作为覆盖饱和度线索，不独自证明易排名                                                      |
| `cprExact`／`spr`                                         | 第三方 SPR 指标；原始文档对含义有销量、评论等不一致解释，保留原值并标注口径待核实，不能当成本品所需订单或评论数量 |
| `latest7daysAds`／`adProducts`、`naturalRatio`／`adRatio` | 广告竞争与流量结构参考；保留原字段，不混合自然与广告口径                                                          |
| `top3ClickingRate`／`monopolyClickRate`                   | Top3 点击份额；反查样本二者相同，不重复计算为两份独立证据                                                         |
| `top3ConversionRate`／`cvsShareRate`                      | Top3 购买／转化集中度，不是关键词购买率或本品转化率                                                               |
| `trafficKeywordTypes`                                     | `PRIMARY`／`PRECISE`／`PRECISE_LONG_TAIL`，仅作辅助分类                                                           |
| `conversionKeywordTypes`                                  | `EXCELLENT`／`STABLE`／`LOST`／`INVALID`，关联被查竞品和周期；当前保存的反查样本均为空，空值不代表无效曝光        |
| `gkDatas`、排名及采集时间                                 | 结果商品快照及位置证据，区分自然／广告，必要时用实时页面复核                                                      |

筛选请求也有单位差异：反查 `purchaseRateMin:0.05` 表示 5%，挖掘 `minPurchasesRate:5` 才表示 5%；不能直接复制数值。两接口的集中度筛选同样分别存在小数与百分数口径，使用前核对。

月度趋势响应预期为 `{key,data}` 数组，`time` 与其他序列按下标对齐。`rate`、`chainGrowth`、`yearlyGrowth`、`threeMonthGrowth` 为百分数值，不能按 `purchaseRate` 小数再乘 100。结构和月份格式以实际返回为准。ABA 搜索频率排名不等于商品自然排名；Google Trends 指数不等于亚马逊搜索量。
