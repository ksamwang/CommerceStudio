# 框架开发基线

当前阶段只搭建框架。店铺、商品、上架、业务流程和平台连接器均属于后续工作。

## 宿主与交互

CommerceStudio 只面向桌面端。Electron 是桌面宿主，DeepSeek Harness 是应用运行时与界面基础，不规划独立网页端或浏览器兼容分支。

复用 Harness 的界面、Agent 会话、模型选择、设置、凭据、工具、MCP 与 Skills。CommerceStudio 通过 profile overlay 与 Cordis 插件扩展它，不修改 `node_modules`。

图像生成作为 `imagen` 工具和 `/创建图像` 会话命令扩展，沿用现有提供商配置与 Agent 执行链路；模型选择是输入栏辅助控件，结果通过 Harness 图片组件展示在该轮会话中。没有独立生图工作台，协议和验证说明见 [会话图像生成](images.md)。

Rust 作为 Harness 管理的子进程提供版本化 JSON-RPC 能力。Electron 管理窗口和原生文件接口，Harness 管理配置、会话、Agent 与插件。官方桌面应用也采用 Electron；其私有桌面包没有直接作为 npm 宿主复用，本项目使用自己的薄壳，继续复用发布的 Harness 公共运行时。

## 启动路径

`pnpm dev` 先构建，再运行 `scripts/desktop.mjs` 打开 Electron；`pnpm start` 打开已构建的桌面应用。`pnpm harness` 同样指向桌面开发入口。

Electron fork 系统 Node.js 执行 `desktop-host.ts`，通过私有 IPC 获取启动就绪和认证地址。Host 调用官方 `@deepseek-ai/dsh/profile-boot` 的 `runProfile()`，加载 `dsh-base` 与 `dsh-web-app` bundle，并插入项目插件。`web` 是上游渲染器组合的内部名称，不表示网页产品支持。Host 仅绑定 `127.0.0.1` 的随机端口，不向终端转发认证链接。

项目插件在 Rust 协议版本与运行模式校验通过后，提供 `ctx.commerceCore` 服务。Host 插件通过 Cordis 注入使用它。已实现的通用链路为：工作台页面 → `ctx.remote.commerceFramework.health()` → Harness API Gateway → `FrameworkController` → Rust `core.health`。Host 与渲染器共享严格的 Typert contribution，保留上游认证和参数校验。

工作台通过 `main`、`sidebar.panellist` Slots 挂载，保留原有会话与设置。客户端先挂载 Remote contribution，再注入生成的 `remote.commerceFramework` 服务；组件只接收回调与数据。

默认 Rust 使用 `--framework-only`：目前仅开放 `core.health`，不加载模拟连接器，不创建业务数据库，不注册上架工具。它保留的是跨语言通信和进程生命周期的扩展边界。

## 原生文件边界

preload 在主 frame 暴露 `commerceDesktop`：选择文件、选择目录、定位已选路径、打开已选目录。主进程验证 IPC 的窗口、主 frame 和本地应用 origin；定位或打开使用主进程保存的选择 ID，不接受渲染器任意传入路径。取消选择返回 `null`。文件不经浏览器上传或下载。

同时提供上游公开的 `__DSH_DIRECTORY_PICKER__.pick()` 桥，Harness 添加工作区可直接使用系统目录选择器。渲染器保持 `nodeIntegration: false`、`contextIsolation: true` 和 sandbox。没有暴露通用 IPC、Node 或文件系统对象。

关闭窗口时 Electron 请求 Host 优雅退出，Harness 释放插件并关闭 Rust；父进程断开 IPC 时 Host 也会退出。当前开发版使用系统 Node 运行 Harness，避免把 Node 原生依赖直接装入 Electron ABI。

## 模型与配置

用户通过左下角独立齿轮入口 **设置 → 模型**配置提供商、API Key、自定义 API 地址、协议与模型列表，在会话输入区选择模型。能力由固定版本的上游插件提供，不创建第二套 LLM 设置。CommerceStudio 无需账号登录，官方账号界面与账号模型提供方已停用；应用内部 API 认证仍由 Harness 管理。

项目通过 `sidebar.brand.mark`、`sidebar.brand.name` 与 `conversation.hero.brand.mark` Slots 注册自己的 CS Logo，深浅主题共用 SVG 源文件。上游官方欢迎说明用公开 Slot priority 替换，模型强制引导用公开配置关闭；保留用户主动进入模型设置的完整功能。桌面窗口图标来自 `assets/brand/`。

- `.harness/profiles/commerce/package.json`：所用的官方 bundle 与用户插件依赖。
- `.harness/profiles/commerce/cordis.patch.yml`：用户通过设置界面保存的配置。
- `.harness/commerce.patch.yml`：启动器生成的产品装配 overlay（品牌、账号开关、引导与项目插件），每次启动更新；不保存用户设置。
- `.harness/.credentials.yaml`：由 Harness 本地凭据提供方管理，不提交 Git。
- `.harness/storages/`：由 Harness 管理的会话等本地状态。

重启只在 profile 不存在时初始化模板，不重置已有模型设置或会话。`COMMERCE_HARNESS_HOME` 可指定独立的 Harness home，默认是项目内 `.harness/`。

## 工作区目录与迁移

用户文件默认保存到系统文档目录下的 `CommerceStudio/default-workspace`。Electron 通过 `app.getPath('documents')` 将真实文档位置传入私有 Host；Host 在交付渲染器入口前，通过公开 `workspaceRegistry.initializeDefault()` 注册自己的默认目录。后续上游界面直接复用该工作区 ID。删除默认工作区后的行为沿用上游，不会每次启动重新创建。

全新配置可用 `COMMERCE_WORKSPACE_DIR` 指定默认工作区的绝对路径。`COMMERCE_DOCUMENTS_DIR` 覆盖其文档父目录，框架与桌面检查均使用临时路径，不会在用户 Documents 下创建测试工作区。环境变量不改变已存在的工作区路径。

旧版本已有工作区时，先关闭 CommerceStudio，再执行离线迁移：

```powershell
node scripts/migrate-workspace.mjs "E:\AIDEV\CommerceStudio\.harness" "C:\Users\<用户名>\Documents\deepseek-harness\default-workspace" "C:\Users\<用户名>\Documents\CommerceStudio\default-workspace"
```

该工具仅适配当前固定上游版本的 workspace v2 与 Session v4 磁盘格式，因为公开 API 中目录和会话 header 均不可修改。迁移保留工作区/会话 ID、归属顺序、标题和模型配置；只更新登记路径与 session header 的 cwd，历史事件和其中的历史路径原样保留。会话按新目录重新分组，派生 projection cache 移入备份后由 Harness 重建。

用户文件复制到新目录，原文件保留。目标有文件、未知格式、损坏压缩帧或符号链接时拒绝覆盖。旧会话原件、registry 和派生缓存保存在 `.harness/backups/workspace-<id>/`。迁移过程有 pending 标记，未完成时 Host 拒绝启动，避免加载半迁移状态；普通失败自动回滚。进程中断后可恢复：

```powershell
node scripts/migrate-workspace.mjs "E:\AIDEV\CommerceStudio\.harness" --restore
```

该恢复命令只处理 pending 事务；复制出的用户文件保留，不做删除。迁移工具必须在应用关闭时运行。

## 应用内浏览器

产品 overlay 显式启用 `ui-sidebar-browser`。会话右侧的「开始」页与新标签页复用 Harness 的浏览器入口、地址校验、导航、标题和标签状态；没有新增浏览器前端。Electron preload 只提供上游 `DesktopBrowserBridge` 协议的 acquire / release / onOpenRequested，通过 `dshDesktop.browser` 供该插件使用。

主进程 `DesktopBrowserGuests` 为每个页签颁发租约，挂载时核对 owner、分区与唯一租约，覆盖 renderer 提供的 webPreferences，移除 preload。Guest 使用 sandbox、contextIsolation 与 webSecurity，禁止 Node、嵌套 webview 和设备权限。下载默认阻止，仅在用户通过原生选择器为该标签授权目录后允许；网页 JavaScript 弹窗通过固定工具观察和处理。HTTP(S) popup 转为新的 Harness 标签页；用户主动点击工具栏的外部打开按钮才交给系统浏览器。

工作区路径在 Windows 上规范化并忽略大小写，同一工作区内的页签共享仅驻内存的站点分区，其他工作区分开。该分区与应用身份分区独立，并阻断当前 Harness Host 端口上的 loopback 别名请求。关闭页签、应用 renderer 重载或退出会释放对应 guest。重启保留上游保存的标题与 URL，需手动恢复页面；Cookie、页面内存与未保存的表单不会跨进程恢复。

`browser_open` 通过 Harness 工具注册表提供打开网页能力。工具从执行上下文取得发起会话身份，不接受模型指定其他会话；认证 API Gateway 的双向 RemoteStream 连接当前显示的会话，客户端调用公开 `sidebarRight.openTab('browser', …)` 新建并展开标签。只接受完整 HTTP(S) 地址，拒绝 URL 凭据和应用内部 Host。

客户端按 Harness 标签标识取得 main 颁发的 Guest 租约，经窄 preload 方法 `commerceBrowserNavigation.observe/cancel` 等待主进程的 Chromium 导航事件。仅在 `did-finish-load` 后返回最终地址和标题；提交地址、空白页、HTTP 错误或网络错误均不构成成功。主进程验证窗口与租约所有权。切离会话、取消、超时、关闭标签或断线会终止等待，重连不重放请求。Host、客户端和主进程分别限制等待时间为 25、22、20 秒。

`browser_read` 经主进程读取 Chromium 可访问性树，返回页面文本、控件和临时元素引用；同源/跨域 iframe 与 Shadow DOM 复用实际页面，不创建隐藏浏览器。交互工具通过同一会话流调用主进程内 CDP，支持点击、填写、选择、按键、滚动、悬停、拖拽、等待文字、导航、历史与标签管理。`browser_screenshot` 返回 Harness 持久附件；`browser_pointer` 只接受该截图的 ID 与坐标，执行前校验页面画面，Host 处理附件缩放后的坐标映射。`browser_evaluate` 和 `browser_cdp` 经同一执行接口提供页面脚本和原始协议入口。

`browser_capabilities` 与按 DevTools 类别注册的工具在同一链路提供 Elements、Console、Network、Cookie/Storage、IndexedDB/Cache/Service Worker、Sources/Debugger、Performance/Memory、Emulation、JavaScript 弹窗及上传下载能力。高级工具支持任意页面 JavaScript、选择器、远程对象和不设方法白名单的 CDP 调用；原始结果与事件可分页读取，不经过高层脱敏器。CDP 仍使用 Guest 的进程内 debugger 连接，不开放远程调试端口。详细操作与输出约定见 [浏览器操作](browser.md#页面-javascript-与原始-cdp)。

页面数据按不可信网页内容提供给模型，密码框值在结构化读取中脱敏。导航、用户输入与节点替换会使旧引用失效。右键标签菜单可暂停/恢复 Agent，暂停会中断在途操作；操作期间的手动按键/点击也会中断并接管。输入事件发送前核对应用当前 DOM 焦点确实是该租约的 webview，防止文本落到会话输入框。点击派发只代表输入已发出，工具同时返回新页面状态供判断，不能直接推断上架、付款等业务成功。详细协议和边界见 [浏览器操作](browser.md)。店铺自动化业务与持久店铺身份后置。主进程基础策略与上游浏览器桥适配自上游固定提交，许可证见 `THIRD_PARTY_NOTICES.md`。

## 框架验收

用户浏览器通过 `extensions/chrome` 的 MV3 扩展接入，Chrome/Edge 与内置浏览器共用 36 个框架工具。工作台提供会话执行端选择，Agent 可调用 `browser_connections` / `browser_use`。扩展不运行模型；Rust Native Messaging Host 只负责管道帧转发，持久店铺管理与业务仍后置。安装与能力差异见 [浏览器操作](browser.md#用户浏览器执行端)。`pnpm check:extension` 使用独立 Chromium 配置文件和真实 Rust Host 验证工具链，不使用个人浏览器数据、不调用模型。

`pnpm check:framework` 使用临时目录运行真实 Harness，无需模型密钥且不发送模型请求，验证：

1. 内部 Harness 渲染器、认证交接与 API 认证有效。
2. 模型设置、凭据、会话、工具、LLM 与 API Gateway 服务已经加载。
3. 修改模型端点后，关闭并重新启动，配置仍可读取。
4. 创建并持久化空会话后，可在新进程中恢复。
5. Rust 协议连通，随宿主退出；缺少 Rust 可执行文件时启动失败。
6. 默认未注册样例业务工具，也未创建业务数据库。
7. 工作台扩展进入渲染图，真实 Gateway 请求能调用 Rust，额外参数被拒绝。
8. 全新默认工作区使用 CommerceStudio 目录；旧工作区迁移后保留 ID、历史事件与模型设置，原会话可以恢复，重复迁移不会重写数据。

`pnpm check:desktop` 启动真实 Electron 和 Harness，验证工作台渲染、Rust 状态、双向会话导航、隔离设置、文件选择结果与取消、非法选择 ID 拒绝、上游工作区选择桥和关闭窗口后的进程退出。它同时验证无登录/欢迎弹窗、独立设置与 API Key 编辑入口、自有品牌、侧栏折叠和深色主题。浏览器使用带 `X-Frame-Options: DENY` 的本地测试页面验证真实 Chromium、导航、多标签、保活、Guest 隔离和未授权挂载拒绝，无需访问外部站点。测试专用 Host 私有 IPC 调用真实 `tools.execute`，验证 `browser_open` 到 Gateway、会话右栏和 native 加载确认的完整链路，包括重定向、非法地址、HTTP 错误、切离会话和重连后不重放。生产 Host 不注册测试执行入口。检查不调用模型，只在 fixture 替换系统对话框返回值和系统打开动作，不实际打开用户文件。Windows 另行实测了原生目录对话框弹出与取消。

同一个桌面检查还执行完整浏览器交互回归：表单输入并核对值、提交后等待结果、复选框、选项、按键、悬停、HTML 拖拽、同源与跨域 iframe 内输入和点击、Shadow DOM、截图持久附件、画布坐标点击、分页读取与跨页等待、旧引用拒绝、手动接管中断在途操作、恢复、历史导航与标签切换关闭。全程不调用真实模型，不提交外部网站表单。

这不代表模型供应商连接或真实模型生成已验证。真实模型验证在用户通过设置页配置自己的提供商后进行。

## 后续框架工作

1. 完善桌面工作区与本地文件能力，按实际需求逐项加入读写、监听、预览和导入导出。
2. 完善扩展注册、配置和 API 契约的开发约定。
3. 打包系统 Node、Harness 生产依赖和 Rust，生成可独立安装的桌面应用，再补签名和更新。

业务实现独立排期；不在上述工作中扩充上架或店铺能力。独立 React 页面与模拟业务仅保留为 `example:*` 命令和协议回归样例。
