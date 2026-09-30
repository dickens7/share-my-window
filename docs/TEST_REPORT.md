# 测试记录

## 0.4.0 分享端图片粘贴（开发版，未发布）

2026-09-30：删除 server 的 Windows DIB/OS 剪贴板实现，迁入分享端扩展；新增 clipboardWrite，不申请 clipboardRead、不安装本地助手。既有 Release 未修改。

Windows Chrome 153.0.8010.54 的真实双 tab 场景通过：PNG/JPEG/WebP 经生产 DataChannel 到达后台 A/B，源页面收到 isTrusted=true 的原生 PNG paste 文件，8×8 实际像素分别匹配 A/B，不串台；前台 C 保持选中且内容未变。未阻止默认粘贴，contenteditable 的原生插图在临时 iframe/Blob 清理后仍可显示。监测 offscreen 网络，图片期间无 HTTP POST。

独立 WSL Linux musl 0.4.0 server + Windows 分享端同样通过上述完整双 tab 图片场景。服务在独立 Linux 环境，不访问 Windows 系统剪贴板；没有替换日常服务进程。这验证了跨操作系统职责分离，但不是两台物理机器的网络验收。

完整 `node scripts/verify.mjs --browser --tab-capture --multi-tab --lan-http` 通过，Rust 14 项及原有浏览器输入、重连、横竖/HiDPI、像素/点击、LAN HTTP 均无回归。新增单元回归覆盖完整图片校验、容量预留、关闭清理、内部 jobId、后续输入排队及导航/接收者更换/停止时取消；补充边界用例后的 Node 全量 48 项通过。

复现：`node scripts/extension-smoke.mjs --headed --multi-tab --clipboard`；分离服务使用 SWM_TEST_REMOTE_ORIGIN / SWM_TEST_REMOTE_ADMIN 指向隔离测试服务。Linux Actions 新增 Xvfb 下相同的原生浏览器图片场景，单独于无桌面静态 server 的 chroot 检查。

本地记录：`.local/host-clipboard-first.log`、`.local/host-clipboard-multi-windows.log`、`.local/host-clipboard-cross-linux.log`、`.local/host-clipboard-final-verify.log`、`.local/host-clipboard-node-final.log`。图片端点退役回归在 Windows/Linux 使用同一条 HTTP 410 断言。

未声称原生 Wayland、Ant/Roxy、macOS、复杂网站编辑器、最小化长期运行或其他应用并发修改 OS 剪贴板全部通过。剪贴板仍是分享端全局资源；权限与实现细节见 [HOST_CLIPBOARD.md](HOST_CLIPBOARD.md)。

## 0.3.0 多标签页独立分享

验证日期：2026-09-29 至 2026-09-30。Windows，真实 Chrome 153.0.8010.54；使用临时独立配置与随机端口，不替换日常浏览器配置或正在运行的服务。

- 完整 `node scripts/verify.mjs --browser --tab-capture --multi-tab` 通过：Rust 14 项、Node 39 项、fmt、clippy、JavaScript 语法检查和 diff 检查通过。原有浏览器输入回归 16 组，以及单 tab 的重连、邀请切换、横竖/HiDPI、像素和点击回归继续通过。
- 新增真实双 tab 场景在 headless、headed 及本机 LAN HTTP 地址下通过。A/B 的链接和媒体独立；A=1100×700、B=800×950，分别核对源页面和实际解码尺寸；前台保持 C，通过并行接收端输入和实际视频像素确认 A/B 不串台，C 的文本、尺寸保持不变。
- 接收者 A 刷新时 B 的媒体流不替换；从 C 页列表结束 A 后，A 恢复原生视口，B 保持媒体、链接、视口和输入；关闭 B 只结束 B，最后一份分享释放 offscreen。弹窗测试覆盖当前 tab 作用域、列表定向停止、旧 sessionId 拒绝和重复复制按钮恢复。
- 使用发布包 `dist/share-my-window-0.2.3-windows-x64-87921bf/share-my-window.exe` 在随机端口启动隔离实例，搭配 0.3.0 扩展重新运行双 tab 场景，全部通过。此改造兼容现有 0.2.3 服务，不必为试用多标签分享重启日常服务。
- worker 测试覆盖并发启动只创建一个 offscreen、同 tab 重复启动拒绝、停止中保留占位、延迟 attach 后的取消清理、其他会话存活、全部存储 tab 恢复及旧接收者输入失效。媒体测试覆盖单独 recapture、独立输入路由和完整剪贴板事务顺序。
- 剪贴板并发顺序通过模拟延迟粘贴的测试验证：B 不可在 A 完成页面粘贴前写入；结束的 B 排队图片不再写入。这不是两个实际 Windows 接收端同时粘贴不同图片的端到端验收，也不是系统剪贴板隔离；其他程序和浏览器实例仍可能干扰。

发布前于 2026-09-30 再次执行 `node scripts/verify.mjs --browser --tab-capture --multi-tab --lan-http`，全量检查通过；独立目录 `target/release-v0.3.0` 的 `cargo build --release --locked` 通过。新增发布检查记录为 `.local/release-0.3.0-verify.log` 和 `.local/release-0.3.0-build.log`。

此前执行记录在忽略目录 `.local/verify-multi-tab.log`、`.local/capture-headed-multi.json`、`.local/multi-tab-lan-final.log`、`.local/multi-tab-compat-0.2.3.log`。场景脚本为 `scripts/multi-tab-scenario.mjs`，入口为 `node scripts/extension-smoke.mjs --multi-tab`，可追加 `--headed` 或 `--lan-http`。

本轮未验证两台独立物理机器、多浏览器配置之间的剪贴板竞争、Ant/Roxy 特定内核、最小化长期运行或 32 路视频容量。扩展和服务器的会话数量上限不是已验证的媒体性能承诺。同源账号和存储继续共用。

## 0.2.3 同标签页邀请切换与浏览器 UDP 防火墙排障

日期：2026-09-29。Windows 开发测试环境；Rust/Cargo 1.94、Node 24、Chrome 153，并对 Ant Browser 1.8.0 / Chromium 148 做了现场连接诊断。

- 接收页新增同 origin 的 `hashchange` 邀请切换：同一接收标签页可从 Room A 切换到 Room B，再切回 A；旧 viewer 被正常结束，新 Room 收到 `pending`，sessionStorage 更新到当前邀请且 token 继续从地址栏移除。
- 真实 MV3 扩展 smoke 将 A → B → A 作为回归场景，loopback 与 LAN HTTP 均通过，原有刷新重连、viewer 替换、尺寸/输入/recapture 路径继续通过。
- 现场复现到便携/指纹 Chromium 在 Windows Public 网络上：TCP 18787 和 WebSocket 信令正常，双方都停在“正在连接”，但跨机器 WebRTC UDP 未建立；给实际浏览器 EXE 增加 `Inbound + UDP + LocalSubnet + Public` 规则后，原分享链接恢复连接。
- 防火墙恢复后重新启用 Ant Browser 的 `--disable-non-proxied-udp`，Share My Window 扩展 offscreen 的真实 PeerConnection 仍保持 `connectionState=connected`、`iceConnectionState=connected`，并选择分享机局域网地址的 UDP host candidate。相同策略下普通网页 `RTCPeerConnection({iceServers: []})` 探针不产生 candidate，说明浏览器页面与扩展上下文行为不能简单等同。
- 文档因此明确区分：服务端 TCP 18787 防火墙规则和分享浏览器动态 UDP WebRTC 规则是两件独立事情；`scripts/configure-firewall.ps1` 仍只管理服务 EXE 的 TCP 规则。
- 0.2.3 release gate：Rust 14 项测试、fmt、clippy 全部通过；Node 36 项通过；真实扩展 loopback 与 LAN HTTP、浏览器 LAN HTTP smoke 均通过，且显式使用 0.2.3 隔离构建 EXE，避免误测旧内嵌接收页。

## 0.2.2 重连、视频策略与图片剪贴板

日期：2026-09-29。Windows 开发测试环境；Rust/Cargo 1.94、Node 24、Chrome 153。

- Rust 14 项测试、fmt、clippy 全部通过；Node 36 项测试通过。
- 真实生产 MV3/tabCapture/WebRTC 回归验证：接收页刷新可用原链接重连，新接收端会替换旧接收端，viewer 断开后 host 保持等待状态。
- 四组 landscape/portrait/HiDPI 捕获尺寸继续通过实际解码帧、四角像素、四角点击及 resize 后输入验证。
- LAN HTTP 接收端不依赖 `crypto.randomUUID()`；图片传输 ID 使用 `crypto.getRandomValues()`，对应兼容回归已加入自动测试。
- PNG/JPEG/WebP 使用独立 clipboard DataChannel；本地人工验收确认图片可从接收端粘贴到共享页面。
- WebRTC degradationPreference 可在创建分享时选择 balanced / maintain-framerate / maintain-resolution，host popup 显示实时 FPS、码率、RTT、codec 与 quality limitation reason。

## 0.2.1 捕获尺寸修复

日期：2026-09-24。Windows 开发测试环境；Rust/Cargo 1.94.0、Node 24.14.0、Chrome 153.0.8010.50。

## 原问题与复现

用户横向接收页面收到 948 x 1912 竖向视频，内部另有黑边。新增生产扩展链路回归，以修复前的 0.2.0 扩展运行时稳定失败：接收窗口和原页面均为 1600 x 900，实际 video.videoWidth/videoHeight 却为 900 x 1600。轨道 getSettings 能报告请求尺寸，不能据此证明实际帧正确。

旧的 getDisplayMedia 测试未覆盖 chrome.tabCapture 的真实行为。此次明确使用真实生产 MV3 worker、getMediaStreamId、offscreen/getUserMedia、WebRTC 和接收页，而不是以其他采集 API 代替。

## 修复与结果

尺寸变化时停止旧捕获轨道，以明确 min/max 宽高重新打开原标签页捕获，并用 RTCRtpSender.replaceTrack 保持原连接。不重载网页、不更换登录实例、不移动用户浏览器窗口，不添加控制开关。相同尺寸不重建；轨道替换串行、失败可重试、停止时清理。

| 接收 CSS 尺寸 | DPR | 实际解码帧 |
| --- | --- | --- |
| 1600 x 900 | 1 | 1600 x 900 |
| 800 x 1200 | 1 | 800 x 1200 |
| 1440 x 900 | 2 | 2880 x 1800 |
| 1912 x 948 | 1 | 1912 x 948 |

上述每种尺寸都在接收视频中采样原页面四角的不同颜色标记，排除内部黑边、裁切和颠倒；然后点击接收画面四角，验证源页面收到正确顺序的点击。尺寸切换后仍可直接输入，原文档状态保持。

停止共享后清理媒体并恢复原生布局；Chrome 的调试提示条会影响源标签页可用高度，测试模拟用户返回该标签页后，与同窗口未模拟的标签页比较，另断言整个浏览器窗口边界完全未变。返回标签页是测试动作，生产代码不执行激活/抢焦点操作。

## 执行结果

| 检查 | 结果 |
| --- | --- |
| Rust tests / fmt / clippy | 14 项通过；格式及无警告检查通过 |
| Node tests | 34 项通过，无跳过 |
| 旧 getDisplayMedia 浏览器交互回归 | 16 项检查通过，保留直接输入与 IME 等验证 |
| 真实生产扩展 loopback | 5 组检查通过，包含上表全部四种尺寸及四角像素/点击 |
| 真实生产扩展 LAN HTTP + Release EXE | 6 组检查通过，额外验证非安全上下文 HTTP |
| Release 服务/网络 | 12 项通过，使用随机端口，不打断现有 18787 服务 |
| 0.2.0 对照版本 | 同一新回归按预期失败，实际帧为 900 x 1600 |

## 自动化范围与限制

浏览器均为临时独立 Chrome 配置。复制扩展后仅在临时 manifest 中预授予测试服务地址、生成测试扩展标识，并用 Chrome 的测试扩展调用许可自动触发采集；生产 JavaScript 不修改，不改变用户扩展权限、账号或代理配置。使用 Chrome 的扩展调试 API 完成加载与点击，不关闭网页安全或证书检查。

本次未在用户的 RoxyBrowser 配置中执行自动操作；其内核、指纹设置、真实 Windows IME 候选窗、跨机器链路及复杂网站仍需实际使用反馈。不能把临时 Chrome 验证写成 Roxy 已通过。后台及最小化长期运行未作通用保证。

## 构建与产物

用户旧服务占用原 `target/release/share-my-window.exe`，直接覆盖构建收到 Windows 拒绝访问。因此使用独立 `target/capture-fix/release/share-my-window.exe` 编译 0.2.1；没有终止旧服务。发布脚本从指定 CARGO_TARGET_DIR 复制实际新版，不会把旧占用文件打入包。

升级时关闭旧控制台，将上述新版复制到原路径后启动，再加载 0.2.1 扩展并生成新链接。HTTP、端口 18787、防火墙规则以及无审批/无文字面板的体验不变。

## 复现与记录

`node scripts/verify.mjs --browser --tab-capture`；真实 LAN 扩展链路：`node scripts/extension-smoke.mjs --lan-http`。可用 SWM_TEST_BINARY 指向待验证 EXE；测试总是用随机端口。

日志与截图在忽略目录：`.local/verify-capture-final.log`、`.local/capture-baseline.json`、`.local/capture-headless.json`、`.local/capture-headless-lan.json`、`.local/capture-fixed-headless-lan.png`、`.local/release-capture-regression.log`。产物不包含运行令牌、浏览器配置或测试密钥。
