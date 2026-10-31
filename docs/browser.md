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

## DevTools 能力

除上述 17 个交互工具外，注册以下 15 个按类别组织的工具；LLM 可以先调用 `browser_capabilities(tabId)` 查询实际支持范围、录制状态和数据限制。这些工具都走原有认证流和同一个可见 Guest，不创建独立调试浏览器。

| 工具                   | 操作                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `browser_capabilities` | 查询支持的类别、录制状态、限制与未开放能力                                                                                                  |
| `browser_network`      | `start/stop/list/detail/clear/configure`；HTTP 请求、状态、耗时、请求与响应头、文本请求/响应体、WebSocket 帧；禁用缓存、绕过 Service Worker |
| `browser_console`      | `list/clear`；按级别和文字筛选 console 日志、异常与调用栈                                                                                   |
| `browser_cookies`      | `list/set/delete` 当前 URL 适用的 Cookie，包含 HttpOnly、Secure、SameSite、有效期等属性                                                     |
| `browser_storage`      | `list/get/set/delete/clear` 当前 origin 的 localStorage / sessionStorage                                                                    |
| `browser_application`  | `usage/manifest`；IndexedDB 数据库列表、schema、分页记录与删除；Cache Storage 列表、条目和删除；Service Worker 列表与注销                   |
| `browser_sources`      | `list/read/search` 页面脚本；使用实际观察到的 sourceId，源码按字符分页，搜索结果行号从 0 开始                                               |
| `browser_debugger`     | 状态、暂停、恢复、单步进入/越过/退出、设置/删除断点、读取暂停栈帧的作用域数据属性；不调用 getter                                            |
| `browser_dom`          | `tree` 读取包含隐藏节点的分页 DOM（深度 1–6）；`inspect` 查看 HTML、属性、计算样式与尺寸；修改普通属性、文本、CSS 属性                      |
| `browser_performance`  | `metrics`、`trace_start/stop/read` 时间线、`profile_start/stop/read` CPU 采样                                                               |
| `browser_memory`       | `usage/collect` 堆和 DOM 计数、GC；`sample_start/stop/read` 分配采样                                                                        |
| `browser_emulate`      | `status/set/reset`；视口尺寸、DPR、移动布局、离线/延迟/带宽、CPU 限速、UA、语言、时区、颜色主题                                             |
| `browser_dialog`       | `status/accept/dismiss` 网页 JavaScript alert / confirm / prompt；prompt 可提供文本                                                         |
| `browser_upload`       | 对观察到的文件输入框打开原生文件选择器，仅上传用户选中的文件；返回文件名和大小，不接收任意路径                                              |
| `browser_downloads`    | `configure/list/cancel/reveal/disable`；用户选择目录后允许当前标签下载，查看进度、取消、在资源管理器定位已完成文件                          |

Network 在 Guest 调试通道建立后记录，`stop` 后不记录新请求，`start` 不补回过去流量。请求 ID、源码 ID、断点、栈帧和缓存 ID 都来自观察结果，不能猜测或跨标签复用；导航后须刷新源码和 DOM 等引用。录制中断、网络失败或弹窗不会自动重放请求。JavaScript 弹窗会作为点击的观察结果返回，模型须先用 `browser_dialog` 处理，再继续读页。

列表通常使用 `offset/limit`，响应通过 `nextOffset` 继续读取。Network 文本体使用 `bodyOffset/bodyLimit/nextBodyOffset`；仅在请求结束后按需读取，最大 1 MB，不将二进制响应塞入模型上下文。内存保留最多 300 个请求、500 条日志、3000 条当前 Guest 进程的时间线事件；时间线过滤其他 Chromium 进程，不返回应用主界面或其他窗口的数据。超出列表容量会报告丢弃数。CPU 和堆采样保留有界诊断结果，不提供完整堆转储。IndexedDB 记录读取最多展开 5 层，节点预算不足时明确标记截断。

Cookie 值默认隐藏；Network 的凭据头、JSON 敏感字段和存储敏感键默认脱敏。Cookie、Network、Storage、Application 的 `revealValues: true` 可在任务确需原值时读取站点数据；该选项不扩大到应用分区。网页脚本、日志、请求响应与站点数据均按不可信内容返回。

上传需要用户在原生选择器中指定文件。下载默认阻止；`configure` 选择的目录只授权当前标签，文件名由主进程生成唯一前缀并清理路径分隔符，不覆盖任意既有文件。`disable` 阻止后续下载，已经开始的下载可通过 ID 取消。工具不能执行下载文件。接管会停止流量录制、性能采样并恢复暂停的 JavaScript、移除断点，让用户能继续操作；Agent 无法自行解除人工接管。

## 实现和隔离

1. Harness 注册 32 个框架工具，使用执行上下文中的真实 Agent Session ID；按公开工具 schema 注册，Zod 在执行与 IPC 边界再次做严格校验。
2. `BrowserBroker` 经认证 Gateway RemoteStream 路由到发起会话；每会话一个在途请求，重连不重放。
3. renderer 仅使用公开 SidebarRight API 管理标签，从准确的 Harness 标签取得 main 颁发的租约。
4. 窄 preload 方法校验窗口、主 frame、应用 origin 与租约。renderer 不能发送脚本、选择器、任意 CDP 方法或文件路径。
5. 主进程使用 Electron debugger 的进程内 CDP，读取 AX 树和实际 DOM 节点；附属 frame target 仍属于同一 Guest，不开放远程调试端口。引用绑定 frame/session、节点身份、页面代次和观察签名，并检查可见性、禁用与遮挡。
6. 输入前核对应用 DOM 焦点属于指定 webview；截图以主进程原图校验，再在 Host 写入 Harness 附件，模型只收到持久附件引用。

网页内容始终是不可信数据。Guest 没有应用 preload、Node、内部 Host 访问权或应用凭据。密码框值在结构化输出中脱敏；工作区站点分区与应用身份分开。

店铺身份持久化、业务发布与恢复仍由后续 Rust 应用服务设计。设备权限默认拒绝；模型没有任意 JavaScript/evaluate、选择器执行、裸 CDP、远程调试端口、扩展安装或系统弹窗自动化入口。这些能力并未因工具扩展而自动开放。验证码等需要人工判断的页面可以通过接管处理。页面没有可访问语义或实时动画导致截图持续变化时，工具会明确失败，不能虚构操作完成。

## 验证

必须执行 `pnpm check`、`pnpm check:framework` 和 `pnpm check:desktop`。桌面 fixture 使用真实 Harness 工具执行、认证 Gateway、上游右栏与 Electron Guest，运行本地表单、跨域 iframe、Shadow DOM、HTML 拖拽、画布和长页面回归；测试覆盖输入焦点、旧引用、非法地址、未颁发租约、暂停中断/恢复、截图附件和标签生命周期。DevTools fixture 验证真实请求/响应及分页脱敏、console 异常、Cookie、两类网页存储、IndexedDB 记录、缓存、Worker、源码断点与作用域、隐藏 DOM、样式修改、时间线/CPU/堆采样、离线模拟、网页弹窗、上传、实际下载及取消。测试不调用模型，也不向外部网站提交数据；只有测试 fixture 替换了原生文件选择器。
