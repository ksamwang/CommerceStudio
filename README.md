# CommerceStudio

基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 二次开发的电商工作台。非 SaaS、本地优先，当前阶段只搭建框架，业务和店铺连接器后置。

**只面向桌面端开发，使用 Electron + DeepSeek Harness + Rust。**Electron 提供桌面窗口和原生文件能力，Harness 提供界面、Agent、会话、LLM 设置、凭据、工具、MCP 与 Skills，Rust 提供独立的本地服务。不维护独立网页产品或浏览器兼容层。

## 环境

- Rust stable（本次验证使用 1.97.1）；Windows 需要 Visual Studio C++ Build Tools。
- Node.js 24.11+，pnpm 11.25.0。
- Harness 固定为 `0.2.1-rc.5`；`Cargo.lock` 与 `pnpm-lock.yaml` 锁定依赖。

## Windows 安装包

在 Windows x64、官方 Node 24.18.0 和上述 Rust 工具链环境中运行：

```powershell
pnpm install --frozen-lockfile
pnpm package:win             # 生成 NSIS 安装包、扩展 ZIP 与校验值
pnpm package:win:dir         # 仅生成可运行目录
pnpm check:package:win       # 使用隔离目录验证实际打包产物
```

产物位于 `release/`。安装后自带 Node、pnpm、Harness 和 Rust，无需源码或开发工具。详细路径、升级和打包说明见 [Windows 打包](docs/windows-packaging.md)。

## 启动框架

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

默认打开 **CommerceStudio 桌面窗口**，进入工作台。可以选择本地文件或目录、在资源管理器中定位、打开目录，以及进入 AI 会话。通过左下角独立齿轮入口 **设置 → 模型**配置提供商、API Key、自定义 API 地址和模型，再在会话中选择。应用无需账号登录。

图像生成复用现有提供商配置。会话中可选择生图模型并设置默认值，Agent 通过 `imagen` 工具生成/编辑图片，也可输入 `/创建图像 描述`；结果使用 Harness 原生图片组件展示在当前会话中。详见 [会话图像生成](docs/images.md)。

左侧 **技能** 可集中搜索、查看、新建、导入、编辑、启停和卸载本地技能，支持应用与工作区范围，修改同步到 Harness 的技能工具和会话菜单。详见 [技能管理](docs/skills.md)。

淘宝发搜推（图文）技能使用专用 API 工具获取商品资料，复用 `imagen` 创作，自动完成原图上传、查重、发布和结果回查；任务检查点由 Rust 保存。固定流程不依赖 DOM 操作。接口与验证范围见 [淘宝搜推任务](docs/taobao-soutu.md)。

会话右侧的 **开始 → 浏览器**可打开应用内网页；标签栏的 **＋** 可继续新建浏览器、终端或工作区页面。浏览器使用隔离的 Electron Chromium，支持地址输入、前进后退、刷新、多标签及收起保活。网页不接收应用 preload，也不能访问内部 Harness Host。当前站点 Cookie 与存储仅在本次应用运行期间保留。

LLM 可通过 38 个会话浏览器工具操作同一可见页面，并检查 Network、Console、Cookie/存储、DOM/样式、源码/断点、性能/内存、设备模拟和网页弹窗。`browser_evaluate` 执行页面 JavaScript，`browser_cdp` 提供无方法白名单的原始 CDP 调用、事件和结果分页。`browser_image` 将商品原图保存为会话附件供 `imagen` 使用，`browser_upload_attachment` 将生成原图直接上传到观察到的文件控件；原生文件选择器仍可用。右键标签可随时接管。完整工具和用法见 [浏览器操作](docs/browser.md)。

也可以在对话中要求“在右侧打开 https://loshin.org/”，然后继续要求读取页面、点击按钮、填写表单、选择选项、按键、滚动、悬停或拖拽。`browser_*` 工具操作眼前同一个浏览器，支持标签管理、长页面分页、iframe、Shadow DOM 和截图附件；支持视觉的模型还可按截图坐标操作画布。失败、超时或切离会话不会报告成功，也不会自动重试。右键浏览器标签可选择 **接管浏览器 · 暂停 Agent**，完成手动操作后再选择 **恢复 Agent 浏览器操作**。工具与验证说明见 [浏览器操作](docs/browser.md)。

```powershell
pnpm start                           # 打开已构建的桌面应用
pnpm check                           # Rust、TypeScript、契约与跨进程检查
pnpm check:framework                 # 真实 Harness 启动、配置/会话重启恢复与退出检查
pnpm check:desktop                   # 真实 Electron、工作台、原生文件桥与退出检查
```

目前 `pnpm dev` 在启动前构建一次，修改源码后需重启。首次启动会下载固定版本的 Electron 开发运行时，也可以提前执行 `pnpm --filter @commerce/desktop runtime:install`。Linux 图形测试需要显示服务，CI 使用 `xvfb-run`。

开发启动依赖系统 Node.js 24 和构建后的 Rust 可执行文件；Windows 安装包自带运行时。目前尚未配置代码签名和自动更新。

## 连接用户 Chrome / Edge

用户浏览器扩展与内置浏览器共用上述工具和 Harness 模型配置，可直接操作已打开的标签、现有 Cookie 和登录状态。扩展是通用执行端，不包含店铺业务。

1. 运行 `pnpm browser:install`，为当前 Windows 用户注册 Rust Native Messaging 通信组件。
2. 打开 `chrome://extensions`（Edge 使用 `edge://extensions`），开启开发者模式，选择“加载已解压的扩展程序”，加载本仓库的 `extensions/chrome`。
3. 保持 CommerceStudio 运行，打开扩展弹窗检查连接。可以为不同浏览器配置文件设置不同名称。
4. 在会话中要求“列出浏览器连接，使用我的 Chrome”，Agent 使用 `browser_connections` / `browser_use` 选择执行端。也可进入会话后回到工作台，在“浏览器连接”中选择；卡片明确显示将设置的会话 ID。

扩展 ID 固定为 `jidknocfgcnjiijfkobjagooccfgepik`。工具选中外部浏览器后，新建、读取和操作均在该浏览器执行；`browser_use('embedded')` 返回内置浏览器。扩展弹窗可以暂停/恢复当前标签。断线后旧选择与引用失效，重新连接必须重新选择，不自动重放未确认的操作。

Windows 通信组件安装在 `%USERPROFILE%\.commercestudio\browser-native`，不依赖项目目录。此位置避免从 MSIX 桌面应用运行安装脚本时，AppData 被重定向到私有目录，导致外部 Chrome 无法读取组件。已有安装直接重新运行 `pnpm browser:install` 更新注册即可。

连接失败时运行 `pnpm browser:doctor`（Edge 使用 `pnpm browser:doctor --edge`）。它检查当前用户的 32/64 位注册、清单、扩展 ID 和可执行文件，并启动通信组件验证桌面应用握手；仅检查安装可加 `--registration-only`。自检不代替实际浏览器连接验证，扩展弹窗保留原始错误并显示处理方法。

`pnpm browser:uninstall` 移除本机通信注册；扩展本身在浏览器扩展页移除。Windows 安装包会自动注册通信组件并附带扩展目录；扩展尚未发布到商店，仍由用户在浏览器中加载。Chrome 内部页、扩展页等受浏览器限制的页面不保证可操作。外部下载使用浏览器配置的目录，下载列表属于该浏览器配置文件；详细差异见 [浏览器操作](docs/browser.md)。

`pnpm check:extension` 使用独立 Chromium 配置文件、真实 Rust 通信组件和真实 Harness 工具验证链路，不读取个人 Chrome 配置。可通过 `COMMERCE_CHROME_BIN` 指定支持加载本地扩展的 Chromium / Chrome for Testing。

## 配置与数据

Windows 安装版的配置、会话、技能和 Electron 状态位于 `%APPDATA%\CommerceStudio`，Rust 数据位于其中的 `application-data` 子目录。程序升级和默认卸载保留这些数据。开发版与安装版的数据目录相互独立，不自动迁移。

默认 Harness home 是项目内 `.harness/`，不修改个人 Harness 配置。模型设置由 Harness 保存到 commerce profile，API Key 由其凭据提供方管理，会话由其存储管理，重启保留。

可通过 `COMMERCE_HARNESS_HOME` 指定独立的 Harness home，通过 `COMMERCE_DATA_DIR` 指定 Rust 数据位置。默认框架模式仅做协议连接，不创建业务数据库、不注册商品上架工具。

默认文件工作区为系统文档目录下的 `CommerceStudio/default-workspace`，Windows 通常为 `C:\Users\<用户名>\Documents\CommerceStudio\default-workspace`。Electron 读取系统文档位置，支持 Windows 文档目录重定向；不再使用上游的 `deepseek-harness/default-workspace`。开发仓库仍位于自己的项目目录，与存放用户文件的工作区分开。

`COMMERCE_WORKSPACE_DIR` 可指定绝对路径，作为全新配置首次初始化的默认工作区；`COMMERCE_DOCUMENTS_DIR` 可覆盖文档目录，主要用于隔离测试。修改变量不会搬迁已登记的工作区，也不会覆盖用户通过目录选择器添加的工作区。已有旧目录的离线迁移方法见 [框架说明](docs/framework.md#工作区目录与迁移)。

配置、凭据、会话、构建产物与本地数据均已加入 Git 忽略。

Electron 的本地窗口状态位于 `.harness/electron/`。Harness 在私有 Node 子进程中运行，使用随机 loopback 端口给桌面渲染器提供认证 API；此端口属于应用内部传输，启动器不打开浏览器、不打印认证链接。关闭窗口会依次停止 Host 和 Rust。

## 目录

```text
apps/desktop                        Electron 主进程与隔离 preload
scripts/desktop.mjs                 默认桌面启动入口
apps/commerce/src/desktop-host.ts    私有 Harness Host 生命周期入口
apps/commerce/src/runtime.ts         官方 Harness renderer/runtime 装配
apps/commerce/src/plugin.ts          项目 Cordis 插件
apps/commerce/src/client             Harness 工作台页面与导航扩展
assets/brand                        自有 SVG Logo、桌面 PNG / ICO 图标
apps/commerce/src/remote.ts           Host / renderer 共享 API 描述
packages/harness-integration        Rust 服务注入与样例工具适配
packages/core-client                Rust 子进程与 JSON-RPC 客户端
crates/commerce-rpc                 Rust 服务入口，支持 framework-only 模式
crates/commerce-contracts           Rust 类型与 JSON Schema
packages/contracts                 自动生成的 TypeScript 契约
docs/framework.md                  框架范围、设置位置与扩展路径
docs/architecture.md               跨语言架构与协议约定
```

## 可选工程样例

先前的商品上架页面、业务 crate 与模拟连接器只保留作协议和持久化验证，默认不启动，不作为当前产品入口。

```powershell
pnpm example:dev     # 独立 React 样例，http://127.0.0.1:5173
pnpm example:start   # 构建后的独立样例，http://127.0.0.1:4310
pnpm demo            # 模拟业务的重启恢复回归演示
```

这些样例不连接真实平台。当前框架检查不调用真实模型；供应商连通与生成需在用户自行配置模型后另行验证。

样例页面仅供已有协议回归，不构成网页端产品，也不要求新的桌面功能兼容它。

上游 OpenTelemetry 部分依赖的 peer 范围暂不接受 API 1.10，工作区统一固定 `@opentelemetry/api` 为兼容的 1.9.1。
