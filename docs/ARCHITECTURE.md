# 架构：原标签页直接共享（0.2）

本文件以 2026-09-24 的便捷交互改版为准；取代早期人工审批和独立文字提交流程。

## 组件

原标签页 -> 分享端 MV3 扩展 -> WebRTC 视频 / DataChannel -> 全窗口接收页。
Rust Tokio/Axum 服务负责配对信令、连接标识和嵌入的接收端静态资源；默认 HTTP `0.0.0.0:18787`，TLS 可选。浏览器扩展与接收端均为原生 JavaScript ES modules。

扩展 popup 只负责初次服务配置、开始分享、复制链接与结束。worker 绑定原 tabId，offscreen 消费 tabCapture 媒体流并维持连接；PageController 负责页面输入、视口、光标及文本选区反馈。接收端不运行原网站，不导出或迁移原浏览器状态。

## 接入流程

IDLE -> CAPTURING -> WAITING -> CONNECTING -> CONNECTED -> ENDED。

接收者打开带邀请片段的链接便自动加入；offscreen 自动响应现有信令 pending/approve 握手，worker 在媒体通道建立前标记当前连接可输入。协议握手不是用户审批，没有观看/控制分级和额外开关。

默认 expiresAt=0，即没有按时长结束。用户显式设置 SWM_SESSION_SECONDS 时才采用有限期限。停止、关闭原标签页、调试器脱离或网络断开清理连接。旧会话的排队输入不能在下一会话执行，失焦会释放按键，但不会要求用户重新启用控制。

## 画面与尺寸

接收端 ResizeObserver 观察整个窗口内容区，DPR 变化也会重新协商。通过控制通道发送 CSS width/height 与 DPR；PageController 使用 Emulation.setDeviceMetricsOverride 更新原页面布局及物理渲染尺度。不会调用 Browser.setWindowBounds、Page.bringToFront、SendInput，也不重新加载原页面。

0.2.1 的 offscreen 在实际尺寸变化时结束旧捕获轨道，由 worker 获取原 tabId 的新 streamId，以 minWidth=maxWidth、minHeight=maxHeight 的明确物理尺寸重新 getUserMedia，再通过 sender.replaceTrack 保留现有 PeerConnection/DataChannel。相同尺寸不重建，操作串行并处理结束/取消；不刷新页面、不重新登录。旧版理想尺寸 applyConstraints 路径在真实 tabCapture 中会报告正确 settings 却输出宽高颠倒的帧，因此不再采用。sender 使用 detail 内容提示、maintain-resolution、scaleResolutionDownBy=1 与最高 60fps 提示。帧率/编码结果最终受浏览器、页面变化和网络影响，并非保证恒定 60fps。原页面视口结束时通过 clearDeviceMetricsOverride 恢复。

视频使用 object-fit:contain。在捕获变化尚未到达时保持比例且不裁切，坐标按实际视频矩形换算；完成同步后画面比例与接收窗口一致。很大的画布保持 CSS 几何不变，但设备缩放最多按 8K 单边/32M 像素渲染面限制。实际采集分辨率回传并显示在浮动条。

## 直接输入

接收端在画面点击点附近放置没有可见边框、文本和光标的原生输入接收器，以承接浏览器与操作系统 IME 的正常事件。这不是让用户另填一个框：用户只点击远端网页里的输入位置。

keydown/keyup 传递页面按键与 modifiers；普通 beforeinput/input 传递最终字符；compositionupdate 通过 Input.imeSetComposition 实时更新原页面组合文本，compositionend 通过 Input.insertText 完成提交，并去重后续 input。粘贴由本机 paste 的 text/plain 产生，按 Unicode 边界分段，不读取分享者系统剪贴板。原页面选择文本经固定脚本反馈，供接收端 copy/cut 事件使用。

鼠标三键、拖动和滚轮携带按钮状态、修饰键与归一化坐标。仅合并连续的移动/尺寸消息，不越过点击或文字。CSS 视口查询缓存避免每个鼠标移动都等待额外 CDP 往返。窗口失焦与结束时统一释放按键，避免卡住鼠标或 Ctrl。

## 导航与原生界面

同一标签页的同站/跨站导航继续共享，重置视口缓存并保留控制。取消了 Fetch 文档拦截和导航撤权。其他新标签页不自动接管；原窗口不关闭。网页 alert/confirm/prompt 转发至接收页，回答后继续。文件选择暂提示未支持远端上传，不停止整个共享。

固定 Runtime.evaluate 只用于读取当前原页面的光标、焦点、选区和光标位置；接收者不能提交任意 CDP 命令。上述实现不是网站业务权限分割产品。开发与发布验证不接触日常账号配置。

## 兼容性与证据

保留 getDisplayMedia 输入回归，同时新增真实 MV3 扩展的 chrome.tabCapture -> offscreen -> WebRTC 回归。测试接收视频的四角颜色与点击、横竖/DPR切换、直接输入和结束恢复；旧版本在同一回归中稳定失败。自动化只修改临时副本 manifest 的测试主机授权和生成的扩展标识，生产 JavaScript 不打补丁。RoxyBrowser、两台机器网络以及 Windows 原生输入法候选窗/前台焦点仍需分别验收。

## 接口依据

- Chrome tabCapture: https://developer.chrome.com/docs/extensions/reference/api/tabCapture
- Chrome debugger: https://developer.chrome.com/docs/extensions/reference/api/debugger
- CDP Emulation: https://chromedevtools.github.io/devtools-protocol/tot/Emulation/
- CDP Input: https://chromedevtools.github.io/devtools-protocol/tot/Input/
- Input Events Level 2: https://www.w3.org/TR/input-events-2/
- WebRTC: https://www.w3.org/TR/webrtc/
