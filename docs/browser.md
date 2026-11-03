# 桌面浏览器操作

> 当前后台执行改动尚未通过完整桌面回归：隐藏页面的跨域 iframe 点击仍有失败。此版本处于开发验证阶段，不能视为已完成交付。

CommerceStudio 的浏览器工具默认在后台操作会话绑定的 Chromium 任务标签。页面仍属于 Harness 右栏或用户的 Chrome / Edge；登录状态和人工查看时的页面就是同一个对象。普通操作不会激活窗口、切换前台标签、展开侧栏或使用系统鼠标、键盘与剪贴板；不要求更换现有 LLM 提供商。

## 使用

在会话中可以要求：

- “在右侧打开 https://loshin.org/，看看有哪些入口。”
- “在邮箱框输入 test@example.com，先不要提交。”
- “选择美国地区，再点击下一步，确认页面有没有显示结果。”
- “切换到第二个浏览器标签，读一下页面。”

常规操作通过页面结构和文本定位，不依赖视觉模型。截图以 Harness 图像附件返回；只有支持图像输入的模型才能据此进行视觉判断。模型可以通过 `browser_pointer` 操作缺少语义元素的画布，不能猜测坐标。

单张截图的 PNG 上限为 6 MB，Base64 传输后最多 8 MB。图片原图／附件上传每次合计上限为 12 MB。桌面 Host 通过 Harness 公开的 `typert-gateway.streamInboxBytes` 配置将流缓冲上限设为 18 MB，为 Base64 和 JSON 元数据留出空间，避免上游默认 256 KiB 限制关闭控制流。内置和扩展浏览器使用相同上限；超过图片上限返回明确错误，不取消整条会话连接。

内置浏览器新建标签需要所属会话已打开，使用 Harness 原有挂载入口；在未展示会话调用会立即报错，不切换用户会话或创建悬空标签。Chrome/Edge 执行端不依赖侧栏挂载，可在后台会话新建标签。

浏览器控制流按会话保留，切换工作台、会话、前台窗口或标签不会中断已有任务。关闭目标标签、执行端断开、取消与人工接管仍会中断，结果不明时不重放。Harness 的 keepMounted 浏览器继续使用原有 Guest；保留页通过透明且不可交互的布局保留渲染视口，避免 display:none / visibility:hidden 导致 0×0 视口和截图挂起。截图只临时唤醒页面合成器，不展示或聚焦应用窗口。

右键浏览器标签，选择“接管浏览器 · 暂停 Agent”，会立即暂停该 Guest 并中断在途操作。手动完成登录或表单修改后，通过同一菜单“恢复 Agent 浏览器操作”，再让 Agent 重新读取页面。普通手动输入会使旧元素引用过期；工具执行期间检测到手动按键/点击时自动接管。Agent 没有恢复接管状态的工具。

## 图片流转

`browser_image(tabId,url)` 通过所选页面的 Chromium 网络栈读取观察到的 HTTP(S) 图片，沿用该浏览器凭据并支持跨域 CDN，不复制 Cookie 或使用 Host HTTP 客户端。CDP `Network.loadNetworkResource`／`IO.read` 分块读取，最多 12 MB；Host 校验、解码后返回 Harness 原生图片附件及逐字节保存的原文件。图片附件 ID 可传给 `imagen.references`，原文件 ID 可上传；HTML 登录响应、无效图像、超限和中断都明确失败。

`browser_upload_attachment(tabId,ref,attachments)` 接受当前会话的图片附件／原文件 ID，或该会话 `imagen` 生成的 preview／original ID。生成结果的 preview ID 自动解析为原文件，防止上传缩小的会话预览。Host 核对归属、读取附件并传递有界图片数据，不暴露本机路径。共用自动化在新读取的 file input 上创建 File，按顺序设置 FileList，触发 input/change；用户无需另存图片再弹出文件选择器。控件支持多选时可传多图，每次至多9张、合计12 MB；否则逐张操作并重新读取 ref。返回只证明已交给网页控件，须继续核对站点上传反馈。原生 `browser_upload` 先返回 `requiresUserAction:true`，并在会话顶部“浏览器文件请求”展示不抢焦点的选择入口。用户点击后才打开文件选择器，选择本身不会提交网页；之后重新读取目标控件，再调用上传。

两项能力复用内置与扩展的同一自动化、会话身份、文档内定位、人工接管及引用失效机制。不能从附件文本中伪造归属，取消或结果不明确时不重放上传／发布。

## iframe 表单与输入验收

`browser_read` 返回当前文档的 `frames`（id、parentId、url）以及各控件所属的 frame。传 `frameId` 可只读取对应文档；跨域、多层 iframe 使用各自的调试会话，不要求 Agent 创建或记住 executionContextId。读取也补充 AX 树遗漏的隐藏 file input、通用 contenteditable 编辑器，含开放 Shadow DOM 内的控件。

`browser_dom(op:"tree", frameId?, selector?)` 默认遍历当前标签所有文档；可用观察到的 frameId 和 CSS selector 直接定位深层控件，例如 `input[type=file]` 或当前页面确认的编辑器容器。selector 在各文档及开放 Shadow DOM 内查找；最多1000个匹配根，结果仍按 offset/limit 分页，子树深度为1–6。节点 ref 保留真实 frame 与调试会话身份，可直接交给 `browser_fill`、`browser_upload_attachment`。导航、frame 分离或人工操作后必须重新读取。

`browser_fill` 在真实编辑器中聚焦、选择并使用 Chromium 输入；默认 `commit:true`，输入后失焦，再核对连接状态、保留值以及原生 validity / aria-invalid。失焦回退、长度截断或校验失败明确报错，不自动重填。`commit:false` 可保留焦点继续编辑，返回 `committed:false`。`verified` 只证明当前控件的观察结果，`submissionConfirmed:false` 不代表平台已经保存或可以发布；预览、字数计数和辅助 textarea 也不能代替真实编辑器及平台校验。

## 工具契约

### 用户浏览器执行端

工具共 38 个：下述 36 个页面工具以及 `browser_connections()`、`browser_use(connectionId)`。默认使用内置浏览器；后两者发现并选择 Chrome/Edge 扩展连接。选择按 Harness 会话保存于桌面进程内，重启后重新选择。外部浏览器中的 `browser_open` 新建真实浏览器标签，不在右栏创建镜像。

安装步骤见 [README](../README.md#连接用户-chrome--edge)。连接身份包含配置文件 UUID（storage.local）、本次浏览器实例 UUID（storage.session）和本机连接代次。外部 `tabId` 还包含 Chrome 原生标签 ID。不同配置文件互不混用；断线或重新连接后旧选择、引用与结果缓存失效，工具返回明确错误，禁止自动回落到内置浏览器或重放。

外部执行端复用 `BrowserAutomation`、DevTools、JavaScript 与原始 CDP 实现，使用 `chrome.debugger` 代替 Electron debugger。协议能力受当前 Chrome/Edge 版本及 debugger 扩展 API 限制；不开放远程调试端口。用户现有页面与浏览器账号状态直接保留，不复制到应用分区，不另建 LLM 配置。

外部任务通过精确 tabId 在后台执行；`browser_open` 新建不激活的标签并复用当前配置文件的登录。省略 tabId 时使用该会话最近的任务目标，用户切换标签不改变这个目标；通过 `browser_tabs` 的 active / selected 分别观察用户前台标签和任务目标。`browser_focus` 仅在用户明确要求展示时调用，会主动选中标签并展示浏览器窗口，普通自动化不应先调用它。扩展弹窗提供暂停/恢复；Chrome 调试提示条的取消也会进入暂停。操作期间页面内的人工按键、点击和滚轮会触发接管，空闲时使旧引用失效。扩展对 CDP 输入短暂抑制自身输入通知，不能保证区分同一瞬间的人工输入；需要确定中断时使用扩展“暂停当前标签”。浏览器工具栏和系统弹窗不属于内容脚本的输入观察范围。

外部本机文件上传先在会话顶部“浏览器文件请求”提示，用户点击后才打开 CommerceStudio 原生文件选择器；文件选择按任务标签保存，完成后重新读取控件再调用上传。会话图片则可用 `browser_upload_attachment` 直接传递原图。外部下载由 Chrome 管理：`configure` 使用 Chrome 设置中的下载目录，`disable` 在连接期间取消该配置文件中新开始的下载（Chrome 扩展 API 不提供每标签下载拦截；不保证开始写入前阻止），`list/cancel/reveal` 使用 Chrome 下载 API，列表范围为该配置文件，不能将其解释为仅当前标签。协议时间线可能包含该 Chrome 实例提供的其他进程事件，能力输出用 `traceScope` 明示范围。系统窗口、浏览器工具栏和扩展管理不属于网页自动化。

通信链路为：Harness 工具 → 认证 Gateway 会话流 → preload 结构化命令 → Electron 本地命名管道 → Rust Native Messaging Host → MV3 service worker → Chrome debugger。Rust Host 只转发长度前缀帧，不承载业务或模型逻辑。大消息分块传输；超时/取消/断开会终止等待，迟到响应不能匹配新请求。Windows 安装使用当前用户的 Chrome/Edge NativeMessagingHosts 注册；测试完成后恢复先前注册。

Windows 默认安装目录为 `%USERPROFILE%\.commercestudio\browser-native`。从 MSIX 应用运行脚本时，AppData 可能被文件系统重定向；安装脚本不能将只有该应用能读取的私有路径注册给外部浏览器。`pnpm browser:doctor` 检查注册和真实 Native Messaging 握手，测试连接使用独立身份并在完成后关闭，不操作页面或重放任务。弹窗的“首次安装与连接”包含自检命令、当前扩展 ID 和原始错误。

| 工具                                                            | 行为                                                                                         |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `browser_open(url)`                                             | 新建标签、展开右栏，等待真实加载完成                                                         |
| `browser_tabs()`                                                | 返回当前会话的标签 ID、URL、标题、选中和接管状态                                             |
| `browser_focus(tabId)` / `browser_close(tabId)`                 | 切换或关闭指定标签                                                                           |
| `browser_read(tabId?, offset?, limit?, frameId?)`               | 读取文本、控件及新引用；默认 200 条，单页最多 450 条；`nextOffset` 用于继续读取              |
| `browser_navigate(tabId, url)`                                  | 在选中标签导航并等待加载                                                                     |
| `browser_history(tabId, direction)`                             | 后退、前进或刷新                                                                             |
| `browser_click(tabId, ref, button?, count?)`                    | 左/右键、单/双击，返回操作后页面                                                             |
| `browser_fill(tabId, ref, text, commit?)`                       | 替换 input、textarea、contenteditable 内容并核对实际值；原生日期等控件使用固定 setter 与事件 |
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

除上述 17 个交互工具外，注册以下 17 个按类别组织的工具；LLM 可以先调用 `browser_capabilities(tabId)` 查询实际支持范围、录制状态和数据限制。这些工具都走原有认证流和同一个可见 Guest，不创建独立调试浏览器。

| 工具                   | 操作                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `browser_capabilities` | 查询支持的类别、录制状态、限制与未开放能力                                                                                                  |
| `browser_evaluate`     | 执行任意页面 JavaScript，默认主页面 world、等待 Promise、按值返回；支持 contextId/sessionId、远程对象及超时                                 |
| `browser_cdp`          | `send/events/result/clear`；原始 CDP 方法与 JSON 参数、flattened session、原始事件游标和结果分页，无方法白名单                              |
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
| `browser_upload`       | 对观察到的文件输入框请求用户选择文件，用户点击会话入口后才打开原生选择器；再次调用仅上传已选文件；返回文件名和大小，不接收任意路径          |
| `browser_downloads`    | `configure/list/cancel/reveal/disable`；会话提示后由用户点击选择目录，之后允许当前标签下载，查看进度、取消、在资源管理器定位已完成文件      |

Network 在 Guest 调试通道建立后记录，`stop` 后不记录新请求，`start` 不补回过去流量。请求 ID、源码 ID、断点、栈帧和缓存 ID 都来自观察结果，不能猜测或跨标签复用；导航后须刷新源码和 DOM 等引用。录制中断、网络失败或弹窗不会自动重放请求。JavaScript 弹窗会作为点击的观察结果返回，模型须先用 `browser_dialog` 处理，再继续读页。

列表通常使用 `offset/limit`，响应通过 `nextOffset` 继续读取。Network 文本体使用 `bodyOffset/bodyLimit/nextBodyOffset`；仅在请求结束后按需读取，最大 1 MB，不将二进制响应塞入模型上下文。内存保留最多 300 个请求、500 条日志、3000 条当前 Guest 进程的时间线事件；时间线过滤其他 Chromium 进程，不返回应用主界面或其他窗口的数据。超出列表容量会报告丢弃数。CPU 和堆采样保留有界诊断结果，不提供完整堆转储。IndexedDB 记录读取最多展开 5 层，节点预算不足时明确标记截断。

Cookie 值默认隐藏；Network 的凭据头、JSON 敏感字段和存储敏感键默认脱敏。Cookie、Network、Storage、Application 的 `revealValues: true` 可在任务确需原值时读取站点数据；该选项不扩大到应用分区。网页脚本、日志、请求响应与站点数据均按不可信内容返回。

原生文件上传和下载目录配置不会由工具突然弹出系统窗口：先返回 `requiresUserAction`，等用户点击会话顶部入口后再选择。上传需要用户在原生选择器中指定文件。下载默认阻止；`configure` 选择的目录只授权当前标签，文件名由主进程生成唯一前缀并清理路径分隔符，不覆盖任意既有文件。`disable` 阻止后续下载，已经开始的下载可通过 ID 取消。工具不能执行下载文件。接管会停止流量录制、性能采样并恢复暂停的 JavaScript、移除断点，让用户能继续操作；Agent 无法自行解除人工接管。

## 页面 JavaScript 与原始 CDP

`browser_evaluate(tabId, expression)` 直接在当前页面的默认执行上下文运行表达式，可以访问页面全局变量、调用页面函数、使用选择器、修改 DOM 和发起页面请求。例如 `({title: document.title, items: [...document.querySelectorAll('a')].map(a => ({text:a.textContent, url:a.href}))})`。默认 `awaitPromise:true`、`returnByValue:true`、`userGesture:true`；`contextId` 和 `sessionId` 可选择从 CDP 观察到的 frame/target 上下文。`returnByValue:false` 返回原始 `objectId`，可继续通过 `Runtime.getProperties`、`Runtime.callFunctionOn`、`Runtime.releaseObject` 操作远程对象。页面异常以原始 `exceptionDetails` 返回，不能把协议返回成功当成脚本执行成功。

`browser_cdp(tabId, op:'send', method, paramsJson)` 把 JSON 对象参数原样传给 Electron debugger，没有方法白名单，也不改写参数。例如 `method:'DOM.querySelector', paramsJson:'{"nodeId":1,"selector":"#product"}'`；节点、context、session 等 ID 必须来自实际协议结果。未提供 `sessionId` 时使用 Guest 主 target，提供时按 flattened session 转发。Chromium 不支持的方法返回原始协议错误。原始方法可能改变页面、调试器及共享浏览器状态；它们不受高层工具的属性、路径或脱敏规则限制。JavaScript 与 CDP 输出均保留原始值。

`op:'events'` 按 `after` 序号游标读取原始事件，`method` 为可选名称子串筛选，`sessionId` 可筛选 target；`limit` 为事件数，最多 100，返回 `nextAfter/hasMore/droppedEvents`。较大的事件通过 `resultId` 读取完整 `{method, params, sessionId}` JSON。`op:'clear'` 清空事件并返回新游标。Domain 仍需按 CDP 契约启用，例如 `Fetch.enable` 后处理 `Fetch.requestPaused`，工具不会自动继续或重放请求。

执行结果较小时直接返回 `result`；超过 4 万字符时返回 `resultId/resultJson/nextOffset`，用 `op:'result', resultId, offset, limit` 按字符拼接完整 JSON 后再解析。此操作也能查询弹窗期间挂起的命令状态。每标签缓存最多 500 条事件、1000 个结果条目，共 800 万 JSON 字符；旧结果过期会明确报错，单个超容量结果会明确失败，不能将分页片段当成完整内容。原始事件和结果不会通过高层脱敏器。

执行超时默认 10 秒，`timeoutMs` 可设为 100–15000 毫秒。超时、取消或接管会尝试终止仍在执行的 JavaScript；已经发生的页面修改、网络请求和已安排的异步任务无法回滚。网页弹窗会返回 `state:'pending'` 和 `resultId`，先通过 `browser_dialog` 或原始 CDP 处理，再读取该命令结果。等待弹窗时暂停命令的计时，处理后重新计时。原始命令启用的 Debugger 断点、CPU/堆采样也参与现有接管清理。脚本或 CDP 调用后旧元素引用与截图失效，后续交互需重新观察。

## 实现和隔离

1. Harness 注册 38 个框架工具，使用执行上下文中的真实 Agent Session ID；按公开工具 schema 注册，Zod 在执行与 IPC 边界再次做严格校验。
2. `BrowserBroker` 经认证 Gateway RemoteStream 路由到发起会话；每会话一个在途请求，重连不重放。
3. renderer 仅使用公开 SidebarRight API 管理标签，从准确的 Harness 标签取得 main 颁发的租约。
4. preload 校验窗口、主 frame、应用 origin 与租约。执行接口支持显式的 `evaluate/cdp` action；原生文件适配器仍通过选择器取得路径。
5. 主进程使用 Electron debugger 的进程内 CDP，读取 AX 树和实际 DOM 节点；附属 frame target 仍属于同一 Guest，不开放远程调试端口。引用绑定 frame/session、节点身份、页面代次和观察签名，并检查可见性、禁用与遮挡。
6. 输入定位到指定文档与 iframe，不要求应用或 webview 获得原生焦点；截图以主进程原图校验，再在 Host 写入 Harness 附件，模型只收到持久附件引用。

网页内容始终是不可信数据。Guest 没有应用 preload、Node、内部 Host 访问权或应用凭据。密码框值在结构化输出中脱敏；工作区站点分区与应用身份分开。

店铺身份持久化、业务发布与恢复仍由后续 Rust 应用服务设计。应用不开放远程调试端口，没有专门的扩展安装、完整堆快照导出或系统弹窗自动化工具；原始 CDP 能力取决于当前 Electron/Chromium 支持的协议。需要人工判断的页面可以通过接管处理。结构化定位或截图操作失败时，也可通过页面 JavaScript 和原始 CDP 继续观察，不能虚构操作完成。

## 验证

图片流转专项：`pnpm check:desktop --browser-media`，扩展端为 `pnpm check:extension`。两者在真实 Chromium 中用带浏览器 Cookie 的跨源商品图、本地模拟的参考生图接口和超过1 MB的生成原图，核对附件归属、图片输入、FileList 图序、input/change 事件和逐字节哈希；同时验证 HTML 响应拒绝、跨会话引用拒绝及上传后旧 ref 失效。不调用付费模型，不向真实店铺发布。

必须执行 `pnpm check`、`pnpm check:framework` 和 `pnpm check:desktop`。桌面 fixture 使用真实 Harness 工具执行、认证 Gateway、上游右栏与 Electron Guest，运行本地表单、跨域 iframe、Shadow DOM、HTML 拖拽、画布和长页面回归；测试覆盖文档内输入、后台标签/侧栏收起/会话切换时的操作、前台输入与剪贴板不变、旧引用、非法地址、未颁发租约、暂停中断/恢复、截图附件和标签生命周期。DevTools fixture 验证真实请求/响应及分页脱敏、console 异常、Cookie、两类网页存储、IndexedDB 记录、缓存、Worker、源码断点与作用域、隐藏 DOM、样式修改、时间线/CPU/堆采样、离线模拟、网页弹窗、上传、实际下载及取消。Runtime fixture 验证页面全局变量与选择器、Promise/异常/BigInt、远程对象、frame 上下文、原始 CDP 节点修改与错误、事件及大型结果分页、死循环和异步超时、弹窗后取回结果及接管清理。测试不调用模型，也不向外部网站提交数据；只有测试 fixture 替换了原生文件选择器。
