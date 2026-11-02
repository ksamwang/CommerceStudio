# CommerceStudio architecture

状态：已采纳的项目基线；2026-10-30。当前范围为 Harness 框架整合，业务与店铺连接器后置。具体范围见 [框架开发基线](framework.md)。

## 1. 应用与进程

采用仅面向桌面应用的模块化架构：Electron + Harness + Rust。Electron 管理窗口与操作系统交互，Harness 提供渲染器、模型设置、Agent 会话和插件运行时，TypeScript 通过公开 profile、Cordis、Slots 与 API Gateway 装配项目能力；Rust 是独立子进程，后续拥有项目业务状态。不增加网页产品或浏览器兼容层。

```mermaid
flowchart TB
  DESKTOP[Electron 主进程] --> NATIVE[原生文件与目录操作]
  DESKTOP --> BROWSER[独立分区的 Chromium 浏览器 Guest]
  DESKTOP --> RENDERER[隔离的 Harness 渲染器]
  DESKTOP --> HOST[私有 Node Harness Host]
  RENDERER --> GATEWAY[Harness API Gateway]
  GATEWAY --> PLUGIN
  HOST --> SETTINGS[上游模型设置与凭据]
  HOST --> AG[上游 Agent 与会话]
  HOST --> PLUGIN[CommerceStudio 插件]
  PLUGIN --> CLIENT[Rust 进程客户端]
  CLIENT --> RPC[JSON-RPC stdio]
  RPC --> CORE[Rust 框架服务]
```

默认入口为 `pnpm dev` / `pnpm start`，打开 Electron 窗口。Electron 使用系统 Node fork Harness Host，Host 使用官方渲染器组合，认证 API 仅在随机 loopback 端口上运行。上游 `web` profile 与 `dsh.client.platform: web` 是内部渲染器名称，不是兼容网页端的承诺。项目插件将通过握手校验的 Rust 客户端作为 `ctx.commerceCore` 提供给扩展；Rust 默认使用 framework-only 模式，只开放健康检查，不打开业务数据库或加载模拟连接器。

已实现工作台导航和页面，使用 `main` / `sidebar.panellist` Slots。页面通过共享 Typert contribution 调用 `commerceFramework/health`，由 Host 转到 Rust `core.health`，沿用 Harness 认证与严格参数校验。原生文件操作经独立 preload IPC 到 Electron 主进程，按窗口、主 frame、origin 和已选路径 ID 校验。

技能管理使用独立左侧导航和 `main` Slot。`commerceSkills` Gateway 提供目录、详情、变更与监听；Rust 负责本地技能文件和调用策略保存，Electron 负责原生导入与目录打开。发现和调用继续复用 Harness `FileSystemSkillProvider`、Skills registry、原生工具及菜单；应用与工作区范围、只读来源和恢复规则见 [技能管理](skills.md)。

Harness 消息复制和会话 ID 复制沿用上游 `navigator.clipboard` 链路；Electron 仅为应用主窗口、主 frame 且属于私有 Host origin 的请求允许 `clipboard-sanitized-write`，同时处理权限检查与请求。剪贴板读取、子 frame 和浏览器 Guest 的权限仍拒绝，不额外暴露剪贴板 IPC。

应用内浏览器复用 Harness `ui-sidebar-browser` 面板。Electron 主进程管理 Guest 租约、工作区内存分区、导航策略与释放；应用 renderer 仅能挂载获准 Guest，外部网页不加载应用 preload、不访问 Node 或 Harness 内部 Host。浏览器基础设施不进入 Rust 业务层，也不注册店铺自动化工具。

框架 `browser_*` 工具从 Agent 执行上下文取得会话，通过认证 Gateway 双向流将一次性请求送到该会话的右栏，再用 owner-bound 租约调用主进程的读取、交互与截图能力。主进程通过 Electron debugger 的进程内 CDP 会话操作同一个 Guest，不开放调试端口。高层交互使用固定检查脚本；`browser_evaluate` 接受模型传入的页面 JavaScript，`browser_cdp` 原样转发方法与 JSON 参数，不设方法白名单，并提供事件游标及结果分页。元素引用绑定真实 DOM 节点、frame、页面代次与观察签名，截图坐标绑定原图与当前页面；执行脚本或原始协议后这些引用失效。每会话一个在途请求，接管、取消、超时、切换或断线后不重放。截图使用 Harness 附件服务，Rust 仍只负责项目应用状态。详见 `docs/browser.md`。

DevTools 适配器按固定操作暴露 Network、Console、Cookie、网页存储、应用缓存/数据库、源码调试、性能内存与环境模拟；记录有界且引用绑定标签。原始协议与脚本输出保留原值，协议方法按 Chromium 实际能力执行。文件适配器只接受原生选择器返回的文件和下载目录，原始 CDP 参数则原样传递。网页弹窗可由专用工具或原始协议处理，随后可取回挂起命令的结果；人工接管会尝试终止执行、停止记录和采样并释放调试暂停。它们属于桌面浏览器基础设施，不进入 Rust 业务服务。

默认用户文件工作区属于 CommerceStudio，位于系统文档目录下的 `CommerceStudio/default-workspace`。Electron 传递系统文档路径，Host 在提供渲染入口前通过公开 Workspace Registry 初始化；仓库 cwd 与用户文件目录各自独立。已有路径的变更属于关闭应用后的显式迁移：保持 workspace/session ID，只重定位 registry 与 Session header，不重写历史事件，不重置模型设置与凭据。离线迁移有原件备份、格式校验和中断恢复，详见 `docs/framework.md`。

品牌与账号装配也属于项目扩展：profile overlay 停用官方品牌、账号界面、账号 API 和账号模型提供方，保留 API Key 提供方、凭据与设置。侧栏与会话品牌通过公开 Slots 注册，官方欢迎说明通过 Slot priority 替换为自动完成步骤；模型首次引导使用公开 `credentialOnboarding: false` 配置停用。独立设置齿轮复用上游 fallback launcher，无需登录。内部 Host 认证继续保留，用户模型配置、凭据与会话不迁移、不重置。品牌源文件位于 `assets/brand/`，PNG / ICO 由锁定依赖的生成器产生。

独立 React 页面与 HTTP 适配保留为 `example:*` 工程样例，不属于产品客户端。关闭桌面窗口时，Electron → Harness → Rust 依次退出。

## 2. 模块依赖

用户 Chrome/Edge 作为第二个通用浏览器执行端接入，桌面产品目标保持不变。`BrowserPage` 抽象让 Electron Guest 和扩展页面复用相同自动化、DevTools 与结果管线。MV3 扩展通过 `chrome.debugger` 操作现有浏览器，Rust `commerce-browser-native` 仅负责 stdio Native Messaging 与本地命名管道的双向帧转发，不调用业务 core。`browser_connections` / `browser_use` 按会话绑定执行端，连接代次隔离旧标签和请求。安装、文件行为差异与验证见 [浏览器操作](browser.md#用户浏览器执行端)。

- `commerce-contracts`：纯数据结构、序列化与 Schema，不访问进程、数据库或平台。
- `commerce-core`：业务用例与固定流程；通过 Repository、PlatformConnector、Clock 接口访问外部能力。
- `commerce-storage`、`commerce-connector-mock`：实现业务接口；由 `commerce-rpc` 装配。
- TypeScript 仅通过生成的协议调用 Rust；Harness 对话和 UI 共用 Rust 用例。
- `commerce-core`、storage、mock 与上架工具适配目前作为工程样例保留，不属于默认框架装配。
- Electron 仅处理桌面运行时与原生能力，业务仍在 Rust。渲染器不访问 Node，不接受任意路径执行系统操作。
- 当前桌面开发版依赖系统 Node.js 24 与已构建的 Rust；安装包、运行时随包分发、签名与自动更新尚待完善。

## 3. 契约与错误

协议版本为 1，采用每行一个 JSON-RPC 2.0 对象的 stdio 传输。stdout 专用于协议，诊断使用 stderr。Rust 限制输入帧为 1 MiB。

Rust Schema 自动生成 TypeScript 类型，`pnpm contracts:check` 检测漂移。新增协议方法需要同时更新 Rust 分派及契约、重新生成类型，并增加跨进程验证。

区分协议错误和业务错误。业务错误在 JSON-RPC `-32000` 的 `data.code` 中返回稳定代码。客户端超时或连接断开不能证明任务停止，调用方应通过任务 ID 核查，禁止自动重复提交。

## 4. 工程样例的数据与流程

以下约定记录已有的模拟上架验证实现，供回归和后续业务参考，不扩大当前框架范围。

商品主档、上架输入快照、任务运行、步骤与 Agent 会话分别拥有身份。M0 将版本化任务及步骤快照原子保存为数据库记录，并为 SKU、任务状态建立查询索引。后续按查询需求增加投影表。

任务引用固定流程定义版本和商品快照。审阅绑定草稿 hash。提交前先持久化操作意图及稳定操作标识，获得平台结果后再保存结果。

已接受或处理中对应 `submitted`；只有平台确认成功才对应 `completed`。回执丢失、进程中断后的未完成提交进入核查路径。查询不到可靠结果时保留 `needs_reconciliation`，不盲目重发。

SQLite 中原子获取带有效期的执行权；旧执行器不能覆盖新持有者。M0 租约为 60 秒、步骤为本地短操作；真实长步骤接入前必须补齐续租、超时与取消语义。

## 5. 扩展约定

平台连接器实现 Rust trait，或由进程适配器连接其他语言实现。Node / Playwright 能力可继续保留在独立适配进程中。内部扩展先使用 crate 与接口；跨语言或可独立安装的扩展使用版本化进程协议。

所有迁移只追加新文件，已应用迁移不改写。流程定义版本、输入快照和操作标识具有独立兼容责任。

## 6. 下一里程碑

1. 完善桌面工作区与本地文件的读写、监听、预览和导入导出边界。
2. 细化扩展注册、配置和 API 契约开发约定。
3. 完成 Node / Harness / Rust 运行时打包、桌面安装包与更新。

商品、上架、长业务流程和平台连接器另行排期。

## 上游依据

- [Harness 架构与 Profile / Bundle](https://github.com/deepseek-ai/deepseek-harness/blob/ce7073d51254c26cd63b22a60835b8f948deb447/docs/architecture.md)
- [React Web Client 与扩展边界](https://github.com/deepseek-ai/deepseek-harness/blob/ce7073d51254c26cd63b22a60835b8f948deb447/docs/subsystems/web-client.md)
- [上游 Electron 桌面宿主](https://github.com/deepseek-ai/deepseek-harness/blob/ce7073d51254c26cd63b22a60835b8f948deb447/apps/desktop/README.zh.md)
- [动态工作流当前限制](https://github.com/deepseek-ai/deepseek-harness/blob/ce7073d51254c26cd63b22a60835b8f948deb447/packages/workflow/workflow/README.md#known-limitations-and-deferred-work)
