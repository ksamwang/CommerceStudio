# CommerceStudio 浏览器扩展

Windows 安装包会自动注册当前用户的 Chrome / Edge 本机通信组件，无需安装 Node 或运行开发脚本。

1. 从开始菜单打开 **CommerceStudio Browser Extension**，进入 `chrome` 文件夹。
2. 在 Chrome 打开 `chrome://extensions`，或在 Edge 打开 `edge://extensions`。
3. 开启开发者模式，选择“加载已解压的扩展程序”，选择上面的 `chrome` 文件夹。
4. 启动 CommerceStudio，在扩展弹窗点击“连接桌面应用”。

Chrome 和 Edge 使用同一份扩展。正常升级应用后扩展目录保持不变；如果浏览器提示更新，点击扩展管理页的重新加载按钮。浏览器要求用户自行确认扩展安装，桌面安装器不会替用户关闭这些提示。

单独分发的 `CommerceStudio-Browser-<版本>.zip` 只包含扩展，仍需安装桌面应用。安装包把通信组件放在 `%USERPROFILE%\.commercestudio\browser-native`，使用当前用户注册表，不要求管理员权限。
