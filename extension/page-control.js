import { inputCommand, deviceMetrics } from './core.js';

// This function is evaluated only in the selected page. It samples cursor,
// caret and the user's selection; the receiver never supplies script source.
function inspectPage(point) {
  let doc = document, active = doc.activeElement, dx = 0, dy = 0;
  for (let i = 0; i < 8; i++) {
    if (active?.shadowRoot?.activeElement) { active = active.shadowRoot.activeElement; continue; }
    try {
      if (active?.tagName === 'IFRAME' && active.contentDocument) {
        const box = active.getBoundingClientRect(); dx += box.x; dy += box.y;
        doc = active.contentDocument; active = doc.activeElement; continue;
      }
    } catch {}
    break;
  }
  let selection = '', caret = null;
  const isText = active?.tagName === 'TEXTAREA' || active?.tagName === 'INPUT';
  const editable = Boolean(isText || active?.isContentEditable);
  if (isText && typeof active.selectionStart === 'number') {
    selection = active.value.slice(active.selectionStart, active.selectionEnd);
    const r = active.getBoundingClientRect();
    // Anchoring the local native IME next to the remote field avoids a separate
    // text-submission UI. Contenteditable selections provide a more exact caret.
    caret = { x: r.x + dx + 8, y: r.y + dy + Math.min(r.height, 24), height: 20 };
  } else {
    const s = doc.getSelection(); selection = s?.toString() || '';
    if (editable && s?.rangeCount) {
      const r = s.getRangeAt(0).getBoundingClientRect();
      if (r.height) caret = { x: r.x + dx, y: r.y + dy, height: r.height };
    }
  }
  let target = document.elementFromPoint(point.x, point.y);
  while (target?.shadowRoot?.elementFromPoint) {
    const inner = target.shadowRoot.elementFromPoint(point.x, point.y);
    if (!inner || inner === target) break; target = inner;
  }
  const cursor = target ? getComputedStyle(target).cursor : 'default';
  return { cursor: cursor === 'auto' ? (editable ? 'text' : 'default') : cursor,
    selection: selection.slice(0, 65536), editable, caret };
}

export class PageController {
  constructor(send, emit = async () => {}, alive = () => true) {
    this.send = send; this.emit = emit; this.alive = alive;
    this.keys = new Map(); this.buttons = new Set(); this.point = { x: 0, y: 0 };
    this.viewport = null; this.metricsAt = 0; this.lastSurface = 0; this.resize = null; this.closed = false;
  }
  async initialize() {
    await this.send('Page.enable');
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    await this.send('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {});
    await this.measure();
  }
  async measure() {
    const m = await this.send('Page.getLayoutMetrics');
    const v = m.cssVisualViewport || m.cssLayoutViewport;
    this.viewport = { width: v.clientWidth, height: v.clientHeight };
    this.metricsAt = performance.now(); return this.viewport;
  }
  async fit(input, force = false, repair = false) {
    if (!force && this.resize && ['width', 'height', 'dpr'].every(k => this.resize[k] === input[k])) return;
    const metrics = deviceMetrics(input);
    await this.send('Emulation.setDeviceMetricsOverride', metrics);
    this.metricsOverridden = true;
    this.viewport = { width: metrics.width, height: metrics.height };
    this.metricsAt = performance.now();
    await this.emit({ type: 'viewport', width: metrics.width, height: metrics.height, dpr: metrics.deviceScaleFactor,
      pixelWidth: Math.round(metrics.width * metrics.deviceScaleFactor), pixelHeight: Math.round(metrics.height * metrics.deviceScaleFactor),
      ...(repair ? { repair: true } : {}) });
    this.resize = { width: input.width, height: input.height, dpr: input.dpr };
  }
  async dispatch(input) {
    if (this.closed || !this.alive()) return;
    if (input.kind === 'release') return this.release();
    if (input.kind === 'resize') return this.fit(input, input.repair === true, input.repair === true);
    if (input.kind === 'cut') {
      const surface = await this.surface(true);
      if (surface?.selection) {
        await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, commands: ['deleteBackward'] });
        await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
      }
      return this.surface(true);
    }
    if ((input.kind === 'pointer' || input.kind === 'wheel') && (!this.viewport || performance.now() - this.metricsAt > 1000)) await this.measure();
    if (!this.alive()) return;
    const [method, params] = inputCommand(input, this.viewport);
    if (input.kind === 'key') {
      if (input.phase === 'down') this.keys.set(input.code || input.key, input);
      else this.keys.delete(input.code || input.key);
    }
    if (input.kind === 'pointer') {
      this.point = { x: params.x, y: params.y };
      if (input.phase === 'down') this.buttons.add(input.button);
      if (input.phase === 'up') this.buttons.delete(input.button);
    }
    if (input.kind === 'composition') this.composing = Boolean(input.text);
    if (input.kind === 'text') this.composing = false;
    await this.send(method, params);
    await this.surface(input.kind !== 'pointer' || input.phase !== 'move');
  }
  async surface(force = false) {
    if (this.closed || !this.alive() || !force && performance.now() - this.lastSurface < 90) return;
    this.lastSurface = performance.now();
    try {
      const result = await this.send('Runtime.evaluate', { expression: `(${inspectPage.toString()})(${JSON.stringify(this.point)})`, returnByValue: true });
      const value = result.result?.value;
      if (value && this.alive()) { await this.emit({ type: 'surface', ...value }); return value; }
    } catch { /* Navigation can transiently destroy the execution context. */ }
  }
  async navigated() {
    this.viewport = null;
    if (this.resize) await this.fit(this.resize, true).catch(() => {});
  }
  async paste(validate = () => {}) {
    if (this.closed || !this.alive()) return;
    validate();
    const base = { key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2 };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, commands: ['Paste'] });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await this.surface(true);
  }
  async release() {
    for (const input of this.keys.values()) {
      const [method, params] = inputCommand({ ...input, phase: 'up', repeat: false, modifiers: 0 });
      await this.send(method, params).catch(() => {});
    }
    this.keys.clear();
    for (const button of this.buttons) await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', ...this.point, button: ['left', 'middle', 'right'][button], buttons: 0, clickCount: 1,
    }).catch(() => {});
    this.buttons.clear();
    if (this.composing) await this.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 }).catch(() => {});
    this.composing = false;
  }
  async close() {
    if (this.closed) return;
    this.closed = true; await this.release();
    if (this.resize || this.metricsOverridden) await this.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    await this.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
  }
}
