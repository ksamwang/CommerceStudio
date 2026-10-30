# 框架开发基线

当前阶段只搭建框架。店铺、商品、上架、业务流程和平台连接器均属于后续工作。

## 宿主与交互

CommerceStudio 只面向桌面端。Electron 是桌面宿主，DeepSeek Harness 是应用运行时与界面基础，不规划独立网页端或浏览器兼容分支。

复用 Harness 的界面、Agent 会话、模型选择、设置、凭据、工具、MCP 与 Skills。CommerceStudio 通过 profile overlay 与 Cordis 插件扩展它，不修改 `node_modules`。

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

用户在 Harness **设置 → 模型**配置提供商、API Key、自定义 API 地址、协议与模型列表，在会话输入区选择模型。能力由固定版本的上游插件提供，不创建第二套 LLM 设置。

- `.harness/profiles/commerce/package.json`：所用的官方 bundle 与用户插件依赖。
- `.harness/profiles/commerce/cordis.patch.yml`：用户通过设置界面保存的配置。
- `.harness/commerce.patch.yml`：启动器生成的项目插件 overlay，每次启动更新；不保存用户设置。
- `.harness/.credentials.yaml`：由 Harness 本地凭据提供方管理，不提交 Git。
- `.harness/storages/`：由 Harness 管理的会话等本地状态。

重启只在 profile 不存在时初始化模板，不重置已有模型设置或会话。`COMMERCE_HARNESS_HOME` 可指定独立的 Harness home，默认是项目内 `.harness/`。

## 框架验收

`pnpm check:framework` 使用临时目录运行真实 Harness，无需模型密钥且不发送模型请求，验证：

1. 内部 Harness 渲染器、认证交接与 API 认证有效。
2. 模型设置、凭据、会话、工具、LLM 与 API Gateway 服务已经加载。
3. 修改模型端点后，关闭并重新启动，配置仍可读取。
4. 创建并持久化空会话后，可在新进程中恢复。
5. Rust 协议连通，随宿主退出；缺少 Rust 可执行文件时启动失败。
6. 默认未注册样例业务工具，也未创建业务数据库。
7. 工作台扩展进入渲染图，真实 Gateway 请求能调用 Rust，额外参数被拒绝。

`pnpm check:desktop` 启动真实 Electron 和 Harness，验证工作台渲染、Rust 状态、双向会话导航、隔离设置、文件选择结果与取消、非法选择 ID 拒绝、上游工作区选择桥和关闭窗口后的进程退出。此自动化检查只在测试 fixture 替换系统对话框返回值和系统打开动作，不实际打开用户文件。Windows 另行实测了原生目录对话框弹出与取消。

这不代表模型供应商连接或真实模型生成已验证。真实模型验证在用户通过设置页配置自己的提供商后进行。

## 后续框架工作

1. 完善桌面工作区与本地文件能力，按实际需求逐项加入读写、监听、预览和导入导出。
2. 完善扩展注册、配置和 API 契约的开发约定。
3. 打包系统 Node、Harness 生产依赖和 Rust，生成可独立安装的桌面应用，再补签名和更新。

业务实现独立排期；不在上述工作中扩充上架或店铺能力。独立 React 页面与模拟业务仅保留为 `example:*` 命令和协议回归样例。
