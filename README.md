# Share My Window

把**已经打开、保持登录状态的浏览器标签页**临时交给可信接收者使用，而不是把账号密码或整台桌面交出去。

当前是第一版开发原型：Chrome Manifest V3 扩展 + Rust 配对服务 + 浏览器接收页面。代码、自动化测试和隔离真实 WebRTC 验证已落地；完整扩展捕获、原生 Windows 不抢焦点、最小化及双机局域网仍需人工验收。详细证据与边界见 [测试报告](docs/TEST_REPORT.md)。

## 当前实现

分享端选择原标签页，不新建登录实例、不导出 Cookie、不主动刷新页面。接收者通过一次性邀请申请接入；房主先批准观看，再单独授予控制。视频通过 WebRTC 传输，受限输入经 DataChannel 回到分享端，由 `chrome.debugger` 定向发送到原页面。

服务端默认监听 `0.0.0.0:18787`（所有 IPv4 网卡），可通过 `SWM_BIND` 自定义。默认提供 HTTP，TLS 可选。未配置 `SWM_PUBLIC_ORIGIN` 时按系统路由推导本机地址；多网卡/VPN 或无默认路由时可显式指定实际 IP/域名，不能使用 `0.0.0.0` 作为访问地址。具有角色分离令牌、显式批准、邀请单次使用、会话超时、断开清理、Origin/Host 校验、输入白名单、重放检查与撤权后队列失效。接收页面支持左键、滚动、基础编辑键和已提交中文文本。

没有 SendInput、移动本机鼠标、激活浏览器窗口或任意 CDP 透传的兜底。Chrome 的页面级接口仍须实测，源码不调用全局输入不等于所有网页行为都已经证明无干扰。

## 局域网启动（默认模式）

无需证书，直接启动：

```powershell
.\target\release\share-my-window.exe
```

使用终端显示的 `http://实际IP:18787` 作为扩展服务地址；先打开该地址的 `/test-page`。多网卡/VPN 下自动地址可能不是接收者可达的网卡，可在启动前设置 `$env:SWM_PUBLIC_ORIGIN = "http://你的局域网IP:18787"`。

如当前终端保留了旧的 TLS 或监听配置，先执行 `Remove-Item Env:SWM_TLS_CERT, Env:SWM_TLS_KEY, Env:SWM_PUBLIC_ORIGIN, Env:SWM_BIND -ErrorAction SilentlyContinue` 回到默认 HTTP 模式。这只清理当前 PowerShell 的环境变量。

源码目录使用上述 EXE 路径；发布包解压后在包根目录执行 `.\share-my-window.exe`。

不设置 `SWM_BIND` 即监听 `0.0.0.0:18787`。在管理员 PowerShell 运行 `.\scripts\configure-firewall.ps1` 放行指定 EXE 的 TCP 18787，默认仅允许本地子网；支持 `-WhatIf` 预览和 `-Remove` 撤销。发布包内也提供此脚本。HTTP 风险提示不阻止启动。需要加密时成对配置 `SWM_TLS_CERT` / `SWM_TLS_KEY` 并使用匹配的 HTTPS origin；TLS 配置不完整或证书无效仍报错，不会静默降级。

## 可选：仅本机 HTTP 测试

```powershell
cd C:\Users\longyuan\workspace\share-my-window
$env:SWM_BIND = "127.0.0.1:18787" # 本机测试显式覆盖 LAN 默认值
$env:SWM_PUBLIC_ORIGIN = "http://127.0.0.1:18787"
Remove-Item Env:SWM_TLS_CERT, Env:SWM_TLS_KEY -ErrorAction SilentlyContinue
cargo run --locked
```

终端会显示本机服务地址和 `Owner setup token`。打开 `http://127.0.0.1:18787/test-page`，然后在 `chrome://extensions` 中加载项目的 `extension` 文件夹。

在原测试页点击扩展图标，填写服务地址和房主配置令牌，创建邀请；在另一窗口打开邀请并请求接入；房主批准观看、再按需授予控制；接收者勾选“接管页面输入”。**只把邀请链接给接收者，不要给房主配置令牌。**

普通检查：`node scripts/verify.mjs`。包含隔离 Chrome 的检查：`node scripts/verify.mjs --browser`。非安全上下文 HTTP 浏览器验证：`node scripts/browser-smoke.mjs --lan-http`。Windows 发布包：`node scripts/package.mjs`。无需 npm install。

## 文档

- [架构与安全边界](docs/ARCHITECTURE.md)：组件、状态机、捕获/输入、网络与非目标。
- [实施计划](docs/PLAN.md)：阶段完成情况、关键提交及人工验收条件。
- [运行手册](docs/RUNBOOK.md)：加载扩展、操作流程、局域网 HTTP、可选 TLS、配置与排障。
- [协议](docs/PROTOCOL.md)：HTTP、WebSocket、DataChannel、权限与输入格式。
- [测试报告](docs/TEST_REPORT.md)：哪些已经验证，哪些仍需实测。

## 首版边界

只针对一个 Chrome HTTP(S) 标签页和一个接收者；不提供任意 Windows 窗口、音频、文件传输、剪贴板同步、多接收者、自动恢复或网站子账号权限隔离。跨站跳转尝试拦截并结束共享；同站敏感功能仍可能被操作。新窗口、文件选择和其他原生界面的兼容性与焦点行为必须单独验证。

配对服务受信任，第一版没有公共 STUN/TURN；网络隔离可能导致无法直连。所有捕获/调试提示保留。请从无真实账号的测试页开始，不要把这个原型当成可向不可信人开放的安全沙箱。

## 原始需求（保留）

主要功能：窗口共享。首发支持 Windows，技术上倾向 Rust 单一二进制客户端。分享者指定窗口；接收者像使用本机窗口一样操作；不抢分享者鼠标键盘、不干扰分享者屏幕；主要用于局域网。

本阶段将范围收敛为原浏览器标签页共享。Rust 服务仍是内嵌接收页面的单一 EXE，但分享端需要额外加载浏览器扩展，局域网可直接使用 HTTP，TLS 按需配置；不是“只有一个 EXE、无需其他部署步骤”。
