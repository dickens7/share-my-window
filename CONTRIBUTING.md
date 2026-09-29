# Contributing / 贡献指南

Issues and pull requests are welcome. Chinese and English are both fine.

## Development

Use Windows, Rust with `rustfmt` and `clippy`, Node.js 22 or later, and a current Chromium browser. The recorded release tests used Rust 1.94, Node 24, and Chrome 153. No npm packages or frontend build step are needed.

```powershell
cargo build --locked
node scripts/verify.mjs
node scripts/verify.mjs --browser --tab-capture --multi-tab
```

`verify` runs Rust tests, formatting, Clippy, JavaScript syntax checks, and Node tests. Browser checks create temporary, isolated profiles and fixture pages. They do not use your ordinary browser profile. Set `SWM_TEST_BROWSER` to the Chromium executable when auto-detection does not match your installation. The test scripts currently target Windows.

## Changes and regression coverage

Keep the product flow simple: start sharing, send the link, open it, and type directly. Add a regression test for behavior changes. Capture changes should check decoded video dimensions, visible corner pixels, and pointer coordinates; track settings alone are not enough.

For browser reports, include the browser/kernel version, Share My Window version on both sides, source and receiver sizes, display scaling/DPR, reproduction steps, and expected versus actual behavior. Use the bundled `/test-page` when possible. Do not attach connection tokens, account pages, or browser profiles.

## Building a distributable

```powershell
node scripts/package.mjs
```

The ZIP includes the executable, unpacked extension, documentation, project license, third-party notices, and SHA256 file checksums. Stop a server running from the build destination first, or use another `CARGO_TARGET_DIR`; Windows locks running executables.

Source changes are contributed under the project's [MIT license](LICENSE). The maintained Git history records contributors and their changes.
