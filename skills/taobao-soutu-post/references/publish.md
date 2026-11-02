# 发布与恢复

## 工具边界

`taobao_soutu_preview` 接收与 publish 相同的 taskId、title、body、attachments（不传 waitSeconds）。它只读取本会话附件，在会话中即时展示最终图片、封面顺序和完整文案，不访问淘宝、不上传、不发布，也不锁定任务。先预览再按已有授权发布；只有用户要求先审核等情况才等待确认。预览失败则说明原因，不声称用户已看见图片。

`taobao_soutu_publish` 接收 taskId、title、body、attachments 和可选 waitSeconds。title 是界面的“添加标题”；body 是“内容描述”。attachments 是按最终图序排列的当前会话原图附件 ID，imagen 预览 ID 也会解析为同任务原图。不要传淘宝 fileId、本机路径或远程 URL。

固定操作全部由 API 任务完成：按当前规则校验 → 普通／分片上传 → 查重提交和等待 → 当次发布会话及编码 → 正式发布 → 按 contentId 和商品 ID 回查。Rust 保存商品与输入快照、原图摘要、有序上传结果、查重任务、发布意图和毫秒检查点时间。不另建页面，不要求用户重复授权完整请求已包含的发布。

## 状态与续做

- prepared：资料准备完成，尚未提交发布任务。
- uploading/checking：代码正在处理上传／查重。用 status 等待，不让模型接管内部轮询。
- submitting/verifying：发布已发起／平台返回内容 ID，正在核实。
- published：已按内容 ID 与商品 ID 回查确认，可以交付。
- paused：未完成步骤已暂停；排除原因后，使用完全相同的原 taskId、文案和附件调用 publish 续做，完成的步骤不会重做。
- needs_reconciliation：存在不确定的上传或发布。先用 status(reconcile=true) 回查发布；上传在相同任务续做时按唯一文件名查图片空间。没有确定结果时停止，不能换 key 重试发布。

浏览器 profile/instance/generation 与任务绑定。断线、人工接管、验证码或取消会停止操作；不会自动选择另一个浏览器或重放任务。重连身份变化时先核对原任务，不通过新建任务掩盖未知结果。

同一任务启动发布后锁定文案和图片。平台重复图片、产品结构错误或文案需要修改时，保留原产物并明确错误原因；仅在原任务没有未知发布的情况下建立新版本任务。不要无限生成或重复上传。

## 完成证据

发布请求返回 contentId/itemId 后，商品列表 selfContents 的 baseInfo.contentId 与关联 items.itemId 必须匹配。若请求响应丢失，只能用本次商品、标题、正文、有序图片及时间对应的唯一素材确认；仅素材数量增加不算成功。

交付：实际状态、商品ID和标题、有序生成图片、添加标题、正文、contentId、可核对页面位置。会话中已经展示的最终图文预览保留可见，最终回复可指向该预览并说明发布结果，不能仅以“4张原创图”替代图片交付。已发布、审核通过、精选和流量是不同结果。

## 录制依据

- 图像上传.har：四张800×800新图直传成功，返回 fileId/URL/pix/size；分片配置阈值为5MiB，实际按当次配置执行。
- 发布图文-选择图像.har：同一组 fileId 出现在图片空间，四张图均完成查重；此录制未点击正式发布。
- 原 myseller.taobao.com.har：正式发布 API 成功，随后素材列表出现对应内容 ID。

不复制录制 Cookie、签名、临时发布参数，也不把样例 ID 当作新任务输入。
