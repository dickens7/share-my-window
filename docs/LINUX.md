# Linux static server / Linux 静态服务端

目标：`x86_64-unknown-linux-musl`（Linux x86_64 / amd64），不是 ARM64。
这是 server-only 包：内含独立可执行文件、内嵌接收网页、许可证、构建信息和校验清单；Linux 服务器无需安装浏览器、Node.js、Rust、glibc 或 OpenSSL 动态库。仍需兼容的 Linux 内核、网络和操作系统随机数；不是其他操作系统通用程序。

## 下载与启动

在 GitHub Release 的 Assets 中选择 `share-my-window-<version>-linux-x86_64-musl-<commit>.tar.gz` 及同名 `.sha256`。不要下载 Windows ZIP 来运行 Linux 服务。构建产物也可从 Actions 的 `linux-x86_64-musl` artifact 下载。

```bash
# 示例为 v0.3.0；其他版本请使用实际下载的完整文件名。
archive=share-my-window-0.3.0-linux-x86_64-musl-b23bdf7.tar.gz
sha256sum -c "$archive.sha256"
tar -xzf "$archive"
cd "${archive%.tar.gz}"
sha256sum -c SHA256SUMS.txt
export SWM_BIND=0.0.0.0:18787
export SWM_PUBLIC_ORIGIN=http://192.168.1.20:18787 # 替换为双方可访问的服务器 IP/域名
./share-my-window
```

默认 HTTP；控制台显示连接令牌。分享电脑仍需加载相同版本的 Chromium 扩展，在扩展中填写 Linux 服务地址和控制台令牌。接收者只需浏览器。A/B 分别创建链接，C 不分享，原有多标签页行为不变。停止前台服务使用 Ctrl+C。

Linux 服务器可以与分享电脑分开部署，但它只提供网页和信令，不转发视频，也不提供 TURN。跨 NAT/隔离网络中，仅能访问服务器不代表浏览器之间的 WebRTC 一定可达。按部署范围放行服务器 TCP 18787；媒体仍使用分享浏览器的 UDP。不要运行 Windows 防火墙脚本，也不要为排障关闭整个防火墙。

**0.4.0 起图片粘贴在分享端扩展内完成，与 server 的操作系统无关。** 新扩展通过 DataChannel 收到图片后，在分享电脑本地写入并向指定 tab 执行原生粘贴；不向 server 上传图片，也不需要 server 安装桌面环境或本地助手。0.3.0 旧扩展仍依赖 Windows 服务剪贴板，必须更新分享端扩展而不只是更换 Linux server。新扩展兼容 0.3.0 服务协议；0.4.0 server 的旧图片端点仅返回 HTTP 410 升级提示。详见 [分享端图片粘贴](HOST_CLIPBOARD.md)。

HTTP 不加密网页和信令，只用于可信网络。需要 TLS 时设置 `SWM_TLS_CERT`、`SWM_TLS_KEY` 和匹配的 HTTPS `SWM_PUBLIC_ORIGIN`；PEM 文件由部署者提供。TLS 使用已编入程序的 rustls/ring，不需要系统 OpenSSL 动态库。连接令牌至少 32 个 ASCII 非空白字符，可用 `SWM_ADMIN_TOKEN` 显式设置；不要写进仓库或公开日志。

## 从源码静态构建（Ubuntu / Debian x86_64 或 WSL）

构建机需要 Rust、Node.js 22+、Git、tar 和 musl 工具；运行机不需要这些构建工具。

```bash
sudo apt-get update
sudo apt-get install -y --no-install-recommends build-essential musl-tools binutils
rustup target add x86_64-unknown-linux-musl
node scripts/package-linux.mjs
# 对生成的具体归档执行验收；非 root 用户需要 sudo -n 权限以建立测试 chroot。
node scripts/test-linux-package.mjs dist/share-my-window-0.3.0-linux-x86_64-musl-b23bdf7.tar.gz
```

文件名包含实际源码提交号；工作区不干净时加 `-working`，不能作为正式 Release 附件。`CARGO_TARGET_DIR` 可指定构建输出目录。脚本强制 musl 链接并检查最终 ELF 无 `PT_INTERP` 和 `DT_NEEDED`；静态 PIE 中存在 `PT_DYNAMIC` 本身不视为动态依赖。归档保留执行权限；`BUILD-INFO.json` 记录源码与打包工具各自提交、版本和目标。

## GitHub Actions

`CI`：每次 main 推送、Pull Request 或手动运行，保留 Windows 检查，并运行 Linux musl 编译、Rust/Node/HTTP/WS/TLS 回归、静态 ELF 检查及空 chroot 启动验收。包含新图片模块的源码另在 Linux Xvfb 中执行分享端浏览器的真实图片粘贴回归（不影响无桌面 server 的运行要求）。通过后上传 `linux-x86_64-musl` artifact（tar.gz + sha256，保留 30 天）。普通 CI 不写入 Release。

`Linux static server`：可单独手动构建。`source-ref` 留空构建当前 workflow 提交，也可填写 `refs/tags/v0.3.0`；只上传 Actions artifact，不发布。

`Publish Linux server`：发布新的 GitHub Release 时运行；也可在 main 上手动运行并填写已有 tag（例如 `v0.3.0`），给旧版本补 Linux 包。使用新构建工具检出并编译 tag 指向的原始源码，不移动 tag、不替换原 Windows 包。只有全部构建与测试通过、版本/tag/提交一致时才取得 Release 写权限并上传；同名附件不同哈希则拒绝覆盖。

已发布的旧 tag 不包含新 workflow，因此首次补包应在 main 上手动运行 `Publish Linux server`，不能假设旧 Release 会自动重新触发。

## English summary

A server-only, statically linked **Linux x86_64 / amd64 musl** build, with embedded receiver assets. Extract the tar.gz, verify its SHA256 and run `./share-my-window`; configure `SWM_PUBLIC_ORIGIN` to the address reachable by both browsers. No browser, Rust/Node runtime, glibc or OpenSSL shared library is needed on the server. Chromium sharing still happens on the host computer. From extension 0.4.0, image paste runs locally in the sharing browser via the DataChannel, with no image HTTP upload and no server desktop dependency. The old 0.3.0 extension must be updated; server 0.4.0 returns HTTP 410 on the retired clipboard endpoint. A remote Linux signaling server is not a TURN/media relay. Use a trusted LAN or configure TLS. ARM64 and universal kernel/distribution compatibility are not claimed by this build.
