# 淘宝发搜推 API 任务

该能力是 Harness 中的专用工具与技能，复用桌面浏览器、当前会话附件和 `imagen`。没有独立业务页面、模型设置或另一个 Agent 系统。默认框架启动只注册能力，不连接店铺、发送请求或创建任务数据库；第一次 prepare 时才保存 JSON 任务检查点。

## 调用边界

| 工具                                                                   | 职责                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------ |
| `taobao_product_search(query?, page?)`                                 | 当前店铺商品搜索与分页，供会话选品                     |
| `taobao_soutu_prepare(itemId, operationKey?)`                          | 获取主图、按顺序排列的详情图及参考附件，返回任务       |
| `taobao_soutu_preview(taskId, title, body, attachments)`               | 会话即时展示最终图片、封面顺序与完整文案；不上传或发布 |
| `taobao_soutu_publish(taskId, title, body, attachments, waitSeconds?)` | 上传、查重、发布并回查，默认等待30秒，可指定0–600秒    |
| `taobao_soutu_status(taskId, waitSeconds?, reconcile?)`                | 查询检查点与产物；reconcile执行只读发布回查            |

技能负责用户选品、商品理解、文案和生图检查。用户没有指定商品时，先在会话选择；用户明确只制作或先审核时，技能不调用 publish。完整搜推任务包含自动发布，不添加重复确认界面。

## 实现

- `apps/commerce/src/taobao-controller.ts`：Harness 工具、附件、后台任务生命周期。
- `apps/commerce/src/client/soutu-preview.tsx`：通过公开 Conversation Definition 与 Chat Slot，在预览工具返回时即时显示最终图文，位于工具过程折叠之外。复用 Harness 图片附件和放大查看；等待确认时可见，历史会话重载可恢复，不增加独立业务页或确认门槛。
- `taobao-api.ts`：会话绑定的 BrowserBroker 适配，短请求、结果分页、原图分块传输及 API 调用。
- `taobao-page.ts`：注入目标页面 MAIN world 的固定适配函数，仅调用网站 API/SDK 和读取结构化初始化数据。没有 DOM 选择器、文件输入控件或页面点击回退。
- `crates/commerce-core/src/soutu.rs`：规则校验、快照锁定、状态转换、发布去重及恢复。
- `crates/commerce-rpc/src/soutu.rs`：惰性文件持久化，写临时文件、同步后替换正式文件。位置为数据目录 `tasks/soutu.json`，不启用 Listing 示例数据库。
- `crates/commerce-contracts/src/soutu.rs`：权威协议；变更后先构建 Rust，再运行 `pnpm contracts:generate`。

上传使用 `qn.taobao.com` 图片空间上下文，发布使用 `huodong.taobao.com` 发布页上下文，详情使用商品详情上下文。搜推任务通过 `browser_use` 选择已连接的 Chrome/Edge 扩展执行端，复用匹配的现有页面；缺少上下文时新建后台标签，不导航用户正在浏览的页面。API 调用、图片读取和清理均不调用 `browser_focus`，不激活窗口或标签，不操作系统输入与文件选择器。生成图直接从会话附件经 API 上传。浏览器 profile/instance/generation 绑定由现有连接机制提供；任务再保存执行端身份，逐次请求核对。登录和验证码由用户在浏览器处理。

## 数据及验证

商品查询使用 `mtop.taobao.feeds.material.item.list`。prepare 只从 `window.__ICE_APP_CONTEXT__` 读取商品身份及主图，通过 `mtop.taobao.detail.getdesc` v7.0 获取详情图，按 layout 顺序排除平台说明图。详情请求携带页面 SDK 的 ttid，缺少时使用已在天猫桌面页面验证的适配值。MTOP 的普通对象拒绝会在页面内转换为含阶段、API 名和平台 ret 的 Error，避免 CDP 将其简化为 Object。

prepare 保存完整主图和详情图 URL 清单，自动提取至多3张主图及5个位置的详情图作为参考附件；不采集 SKU、规格、属性，不获取发布配置。旧任务里的这些资料保持可读，新任务不保存空的旧字段。图片准备阶段 rules 为 null；发布时才核对关联商品在售状态和店铺、读取当前发布及上传规则并保存。缺少关键细节时，技能可以通过已有 browser_image 补图。附件采用显式字段转换，Harness 显示尺寸等附加字段不进入 Rust 协议。

同商品多篇可在 prepare 传入同会话的 `sourceTaskId`，通过新的 operationKey 创建独立任务，复用商品图片快照和参考附件。生成图、文案、上传记录与发布身份不复用；发布前仍核对当前商品与店铺、实时规则。需要刷新商品图片时省略 sourceTaskId。

后台 evaluate 执行前通过 Page.setWebLifecycleState(active) 恢复 Chromium 页面运行，不激活标签或窗口；人工接管不自动解除。发布会话生成、发布配置和用户信息拆成独立 API 调用，避免多个12秒 SDK 请求共用一个15秒 CDP 限时。每个错误标明 op 与 tabId，只读 CDP 超时最多重试一次；上传和发布不自动重放。发布前检查失败保留原 prepared 任务及附件，区分“尚未提交”与已有上传／发布意图待核对。准备失败时返回明确原因和停止指引；技能向用户报告，不自行转入源码调试、依赖安装或应用重启。

图片上传采用实时 upload.config：普通 FormData 直传，或 SHA-256 初始化、逐片 PUT、complete 合并。每一步由 Host 发起且等待结果，页面中没有自行继续提交后续分片的后台循环。原图分块跨浏览器桥传输；现有通用上传仍保留原12MB限制，专用任务逐图按平台大小上限读取附件。文件名包含任务 ID、图序和内容摘要，用于上传响应丢失后的回查。

查重 submit 后保留 requestId；只有 status=1 才认为结束，duplicate=false 但 status=0 不能放行。上传信息、查重状态和图序由 Rust 核对。标题、正文及图片数量、大小、尺寸按当前配置校验；发布组件的3–9张、统一1:1或3:4为当前版本适配规则，未由 API 返回的限制明确保留在版本化适配中。

发布字段映射为 shortTitle=添加标题，title/titleRaw=正文；编码、当次 publishSession/dataSession、运行时 publishToken 与配置由适配器组装。临时认证参数仅保留在浏览器及当前调用内存，不进入检查点。长商品和图片 ID 始终保持字符串。

## 状态与恢复

任务定义版本为1。商品与输入快照、运行租约、每张图片的摘要、上传结果、查重任务、发布 requestId 和 contentId 均保存检查点。checkpoints.at/createdAt/updatedAt 使用 Unix 毫秒，可拆分准备、上传、查重、发布和回查耗时。

在发布请求之前持久化提交意图。未知发布先回查 selfContents.baseInfo，并核对关联 items.itemId；已知 contentId 按 ID 确认，未知 contentId 需匹配时间、标题、正文及全部有序图片。没有足够信息时保持 needs_reconciliation，不根据素材总数增加推断成功，也不重发。

相同任务只接受完全相同的发布输入。暂停后仅补未完成步骤，未知上传按唯一文件名回查图片空间。浏览器身份变化、人工接管或断线均停止；无法确认的效果不会自动重放。重启释放旧运行租约并标记待核实状态。

## 检查范围

后台 API 专项：`pnpm check:extension --taobao-api`，使用隔离 Chromium 验证后台创建页面、API 请求和原图读取，并检查用户的前台标签、输入框焦点和文本不变。`tests/taobao.test.ts` 的现有业务链路同时拒绝聚焦与 DOM 操作，要求新建页面使用后台模式。不调用真实生图或发布接口。

2026-11-04 专项验证增加明确的页面冻结事件和恢复后的后台定时器／API 请求，页面仍为 hidden，前台输入保持不变；业务用例覆盖同商品两篇独立任务、参考附件复用、只读超时一次重试及两次失败后保留 prepared 任务续做。`pnpm check`、`check:framework` 和扩展专项通过。完整 `check:desktop` 停在内嵌浏览器 browser_fill 的焦点校验，未通过；本次未修改该输入链路。冻结场景验证不能证明导出会话中超时的唯一原因，也未验证真实店铺的连续发布。

`tests/taobao.test.ts` 使用脱敏后的录制响应结构，执行实际页面适配函数、工具和 Rust RPC，覆盖正常发布、查重等待、分片、上传/发布丢失响应、重启、快照锁定、会话与浏览器绑定，以及预览保留图序且不访问平台或修改任务。Electron 检查通过真实 MAIN world 验证原图分块传输、File 创建和图片解码，并在 Agent 等待回答时检查有序图片与完整文案预览、原生放大和历史重载。`check:framework` 验证工具由真实 Harness Host 注册。

2026-11-03 通过真实 Harness 工具、Gateway 与已连接的 Chrome 实测商品 `793937033910`，图片准备返回5张主图、11张商品详情图和8个可解码的参考附件，本次约1.3秒。主图与详情图附件已目视抽查，商品对应正确。此实测只执行 prepare，没有调用生图、上传或发布。

隔离验证和上述图片获取实测不能替代真实账号的新图上传、实际权限和线上发布联调。真实媒体生成和店铺发布不属于默认检查，不在测试中调用。
