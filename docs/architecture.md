# CommerceStudio architecture

状态：已采纳的项目基线；2026-10-30。当前范围为 Harness 框架整合，业务与店铺连接器后置。具体范围见 [框架开发基线](framework.md)。

## 1. 应用与进程

采用仅面向桌面应用的模块化架构：Electron + Harness + Rust。Electron 管理窗口与操作系统交互，Harness 提供渲染器、模型设置、Agent 会话和插件运行时，TypeScript 通过公开 profile、Cordis、Slots 与 API Gateway 装配项目能力；Rust 是独立子进程，后续拥有项目业务状态。不增加网页产品或浏览器兼容层。

```mermaid
flowchart TB
  DESKTOP[Electron 主进程] --> NATIVE[原生文件与目录操作]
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

独立 React 页面与 HTTP 适配保留为 `example:*` 工程样例，不属于产品客户端。关闭桌面窗口时，Electron → Harness → Rust 依次退出。

## 2. 模块依赖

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
