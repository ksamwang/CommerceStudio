# CommerceStudio 品牌资产

手工绘制的 SVG。C 构成开放的工作空间，S 构成连续流转的路径；两条路径组成 CommerceStudio 的 CS 字母标识。石墨色 `#202A35` 与蓝色 `#3569D4` 延续当前桌面工作台的配色。

- `commerce-studio-mark.svg`：透明背景图形，64 × 64，适合侧栏和小尺寸标识。
- `commerce-studio-logo.svg`：透明背景横版组合，图形 + CommerceStudio 字标。
- `commerce-studio-app-icon.svg`：256 × 256 蓝底白色图形，桌面应用图标源文件。
- `commerce-studio-app-icon.png`：Electron 窗口使用的 256 × 256 图标。
- `commerce-studio-app-icon.ico`：包含 16、32、48、64、128、256 像素图层的 Windows 图标。

图形完全使用矢量路径，无外部资源；横版字标使用 Segoe UI / Arial 字体。应用直接嵌入 mark SVG，通过 CSS 变量适应深浅主题；侧栏字标继承主题文字颜色。

已用于侧栏、折叠栏、会话欢迎图形和桌面窗口。修改应用图标 SVG 后运行 `pnpm brand:generate`，提交生成的 PNG / ICO；生成器使用项目锁定的 resvg，无系统字体依赖。

品牌通过 Harness 的公开 Slots 注册；官方品牌和账号界面通过 profile overlay 禁用。设置入口继续使用 Harness 自带的独立齿轮按钮，模型、API Key 和会话数据继续由 Harness 管理。
