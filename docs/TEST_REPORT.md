# 0.2 已执行测试与验收范围

日期：2026-09-24。设备：Windows DESKTOP-4L9V2ID。工具链：Rust/Cargo 1.94.0、Node 24.14.0；隔离浏览器 Chrome 153.0.8010.50。

## 执行结果

| 项目 | 结果 | 范围 |
| --- | --- | --- |
| Rust tests | 14 项通过 | 服务 7 项 + 网络配置 7 项，默认 expiresAt=0 |
| fmt / clippy -D warnings / JS 语法 | 通过 | 所有源码与脚本 |
| Node tests | 31 项通过 | 输入 9、接收纯函数 4、worker 2、offscreen 1、服务 7、网络 5、防火墙脚本 3 |
| 真实 Chrome loopback smoke | 16 个检查通过 | 真实标签页捕获、WebRTC、直接输入、自动尺寸与恢复 |
| 真实 Chrome LAN HTTP smoke | 17 个检查通过 | 同上，加 isSecureContext=false 验证，不依赖 HTTPS |
| Windows release build | 通过 | 0.2.0 原生 EXE，内嵌新版接收页 |
| Release 回归 | 12 项网络/服务 + 17 个 LAN 浏览器检查通过 | 同一套输入/尺寸场景针对最终 Release EXE 再次执行 |

网络/HTTP 回归使用自己的随机端口，未替换或中止用户测试会话。防火墙未修改。生产 offscreen 模拟测试验证自动连接握手、即刻可输入、捕获尺寸更新、编码 detail 提示与媒体关闭；worker 模拟测试验证跨站导航不结束、不需授权开关、结束清理，以及新扩展连接旧 EXE 时显示明确版本提示。

## 实际解码分辨率

以下不是 CSS 拉伸测量，而是接收 video.videoWidth/videoHeight。测试先改变接收端窗口，再断言原页面 innerWidth/innerHeight/devicePixelRatio 与真实视频像素都跟随。

| 接收窗口 CSS 尺寸 | DPR | 实际解码视频像素 |
| --- | --- | --- |
| 1200 × 800 | 1 | 1200 × 800 |
| 800 × 1000 | 1.5 | 1200 × 1500 |
| 1440 × 900 | 2 | 2880 × 1800 |

全窗口视频容器的左上角为 (0,0)，宽高等于接收窗口，无旧版标题/卡片/输入面板占用空间。恢复原视口时 Chromium 在清除 HiDPI 后的奇数边长可有 1 CSS 像素取整差异，因此恢复断言容许 2 像素；不会继续留在模拟视口尺寸。

## 真实浏览器交互检查

打开链接自动发起连接，不填写名字或点击申请；通道就绪即可输入。测试 DOM 中不存在旧版 #control、#send-text、#text、#name 等控制/文字面板。

用接收端真正的点击事件操作源页面计数按钮，点击视频里的输入框直接键入英文。向接收浏览器发送原生 composition 事件，先组合 ni，再选择「你好」，最后源页面恰好得到一次「你好」，不是重复提交。另验证 Ctrl+A、Backspace、多行 Enter、富文本 contenteditable、失焦后继续输入、Unicode/emoji 粘贴与源选区复制事件。

源页面的原有 document 状态和测试 Cookie 保持，未刷新或重新登录。结束时清理视频和页面指标覆盖，生产 PageController 未调用 Page.bringToFront、Page.navigate、Page.reload 或 Browser.setWindowBounds。

## 必须区分的证据

此轮浏览器测试使用 **真实 getDisplayMedia 标签页画面**，不是旧版 canvas.captureStream。完整链路包含真实 Rust 服务、WebRTC、接收端 DOM/Input Events 和生产 PageController。测试使用浏览器自带的按标题选取测试标签页参数，不采集其他窗口，也不访问日常账号。

测试并未安装真实生产扩展，chrome.tabCapture/offscreen API 接入由独立 mock 验证；因此不能把本结果等同于 RoxyBrowser 的完整扩展链路。中文事件由 Chrome 的原生输入事件路径产生，但尚未操作真实 Windows 输入法候选窗 UI。复制/粘贴验证使用页面 ClipboardEvent，未读取用户系统剪贴板。

## 仍需按环境实测

RoxyBrowser 的实际内核、扩展捕获尺寸更新与中文输入法候选窗；两台独立电脑的连接；Windows 前台焦点与真实鼠标是否始终不受网站行为影响；遮挡/最小化/多显示器；复杂跨进程 iframe 与特定网站编辑器。

新标签页不会自动接管，远端文件上传、音频和浏览器原生菜单仍未实现。鼠标三键与拖动消息的映射有单元测试，普通页面点击已有真实链路验证；具体网站拖放组件与原生菜单不得据此宣称全部通过。

## 复现与记录

运行 `node scripts/verify.mjs --browser --lan-http`。日志在 `.local/verify-ux-v2-final.log`；结构化结果在 `.local/ux-v2-loopback.json` 与 `.local/ux-v2-lan-http.json`，截图为 `.local/receiver-ux-v2.png`。临时浏览器配置在退出时删除。

开发截图是接收页面显示的真实原标签页，只有网页内容填满窗口；自动隐藏的顶栏不占布局空间。包内的文档记录结果，不包含测试 Cookie、真实账号、浏览器配置或运行令牌。
