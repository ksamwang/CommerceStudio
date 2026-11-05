# 卖家精灵接口取数

## 调用与执行

本参考依据开发资料 `E:\AIDEV\卖家精灵_分析\dest_api` 的四份 `.http.yaml` 及配套 `_response.json`，以及关键词挖掘、月度需求趋势的文档整理。日常使用不依赖该目录，不读取私有环境文件。样本用于解释结构，不能当成当前商品或当前月份的数据。

先通过 `browser_connections` 发现用户浏览器，再显式 `browser_use`、`browser_tabs` 查找已有卖家精灵标签。多个连接同名时检查候选连接中的站点，不在尚未检查的情况下新开未登录浏览器反复请求。找到后复用它，观察／聚焦当前标签再执行。

直接调用技能文件，无需读取并手工粘贴或改写源码：

```json
{
  "tabId": "browser_tabs 返回的精确 tabId",
  "skill": "amazon-listing-draft",
  "script": "sellersprite-query.js",
  "inputJson": "{\"action\":\"reverse\",\"asin\":\"实际核实的ASIN\",\"runId\":\"本次商品研究的唯一标识\",\"page\":1}",
  "timeoutMs": 15000
}
```

以上是 `browser_evaluate` 参数，示例占位须替换为实际值。Host 从已启用技能的 `scripts/` 加载函数并传入解析后的 JSON，页面同源 fetch 自动携带 Cookie。页面 URL 中存在 `_sign` 或 `PARTNER_TOKEN` 时按站点原方式附加头；查询记录不包含凭据。保留原有 expression 执行能力，但不要把此函数另写一版。脚本模式执行时限为 15 秒，单次 fetch 上限为 12 秒。

每个商品研究使用一个唯一 `runId`，该研究内所有调用沿用它。不同任务不混用分页。HTTP 成功、CDP 外层 completed 都不代表接口取数成功：检查 `exceptionDetails`、实际返回和每个批次成员状态；权限错误、超时或人工接管不自动重试。

## 四个主要接口

| action      | 请求与返回                                                                                           | 研究用途                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `source`    | `GET /v3/api/relation/ta/source?market=COM&keywordOrAsin=...`；`data.pager.items` 为 ASIN／变体对象  | 根据商品、价格、规格和各来源词数，选定可比变体                               |
| `reverse`   | `POST /v3/api/relation/reversing?market=COM`；`data.items`、`total`，分页 `limit/skip`               | 完整短语、需求、竞争、排名、结果快照和购买份额                               |
| `frequency` | `POST /v3/api/relation/ta/high-frequency-words-new?market=COM`；`data` 是词频数组                    | 发现研究方向；实际样本是 `groupNum:1`，其他词组长度需按实际响应核实          |
| `rankings`  | `POST /v3/api/relation/US/ranking-trends`；body `asin/month/keywords`，data 是原词到日期点数组的映射 | 一次查询一组词的竞品自然／广告位置变化；样本一次 50 词，不据此宣称服务端上限 |

美国站在 source/reverse/frequency 使用 `COM`，rankings 路径使用 `US`，挖掘 body 使用 `market:1`。`asin` 须为已核实的具体 ASIN。`source` 也可通过 `keywordOrAsin` 传入原词；页码为 `page`。`frequency` 用 `groupNum`，默认 1。反查和高频请求通过 `params` 平铺原生筛选；固定种子、站点及分页不能被 params 覆盖。

月份 `month` 为 `YYYYMM` 或空字符串；空表示最新可用期。样本反查 `latestMonth` 全为空，从 `searchesTrend` 末月可确定搜索量周期为 202609；排名趋势却是 10/05–11/04。不要给所有指标标上采集月份，无法确认的周期保留未知。

## 批次、缓存与覆盖

已确定的独立查询每批最多并发两个，减少模型往返；不是把多个 12 秒请求串在一次 15 秒执行里。先得到首页 total，再安排已知范围内的分页批次。示例是传入 `inputJson` 的对象：

```json
{
  "action": "batch",
  "runId": "本次研究标识",
  "queries": [
    { "action": "reverse", "asin": "实际ASIN", "page": 2 },
    { "action": "reverse", "asin": "实际ASIN", "page": 3 }
  ]
}
```

返回按输入顺序的 `results`，每项为 `status:ok/value` 或 `status:error/error`。失败不丢弃同批成功数据，也不重放已成功请求。`source` 与 `frequency` 等独立查询也可同批；需要前一步结果确定参数的查询分开执行。

每个成功响应有 `resultId/query/collectedAt`。原始 `data` 保存在页面的 `__commerceSellerSpriteResults`，最多保留最近 40 份，下一请求不会立刻覆盖前一页；`__commerceSellerSpriteLastResult` 仍指向最后一份。此缓存会在导航、重载或淘汰时失效，**不是磁盘存档**。保存需要的查询记录和候选原始指标到商品工作目录，再继续长批次或离开页面。

默认反查投影保留原字段、单位与空值，并附 `evidence`：搜索量所属月、最近六个实际月度点、商品快照和点击头部条数。完整历史和商品快照仍在原始响应内。只读取重要候选明细，不重新扣查询额度：

```json
{
  "action": "read",
  "runId": "本次研究标识",
  "resultId": "先前返回的精确resultId",
  "keywords": ["实际候选原词"],
  "fields": [
    "keywords",
    "searches",
    "purchases",
    "searchesTrend",
    "gkDatas",
    "araClickTop3",
    "rankPosition",
    "adPosition"
  ]
}
```

`view:"raw"` 读取该次原始记录；大结果按浏览器工具返回的 resultId 分页，不截取字符串后猜列。保存结构化 JSON，不拼成 `|` 分隔文本：缺失字段、null 和 0 须分别保留。

反查返回 `page.total/received/nextPage/endReached` 和 `coverage.contiguousRows/complete`。只有从首个偏移连续覆盖 total 才是全量；最后一页 endReached 不证明前面的页已读。短页、总数缺失、total 改变、页重复或行数异常时保留已有结果并停止该查询。批次中按实际完成顺序更新覆盖，以覆盖了同批先前结果的摘要核对；跨批记录自行留存。

source 样本 `data.total=8`、`missing=1`、`pager.total=7`，是变体数量；返回页码为 0、hasNextPage 为空，不能按反查分页模型循环。其关键词数 135 与另一次反查 total 134 存在差异，需记录各次查询条件和采集时间，不能强行补齐。

## 数据解释

- **来源数量：** source 的 `counter` 是词数，同词可同时有自然／广告／推荐来源，不能相加计算流量或广告份额；关联变体不当成独立竞品。
- **需求：** `searches/purchases/purchaseRate` 是对应周期的市场指标，不是本品业绩。`purchaseRate:0.0285=2.85%`；`searchesGrowth:4.12=4.12%`。先利用已有 `searchesTrend`，需要购买量历史或缺口月份才另查需求趋势。
- **机会：** 标题密度、建议 PPC、近 7 天广告商品数、Top3 集中度等共同参考。`cprExact/spr` 的文档解释存在订单／评论歧义，保留原值，不转换为本品所需销量或评论数。建议竞价不是实付点击成本。
- **份额：** `araClickTop3[].clickRate/conversionRate` 分别是商品的点击／购买份额；后者不是该商品点击转化率。不能混用不同周期的月购买量反推该商品订单。`top3ConversionRate` 是头部购买集中度。`monopolyClickRate/top3ClickingRate` 样本相同，不重复算两份证据。
- **匹配：** `gkDatas` 的商品标题、形态、价格及评价可先用于意图判断。`asinUrl` 在样本中实际为标题，不当链接；用真实 ASIN 构造商品地址。`araClickTop3` 是点击头部商品，不等同购买量最高的三个商品。快照和排名有各自时间，不擅自把数组次序或缺失的 rank 当自然名次。
- **零值与标签：** 流量占比为 0 仍可能有市场需求和自然位置；首页流量合计接近 100% 仍不代表词库完整。样本 `conversionKeywordTypes` 全空，不能按空标签判断无效曝光；`trafficKeywordTypes` 也不是完整分类。
- **结构与时间：** naturalRatio/adRatio 参考该词与被查 ASIN 的流量结构；旧 adPosition 与较新的自然位置可并存，不能忽略采集时间。`calculatedWeeklySearches` 是站点派生的预估周曝光量，不是月搜索量简单除以四。多个 ASIN 的同词市场需求不相加。
- **词频：** frequency 样本 67 个词根、频次和 391，`light` 67 次对应 17.14%，分母是词频总和；不是搜索／流量／购买份额。它与反查当前页 stats 的覆盖不同，高频词中也可有品牌、车型和错配需求。
- **排名：** rankings 默认返回自然／广告正整数名次的有效观测数、中位数、首末有效点及首尾七天的自然排名摘要；完整 SP／品牌／视频／推荐点保留在原始数据。0、null、未返回分别保留，不补成最差排名。文档对 null 的解释有未进入采集范围／缺少采集两种口径，不能从缺失推断确定跌出。先看观测覆盖，再比较窗口；首末单点改善不代表持续上涨。排名改善也不代表搜索量上涨或本品易排名。

## 按需补查

`mine` 调用 `POST /v3/api/keyword-miner`，接受 `keyword` 或 `keywordList`（二选一），`page/pageSize` 映射为 pageNum/pageSize；`month` 映射为 historyDate。在四个接口未覆盖的功能、用途和适配方向补词，不以高搜索量下限排除长尾。

`trend` 调用 `GET /v3/api/trends/keyword/history-trend-month/COM?q=原词&aba=true`，返回 `{key,data}` 序列，按 time 下标对齐。`rate/chainGrowth/yearlyGrowth/threeMonthGrowth` 是百分数值，不能按 purchaseRate 小数再次乘 100；保持原值与周期。

反查默认 order=12 为流量占比，挖掘默认 orderBy=21 为相关度，都不是机会评分。反查 purchaseRateMin=0.05 表示 5%，挖掘 minPurchasesRate=5 才是 5%。不盲目复制筛选单位，增长排序可能受账号权限限制。

查询可能消耗账号额度，不自动刷新后台数据或导出，不创建竞价任务。登录失效、权限不足、超时、人工接管或断开时报告具体阶段，保留已取得的数据，停止失败查询并处理已知缺口；不借商品任务排查应用源码、重启应用或改浏览器配置。
