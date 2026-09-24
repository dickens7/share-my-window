# 运行与验收手册

本版本为开发原型。先在无真实账号的测试页验收，再决定是否用于可信账号与可信接收者。完整扩展链路、原生 Windows 焦点及双机局域网仍是待人工验收项，参见 TEST_REPORT.md。

## 1. 默认局域网 HTTP 启动

在项目根目录运行 `.\target\release\share-my-window.exe`；发布包中运行 `.\share-my-window.exe`。不需要证书，也不必设置环境变量。默认监听 `0.0.0.0:18787`，终端显示实际访问地址和房主令牌。

公开地址优先采用 `SWM_PUBLIC_ORIGIN`。未指定时，具体 IP 监听直接推导；通配监听通过系统路由选出的本机 IP 推导。探测只做 UDP connect/local_addr，不发送应用数据，也不依赖远端响应。多个网卡、VPN 或无默认路由时，请自行指定接收者可达的实际地址：

```powershell
$env:SWM_PUBLIC_ORIGIN = "http://192.168.1.20:18787" # 换成分享电脑的实际局域网 IP
.\target\release\share-my-window.exe
```

扩展、接收端和邀请必须使用同一个 origin；不要将 `0.0.0.0`、其他网卡地址或 localhost 混用。先在终端显示地址后加 `/test-page` 验证。

旧终端可能保留上一版配置。回到新默认模式可执行：

```powershell
Remove-Item Env:SWM_TLS_CERT, Env:SWM_TLS_KEY, Env:SWM_PUBLIC_ORIGIN, Env:SWM_BIND -ErrorAction SilentlyContinue
.\target\release\share-my-window.exe
```

这只清理当前 PowerShell 进程中的环境变量，不改系统配置。HTTP 会显示非阻断提示：页面、信令及访问令牌没有传输加密，只用于自己信任的网络。保留账号操作的全部原有授权限制。

### 可选：只在本机开发测试

在 PowerShell 中：

```powershell
cd C:\Users\longyuan\workspace\share-my-window
$env:SWM_BIND = "127.0.0.1:18787"
$env:SWM_PUBLIC_ORIGIN = "http://127.0.0.1:18787"
Remove-Item Env:SWM_TLS_CERT, Env:SWM_TLS_KEY -ErrorAction SilentlyContinue
cargo run --locked
```

程序默认监听 `0.0.0.0:18787`（所有 IPv4 网卡）；上面的本机测试命令显式改回 loopback HTTP。终端显示一次 `Owner setup token`；这是创建邀请的房主管理令牌，不是发给接收者的邀请。不要把终端截图、管理令牌或房主令牌发给接收者。关闭进程会结束会话；再次启动未配置固定令牌时会重新生成。

打开 `http://127.0.0.1:18787/test-page`。这是项目自带的计数、文本、滚动与导航测试页，不包含真实账号。

在 Chrome 打开 `chrome://extensions`，启用开发者模式，选择“加载已解压的扩展程序”，目录为项目的 `extension`。固定工具栏扩展图标。浏览器会提示调试/捕获权限，这些提示是预期行为，不要隐藏或绕过。

## 2. 完整操作顺序

1. 保持待共享页面已经打开。在该标签页点击扩展图标。填写终端显示的实际服务 origin（仅本机测试时为 `http://127.0.0.1:18787`）和房主配置令牌，点击“共享这个原标签页”，批准连接本机服务的主机权限。
2. 等待邀请出现。复制邀请，在**另一个标签页/窗口**打开；不要用邀请替换被共享原标签页。本机自测可以在同一电脑打开两个窗口，但不能替代双机验收。
3. 接收者填写显示名并点击“请求接入”。分享者再次打开扩展面板，确认自报显示名对应可信联系人，点击“批准观看”。此时接收者仍不能控制。
4. 分享者单独点击“授予页面控制”。接收者再勾选“接管页面输入”，点击视频中的页面位置后操作。左键、滚轮、少量编辑键可用；Ctrl/Alt/Meta/F 功能键不转发。
5. 中文输入：先点击远端输入框，再在接收页面的“远程文字输入”中使用本机输入法组词，点击“发送文字”。这不是远端输入法候选窗同步。切出接收窗口会关闭本地输入开关，需要重新勾选。
6. 分享者可以撤销控制但保留观看，或立即结束整个共享。已发送到网站并执行的操作无法回滚，已显示给对方的内容也无法收回。

关闭扩展 popup 不会主动结束共享。WAIT 表示等待接入，ASK 表示待批准，VIEW 表示观看，CTRL 表示允许控制。邀请只有一次成功加入机会；一端断开后不自动恢复，应重新创建邀请。默认从房间创建起 15 分钟到期。

## 3. 局域网部署与可选 HTTPS

`127.0.0.1` 始终指各电脑自己，不能发给另一台电脑作为服务地址。局域网默认支持 HTTP/WS，只需可达的实际 IP/域名和防火墙规则；不要求证书。开启下面的可选 HTTPS 时，证书必须匹配服务名称并被浏览器信任。

### 可选：启用 TLS

示例仅展示可选加密模式；证书和名称需替换成自己已准备并信任的配置：

```powershell
$env:SWM_BIND = "0.0.0.0:18787" # 默认值，可省略；也可改为指定网卡 IP/其他端口
$env:SWM_PUBLIC_ORIGIN = "https://share.example.lan:18787"
$env:SWM_TLS_CERT = "C:\certs\fullchain.pem"
$env:SWM_TLS_KEY = "C:\certs\private-key.pem"
.\target\release\share-my-window.exe
```

源码目录使用 `.\target\release\share-my-window.exe`；发布包根目录使用 `.\share-my-window.exe`。浏览器必须能验证证书链与主机名。不要使用忽略证书错误的启动参数、关闭安全检查或把私钥发送给接收者。服务启动本身不会安装证书、注册系统服务或静默修改防火墙。防火墙由下方的独立脚本显式配置；不能通过关闭整个防火墙排障。

也可在可信反向代理后运行 loopback HTTP 服务。此时设置 `SWM_PUBLIC_ORIGIN` 为代理的 HTTPS origin，并确保代理支持 WebSocket、保留匹配的 Host/Origin、禁用敏感请求日志。应用校验 Host，随意改 Host 会得到 403。信令服务/反向代理是受信任组件，不是任意第三方都可替换的匿名中继。

第一版不配置公共 STUN/TURN。相同局域网中的网络隔离、跨 VLAN、企业策略或 WebRTC 限制仍可能阻止直连，25 秒协商超时会结束共享。当前不提供自动 TURN 回退。

### Windows 防火墙

从项目根目录或发布包根目录，在**管理员 PowerShell** 中执行：

```powershell
.\scripts\configure-firewall.ps1 -WhatIf # 预览，不写入规则，也不要求管理员
.\scripts\configure-firewall.ps1         # 默认 TCP 18787，本地子网
```

脚本自动选择发布包根目录的 EXE，或源码目录的 `target\release\share-my-window.exe`。规则限制为该 EXE 的完整路径 + TCP 端口 + `LocalSubnet`，涵盖 Domain/Private/Public（许多 Windows 局域网连接被标成 Public），但不会对所有远端 IP 放开端口，也不会修改网络类别或全局防火墙开关。

重复执行会更新同一规则，不产生重复项。规则名称包含端口和程序路径摘要，因此换端口或移动 EXE 后，需要为新位置执行脚本，并使用旧路径与旧端口的 `-Remove` 撤销旧规则。程序本身无需管理员权限常驻运行。

```powershell
# 自定义端口/程序位置，必须与实际 SWM_BIND 配置一致
.\scripts\configure-firewall.ps1 -Port 23456 -ProgramPath "C:\Apps\ShareMyWindow\share-my-window.exe"
# 仅指定子网（跨 VLAN 等场景由管理员明确指定，不自动扩大）
.\scripts\configure-firewall.ps1 -RemoteAddress "192.168.1.0/24"
# 撤销默认位置与默认端口的规则
.\scripts\configure-firewall.ps1 -Remove
```

若脚本被执行策略阻止，可仅为本次进程使用 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\configure-firewall.ps1`；不要修改系统全局执行策略。非管理员会得到明确错误；需要用户通过正常“以管理员身份运行”/UAC 授权，不绕过 Windows 权限。

该规则覆盖 HTTP/WS 或 HTTPS/WSS 配对服务，不把 WebRTC 视频改为 TCP 18787 中转，也不修改 Chrome 的 UDP 规则。页面能打开但媒体未连接时，仍须单独检查浏览器策略、对等连接与网络隔离；不应通过放开全部 UDP 端口解决。规则存在也不等于已经通过双机联通验收，企业集中策略仍可能阻止连接。

官方规则参数参考：[New-NetFirewallRule](https://learn.microsoft.com/en-us/powershell/module/netsecurity/new-netfirewallrule)；[Windows Firewall 命令行管理](https://learn.microsoft.com/en-us/windows/security/operating-system-security/network-security/windows-firewall/configure-with-command-line)。

## 4. 配置参考

| 环境变量 | 默认/作用 |
| --- | --- |
| SWM_BIND | `0.0.0.0:18787`；可覆盖网卡与端口；默认 HTTP，无强制 TLS |
| SWM_PUBLIC_ORIGIN | 可选的实际 HTTP(S) IP/域名（含端口）；默认由具体监听 IP 或系统路由推导；多网卡/VPN 可显式覆盖；禁止通配地址 |
| SWM_ADMIN_TOKEN | 未提供则生成并仅在本地终端显示；设置后不打印；32—512 个无空白 ASCII 字符，必须自行选择足够随机的值 |
| SWM_TLS_CERT / SWM_TLS_KEY | 可选；都不提供即 HTTP；启用 TLS 必须成对提供有效 PEM，错误不降级 |
| SWM_EXTENSION_ID | 可选，限制房主浏览器的扩展 ID；从 chrome://extensions 复制 |
| SWM_SESSION_SECONDS | 60—3600 秒，默认 900；创建房间即开始计时 |

扩展仅持久化服务地址；房主配置令牌保存在 Chrome 扩展 session storage，不写入项目文件或邀请。截图和控制台仍可能泄漏手动显示的令牌，应视为敏感信息。

## 5. 排障

- **仍然提示 Listener requires TLS / 强制 HTTPS**：正在使用旧 EXE 或旧扩展。换用本次新版 EXE，并在 chrome://extensions 重新加载扩展；本版已允许 LAN HTTP。
- **自动地址为 VPN/虚拟网卡，或无法确定 LAN 地址**：设置 `SWM_PUBLIC_ORIGIN=http://接收者可达的实际IP:18787`，重启后重新创建邀请。
- **证书配置错误**：仅设置一个 TLS 变量仍会报错；改用 HTTP 时清理当前终端的两个 TLS 变量和旧 HTTPS origin。
- **旧端口或邀请无法连接**：扩展会保留用户已保存的地址，不会擅自改写；手动更新到实际服务的 `:18787`。监听地址 `0.0.0.0` 不能填入扩展或发给接收者。
- **防火墙提示 Administrator permission**：使用管理员 PowerShell 执行独立脚本。不要以为普通终端生成了脚本就代表规则已写入。

- **HTTP 401**：房主配置令牌错误，或服务重启后令牌变化。访客不能用房主令牌代替邀请，反之亦然。
- **HTTP 403**：完整 origin/Host 不匹配，或设置了错误的 SWM_EXTENSION_ID。`localhost` 与 `127.0.0.1` 是不同 origin，不要混用。
- **无法连接 HTTPS/WSS**：先在同一浏览器访问服务首页验证证书和网络；不要跳过证书验证。
- **捕获失败**：只支持普通 HTTP(S) 标签页；Chrome 内部页、商店页、受保护页面或策略禁用场景不在第一版支持承诺内。先用 `/test-page`。
- **调试器脱离/DevTools 冲突**：共享会结束。关闭该标签页的开发者工具后重新授权，不自动抢占其他调试连接。
- **文字或坐标不正确**：先验证普通输入框、浏览器 100% 缩放与无 OOPIF 的测试页，再分别记录 DPI、跨进程 iframe、Canvas、页面缩放差异。
- **文件选择、新窗口、跨站导航后结束**：这是保守边界处理；新页面不自动接管。新窗口/原生界面出现前后是否影响本机焦点仍需人工测试，不能声称已完全阻止所有系统界面。

## 6. 开发检查和打包

```powershell
node scripts/verify.mjs
node scripts/verify.mjs --browser
node scripts/browser-smoke.mjs --lan-http
node scripts/package.mjs
```

网络测试通常使用随机空闲端口。要专门验证 EXE 默认 `0.0.0.0:18787`（需确保该端口空闲），可执行：

```powershell
$env:SWM_TEST_BINARY = (Resolve-Path .\target\release\share-my-window.exe).Path
$env:SWM_TEST_DEFAULT_BIND = "1"
node --test tests/network.test.mjs
Remove-Item Env:SWM_TEST_BINARY, Env:SWM_TEST_DEFAULT_BIND
```

HTTP 回归不配置证书或公开地址，通过系统路由推导的非 loopback IP 验证 HTTP/WS 和审批权限。无可用路由的隔离 CI 环境需具备测试用路由才能运行此项。

TLS 回归使用 Git for Windows 自带的 OpenSSL 或 `SWM_TEST_OPENSSL` 指定的路径，生成临时测试证书，不写入系统信任库。缺少 OpenSSL 时该项会明确跳过，不应据此声称 TLS 已验证。

Node 脚本不依赖 npm 包。普通检查包含 Rust 测试、clippy、格式、JavaScript 语法与 Node 自动化测试（包含高端口/TLS 配置与防火墙脚本预览）。`--browser` 额外在**独立临时配置目录**启动 headless Chrome，检查真实 WebRTC 和页面 CDP，不连接日常浏览器。可通过 `SWM_TEST_BROWSER` 指定测试浏览器可执行文件。

浏览器测试输出在忽略的 `.local/browser-smoke-report.json` 与 `.local/receiver-smoke.png`；脚本结束会停止自己创建的服务/浏览器并删除临时浏览器配置。`--lan-http` 单独运行同套检查，访问非 loopback HTTP 并断言 `isSecureContext=false`，结果另存带 `-lan-http` 后缀的报告/截图。未使用忽略证书、禁用网页安全或将 HTTP 标为安全 origin 的浏览器参数；不代表完整扩展捕获或双机已验收。报告中的 document.hasFocus 不是 Windows GetForegroundWindow 或真实键鼠隔离证据。

打包脚本生成带 Git 短提交号的 `dist` 目录和 ZIP，内含服务 EXE、未打包扩展、文档、构建信息及 SHA256 文件校验清单。静态接收页面嵌入服务 EXE，接收端不必安装扩展。打包脚本不覆盖已存在的同名产物；需要重新打包时先自行保留或删除旧的同名产物。
