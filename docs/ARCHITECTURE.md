# Share My Window：浏览器标签页共享架构

日期：2026-09-24。状态：原型设计；不宣称已验证任意网站或所有 Windows 后台场景。

## 1. 产品边界

共享用户已经打开、已经登录的原标签页。页面仍在分享者电脑中运行，不迁移窗口、不复制 Cookie、不导出浏览器配置、不重启原浏览器。第一版只支持 Chrome 的 HTTP(S) 页面、一个分享者、一个接收者、一个标签页。Edge 后续单独验收。接收者只需浏览器。

分享者必须主动开始共享，并显式批准接收者。默认仅观看；控制须单独授予，随时可撤回。禁止以 SendInput、系统鼠标移动、激活浏览器窗口作为任何兜底。双方共享同一份页面状态，不承诺同页双人独立编辑。

## 2. 组件和数据流

```text
分享者 Chrome 原标签页
  | tabCapture（画面） / chrome.debugger + CDP Input（受限操作）
  v
Manifest V3 扩展
  - popup：配置、开始/结束、批准观看、授予/撤销控制
  - service worker：授权状态、绑定 tabId、输入白名单、导航边界
  - offscreen document：MediaStream、WebRTC、WebSocket、断线清理
  |                 |
  | WSS 信令        | WebRTC 视频 + DataChannel 受限输入
  v                 v
Rust 配对服务       接收端网页
  - 邀请、角色鉴权   - 视频/连接状态
  - 单人批准状态机   - 坐标转换、滚动、键盘及中文文本输入
  - 内嵌静态页面     - 不暴露原始 CDP、任意脚本、文件或剪贴板 API
```

Rust 服务使用 Tokio + Axum，静态资源编译进可执行文件。默认监听 `0.0.0.0:18787` 并提供 HTTP；TLS 是可选 PEM 配置。通配监听按系统路由推导公开地址，允许 `SWM_PUBLIC_ORIGIN` 显式覆盖；多网卡/VPN 场景必须确认所选地址对接收者可达。浏览器扩展和接收端使用原生 JavaScript ES modules，尽量不用构建工具和运行时依赖。测试使用 Node 内置测试器和 Rust 测试。服务端不能读取 WebRTC 内容，但持有信令与 SDP，因此是受信任的部署组件；不能把任意陌生配对服务视为安全。

## 3. 会话与权限状态机

IDLE -> CAPTURING/WAITING -> PENDING_APPROVAL -> VIEWING -> CONTROLLING。
撤销控制回到 VIEWING；结束、连接断开、授权到期、捕获结束、标签关闭、调试器脱离均进入 ENDED。结束必须关闭媒体轨道、PeerConnection、DataChannel、WebSocket 并拒绝后续指令。第一版不自动重连，避免旧邀请或旧指令恢复授权。

创建房间要求分享端配置服务端管理密钥。每间房间独立生成房主与访客随机令牌；访客令牌仅允许一次成功加入。邀请令牌放 URL fragment，不进入 HTTP 请求路径；页面取出后清除 fragment。WebSocket 首帧鉴权，不把密钥放 query string。房主令牌不发给访客。

信令服务强制角色权限：只有房主能批准/拒绝/结束；批准前不转发 SDP/ICE；重复接入拒绝；房主断开则整个会话失效。限制消息大小、房间数、连接数、有效期与闲置时长。日志不得记录令牌、SDP、输入内容或页面内容。

输入授权在分享端再次执行，不能信任接收端 UI。每次授予/撤销控制更新 generation；指令必须匹配当前 generation 且序号递增。队列有限、限速且串行执行，每次执行前复查会话身份和权限。白名单仅允许鼠标左键、移动、滚轮、文本插入和少量编辑/方向键。禁止接收者指定 CDP 方法、tabId、脚本或系统快捷键。

## 4. 捕获、输入与导航

用户手势触发 getMediaStreamId，在 offscreen document 消费流并通过 WebRTC 发送。仅捕获当前标签页内容，不捕获桌面或浏览器地址栏。视频使用 contain 展示，鼠标按实际视频矩形归一化；分享端换算为页面 CSS 视口坐标。窗口缩放、DPI、浏览器缩放和后台渲染行为需要实机验证。

CDP 仅绑定原 tabId；禁止 Page.bringToFront。中文先通过接收端文本框完成 IME 组词，再通过 Input.insertText 插入目标控件，不宣称共享原生 IME 候选窗。复杂拖拽、OOPIF、Canvas、原生菜单和快捷键需要后续兼容测试。

共享范围绑定起始 origin 和主 frame。主文档跨 origin 请求在 CDP Fetch 拦截点拒绝并结束共享，另以 Page/tabs 导航事件作兜底。同 origin 页面跳转继续共享，意味着账户设置等同站页面也在范围内；这不是站点业务权限沙箱。新标签页不自动接管。文件选择器拦截后交由本机处理。不能仅凭这些边界承诺阻止站点所有下载、权限弹窗、剪贴板行为、嵌入内容或敏感操作。未完成的边界不得写成已实现。

## 5. 网络与部署

LAN 默认监听 `0.0.0.0:18787`，默认端口高于 10000。本机开发可显式配置 `SWM_BIND=127.0.0.1:18787`。监听地址和公开访问地址分开配置；服务端和扩展均拒绝把 `0.0.0.0` / `[::]` 用作邀请 origin。默认允许局域网 HTTP/WS；HTTPS/WSS（内置 TLS 或受信任反向代理）按需启用。HTTP 不保护信令和令牌，可能遭窃听或篡改；WebRTC 的媒体加密不能弥补信令或接收页面被篡改的风险。该风险提示不阻止用户选择 HTTP。接收端按 WebRTC/WebSocket 实际可用性判断，不把 isSecureContext=false 当作产品层面的拒绝条件。不得为便利而禁用证书验证、关闭防火墙或开放调试端口。扩展按用户选择请求服务端 origin 的可选主机权限，而不是授予所有站点访问权限。

第一版 WebRTC 不配置公共 STUN/TURN，优先同局域网直连，不把网络元数据发往第三方服务。跨 VLAN、隔离 Wi-Fi、企业防火墙可能不通；需要后续 ICE/TURN 配置，不能宣称任意网络可用。ICE 地址、媒体加密与信令信任边界分别对待。

## 6. 非目标及风险

不做通用 Windows 窗口、独立远程操作系统会话、音频、文件传输、剪贴板同步、多接收者、自动恢复或网站级受限子账号。不读取/导出凭证不等于无法滥用已登录账号。只对可信接收者共享可承担风险的页面；先用测试账号。Chrome 会显示录制/调试提示，产品不得隐藏。

真实 Windows 前台焦点、鼠标位置、后台标签、最小化、系统对话框和真实局域网连接仍须人工验证。自动化测试通过不能替代这些证据。开发验证不得接管用户日常浏览器或访问其账号；使用隔离测试页面和临时配置。

## 7. 官方依据（设计时核对）

- https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture
- https://developer.chrome.com/docs/extensions/reference/api/tabCapture
- https://developer.chrome.com/docs/extensions/reference/api/offscreen
- https://developer.chrome.com/docs/extensions/reference/api/debugger
- https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
- https://chromedevtools.github.io/devtools-protocol/tot/Input/
- https://chromedevtools.github.io/devtools-protocol/tot/Fetch/
- https://docs.rs/axum/latest/axum/extract/ws/index.html

Chrome 116 起支持 service worker 取得流 ID 后交给 offscreen 使用；本项目最低 Chrome 120。API 存在不代表所有目标场景已通过验收。
