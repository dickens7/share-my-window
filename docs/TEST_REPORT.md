# 已执行测试与待验收范围

测试日期：2026-09-24。开发设备：Windows（DESKTOP-4L9V2ID）。工具链：rustc/cargo 1.94.0、Node 24.14.0。隔离浏览器：Chrome 153.0.8010.50。

## 已执行并通过

| 检查 | 结果 | 实际证明的范围 |
| --- | --- | --- |
| cargo fmt / fmt --check | 通过 | Rust 源码格式 |
| cargo test | 14 项通过 | 原有 7 项服务测试 + 7 项 HTTP 默认值、路由推导、可选 TLS、公开地址配置测试 |
| cargo clippy --all-targets -- -D warnings | 通过 | 当前工具链零 clippy 警告 |
| cargo build / cargo build --release --locked | 通过 | Windows debug 与 release 服务均编译成功 |
| JavaScript 语法检查 | 通过 | extension、web、scripts 的语法有效性 |
| Node 测试 | 29 项通过 | 7 项 HTTP/WS、9 项输入/服务地址验证、4 项接收端、1 项 worker、5 项网络/HTTP/可选 TLS、3 项防火墙脚本检查 |
| release EXE 服务/网络回归 | 12 项再次通过 | 7 项 HTTP/WS + 5 项网络测试；无 TLS、无 SWM_PUBLIC_ORIGIN、无 SWM_BIND 时实际提供 LAN HTTP/WS，TCP 表确认 0.0.0.0:18787；可选 TLS 亦通过 |
| 隔离真实浏览器 smoke（loopback） | 8 个检查通过 | 实际 WebRTC 视频解码、DataChannel 文本、原页面 CDP 输入、授权 UI 与断开 |
| 隔离真实浏览器 smoke（LAN HTTP） | 9 个检查通过 | 同套 8 项检查 + 实际非 loopback HTTP、isSecureContext=false、浏览器无安全绕过参数 |

浏览器测试的 8 个检查：邀请从地址栏清除；批准前无媒体；真实视频解码；初始仅观看；中文文本经 DataChannel；使用生产输入映射器向原测试页插入中文且保留测试会话；撤销后即使重新启用接收端按钮也不发送；结束后接收端清除媒体与控制状态。

模拟 worker 测试额外覆盖：默认拒绝输入、无任意 CDP 透传、重放/旧 generation、撤权时丢弃已排队输入、异步授予不能覆盖更新的撤销、结束时 detach，以及不调用 Page.navigate/reload/bringToFront。

## 必须保留的测试限定

浏览器 smoke 的视频源是隔离页面中的 canvas.captureStream，不是生产扩展的 tabCapture。它使用真实 Rust 信令、真实接收页面、真实 WebRTC 和生产 CDP 输入映射器，但**不是完整扩展端到端测试**。扩展工作线程的 Chrome API 调用目前通过模拟器验证。

中文 smoke 是程序提交 Unicode 文本，未验证真人 Windows 输入法候选窗、不同输入法或站点复杂编辑器。headless document.hasFocus 的结果不能代表 Windows 前台窗口和真实鼠标状态。

所有浏览器测试使用新建的临时配置与项目测试页；测试会话 Cookie 是测试代码生成的占位数据，没有读取用户日常浏览器配置、登录态或真实账号。没有设置日常浏览器远程调试端口。

## 待人工验收，不得标为已通过

| 场景 | 当前状态 |
| --- | --- |
| 从用户主动点击的真实扩展捕获原标签页，经 offscreen 完整发送 | 待实测 |
| 已登录真实网站无需重载/重新登录 | 待用测试账号验收；当前只证明隔离测试页状态保留 |
| 分享者在其他应用打字、移动鼠标，同时远端操作 | 待原生 Windows 前台焦点/键鼠实测 |
| 原标签被遮挡、同浏览器切换标签、浏览器最小化 | 分别待实测 |
| Windows DPI、多屏、页面缩放、跨进程 iframe、Canvas | 分别待兼容性实测 |
| 真实 IME、多行编辑、复杂拖拽和原生菜单 | 待实测或当前不支持 |
| 两台 Windows 电脑，所选 HTTP/WS 或 HTTPS/WSS 模式，真实局域网直连 | 待双机实测；单机使用自身 LAN IP 不替代双机验收 |
| 内置 TLS 用实际部署证书建立连接 | 已用隔离测试证书实测 HTTPS 和校验；用户实际证书链、浏览器信任和双机部署待验收 |
| 下载、权限提示、新窗口等所有网站行为均不影响本机 | 不作通用保证；按网站验证边界，不能宣称完整沙箱 |

## 验收建议

先在 `/test-page` 测点击计数、输入、滚动和控制撤回。分享者在另一个编辑器中持续输入长文本，观察鼠标位置、前台窗口与输入内容是否受影响。分别记录前台、后台、最小化以及双机网络，不能用一个“通过”覆盖所有条件。之后再使用低风险测试账号逐站验证。

第一版不是账号权限隔离工具。不导出 Cookie/密码不能保证接收者无法从已授权网站功能中获取敏感信息或执行账号操作；要共享的能力、站点及接收者都应由房主评估。

## M5：默认 LAN 监听与防火墙更新（历史记录）

本节记录 M5 当时的行为；其中强制 TLS 策略已在下方 M6 按用户要求取消。

- 默认值改为 `0.0.0.0:18787`；配置测试验证自定义端口、loopback HTTP、反向代理 origin、证书成对配置、缺失 TLS 及通配 origin 拒绝。
- 已针对新版 Release EXE 在不设置 `SWM_BIND` 的情况下启动，并通过 `Get-NetTCPConnection` 确认进程实际监听 `0.0.0.0:18787`；HTTPS 健康检查成功。测试进程随后停止，不留下常驻服务。
- 自动化 TLS 测试生成临时证书，只通过测试客户端的专用信任参数验证，不安装到 Windows 或浏览器证书库，不关闭证书/主机名验证；测试完成删除临时证书及私钥。
- 真实 HTTPS 健康检查、错误 Host 拒绝、未授权房间创建拒绝、不信任测试证书的客户端连接失败，均已通过。
- 防火墙脚本通过 Windows PowerShell 语法解析、`-WhatIf` 无提升权限预览、自定义端口、错误端口与非目标程序拒绝测试。
- 本机已通过正常 UAC 管理员授权安装规则，并重复执行验证幂等性：`ShareMyWindow-TCP-18787-8659CEAFF136`。ActiveStore 恰有一条匹配规则，Enabled=True、Inbound/Allow、TCP 18787、RemoteAddress=LocalSubnet、Profile=Any，绑定项目 `target\release\share-my-window.exe` 的完整路径。未关闭防火墙、改变网络类别或安装证书。
- 当前网络包含 Public 配置，因此规则涵盖所有 profile，但限制指定程序、端口和本地子网。上述事实只是规则写入/作用范围验证，不代表其他设备已完成穿过防火墙的连接测试。

执行记录存放于忽略目录 `.local/verify-lan.log`、`.local/release-lan.log`、`.local/firewall-state.json`。真实网站、扩展 tabCapture、Windows 焦点及双机局域网的未验收范围保持不变。

## M6：HTTP 默认可用，TLS 可选

- 已移除监听配置、服务公开地址、扩展地址和接收页 secure-context 入口的强制 HTTPS 条件；保留协议白名单、Host/Origin、房主令牌、观看批准和控制授权。浏览器自身 API 限制仍有效，未使用安全绕过参数。
- 未设置 TLS、SWM_PUBLIC_ORIGIN 和 SWM_BIND，Release EXE 直接启动于 `0.0.0.0:18787`，根据当前系统路由发布 `http://10.0.220.254:18787`；真实 HTTP 健康检查、房间鉴权、错误 Host/Origin 拒绝、WS 加入/批准/信令/结束均通过。该地址来自本机当前路由，非写死默认值；多网卡/VPN 可用 SWM_PUBLIC_ORIGIN 指定物理 LAN 地址。
- 可选 TLS 的完整配置/证书验证继续通过；仅缺证书不报错，成对配置不完整、空路径、HTTP origin 配合 TLS、通配 origin 仍拒绝。无效证书不会回退为 HTTP。
- Chrome 153 隔离浏览器访问实际非 loopback HTTP，确认 `isSecureContext=false`，通过真实 WebRTC 视频、DataChannel 中文文本、原页 CDP 输入、撤权和停止检查。没有使用 `--disable-web-security`、忽略证书或把 HTTP origin 标为安全的参数。此检查的视频源仍是测试 Canvas，**不等于完整扩展 tabCapture 或双机验证**。
- 完整复查 `node scripts/verify.mjs --browser --lan-http` 成功。Release 网络/信令 12 项也单独通过，所有测试进程已停止。当前版本沿用原有 EXE 路径和防火墙规则，本次未增加端口、修改防火墙或系统证书信任。
- 执行证据：`.local/verify-http-final.log`、`.local/release-http.log`、`.local/browser-smoke-report-lan-http.json`；报告中的会话和页面均是临时测试数据。

HTTP 提示仅告知风险，不拦截用户选择。HTTP 页面/信令/令牌可能被窃听或篡改；不能因 WebRTC 自身加密而声称整个 HTTP 方案可抵御网络中间人。

参考：[Chrome 扩展跨源请求与 HTTP 风险](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests)、[WebRTC 标准 RTCPeerConnection 定义](https://www.w3.org/TR/webrtc/#rtcpeerconnection-interface)。实际兼容性结论以上述浏览器测试为准，不外推所有浏览器或企业策略。
