# 输入协议 v2（应用 0.2）

## HTTP / 信令

GET /health 返回 ok 与实际编译版本。POST /api/rooms 使用配置令牌，返回 room、hostToken、viewerToken、publicOrigin、expiresAt、inputProtocol=2。expiresAt=0 表示默认不限时；正数为到期 Unix 毫秒。DELETE /api/rooms/{room} 使用该房间 hostToken 结束连接。

WebSocket /ws 首条发送 {type:"join",room,role:"host"|"viewer",token,name}。接收端 name 为空，自动发起连接，无填写表单。分享端收到 pending 后由 offscreen 自动发送 approve；approved 触发媒体连接与输入准备，不需要任何人工操作。保留旧信令消息名便于与服务职责解耦，不代表保留旧审批界面。

signal 的 kind 为 offer/answer/ice。两端每 20 秒 ping，退出发 end。一个房间对应原标签页与一个接收者；本版本连接断开后结束，不自动重新加入。邀请片段在页面读取后从地址栏移除。

## DataChannel

分享端创建名为 control 的 ordered DataChannel。ready 消息仍使用 {type:"gate",enabled:true,generation}，仅表示内部连接状态。接收端拿到它自动协商尺寸和启用输入，无用户开关。

输入公共字段：{v:2,generation,seq,kind,...}。seq 递增；generation 防止上一个连接的输入在新连接执行。未知协议数据被忽略，不弹出授权确认。

| kind | 额外字段 | 行为 |
| --- | --- | --- |
| pointer | phase=move/down/up, x,y, button=0/1/2, buttons=0..7, clicks=0..3, modifiers | 页面鼠标；x/y 按实际视频内容归一化 |
| wheel | x,y,dx,dy,modifiers | CSS 像素滚轮增量 |
| key | phase, key, code, keyCode, modifiers, repeat, location | 保留正常按键和 Ctrl/Alt/Meta/Shift 组合 |
| text | text | Input.insertText；普通字符、粘贴和 IME 最终提交 |
| composition | text,start,end | Input.imeSetComposition 组合输入预览/取消 |
| resize | width,height,dpr | 接收窗口 CSS 大小和设备像素比 |
| release | 无 | 释放当前连接持有的按键、鼠标和组合输入 |
| cut | 无 | 删除原页面已有选区；文本已由本机剪贴板事件处理 |
| dialog | accept,text | 回答原页面 JavaScript 对话框 |

modifiers 为 CDP 位字段：Alt=1、Ctrl=2、Meta=4、Shift=8。输入帧最多 131072 UTF-8 字节，文本单帧最多 16384 UTF-16 单位；接收端普通粘贴会分成不拆开 Unicode 字符的 2048 单位片段，不静默截断长文本。

尺寸上限为 8192 CSS 单边、DPR 0.5—4；设备指标保留 CSS 几何，最大物理渲染面按 8K 单边/32M 像素折算。它们是浏览器资源边界，不是可见的质量选项。

分享端反馈：viewport（CSS/DPR/期望物理尺寸及真实捕获尺寸），surface（光标、编辑焦点、选区与光标位置），notice（短暂操作提示），dialog（网站的弹框内容）。selected text 最多 65536 字符；没有系统剪贴板后台同步。

0.1 的 v1 输入格式不兼容。升级必须同时重启服务、加载新扩展、刷新接收页并创建新的分享链接。基础 HTTP 与端口配置不变。
