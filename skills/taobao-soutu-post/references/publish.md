# 上传、发布与恢复

## 打开发布页

从当前商品素材中心进入对应商品的图文发布入口。录制为 `contentType=article`、`ugcScene=qn_material_manager`，配置来自 `mtop.taobao.spongebob.item.material.publish.config`。检查当前 `publishPerm`、关联商品、表单要求及素材槽位；无权限时不能通过伪造配置绕过。

发布页可能位于新标签或 iframe。用 `browser_tabs`、`browser_focus`、`browser_read`／`browser_dom tree` 找到真实表单，读取当前 ref；DOM tree 可观察隐藏 file input，必要时按实际深度、分页及 frame 继续读取。不能凭录制猜选择器或沿用过期 ref。

## 上传生成原图

1. 优先使用当前发布页“本地上传”入口，而不是重复使用既有商品主图。找到对应 `<input type=file>` 后调用：

   ```json
   {
     "tabId": "当前标签 ID",
     "ref": "新读取的 file input ref",
     "attachments": ["本次 imagen 结果的 original.attachmentId"]
   }
   ```

   工具名为 `browser_upload_attachment`。也接受生成结果的 preview ID，并自动解析为该 job 的原图。需要多图且控件支持 multiple 时按图序传数组；每次至多 9 张、合计 12 MB。超过时分批，每批后重新读取 ref，并核对页面新增结果。单选控件逐张处理。`browser_upload` 是人工选择本机文件的备用入口，不是已有会话图片的自动上传路径。

2. 工具会在观察到的 input 设置 File 并触发 input/change，不需要用户另存图片再选文件。返回 `uploaded=true` 只证明文件已交给控件，**不证明淘宝图片空间上传成功**。等待真实上传完成、缩略图与错误提示，核对图片数量、顺序、尺寸、裁切及商品身份。失效、错误或超时先看页面和网络结果，不盲目重复上传。
3. 如页面先打开图片空间上传弹层，完成“上传→选中本次图片→确定添加”整个交互。需要 fileId 时从此次上传实际响应或当前图片空间列表取得，不能使用会话 attachmentId 代替淘宝 fileId。
4. 录制最终选用图片空间**已有的** 4 张图，涉及 `mtop.taobao.picturecenter.console.dir.query/file.query/user.upload.config.query`；没有录到本机新图上传接口。本技能通过当前页面的 file input 处理新生成图，不编造历史 HAR 中不存在的直传接口、bucket、签名或上传成功证据。

## 查重与文案

录制中每张图分别通过 `mtop.taobao.feeds.content.duplicate.submit/get` 查重，异步 status 从0到1，最终 duplicate=false。等待当次页面检查结束。平台提示主图、多品素材或光合已有相同素材可能影响公域分发时，结合本次任务更换／重新创作有区别的素材并重新检查，不仅修改文件名冒充原创，也不在检查未结束时宣称无重复。

填写界面的“添加标题”“内容描述”，核对预览实际值。录制的服务端字段容易混淆：

| 界面     | 发布 request 字段                      |
| -------- | -------------------------------------- |
| 添加标题 | `shortTitle`                           |
| 内容描述 | `title`，并有 `titleRaw`               |
| 关联商品 | `items`（当次配置只允许1件）           |
| 图片     | `pics`，每张 `url/width/height/fileId` |

优先操作页面，让前端管理编码、上传、查重和动态会话。需要页面 SDK 或网络诊断时，依据当次观察核对 `contentType/ugcScene/bizCode/publishExtra/publishSession/publishToken/requestId`；不能直接重放录制请求。`titleRaw` 在传输层可能编码，不能将编码文本直接填写到界面。

## 正式发布与验收

默认完整请求自动点击**发布**，不在做完图后停下等用户再授权。用户明确只制作、不发布或先审稿时例外。发布前核对关联商品 ID、图片全部上传完成、顺序、同组比例、标题和正文、页面错误／查重提示。这里只发布搜推图文，不修改商品 Listing、价格、库存或店铺其它内容。

观察发布结果。录制 `mtop.taobao.spongebob.item.material.publish` 返回 contentId 和 itemId，随后商品列表的 `selfContents` 出现新图文且 `selfContentCount` 增加。运行时应取得同类的真实成功证据，不能固定等待几秒就报告完成。保留 contentId、目标商品 ID、发布标题、可用链接／页面位置及平台状态，留在用户可核对的页面。

发布返回不明确、断线、人工接管或取消时，先按商品 ID、标题、图片、发布时间回查 `selfContents`／素材列表，能确认相同内容已发布则直接交付。确认没有发布后才续做；仍不明确则说明状态并等待恢复核实，不再点一次发布。商品素材总数增加但内容无法对应，也不能作为本任务成功证据。

## 交付与检查点

会话给出：发布成功／尚未确认的明确结论、商品 ID 与标题、生成的有序图片、添加标题、内容描述、内容 ID 或页面位置、实际平台状态。已发布与审核通过、精选和曝光分别表述。

长任务的检查点保存在现有工作产物中：任务标识、商品与店铺、来源资料、imagen job/operationKey、原图附件、已上传图片与 fileId、最终文案、是否已发起发布、回查结果。不要保存 Cookie 或临时 token。恢复时仅补未完成的环节。

## 历史样例

2026-11-02 录制最终关联 `1089533401325`，4 张1254×1254图片，添加标题“艾锐伦防风加绒骑行头套”，发布 contentId `3817896851849937`。列表回查 selfContentCount 从0变1，但 `qualityStatus=0`、highQualitySelfCount仍为0。该样例只证明图文发布成功，不证明审核或流量结果；勿把样例标题、ID和图片当作新任务默认输入。
