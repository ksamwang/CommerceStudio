# Windows 打包

目标为 Windows x64、当前用户安装的 NSIS 安装包。安装后不依赖系统 Node、pnpm、Rust 或源码目录。Electron、Harness Host 及前端、生产依赖、Node、pnpm 和两个 Rust Release 程序均随包提供。

## 构建

在 Windows x64 上安装官方 Node **24.18.0**、pnpm **11.25.0**、Rust stable MSVC 与 Visual Studio C++ Build Tools / Windows SDK，然后运行：

```powershell
pnpm install --frozen-lockfile
pnpm package:win
```

PowerShell 入口与上述命令等价：

```powershell
.\scripts\build-windows.ps1
# 仅生成可运行目录
.\scripts\build-windows.ps1 -Unpacked
# 或
pnpm package:win:dir
```

脚本校验 Node 版本与官方 x64 可执行文件的 SHA-256（`build/windows-runtime.json`），构建 Rust Release 与桌面相关 TypeScript 包，通过 pnpm deploy 整理生产依赖，再调用 electron-builder。开发依赖不会进入包；个人配置、凭据、会话、个人技能、浏览器数据及 `.env` 不会作为资源复制。

两个 Rust 程序使用 `x86_64-pc-windows-msvc` 和静态 CRT 构建，避免目标电脑因缺少 `VCRUNTIME140.dll` 而无法启动。开发版的默认构建参数不变。

首次构建需要下载 Electron、NSIS、Windows 资源工具及 Node 许可证。后续构建使用工具自身缓存和 `.packaging/cache`。不修改或修补 `node_modules` 中的上游代码。应用和 Host 使用实际目录，关闭 ASAR，以便独立 Node Host、原生模块和 Harness 动态插件资源解析正常工作；禁止按 Electron ABI 重编译 Host 的 Node 原生依赖。

安装包携带完整生产依赖的 `application.tar.gz`，安装时通过内置 Node 展开到 `resources/application`，避免 NSIS 在较深的中文目录中解压长路径失败。覆盖安装和卸载同样由内置 Node 清理该目录。`win-unpacked` 会在构建结束后自动展开，可直接运行。归档解压器的第三方许可证保存在 `resources/runtime/INSTALLER-LICENSES.txt`。

## 产物

```text
release/
  CommerceStudio-0.1.0-x64-Setup.exe
  CommerceStudio-Browser-0.1.0.zip
  SHA256SUMS.txt
  win-unpacked/
    CommerceStudio.exe
```

应用版本以根 `package.json` 为准。Node / pnpm 升级时同步更新 `build/windows-runtime.json`，Node 校验值来自对应版本的官方 `SHASUMS256.txt`。Electron 版本在桌面包与 `electron-builder.yml` 中保持一致。

当前产物未配置代码签名。正式分发时在构建环境配置 electron-builder 的签名凭据；不要把证书或密码写入仓库。脚本不会发布 GitHub Release，也未接入自动更新。

## 安装、升级与卸载

- 默认安装到 `%LOCALAPPDATA%\Programs\CommerceStudio`，可选择其它目录，无需管理员权限。
- 配置、会话、应用技能和 Electron 状态位于 `%APPDATA%\CommerceStudio`；Rust 数据位于其 `application-data` 子目录。
- 默认工作目录位于“文档”目录的 `CommerceStudio\default-workspace`。
- 开发版仍使用项目内 `.harness` 和 `.commerce-data`，不自动迁移到安装版。
- 覆盖安装替换程序，保留用户数据。卸载默认保留用户数据及工作目录。
- Chrome / Edge Native Messaging 由安装器使用内置 Node 注册到 HKCU，通信程序仍位于 `%USERPROFILE%\.commercestudio\browser-native`。版本化文件名允许升级时旧进程短暂占用旧程序。卸载只清理属于本安装目录的注册，升级期间不撤销注册。
- 从开始菜单的 **CommerceStudio Browser Extension** 打开扩展目录，再由用户在 Chrome / Edge 管理页加载。见 [扩展安装说明](browser-extension-install.md)。

## 本轮专项验证

```powershell
pnpm check:package:win
# 实际安装、覆盖安装、卸载（本机不能已有安装版）
pnpm check:installer:win
```

该检查复制打包结果到源码目录之外的中文、带空格路径，移除 PATH 中的系统 Node / pnpm，使用隔离 AppData 和工作目录验证打包分支：内置 Node / pnpm、真实 Electron 渲染、Harness 模型设置入口、Rust 健康状态、技能图片资源、重启后的工作区状态和进程退出。仅在测试副本替换入口以加载检查夹具，原始产物不包含测试入口。不会调用模型或使用真实店铺。

安装器专项将程序装到临时中文路径，检查 Chrome / Edge 注册和通信程序，再覆盖安装、卸载，确认用户数据标记保留。它会备份并恢复已有浏览器通信注册、清单及同名快捷方式。检测到本机已有安装版时会停止，避免覆盖已有安装，应改用 Windows Sandbox 检查。
