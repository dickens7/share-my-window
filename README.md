# Share My Window

把**已经打开、保持登录状态的浏览器标签页**临时交给可信接收者使用，而不是把账号密码或整台桌面交出去。

当前是第一版开发原型：Chrome Manifest V3 扩展 + Rust 配对服务 + 浏览器接收页面。代码、自动化测试和隔离真实 WebRTC 验证已落地；完整扩展捕获、原生 Windows 不抢焦点、最小化及双机局域网仍需人工验收。详细证据与边界见 [测试报告](docs/TEST_REPORT.md)。

## 当前实现

分享端选择原标签页，不新建登录实例、不导出 Cookie、不主动刷新页面。接收者通过一次性邀请申请接入；房主先批准观看，再单独授予控制。视频通过 WebRTC 传输，受限输入经 DataChannel 回到分享端，由 `chrome.debugger` 定向发送到原页面。

服务端默认监听 `0.0.0.0:18787`（所有 IPv4 网卡），可通过 `SWM_BIND` 自定义。局域网非 loopback 部署仍要求 TLS；默认通配监听还必须配置实际可访问的 `SWM_PUBLIC_ORIGIN`，不能使用 `0.0.0.0` 作为访问地址。具有角色分离令牌、显式批准、邀请单次使用、会话超时、断开清理、Origin/Host 校验、输入白名单、重放检查与撤权后队列失效。接收页面支持左键、滚动、基础编辑键和已提交中文文本。

没有 SendInput、移动本机鼠标、激活浏览器窗口或任意 CDP 透传的兜底。Chrome 的页面级接口仍须实测，源码不调用全局输入不等于所有网页行为都已经证明无干扰。

## 局域网启动（默认模式）

先准备与服务实际 IP/域名匹配、且两端浏览器信任的 PEM 证书。在 PowerShell 中设置：

```powershell
$env:SWM_PUBLIC_ORIGIN = "https://share.example.lan:18787" # 换成实际 IP/域名
$env:SWM_TLS_CERT = "C:\certs\fullchain.pem"
$env:SWM_TLS_KEY = "C:\certs\private-key.pem"
.\target\release\share-my-window.exe
```

源码目录使用上述 EXE 路径；发布包解压后在包根目录执行 `.\share-my-window.exe`。

不设置 `SWM_BIND` 即监听 `0.0.0.0:18787`。在管理员 PowerShell 运行 `.\scripts\configure-firewall.ps1` 放行指定 EXE 的 TCP 18787，默认仅允许本地子网；支持 `-WhatIf` 预览和 `-Remove` 撤销。发布包内也提供此脚本。没有证书时服务会明确报错退出，不会悄悄降级为局域网明文 HTTP。

## 快速开始（仅本机 HTTP 测试）

```powershell
cd C:\Users\longyuan\workspace\share-my-window
$env:SWM_BIND = "127.0.0.1:18787" # 本机测试显式覆盖 LAN 默认值
cargo run --locked
```

终端会显示本机服务地址和 `Owner setup token`。打开 `http://127.0.0.1:18787/test-page`，然后在 `chrome://extensions` 中加载项目的 `extension` 文件夹。

在原测试页点击扩展图标，填写服务地址和房主配置令牌，创建邀请；在另一窗口打开邀请并请求接入；房主批准观看、再按需授予控制；接收者勾选“接管页面输入”。**只把邀请链接给接收者，不要给房主配置令牌。**

普通检查：`node scripts/verify.mjs`。包含隔离 Chrome 的检查：`node scripts/verify.mjs --browser`。Windows 发布包：`node scripts/package.mjs`。无需 npm install。

## 文档

- [架构与安全边界](docs/ARCHITECTURE.md)：组件、状态机、捕获/输入、网络与非目标。
- [实施计划](docs/PLAN.md)：阶段完成情况、关键提交及人工验收条件。
- [运行手册](docs/RUNBOOK.md)：加载扩展、操作流程、局域网 TLS、配置与排障。
- [协议](docs/PROTOCOL.md)：HTTP、WebSocket、DataChannel、权限与输入格式。
- [测试报告](docs/TEST_REPORT.md)：哪些已经验证，哪些仍需实测。

## 首版边界

只针对一个 Chrome HTTP(S) 标签页和一个接收者；不提供任意 Windows 窗口、音频、文件传输、剪贴板同步、多接收者、自动恢复或网站子账号权限隔离。跨站跳转尝试拦截并结束共享；同站敏感功能仍可能被操作。新窗口、文件选择和其他原生界面的兼容性与焦点行为必须单独验证。

配对服务受信任，第一版没有公共 STUN/TURN；网络隔离可能导致无法直连。所有捕获/调试提示保留。请从无真实账号的测试页开始，不要把这个原型当成可向不可信人开放的安全沙箱。

## 原始需求（保留）

主要功能：窗口共享。首发支持 Windows，技术上倾向 Rust 单一二进制客户端。分享者指定窗口；接收者像使用本机窗口一样操作；不抢分享者鼠标键盘、不干扰分享者屏幕；主要用于局域网。

本阶段将范围收敛为原浏览器标签页共享。Rust 服务仍是内嵌接收页面的单一 EXE，但分享端需要额外加载浏览器扩展，局域网需要可信 TLS 配置；不是“只有一个 EXE、无需其他部署步骤”。
