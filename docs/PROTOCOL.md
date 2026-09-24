# 协议 v1

## HTTP 与信令

- `GET /health`：健康检查。
- `POST /api/rooms`：`Authorization: Bearer <owner-setup-token>`。返回 room、hostToken、viewerToken、expiresAt（Unix 毫秒）、publicOrigin。
- `DELETE /api/rooms/{room}`：仅接受该房间 hostToken，立即撤销两端。
- `GET /ws`：连接后 5 秒内发送 `{type:"join",room,role:"host"|"viewer",token,name}`。令牌不得出现在 URL 或日志。
- 服务器消息：joined、pending（name 仅为访客自报显示名，不代表身份认证）、approved、signal、pong、closed、error。
- 访客加入后向房主发送 pending；房主发送 `{type:"approve"}` 或 `{type:"reject"}`。只有批准后才转发 signal。
- 信令：`{type:"signal",kind:"offer"|"answer"|"ice",value:...}`。房主只发 offer、访客只发 answer，两端可发 ICE。
- 两端每 20 秒发送 `{type:"ping"}`；停止发送 `{type:"end"}`。断开或出错后不自动恢复。
- 角色令牌均为 OS 随机生成的 32 字节十六进制字符串。访客邀请只允许一次成功加入。默认会话寿命 900 秒，可配置 60—3600 秒；开始计时点是房间创建，并非批准时间。
- 浏览器 Origin 必须为服务配置的公开 origin（访客）或 Chrome extension origin（房主）；可通过 SWM_EXTENSION_ID 进一步固定扩展 ID。无 Origin 的本地/native 测试客户端仍须令牌鉴权。HTTP Host 必须匹配公开 origin，防止随意代理和 DNS rebinding。

## WebRTC DataChannel（后续扩展与接收端实现）

媒体和输入只走批准后的 PeerConnection。房主创建名为 `control` 的有序 DataChannel。服务端不接收原始输入。

房主状态消息：`{type:"gate",enabled:boolean,generation:number}`。接收者默认 disabled；仅 enabled 时生成输入。

输入公共字段：`{v:1,generation,seq,kind,...}`。seq 是当前页面递增正整数；generation 必须匹配房主当前授权代。撤销后旧代全部失效。输入验证器拒绝未知字段、未知指令、非法数值、过大文本和重放。

- pointer：phase=move/down/up，x/y 为视频内容中的 0—1 坐标，buttons=0/1，clicks=1/2。
- wheel：x/y 为归一化坐标，dx/dy 为有限且有界的 CSS 像素增量。
- key：phase=down/up，key 为少量编辑/方向键，shift 为布尔值；不接受 Ctrl/Alt/Meta 或任意 CDP 字段。
- text：text 为最多 1024 字符的已提交文本。中文输入法在接收端文本框完成后插入原页面。

所有输入由分享端再次校验。UI 禁用、信令批准和 DataChannel 建立都不能代替分享端的权限检查。撤销只能拒绝未发送的输入，不能撤销网站已处理的操作；已提交到浏览器的在途命令也不可回滚。
