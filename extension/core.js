// Pure, host-side protocol validation. No browser globals or remote CDP passthrough.
export const EDIT_KEYS = Object.freeze({
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, PageUp: 33, PageDown: 34,
  End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
});
const finite = value => typeof value === 'number' && Number.isFinite(value);
const unit = value => finite(value) && value >= 0 && value <= 1;
const positiveInt = value => Number.isSafeInteger(value) && value > 0;
export function serverOrigin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('服务地址必须是 HTTP(S) origin，不含路径、用户名或参数。');
  }
  if (['0.0.0.0', '[::]'].includes(url.hostname)) {
    throw new Error('0.0.0.0 是监听地址；请填写服务电脑的实际局域网 IP 或域名。');
  }
  if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('局域网共享必须使用可信 HTTPS；HTTP 只允许本机开发。');
  }
  return url.origin;
}
export function pageOrigin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('只支持普通 HTTP(S) 网页。');
  return url.origin;
}
export function sameOrigin(value, origin) {
  try { return pageOrigin(value) === origin; } catch { return false; }
}
export function parseInput(raw) {
  let message;
  try {
    if (typeof raw === 'string' && new TextEncoder().encode(raw).length > 8192) return null;
    message = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch { return null; }
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  const { v, generation, seq, kind } = message;
  if (v !== 1 || !positiveInt(generation) || !positiveInt(seq)) return null;
  let extra;
  switch (kind) {
    case 'pointer':
      extra = ['phase', 'x', 'y', 'buttons', 'clicks'];
      if (!['move', 'down', 'up'].includes(message.phase) || !unit(message.x) || !unit(message.y)
        || ![0, 1].includes(message.buttons) || ![1, 2].includes(message.clicks)) return null;
      if (message.phase === 'down' && message.buttons !== 1 || message.phase === 'up' && message.buttons !== 0) return null;
      break;
    case 'wheel':
      extra = ['x', 'y', 'dx', 'dy'];
      if (!unit(message.x) || !unit(message.y) || !finite(message.dx) || !finite(message.dy)
        || Math.abs(message.dx) > 1500 || Math.abs(message.dy) > 1500) return null;
      break;
    case 'text':
      extra = ['text'];
      if (typeof message.text !== 'string' || message.text.length < 1 || message.text.length > 1024
        || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u.test(message.text)) return null;
      break;
    case 'key':
      extra = ['key', 'phase', 'shift'];
      if (!Object.hasOwn(EDIT_KEYS, message.key) || !['down', 'up'].includes(message.phase) || typeof message.shift !== 'boolean') return null;
      break;
    default: return null;
  }
  const keys = ['v', 'generation', 'seq', 'kind', ...extra];
  if (Object.keys(message).length !== keys.length || Object.keys(message).some(key => !keys.includes(key))) return null;
  return structuredClone(message);
}
export class InputGate {
  constructor(now = () => performance.now()) {
    this.now = now; this.enabled = false; this.generation = 0; this.lastSeq = 0;
    this.tokens = 180; this.lastTime = now();
  }
  setEnabled(enabled) {
    this.enabled = Boolean(enabled); this.generation += 1; this.lastSeq = 0;
    this.tokens = 180; this.lastTime = this.now();
    return this.snapshot();
  }
  snapshot() { return { type: 'gate', enabled: this.enabled, generation: this.generation }; }
  accept(raw) {
    if (!this.enabled) return null;
    const input = parseInput(raw);
    if (!input || input.generation !== this.generation || input.seq <= this.lastSeq) return null;
    const time = this.now();
    this.tokens = Math.min(180, this.tokens + Math.max(0, time - this.lastTime) * 0.12);
    this.lastTime = time;
    if (this.tokens < 1) return null;
    this.tokens -= 1; this.lastSeq = input.seq;
    return input;
  }
  current(input) { return this.enabled && input.generation === this.generation; }
}
export function inputCommand(input, viewport) {
  if (input.kind === 'text') return ['Input.insertText', { text: input.text }];
  if (input.kind === 'key') {
    const params = { type: input.phase === 'up' ? 'keyUp' : 'keyDown', key: input.key, code: input.key,
      windowsVirtualKeyCode: EDIT_KEYS[input.key], modifiers: input.shift ? 8 : 0 };
    if (input.key === 'Enter' && input.phase === 'down') params.text = '\r';
    return ['Input.dispatchKeyEvent', params];
  }
  if (!viewport || !finite(viewport.width) || !finite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) {
    throw new Error('页面视口暂不可用。');
  }
  const point = { x: Math.min(input.x * viewport.width, viewport.width - 0.01), y: Math.min(input.y * viewport.height, viewport.height - 0.01) };
  if (input.kind === 'wheel') return ['Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: input.dx, deltaY: input.dy, modifiers: 0 }];
  return ['Input.dispatchMouseEvent', { type: { move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased' }[input.phase],
    ...point, button: input.phase === 'move' && !input.buttons ? 'none' : 'left', buttons: input.buttons,
    clickCount: input.phase === 'move' ? 0 : input.clicks, modifiers: 0 }];
}
