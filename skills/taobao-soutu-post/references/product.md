# 商品查找与资料

## 列表与会话选择

在当前店铺素材中心观察列表、搜索和分页。可通过页面操作，也可用 `browser_evaluate` 调用已存在的 `window.lib.mtop.request`；先探测 SDK 和实际请求，不假设每个 iframe 都有同一全局。开启 `browser_network` 后观察当前请求及响应，依照当前参数调用。登录、签名、Cookie 保留在浏览器。

录制中 `mtop.taobao.feeds.material.item.list` 返回 `data.model.data`，含 `itemId/title/mainImg/itemUrl/itemPrice/categoryPathList/upShelf/selfContentCount/selfContents/defaultContents`。分页请求有 `pageNo/pageSize/scene/condition/orderBys/source`，`condition` 是 JSON 字符串。样例场景为 `material_center`，来源为 `qn_material_center`；搜索“头套”时观察到 `condition={"itemIds":["头套"]}`。这是已观察的服务端搜索方式，运行时仍需核对现有请求、结果和分页。

未指定商品时，在会话列出约一页商品：

| 选择 | 商品图   | 商品     | ID      | 价格     | 已有图文 |
| ---- | -------- | -------- | ------- | -------- | -------- |
| 1    | 当前主图 | 实际标题 | 实际 ID | 实际价格 | 实际数量 |

使用实际可显示的主图；必要时 `browser_image` 获取附件后展示。说明“回复序号／商品 ID，或输入搜索词；还有下一页”。不能仅列第一个商品然后代用户选定。用户回选后固定 ID，后续每次查详情和发布都核对它。

## 主图、详情与事实

1. 从商品列表、商品详情和当前后台资料提取标题、类目、售价、在售状态、主图、SKU／款式及真实属性。详情简要接口在录制中为 `mtop.taobao.media.guang.item.listItems`，但不一定包含完整详情图。
2. 打开该 ID 的商品详情，核对页面主体和请求的 itemId。主图使用页面当前真实图片 URL；动态详情可滚动或读取页面现有加载数据。展开需要的参数，不将推荐区当详情。
3. 录制中的 `mtop.taobao.detail.getdesc` v7.0 响应在 `data.components.componentData`。商品图片组件形如 `detail_pic_*`，图片在 `model.picUrl`，可用 `model.itemId`核对归属；排除 `detail_pic_tmallPriceDesc_*` 等平台价格说明。不同版本结构可能变化，以当前响应为准。
4. 用 `browser_image({tabId,url})` 逐张提取需要的商品图。返回 `attachment` 供视觉理解／`imagen.references`，`originalAttachmentId` 为逐字节保存的原图，可用于后续上传。HTTP、MIME 或解码失败要说明真实原因，不能拿 HTML 登录页冒充图片。读取远程图不需要模型手抄 base64。
5. 主图先用于辨认外形、颜色、标识与安装／穿戴方式，详情图用于理解材质、尺寸、卖点和场景。用足以理解商品的图片即可，不机械下载全部重复图。细小参数需要清晰原图或文本佐证。

整理一份简短事实表：事实／来源／可用于素材的表达／未确认点。不要从视觉推断安全认证、精确续航、防水等级、保温温度或绝对功效。可省略无依据的宣传信息；影响选型或产品身份的冲突才向用户核实。

## 录制范围

2026-11-02 的录制最终发布商品为 `1089533401325`（骑行头套）；详情资源示例是 `1045769927518`。用户举例 `877002300896` 只在推荐商品响应出现。三个 ID 不可混用，也都不是技能默认目标。`maxSlotLimit` 表示商品素材槽位，不是单条图文图片数。
