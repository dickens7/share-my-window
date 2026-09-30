# 图片粘贴：分享端职责（0.4.0）

## 数据与执行位置

接收者主动粘贴图片 → WebRTC clipboard DataChannel → 分享电脑的扩展 → 分享电脑本地剪贴板 → 原 tab 的原生 Paste。

Rust server 只提供网页、房间、鉴权和配对信令。不接收图片内容，不调用操作系统剪贴板，不要求桌面环境。Linux musl server 可在无桌面的独立服务器运行；图片粘贴是否可用由分享端浏览器决定。无需安装 Native Messaging 助手或把 server 部署在分享电脑上。

## 原生粘贴，不是伪造页面事件

`extension/host-clipboard.js` 将接收的 PNG/JPEG/WebP 解码、限制尺寸并重新编码为 PNG。在扩展 offscreen 中加载本地 ImageDocument，通过 Chromium 的原生图像复制路径写入 PNG 和 HTML，再由 worker 向已绑定的 tab 发送 CDP Paste。目标网页收到原生 paste 事件；不向网页注入 ClipboardEvent，也不要求网站添加适配脚本。

offscreen 无法获得焦点，因此不通过激活标签页来满足 Async Clipboard 的焦点要求。此处使用 Chromium ImageDocument 的 `execCommand('copy')` 路径；这是有明确浏览器依赖的兼容实现，不是通用 Web 标准承诺。浏览器不支持或权限被拒绝时报告操作失败，不回退到信令服务写剪贴板，不强制切换 tab，不静默伪造成功。

图片 HTML 使用自包含 PNG data URL，避免富文本编辑器选择 HTML 时引用已经撤销的扩展 blob URL。临时 ImageDocument、Blob URL 在操作完成或失败后释放。offscreen 内不使用可能等待绘制而挂起的 `img.decode()`，采用加载事件及实际图片尺寸校验。

## 权限和边界

新增 `clipboardWrite` 权限，仅在收到用户主动粘贴的图片后写入；不申请 `clipboardRead`，不读取或上传用户原剪贴板，不持续同步，也不恢复原剪贴板内容。粘贴会覆盖分享电脑的系统剪贴板，弹窗中明确提示。

同一个扩展实例串行处理完整“写入 → 指定 tab 原生粘贴”事务。worker 的对应 tab 输入队列在该事务完成前不执行后续输入；其他 tab 的普通操作不阻塞。写入前和粘贴前校验内部 jobId、分享会话、接收者代次与源页面导航代次。停止、接收者替换或主文档导航会取消尚未执行的旧操作。已交给网页的原生事件不能撤回。

每张源图片和转换后的 PNG 均最多 16 MiB，解码后最多 16M 像素，二进制分块最多 64 KiB。每个接收者仅允许一张在途/待粘贴图片，扩展内总接收字节预留最多 64 MiB，未完成传输 15 秒超时。大图片不经 runtime 消息复制到 worker，仅传内部事务身份。

这不是 tab 级系统剪贴板隔离。其他应用、浏览器实例、扩展或用户自己的复制操作仍可修改系统剪贴板；网站账号、Cookie、同源存储也仍共用。不能承诺所有编辑器都会接受图片：不支持图片的纯文本输入框不会因此变成图片上传框。

## 升级

0.4.0 扩展可配合现有 inputProtocol=2 / sessionProtocol=1 的服务（包括 0.3.0 Linux/Windows server），图片处理无需服务端新接口。先结束旧分享，重新加载新扩展并确认 clipboardWrite 权限，创建新链接；仅刷新接收页不会更新分享端代码。

0.4.0 server 删除 Windows DIB/原生剪贴板实现。旧 `/api/rooms/{id}/clipboard` 只保留 HTTP 410 `clipboard-moved-to-host` 升级提示，不执行任何桌面操作。旧扩展配新 server 的图片粘贴需升级扩展；既有 0.3.0 Release 文件和标签不会自动改变。

## 回归入口

```bash
node scripts/verify.mjs
node scripts/extension-smoke.mjs --headed --multi-tab --clipboard
# Linux 有桌面会话或使用 Xvfb（测试浏览器而不是为 server 安装桌面）：
xvfb-run -a node scripts/extension-smoke.mjs --headed --multi-tab --clipboard
```

浏览器场景生成独立的 A/B 图片，经生产 DataChannel 后检查源页面 `isTrusted=true`、PNG 文件、实际解码像素、原生 contenteditable 插图，以及资源释放后的图片可用性。C 保持选中且内容不变，监测 offscreen 网络确保没有图片 HTTP POST。接收端的测试粘贴事件仅用于模拟输入夹具，不用于向源页面伪造成功。

`SWM_TEST_REMOTE_ORIGIN` 和 `SWM_TEST_REMOTE_ADMIN` 可让上述浏览器测试连接已经隔离启动的测试 server；未设置时使用随机端口启动独立服务。不得填写真实账号/日常服务令牌作为公开测试夹具。Linux Actions 对带有新扩展模块的源码执行 Xvfb 原生图片回归，旧 tag 补包不强制使用不存在的新模块。

Windows、Linux X11、原生 Wayland、Ant/Roxy 和其他内核必须分别报告实际验收结果；Xvfb 通过不等于所有 Wayland 合成器或指纹浏览器均已验证。两台物理机器的网络、复杂编辑器、长期后台/最小化运行仍是独立验收范围。具体结果见 [测试报告](TEST_REPORT.md)。

## 实现依据

- Chrome offscreen： https://developer.chrome.com/docs/extensions/reference/api/offscreen
- Chromium ImageDocument 原生复制路径（`ClipboardCommands::ExecuteCopy`）： https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/core/editing/commands/clipboard_commands.cc
- CDP Input 编辑命令： https://chromedevtools.github.io/devtools-protocol/tot/Input/#method-dispatchKeyEvent
