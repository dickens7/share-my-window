# 架构：多标签页独立共享（0.4）

0.3.0 在原标签页直接共享的基础上增加多会话；保留无人工审批、直接输入与自动视口同步。

## 组件

原标签页 -> 分享端 MV3 扩展 -> WebRTC 视频 / DataChannel -> 全窗口接收页。
Rust Tokio/Axum 服务负责配对信令、连接标识、嵌入的接收端静态资源，不承担任何系统剪贴板操作；默认 HTTP `0.0.0.0:18787`，TLS 可选。视频媒体仍然只走 WebRTC 点对点，不经 Rust 转发。浏览器扩展与接收端均为原生 JavaScript ES modules。

扩展 popup 默认管理当前 tabId，并列出所有正在分享的页面，提供逐页复制链接和结束操作。worker 用 tabId 索引会话、用 sessionId 路由媒体消息；每个会话独立持有 InputGate、输入队列、PageController、Room 和诊断状态。接收端不运行原网站，不导出或迁移原浏览器状态。

同一扩展复用一个 offscreen 文档，文档内按 sessionId 管理多路 tabCapture、WebSocket、RTCPeerConnection 和 DataChannel。停止 A 只回收 A 的资源；最后一个会话清理完成后才关闭文档。文档创建/关闭和 activeTabIds 存储分别串行化，避免并发启动或取消误伤其他 tab。启动中的 tab 在异步清理完成前仍保留占位；旧 popup 的 sessionId 不能结束该 tab 的新分享。

storage.session 保存 activeTabIds，并兼容旧单页字段。worker 重启后清除各原页面的视口/焦点/文件选择覆盖、脱离调试器并关闭孤立媒体文档，不自动恢复旧授权。重新分享必须由用户点击开始。

## 接入流程

IDLE -> CAPTURING -> WAITING -> CONNECTING -> CONNECTED -> ENDED。

接收者打开带邀请片段的链接便自动加入；offscreen 自动响应现有信令 pending/approve 握手，worker 在媒体通道建立前标记当前连接可输入。协议握手不是用户审批，没有观看/控制分级和额外开关。

默认 expiresAt=0，即没有按时长结束。用户显式设置 SWM_SESSION_SECONDS 时才采用有限期限。Room 与当前 viewer 的 PeerConnection 分离：viewer 刷新、离开或断线只清理当前 Peer，分享继续等待；同一链接的新 viewer 会替换旧 viewer。停止分享、关闭原标签页、host 调试器脱离或 host 信令断开才清理整个 Room。每次重连都会切换输入 generation，旧连接排队输入不能在新连接执行。

## 画面与尺寸

接收端 ResizeObserver 观察整个窗口内容区，DPR 变化也会重新协商。通过控制通道发送 CSS width/height 与 DPR；PageController 使用 Emulation.setDeviceMetricsOverride 更新原页面布局及物理渲染尺度。不会调用 Browser.setWindowBounds、Page.bringToFront、SendInput，也不重新加载原页面。

0.2.1 的 offscreen 在实际尺寸变化时结束旧捕获轨道，由 worker 获取原 tabId 的新 streamId，以 minWidth=maxWidth、minHeight=maxHeight 的明确物理尺寸重新 getUserMedia，再通过 sender.replaceTrack 保留现有 PeerConnection/DataChannel。相同尺寸不重建，操作串行并处理结束/取消；接收窗口 resize 额外做短暂 debounce，减少拖动过程中的连续重采集。sender 使用 detail 内容提示、scaleResolutionDownBy=1 与最高 60fps 提示；开始分享时可选 balanced、maintain-framerate 或 maintain-resolution。连接建立后定期读取 WebRTC stats，在 popup 显示发送 FPS、码率、RTT、codec 和 qualityLimitationReason，供后续 codec/码率调优。

视频使用 object-fit:contain。在捕获变化尚未到达时保持比例且不裁切，坐标按实际视频矩形换算；完成同步后画面比例与接收窗口一致。很大的画布保持 CSS 几何不变，但设备缩放最多按 8K 单边/32M 像素渲染面限制。实际采集分辨率回传并显示在浮动条。

## 直接输入

接收端在画面点击点附近放置没有可见边框、文本和光标的原生输入接收器，以承接浏览器与操作系统 IME 的正常事件。这不是让用户另填一个框：用户只点击远端网页里的输入位置。

keydown/keyup 传递页面按键与 modifiers；普通 beforeinput/input 传递最终字符；compositionupdate 通过 Input.imeSetComposition 实时更新原页面组合文本，compositionend 通过 Input.insertText 完成提交，并去重后续 input。纯文本粘贴继续直接使用 Input.insertText。PNG/JPEG/WebP 图片通过独立 clipboard DataChannel 到达分享端，由 offscreen 解码并重新编码为 PNG，使用本地 ImageDocument 原生复制写入分享端剪贴板，随后 PageController 对绑定 tab 执行原生 Paste。HTML 同时使用自包含 PNG data URL，避免资源清理后富文本图片失效。server 不接收图片或写剪贴板。这样大图片不会阻塞 control DataChannel，也不需要扩展申请系统剪贴板读取权限。当前不会读取或恢复分享电脑原来的剪贴板内容。

鼠标三键、拖动和滚轮携带按钮状态、修饰键与归一化坐标。仅合并连续的移动/尺寸消息，不越过点击或文字。CSS 视口查询缓存避免每个鼠标移动都等待额外 CDP 往返。窗口失焦与结束时统一释放按键，避免卡住鼠标或 Ctrl。

0.4.0 的 offscreen 在同一扩展实例内串行执行完整图片事务：解码、写入本机剪贴板、指定页面完成粘贴。worker 输入队列以内部 jobId 排队，事务期间阻止同 tab 后续输入。每次写入和粘贴前检查媒体身份、接收者代次、InputGate 和主文档导航代次，取消已结束、被替换或导航后的排队工作。锁不覆盖其他应用、浏览器配置或扩展实例；它们仍能覆盖 OS 剪贴板。共享账号、Cookie 和同源存储不因按 tab 分会话而隔离。

## 导航与原生界面

同一标签页的同站/跨站导航继续共享，重置视口缓存并保留控制。取消了 Fetch 文档拦截和导航撤权。其他新标签页不自动接管；原窗口不关闭。网页 alert/confirm/prompt 转发至接收页，回答后继续。文件选择暂提示未支持远端上传，不停止整个共享。

固定 Runtime.evaluate 只用于读取当前原页面的光标、焦点、选区和光标位置；接收者不能提交任意 CDP 命令。上述实现不是网站业务权限分割产品。开发与发布验证不接触日常账号配置。

## 兼容性与证据

保留 getDisplayMedia 输入回归，同时使用真实 MV3 扩展覆盖 chrome.tabCapture -> offscreen -> WebRTC、刷新重连、同链接替换旧 viewer、横竖/DPR 切换、直接输入和结束恢复。Windows 图片剪贴板还使用一次性 headed Chrome profile 验证真实系统剪贴板与页面 paste 事件；headless Chrome 不执行这一类 OS Clipboard Paste，因此无界面单元回归覆盖图片传输、容量限制、事务身份和取消。Linux Actions 使用 Xvfb 验证真实原生 PNG/JPEG/WebP 粘贴、像素与富文本插图。具体结果与兼容边界见 HOST_CLIPBOARD.md 和 TEST_REPORT.md。自动化只修改临时副本 manifest 的测试主机授权和生成的扩展标识，生产 JavaScript 不打补丁。RoxyBrowser、两台机器网络以及 Windows 原生输入法候选窗仍需分别验收。

## 接口依据

- Chrome tabCapture: https://developer.chrome.com/docs/extensions/reference/api/tabCapture
- Chrome debugger: https://developer.chrome.com/docs/extensions/reference/api/debugger
- CDP Emulation: https://chromedevtools.github.io/devtools-protocol/tot/Emulation/
- CDP Input: https://chromedevtools.github.io/devtools-protocol/tot/Input/
- Input Events Level 2: https://www.w3.org/TR/input-events-2/
- WebRTC: https://www.w3.org/TR/webrtc/
