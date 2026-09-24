# Changelog

## 0.2.1 — 2026-09-24

- Fix width/height transposition in the actual `chrome.tabCapture` pipeline.
- Reopen the original tab stream with explicit capture dimensions and replace the sender track without reloading the page or reconnecting the session.
- Add a real MV3 extension regression covering landscape, portrait, HiDPI, decoded dimensions, all four corner pixels, pointer mapping, and page-state preservation.
- Show page, capture, and decoded dimensions in the existing toolbar tooltip.
- Publish source under MIT, add bilingual entry documentation, contribution guidance, CI, and licensed Windows distribution packaging.

## 0.2.0 — 2026-09-24

- Open sharing links and control immediately, without request forms or approval switches.
- Type directly in the shared interface, including IME composition and plain-text clipboard events.
- Use the entire receiver content area and synchronize page viewport and DPR.
- Continue ordinary in-tab navigation and remove the default fifteen-minute disconnect.

## 0.1.0 — 2026-09-24

- Initial Rust signaling server, Chromium extension, and WebRTC receiver prototype.
- LAN listener on TCP 18787, optional TLS, and a Windows firewall helper.
