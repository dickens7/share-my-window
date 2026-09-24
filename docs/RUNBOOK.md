# 运行手册（0.2）

## 更新已有安装

先按下方步骤关闭旧服务、替换为新版，再运行项目 `target\release\share-my-window.exe`。确认控制台显示 **Share My Window 0.2.1**。在 `chrome://extensions` 重新加载项目的 `extension`，确认扩展版本也是 0.2.1，然后创建新分享链接。0.1 接收页与 0.2 输入协议不兼容；新扩展会明确提示旧服务版本。

磁盘上生成了新版 EXE，不代表仍在运行的旧进程或原路径文件已自动更新。旧链接不能跨服务重启继续使用。服务随机生成连接令牌时，重启后要把新控制台令牌填入扩展。

本次更新时旧服务仍占用 `target\release\share-my-window.exe`，因此新版 0.2.1 编译在 `target\capture-fix\release\share-my-window.exe`，未中断旧进程。先关闭旧服务控制台，再从项目根目录执行：

```powershell
Copy-Item .\target\capture-fix\release\share-my-window.exe .\target\release\share-my-window.exe -Force
$env:SWM_PUBLIC_ORIGIN = "http://172.20.85.3:18787"
.\target\release\share-my-window.exe
```

然后重新加载 `extension`（版本 0.2.1），创建新链接。同路径替换可继续使用原有防火墙规则。

## 默认局域网启动

```powershell
cd C:\Users\longyuan\workspace\share-my-window
$env:SWM_PUBLIC_ORIGIN = "http://172.20.85.3:18787" # 替换为本机实际 LAN IP
.\target\release\share-my-window.exe
```

默认监听 `0.0.0.0:18787`，HTTP，不要求证书。源码目录使用上述 EXE；发布包根目录使用 `.\share-my-window.exe`。未设置公开地址时按系统路由自动推导；多个网卡/VPN 下可能选到其他地址，建议明确指定。

扩展、邀请和接收页均使用同一个公开地址，而不是监听占位地址 0.0.0.0。`127.0.0.1` 仅用于本机测试。可先访问终端地址的 `/health` 查看版本，或 `/test-page` 打开项目自带输入验证页。

旧终端若残留 TLS 配置，改用 HTTP 时只清理当前进程变量：

```powershell
Remove-Item Env:SWM_TLS_CERT, Env:SWM_TLS_KEY -ErrorAction SilentlyContinue
$env:SWM_PUBLIC_ORIGIN = "http://172.20.85.3:18787"
.\target\release\share-my-window.exe
```

## 分享和操作

在浏览器扩展管理页加载 `extension` 文件夹，填写服务地址和控制台连接令牌。在要分享的原标签页点击「开始分享」→「复制链接」。接收者打开链接便自动连接和操作，无名字、申请、批准或接管开关。

接收者点击画面里的输入框直接输入。中文使用接收电脑的输入法，组词在原页面中预览，确认后只提交一次。普通英文、Enter、多行、方向、Tab、删除、Ctrl+A、撤销/重做直接作用于原页面。粘贴使用接收电脑的纯文本，复制/剪切使用原页面的文本选区。

画面自动占满浏览器内容区；窗口尺寸与 DPI 变化会同步原页面布局及捕获分辨率。顶部工具条会自动隐藏，鼠标移至顶部显示；全屏按钮或 F11 可进入浏览器级全屏。切走后按键自动释放，回来点一下画面继续输入，不会锁成只看模式。

关闭扩展 popup 不结束共享。接收端关闭、网络断开或分享者点击「结束分享」会结束会话；此版本需要重新生成链接才能再次接入。默认不会因为 15 分钟计时强制结束。原标签页不关闭，结束时恢复页面视口，不重置登录态。

## Windows 防火墙与代理

原有项目 `target\release\share-my-window.exe` 的 TCP 18787 放行规则继续使用，不需要每次更新重建。同一路径替换新版 EXE 后规则仍绑定该路径。

首次部署/更换 EXE 目录时，在管理员 PowerShell 从项目或发布包根目录执行：

```powershell
.\scripts\configure-firewall.ps1 -WhatIf # 预览
.\scripts\configure-firewall.ps1         # 指定 EXE / TCP 18787 / LocalSubnet
```

支持 `-Port 23456`、`-ProgramPath "C:\Apps\ShareMyWindow\share-my-window.exe"`、`-RemoteAddress "192.168.1.0/24"` 和 `-Remove`。重复执行更新同一条规则，不修改网络类别或全局防火墙开关。发布包与源码 EXE 位置不同，需要按实际使用位置配置。

RoxyBrowser 开启代理时，需要让配对服务的 IP/端口直连；业务网站可以继续走原代理。还要检查它的端口扫描保护是否放行 18787。先从出问题的同一个浏览器窗口访问 `/health`；如果网页可以打开而扩展仍无法创建链接，再检查扩展请求错误。

TCP 18787 是配对/网页服务端口；WebRTC 视频仍由浏览器对等传输，不会全部改走该 TCP 端口。跨 VLAN、网络隔离或浏览器策略可能影响直连；当前不提供 TURN 自动回退。

## 配置

| 环境变量 | 默认 / 作用 |
| --- | --- |
| SWM_BIND | `0.0.0.0:18787`；可以自定义地址及端口 |
| SWM_PUBLIC_ORIGIN | 实际 HTTP(S) IP/域名；不设置时自动推导；多网卡推荐显式指定 |
| SWM_ADMIN_TOKEN | 创建分享用连接令牌；未设置时启动时随机生成并在本机控制台显示 |
| SWM_TLS_CERT / SWM_TLS_KEY | 可选，成对提供有效 PEM 文件才启用 HTTPS |
| SWM_SESSION_SECONDS | 默认 0，持续到手动结束/断线；可设 60—604800 秒 |
| SWM_EXTENSION_ID | 可选部署限制；普通 LAN 使用不需要设置 |

服务地址记在扩展 local storage，连接令牌只记在当前浏览器 session storage。需要 HTTPS 时配置成对 PEM，并设置匹配的 https 公开地址；HTTP 仍然是默认。

```powershell
$env:SWM_PUBLIC_ORIGIN = "https://share.example.lan:18787"
$env:SWM_TLS_CERT = "C:\certs\fullchain.pem"
$env:SWM_TLS_KEY = "C:\certs\private-key.pem"
.\target\release\share-my-window.exe
```

## 排障

看到旧批准按钮或文字面板：当前浏览器仍使用 0.1 页面/扩展，先检查 `/health` 的 version，再重载扩展并新建链接。

HTTP 401 通常是重启后扩展仍使用旧连接令牌；403 通常是服务地址与公开地址不一致。`localhost`、`127.0.0.1` 和真实 LAN IP 不混用。

分辨率颠倒或内部黑边：先确认扩展版本为 0.2.1（仅刷新接收网页不会更新捕获代码）。新版在尺寸变化时重建采集轨道而不是拉伸旧画面；鼠标悬停尺寸数字可看页面、采集、解码三层尺寸。Roxy 特定内核仍需实测。Chrome 调试提示条会占据源标签页顶部空间；停止后返回源页面恢复原生布局，不由软件强制激活窗口。

输入法候选窗/特殊编辑器异常：先用 `/test-page` 验证普通输入、多行和富文本，并记录浏览器内核版本、输入法与缩放。跨进程 iframe、复杂网站编辑器和 Windows 候选窗位置不等同于普通输入框。

新标签页不自动加入共享；文件上传暂未实现，会提示但不会结束整个会话。原生浏览器菜单/设置不是被共享网页的一部分。调试器被浏览器释放、用户关闭原标签页时则确实需要结束共享。

## 自动化检查 / 打包

```powershell
node scripts/verify.mjs
node scripts/verify.mjs --browser --lan-http --tab-capture
node scripts/extension-smoke.mjs --lan-http
node scripts/package.mjs
```

无 npm 依赖。浏览器 smoke 使用隔离 Chrome 的真实标签页 `getDisplayMedia` 捕获，通过真实 WebRTC/DataChannel 和生产 PageController 验证直接输入与尺寸同步；不是旧版 canvas 流模拟，也不是完整扩展/Roxy 端到端验收。中文由浏览器原生 composition 事件测试，未操作日常账号或 Windows 输入法 UI。

记录在 `.local/verify-ux-v2-final.log`、`.local/ux-v2-loopback.json`、`.local/ux-v2-lan-http.json` 和 `.local/receiver-ux-v2.png`。测试结束关闭自己的进程和临时配置，不中断正在运行的用户服务。

Release 网络回归可设置 `SWM_TEST_BINARY` 与 `SWM_TEST_SERVER` 为 `target/release/share-my-window.exe` 后运行 `node --test tests/network.test.mjs tests/server.test.mjs`。默认随机端口，不与现有 18787 服务冲突。TLS 测试临时生成证书，不安装到系统。

发布包包含 EXE、扩展、文档、防火墙脚本和 SHA256 清单；同名产物不覆盖。服务仍运行旧进程时，更新完成后需要自行重启才会读取新程序与内嵌页面。

真实扩展回归结果见 `.local/capture-headless.json`、`.local/capture-headless-lan.json`；旧版本失败证据见 `.local/capture-baseline.json`。测试通过四角像素检查避免仅分辨率数字正确而实际内容被裁切。

构建旧 EXE 被占用时可设置 `$env:CARGO_TARGET_DIR = "target/capture-fix"`，打包脚本会从同一构建目录取 EXE，不会误打包仍在运行的旧二进制。
