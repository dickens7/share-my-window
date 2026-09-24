# 已执行测试与待验收范围

测试日期：2026-09-24。开发设备：Windows（DESKTOP-4L9V2ID）。工具链：rustc/cargo 1.94.0、Node 24.14.0。隔离浏览器：Chrome 153.0.8010.50。

## 已执行并通过

| 检查 | 结果 | 实际证明的范围 |
| --- | --- | --- |
| cargo fmt / fmt --check | 通过 | Rust 源码格式 |
| cargo test | 12 项通过 | 原有 7 项服务测试 + 5 项监听/TLS/公开地址配置测试 |
| cargo clippy --all-targets -- -D warnings | 通过 | 当前工具链零 clippy 警告 |
| cargo build / cargo build --release --locked | 通过 | Windows debug 与 release 服务均编译成功 |
| JavaScript 语法检查 | 通过 | extension、web、scripts 的语法有效性 |
| Node 测试 | 28 项通过 | 7 项 HTTP/WS、9 项输入/服务地址验证、4 项接收端、1 项 worker、4 项网络/TLS、3 项 PowerShell 防火墙脚本检查 |
| release EXE 服务/网络回归 | 11 项再次通过 | 7 项 HTTP/WebSocket + 4 项网络/TLS；未设置 SWM_BIND 时，通过 Windows TCP 表确认实际监听 0.0.0.0:18787 |
| 隔离真实浏览器 smoke | 8 个检查通过 | 实际 WebRTC 视频解码、实际 DataChannel 文本、原页面 CDP 输入、授权 UI 与断开 |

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
| 两台 Windows 电脑，可信 HTTPS/WSS，真实局域网直连 | 待双机实测 |
| 内置 TLS 用实际部署证书建立连接 | 已用隔离测试证书实测 HTTPS 和校验；用户实际证书链、浏览器信任和双机部署待验收 |
| 下载、权限提示、新窗口等所有网站行为均不影响本机 | 不作通用保证；按网站验证边界，不能宣称完整沙箱 |

## 验收建议

先在 `/test-page` 测点击计数、输入、滚动和控制撤回。分享者在另一个编辑器中持续输入长文本，观察鼠标位置、前台窗口与输入内容是否受影响。分别记录前台、后台、最小化以及双机网络，不能用一个“通过”覆盖所有条件。之后再使用低风险测试账号逐站验证。

第一版不是账号权限隔离工具。不导出 Cookie/密码不能保证接收者无法从已授权网站功能中获取敏感信息或执行账号操作；要共享的能力、站点及接收者都应由房主评估。

## M5：默认 LAN 监听与防火墙更新

- 默认值改为 `0.0.0.0:18787`；配置测试验证自定义端口、loopback HTTP、反向代理 origin、证书成对配置、缺失 TLS 及通配 origin 拒绝。
- 已针对新版 Release EXE 在不设置 `SWM_BIND` 的情况下启动，并通过 `Get-NetTCPConnection` 确认进程实际监听 `0.0.0.0:18787`；HTTPS 健康检查成功。测试进程随后停止，不留下常驻服务。
- 自动化 TLS 测试生成临时证书，只通过测试客户端的专用信任参数验证，不安装到 Windows 或浏览器证书库，不关闭证书/主机名验证；测试完成删除临时证书及私钥。
- 真实 HTTPS 健康检查、错误 Host 拒绝、未授权房间创建拒绝、不信任测试证书的客户端连接失败，均已通过。
- 防火墙脚本通过 Windows PowerShell 语法解析、`-WhatIf` 无提升权限预览、自定义端口、错误端口与非目标程序拒绝测试。
- 本机已通过正常 UAC 管理员授权安装规则，并重复执行验证幂等性：`ShareMyWindow-TCP-18787-8659CEAFF136`。ActiveStore 恰有一条匹配规则，Enabled=True、Inbound/Allow、TCP 18787、RemoteAddress=LocalSubnet、Profile=Any，绑定项目 `target\release\share-my-window.exe` 的完整路径。未关闭防火墙、改变网络类别或安装证书。
- 当前网络包含 Public 配置，因此规则涵盖所有 profile，但限制指定程序、端口和本地子网。上述事实只是规则写入/作用范围验证，不代表其他设备已完成穿过防火墙的连接测试。

执行记录存放于忽略目录 `.local/verify-lan.log`、`.local/release-lan.log`、`.local/firewall-state.json`。真实网站、扩展 tabCapture、Windows 焦点及双机局域网的未验收范围保持不变。
