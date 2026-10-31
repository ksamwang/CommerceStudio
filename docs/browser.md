# 桌面浏览器操作

CommerceStudio 的浏览器工具操作会话右侧真实可见的 Chromium 标签页。用户看到的页面、输入框和登录状态就是 Agent 操作的对象。框架不另开隐藏浏览器，不要求更换现有 LLM 提供商。

## 使用

在会话中可以要求：

- “在右侧打开 https://loshin.org/，看看有哪些入口。”
- “在邮箱框输入 test@example.com，先不要提交。”
- “选择美国地区，再点击下一步，确认页面有没有显示结果。”
- “切换到第二个浏览器标签，读一下页面。”

常规操作通过页面结构和文本定位，不依赖视觉模型。截图以 Harness 图像附件返回；只有支持图像输入的模型才能据此进行视觉判断。模型可以通过 `browser_pointer` 操作缺少语义元素的画布，不能猜测坐标。

右键浏览器标签，选择“接管浏览器 · 暂停 Agent”，会立即暂停该 Guest 并中断在途操作。手动完成登录或表单修改后，通过同一菜单“恢复 Agent 浏览器操作”，再让 Agent 重新读取页面。普通手动输入会使旧元素引用过期；工具执行期间检测到手动按键/点击时自动接管。Agent 没有恢复接管状态的工具。

## 工具契约

| 工具                                                            | 行为                                                                                         |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `browser_open(url)`                                             | 新建标签、展开右栏，等待真实加载完成                                                         |
| `browser_tabs()`                                                | 返回当前会话的标签 ID、URL、标题、选中和接管状态                                             |
| `browser_focus(tabId)` / `browser_close(tabId)`                 | 切换或关闭指定标签                                                                           |
| `browser_read(tabId?, offset?, limit?)`                         | 读取文本、控件及新引用；默认 200 条，单页最多 450 条；`nextOffset` 用于继续读取              |
| `browser_navigate(tabId, url)`                                  | 在选中标签导航并等待加载                                                                     |
| `browser_history(tabId, direction)`                             | 后退、前进或刷新                                                                             |
| `browser_click(tabId, ref, button?, count?)`                    | 左/右键、单/双击，返回操作后页面                                                             |
| `browser_fill(tabId, ref, text)`                                | 替换 input、textarea、contenteditable 内容并核对实际值；原生日期等控件使用固定 setter 与事件 |
| `browser_select(tabId, ref, values)`                            | 按 option value 选择原生下拉框选项并核对结果；自定义下拉菜单使用点击                         |
| `browser_press(tabId, ref, key)`                                | 聚焦元素并发送 Enter、Tab、Escape、方向键、编辑键或 Control+A 等组合                         |
| `browser_scroll(tabId, y, x?, ref?)`                            | 滚动页面或指定滚动容器，返回当前位置及页面                                                   |
| `browser_hover(tabId, ref)` / `browser_drag(tabId, ref, toRef)` | 悬停或拖拽，然后读取结果                                                                     |
| `browser_wait(tabId, text, timeoutMs?)`                         | 在页面文本中等待指定内容，遍历分页，不重复派发操作；最长 15 秒                               |
| `browser_screenshot(tabId?)`                                    | 当前视口的持久 PNG 附件及 `screenshotId`、图像尺寸                                           |
| `browser_pointer(tabId, screenshotId, kind, x, y, toX?, toY?)`  | 根据截图像素坐标点击、悬停或拖拽；执行前比对当前画面，处理附件缩放映射                       |

除列表/切换等标签管理命令外，工具要求目标是当前选中的浏览器。未提供 tabId 的只读工具默认选择当前页；指定不属于发起会话的标签会被拒绝。元素引用只在当前观察中有效，每次读页/操作返回新引用；不能把旧引用跨页面、跨标签或跨用户操作继续使用。

工具输出的 `data` 是 JSON 文本，包含实际页面状态。点击与按键的 `inputDispatched` 只确认输入事件已派发；Agent 必须根据新页面或 `browser_wait` 结果判断下一步，不得将它等同于表单提交、商品发布等业务成功。发生超时/断线/取消时，操作可能已经发出，应先重新观察，不能自动重复提交。

## 实现和隔离

1. Harness 注册 17 个框架工具，使用执行上下文中的真实 Agent Session ID。
2. `BrowserBroker` 经认证 Gateway RemoteStream 路由到发起会话；每会话一个在途请求，重连不重放。
3. renderer 仅使用公开 SidebarRight API 管理标签，从准确的 Harness 标签取得 main 颁发的租约。
4. 窄 preload 方法校验窗口、主 frame、应用 origin 与租约。renderer 不能发送脚本、选择器、任意 CDP 方法或文件路径。
5. 主进程使用 Electron debugger 的进程内 CDP，读取 AX 树和实际 DOM 节点；附属 frame target 仍属于同一 Guest，不开放远程调试端口。引用绑定 frame/session、节点身份、页面代次和观察签名，并检查可见性、禁用与遮挡。
6. 输入前核对应用 DOM 焦点属于指定 webview；截图以主进程原图校验，再在 Host 写入 Harness 附件，模型只收到持久附件引用。

网页内容始终是不可信数据。Guest 没有应用 preload、Node、内部 Host 访问权或应用凭据。密码框值在结构化输出中脱敏；工作区站点分区与应用身份分开。

店铺身份持久化、业务发布与恢复仍由后续 Rust 应用服务设计。现有下载、设备权限、原生弹窗限制保持不变；验证码等需要人工判断的页面可以通过接管处理。页面没有可访问语义或实时动画导致截图持续变化时，工具会明确失败，不能虚构操作完成。

## 验证

必须执行 `pnpm check`、`pnpm check:framework` 和 `pnpm check:desktop`。桌面 fixture 使用真实 Harness 工具执行、认证 Gateway、上游右栏与 Electron Guest，运行本地表单、跨域 iframe、Shadow DOM、HTML 拖拽、画布和长页面回归；测试覆盖输入焦点、旧引用、非法地址、未颁发租约、暂停中断/恢复、截图附件和标签生命周期。测试不调用模型，也不向外部网站提交数据。
