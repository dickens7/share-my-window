# 输入协议 v2（应用 0.4）

## HTTP / 信令

GET /health 返回 ok 与实际编译版本。POST /api/rooms 使用配置令牌，返回 room、hostToken、viewerToken、publicOrigin、expiresAt、inputProtocol=2、sessionProtocol=1。expiresAt=0 表示默认不限时；正数为到期 Unix 毫秒。sessionProtocol=1 表示邀请在本次分享存续期间可重复加入，但同一时刻只保留一个 viewer。DELETE /api/rooms/{room} 使用该房间 hostToken 结束分享。0.4.0 server 不再写系统剪贴板；旧 POST /api/rooms/{room}/clipboard 仅返回 HTTP 410 clipboard-moved-to-host 升级提示。图片不得通过该 HTTP 路径发送。

WebSocket /ws 首条发送 {type:"join",room,role:"host"|"viewer",token,name}。接收端 name 为空，自动发起连接，无填写表单。分享端收到 pending 后由 offscreen 自动发送 approve；approved 触发媒体连接与输入准备，不需要任何人工操作。保留旧信令消息名便于与服务职责解耦，不代表保留旧审批界面。

signal 的 kind 为 offer/answer/ice。两端每 20 秒 ping。一个房间对应原标签页与一个当前 viewer：新的合法 viewer join 会收到同一邀请并替换旧 viewer，旧连接收到 closed/replaced；viewer 离开只产生 viewer_left，不删除 room，host 离开或结束才关闭整个 room。接收页把邀请片段从地址栏移除，但在当前标签页的 sessionStorage 中保留，因此刷新可自动重新加入；如果同一接收标签页随后导航到同一服务的另一条邀请，hashchange 会先结束旧 viewer 连接、保存并清除新 token，再加入新 room，而不会要求整页 reload。

## DataChannel

分享端创建两个 ordered DataChannel：control 负责低延迟输入与反馈，clipboard 负责图片二进制数据，避免大图片阻塞鼠标键盘。gate 消息仍使用 {type:"gate",enabled:true,generation}，仅表示内部连接状态；每次 viewer 替换/重连都会切换 generation，使旧连接排队输入失效。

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

modifiers 为 CDP 位字段：Alt=1、Ctrl=2、Meta=4、Shift=8。输入帧最多 131072 UTF-8 字节，文本单帧最多 16384 UTF-16 单位；接收端普通文本粘贴会分成不拆开 Unicode 字符的 2048 单位片段，不静默截断长文本。clipboard 通道支持 PNG/JPEG/WebP，压缩源文件单次最多 16 MiB，使用 clipboard-start JSON、最多 64 KiB 的二进制分块和 clipboard-end JSON。分享端解码后限制为最多 16M 像素，规范化为最多 16 MiB PNG，并在本地浏览器执行原生图片复制及指定 tab 的 CDP Paste。每个接收者仅一张在途/待粘贴图片；总接收预留 64 MiB，未完成传输 15 秒超时。worker 的 jobId 是扩展内部生成的事务标识，不是远端可提交的任意命令。原始图片不经过 server 或 worker 消息传输。

尺寸上限为 8192 CSS 单边、DPR 0.5—4；设备指标保留 CSS 几何，最大物理渲染面按 8K 单边/32M 像素折算。它们是浏览器资源边界，不是可见的质量选项。

分享端反馈：viewport（CSS/DPR/期望物理尺寸及真实捕获尺寸），surface（光标、编辑焦点、选区与光标位置），notice（短暂操作提示），dialog（网站的弹框内容）。selected text 最多 65536 字符。没有后台持续同步系统剪贴板；只有接收端显式粘贴图片时才由分享端扩展写入分享电脑剪贴板，当前不会读取或恢复其之前的内容。

0.1 的 v1 输入格式不兼容。升级必须同时重启服务、加载新扩展、刷新接收页并创建新的分享链接。基础 HTTP 与端口配置不变。0.4.0 扩展仍兼容 0.3.0 的服务协议；新 server 配旧扩展时，图片粘贴必须升级分享端扩展。参见 [分享端图片粘贴](HOST_CLIPBOARD.md)。
