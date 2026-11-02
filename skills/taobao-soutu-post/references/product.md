# 商品图片

`taobao_product_search` 用于会话选品。确定商品 ID 后，`taobao_soutu_prepare` 核对详情页商品身份，返回：

- 商品 ID、标题和 sellerId，仅用于识别商品。
- 全部商品主图 URL。
- 详情 API 的商品图片，按 layout 顺序排列，排除平台价格说明图。
- 参考图片附件及持久任务 ID。不采集 SKU、规格、属性，也不在此阶段获取发布权限和上传配置。

返回附件是主图和详情的分布采样，属于候选图片，不代表全部适合生图参考；完整 mainImages/detailImages 清单在 task.input.product 中。按 [选择生图参考](creative.md#选择生图参考) 筛出产品清晰的主图和实拍场景图。当前候选不足时，用 prepare 返回的 detailTabId 和已返回 URL 调用 `browser_image` 补看。选中的图片附件 ID 用于 imagen.references，不能用远程 URL 代替引用附件。

以本次商品图片为准，不复用历史样例的 ID、图片或文案。无法从图片确认且影响创作的信息向用户询问；无法确认的功能、检测或认证不写入素材。推荐区商品不是本品资料。

录制依据为“查看商品ID.har”：1084066068710 的5张主图、17张商品详情图。该 ID 仅是验证样例。
