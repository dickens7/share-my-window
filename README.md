# Share My Window

把**已经打开、保持登录状态的浏览器页面**直接分享给另一台电脑使用。当前版本：**0.2.1**。

## 使用方式

分享者打开扩展，点击「开始分享」，把链接发出去；接收者打开链接就能操作。没有申请观看、批准、授予控制或接管开关，也没有独立的文字输入面板。点击画面中的输入位置即可打字、使用中文输入法和粘贴文本。

接收画面占满浏览器可用窗口。调整窗口大小后，原页面的 CSS 视口、DPR 和视频捕获尺寸自动同步，不是把固定分辨率的视频拉大。顶部只保留自动隐藏的连接状态、全屏和断开按钮；鼠标移到顶部即可显示。浏览器级全屏使用该按钮或 F11。

0.2.1 修复了真实 tabCapture 流宽高颠倒及内部黑边：尺寸变化时以明确宽高重新创建捕获轨道，保持现有连接、原页面和直接输入。验证包含实际接收像素与四角点击，不再仅用 getDisplayMedia 代替扩展链路。

旧服务仍在运行时，本次新版放在 `target\capture-fix\release`；关闭旧服务后复制到原 `target\release` 再启动，具体命令见 [升级步骤](docs/RUNBOOK.md#更新已有安装)。

## 启动

```powershell
cd C:\Users\longyuan\workspace\share-my-window
$env:SWM_PUBLIC_ORIGIN = "http://172.20.85.3:18787" # 换成实际局域网 IP
.\target\release\share-my-window.exe
```

默认监听 **0.0.0.0:18787 / HTTP**，不需要证书。多网卡、VPN 或代理机器建议如上明确配置实际地址。发布包根目录运行 `.\share-my-window.exe`。

在 `chrome://extensions` 加载项目的 `extension` 文件夹；初次设置服务地址和终端显示的连接令牌。已有扩展安装请重新加载。服务重启后未固定配置的连接令牌会变化，需要使用新终端显示的值。

首次部署到新电脑/新程序位置，在管理员 PowerShell 运行 `.\scripts\configure-firewall.ps1`。已为项目 `target\release\share-my-window.exe` 配置的 TCP 18787 规则可继续使用。RoxyBrowser 使用代理时，让该服务 IP 直连，并确认 18787 没有被其端口保护拦截。

**从 0.1 升级需要同时重启服务、重新加载扩展，并创建一份新链接。** 接收页面与扩展使用新输入协议；不要混用旧服务/旧扩展。

## 当前交互

支持页面点击、三种鼠标按钮、拖动、滚轮、直接英文输入、中文组合输入、Enter/Tab/方向/删除键、Ctrl+A、撤销/重做，以及纯文本粘贴/复制/剪切事件。切到其他窗口会释放按键，回来直接继续，不要求再打开控制开关。同一标签页导航继续共享；结束分享时恢复原页面的视口尺寸。默认持续到手动结束或连接断开，不再 15 分钟自动结束。

网页内容仍运行在原电脑和原标签页，接收者看见的是它的画面，而不是登录到一个新实例。服务为单一 Rust EXE，包含接收网页；接收者不安装扩展。

## 开发检查

```powershell
node scripts/verify.mjs
node scripts/verify.mjs --browser --lan-http --tab-capture
node scripts/extension-smoke.mjs --lan-http
node scripts/package.mjs
```

Node 检查不需要 npm install。浏览器测试使用临时独立 Chrome 配置、真实标签页捕获与 WebRTC，不访问日常账号。实际验证范围和分辨率记录见 [TEST_REPORT](docs/TEST_REPORT.md)。

## 文档

[本次体验设计](docs/UX_V2.md) · [架构](docs/ARCHITECTURE.md) · [运行手册](docs/RUNBOOK.md) · [协议 v2](docs/PROTOCOL.md) · [实施记录](docs/PLAN.md)

## 当前范围

一个原浏览器标签页与一个接收者；新建的其他标签页不会自动接管。文件上传、音频、原生浏览器菜单/设置和任意 Windows 应用不是当前功能。共享视口同步会改变原页面布局，但不调整分享者的 Windows 窗口；网站自身的弹窗行为、复杂 iframe/编辑器、RoxyBrowser 和 Windows 输入法候选窗仍需各自实测。

HTTP 与可选 HTTPS 均保留。连接中断后当前会话结束，需要新的分享链接。服务和浏览器都应更新到同一版本。

## 原始需求

主要功能为窗口共享，首发 Windows，倾向 Rust 单一二进制。分享者指定现有窗口；接收者像本地使用一样操作；不抢分享者鼠标键盘、不干扰分享者屏幕；主要用于局域网。当前阶段优先实现原浏览器标签页场景。
