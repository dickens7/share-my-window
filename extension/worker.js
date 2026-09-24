import { InputGate, inputCommand, serverOrigin, pageOrigin, sameOrigin, EDIT_KEYS } from './core.js';

let current = null, starting = false, stopping = null;
let lastReason = '尚未开始共享。';
const popupUrl = chrome.runtime.getURL('popup.html');
const engineUrl = chrome.runtime.getURL('offscreen.html');
const cdp = (session, method, params = {}) => chrome.debugger.sendCommand({ tabId: session.tabId }, method, params);
const engine = async (session, command, data = {}) => {
  const response = await chrome.runtime.sendMessage({ target: 'offscreen', sessionId: session.id, command, ...data });
  if (!response?.ok) throw new Error(response?.error || '媒体引擎不可用。');
  return response.value;
};
const alive = session => { if (current !== session) throw new Error('共享已结束。'); };
async function recover() {
  // Never resurrect an authorization grant after worker/browser restarts.
  const saved = await chrome.storage.session.get('activeTabId');
  if (Number.isInteger(saved.activeTabId)) {
    await chrome.debugger.detach({ tabId: saved.activeTabId }).catch(() => {});
    await chrome.storage.session.remove('activeTabId');
  }
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length) await chrome.offscreen.closeDocument().catch(() => {});
}
const ready = recover();
function view() {
  if (!current) return { active: false, busy: starting || Boolean(stopping), reason: lastReason };
  const s = current;
  return { active: true, busy: starting, tabId: s.tabId, title: s.title, origin: s.origin, status: s.status,
    pendingName: s.pendingName, approved: s.approved, control: s.gate.enabled,
    invite: s.room ? `${s.server}/#room=${s.room.room}&token=${s.room.viewerToken}` : '', expiresAt: s.room?.expiresAt };
}
async function badge(text) {
  await chrome.action.setBadgeText({ text }).catch(() => {});
}
async function start(message) {
  if (current || starting || stopping) throw new Error('已有共享或清理正在进行。');
  if (!Number.isInteger(message.tabId)) throw new Error('没有可共享的标签页。');
  const server = serverOrigin(message.server);
  const admin = message.admin;
  if (typeof admin !== 'string' || admin.length < 32 || admin.length > 512) throw new Error('请填写服务控制台中的房主配置令牌。');
  starting = true;
  let s;
  try {
    const tab = await chrome.tabs.get(message.tabId);
    s = { id: crypto.randomUUID(), tabId: tab.id, title: tab.title || '共享标签页', origin: pageOrigin(tab.url), server,
      gate: new InputGate(), status: 'starting', pendingName: null, approved: false, room: null, attached: false,
      controlRevision: 0, queue: [], drain: null, keys: new Map(), mouseDown: false, lastPoint: { x: 0, y: 0 } };
    current = s;
    await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA', 'WEB_RTC'],
      justification: 'Keep an explicitly shared tab capture and WebRTC connection alive without moving focus.' });
    alive(s);
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: s.tabId });
    await engine(s, 'capture', { streamId });
    alive(s);
    await chrome.storage.session.set({ activeTabId: s.tabId });
    await chrome.debugger.attach({ tabId: s.tabId }, '1.3');
    s.attached = true; alive(s);
    await cdp(s, 'Page.enable');
    const { frameTree } = await cdp(s, 'Page.getFrameTree');
    s.frameId = frameTree.frame.id;
    if (!sameOrigin(frameTree.frame.url, s.origin)) throw new Error('准备共享时页面已改变，请重新开始。');
    await cdp(s, 'Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Request' }] });
    await cdp(s, 'Page.setInterceptFileChooserDialog', { enabled: true });
    alive(s);
    const response = await fetch(server + '/api/rooms', { method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { Authorization: `Bearer ${admin}` }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`创建邀请失败（HTTP ${response.status}），请检查服务地址和房主令牌。`);
    const room = await response.json();
    if (room.publicOrigin !== server || !['room', 'hostToken', 'viewerToken'].every(key => /^[a-f0-9]{64}$/.test(room[key]))
      || !Number.isFinite(room.expiresAt) || room.expiresAt <= Date.now()) throw new Error('服务返回了无效的邀请。');
    s.room = room; alive(s);
    await engine(s, 'connect', { server, room });
    alive(s);
    if (s.status === 'starting') s.status = 'waiting';
    lastReason = '';
    s.expiry = setTimeout(() => void stop('授权已到期。'), Math.max(1, room.expiresAt - Date.now()));
    await badge('WAIT');
    return view();
  } catch (error) {
    if (s && current === s) await stop(error.message);
    else if (s) { if (stopping) await stopping; await cleanupSession(s); }
    lastReason = error.message;
    throw error;
  } finally { starting = false; }
}
async function releaseInput(s) {
  if (!s.attached) return;
  for (const [key, shift] of s.keys) {
    await cdp(s, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: EDIT_KEYS[key], modifiers: shift ? 8 : 0 }).catch(() => {});
  }
  s.keys.clear();
  if (s.mouseDown) {
    await cdp(s, 'Input.cancelDragging').catch(() => {});
    await cdp(s, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...s.lastPoint, button: 'left', buttons: 0, clickCount: 1 }).catch(() => {});
    s.mouseDown = false;
  }
}
async function setControl(enabled) {
  const s = current;
  if (!s || !s.approved) throw new Error('接收者尚未获得观看批准。');
  // Revoke synchronously BEFORE awaiting IPC or in-flight command cleanup.
  const revision = ++s.controlRevision;
  const gate = s.gate.setEnabled(false);
  s.queue.length = 0;
  await engine(s, 'gate', { gate }).catch(() => {});
  if (s.drain) await s.drain;
  await releaseInput(s);
  alive(s);
  if (revision !== s.controlRevision) return view();
  if (enabled) {
    const tab = await chrome.tabs.get(s.tabId);
    if (!sameOrigin(tab.url, s.origin)) throw new Error('页面已离开授权站点。');
    alive(s);
    if (revision !== s.controlRevision) return view();
    await engine(s, 'gate', { gate: s.gate.setEnabled(true) });
  }
  s.status = s.gate.enabled ? 'controlling' : 'viewing';
  await badge(s.gate.enabled ? 'CTRL' : 'VIEW');
  return view();
}
function enqueue(raw) {
  const s = current;
  if (!s?.approved) return;
  const input = s.gate.accept(raw);
  if (!input) return;
  if (s.queue.length >= 64) { void stop('输入队列过载，已结束共享。'); return; }
  s.queue.push(input);
  if (!s.drain) {
    s.drain = drain(s).catch(error => { if (current === s) void stop(`远程操作失败：${error.message}`); })
      .finally(() => { s.drain = null; });
  }
}
async function drain(s) {
  while (s.queue.length && current === s) {
    const input = s.queue.shift();
    if (!s.gate.current(input)) continue;
    let viewport;
    if (input.kind === 'pointer' || input.kind === 'wheel') {
      const metrics = await cdp(s, 'Page.getLayoutMetrics');
      const v = metrics.cssVisualViewport || metrics.cssLayoutViewport;
      viewport = { width: v.clientWidth, height: v.clientHeight };
    }
    if (current !== s || !s.gate.current(input)) continue;
    const [method, params] = inputCommand(input, viewport);
    if (input.kind === 'key') {
      if (input.phase === 'down') s.keys.set(input.key, input.shift); else s.keys.delete(input.key);
    }
    if (input.kind === 'pointer') { s.mouseDown = Boolean(input.buttons); s.lastPoint = { x: params.x, y: params.y }; }
    await cdp(s, method, params);
  }
}
function stop(reason = '分享者已结束共享。') {
  if (stopping) return stopping;
  const s = current;
  current = null; lastReason = reason;
  if (!s) return Promise.resolve();
  s.gate.setEnabled(false); s.queue.length = 0; clearTimeout(s.expiry);
  stopping = cleanupSession(s, reason).finally(() => { stopping = null; });
  return stopping;
}
async function cleanupSession(s, reason = lastReason) {
    // Close outgoing media before debugger cleanup. No automatic reconnection.
    await engine(s, 'stop', { reason }).catch(() => {});
    if (s.drain) await s.drain;
    await releaseInput(s);
    if (s.attached) {
      await cdp(s, 'Fetch.disable').catch(() => {});
      await cdp(s, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
      await chrome.debugger.detach({ tabId: s.tabId }).catch(() => {});
    }
    if (s.room) await fetch(s.server + '/api/rooms/' + s.room.room, { method: 'DELETE', credentials: 'omit',
      headers: { Authorization: `Bearer ${s.room.hostToken}` }, signal: AbortSignal.timeout(3000) }).catch(() => {});
    await chrome.offscreen.closeDocument().catch(() => {});
    await chrome.storage.session.remove('activeTabId');
    await badge('');
}
async function handle(message, sender) {
  await ready;
  if (sender.id !== chrome.runtime.id) throw new Error('拒绝外部调用。');
  if (sender.url === engineUrl) {
    if (message.command === 'heartbeat') return { alive: current?.id === message.sessionId };
    const s = current;
    if (!s || s.id !== message.sessionId) return null;
    switch (message.command) {
      case 'input': enqueue(message.raw); break;
      case 'pending': s.pendingName = String(message.name).slice(0, 64); s.status = 'pending'; await badge('ASK'); break;
      case 'approved': s.approved = true; s.pendingName = null; s.status = 'viewing'; await badge('VIEW'); break;
      case 'ended': void stop(message.reason || '连接已结束。'); break;
      case 'connected': s.status = s.gate.enabled ? 'controlling' : 'viewing'; break;
      default: throw new Error('未知媒体事件。');
    }
    return null;
  }
  if (sender.url !== popupUrl) throw new Error('只有扩展控制面板可更改授权。');
  switch (message.command) {
    case 'status': return view();
    case 'start': return start(message);
    case 'approve':
      if (!current?.pendingName) throw new Error('没有等待批准的接收者。');
      await engine(current, 'approve'); return view();
    case 'grant': return setControl(true);
    case 'revoke': return setControl(false);
    case 'stop': await stop(); return view();
    case 'reject': await stop('分享者拒绝了接入。'); return view();
    default: throw new Error('未知命令。');
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== 'worker') return;
  handle(message, sender).then(value => reply({ ok: true, value }), error => reply({ ok: false, error: error.message }));
  return true;
});
chrome.debugger.onDetach.addListener(source => { if (current?.tabId === source.tabId) void stop('调试连接已脱离，共享已停止。'); });
chrome.tabs.onRemoved.addListener(tabId => { if (current?.tabId === tabId) void stop('原标签页已关闭。'); });
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (current?.tabId === tabId && change.url && !sameOrigin(change.url, current.origin)) void stop('页面离开授权站点，已结束共享。');
});
chrome.debugger.onEvent.addListener((source, method, params) => {
  const s = current;
  if (!s || source.tabId !== s.tabId || source.sessionId) return;
  void (async () => {
    if (method === 'Fetch.requestPaused') {
      if (params.frameId === s.frameId && !sameOrigin(params.request.url, s.origin)) {
        s.gate.setEnabled(false); s.queue.length = 0;
        await cdp(s, 'Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
        await stop('跨站导航已拦截，共享已结束。');
      } else await cdp(s, 'Fetch.continueRequest', { requestId: params.requestId });
    } else if (method === 'Page.frameNavigated' && !params.frame.parentId) {
      if (!sameOrigin(params.frame.url, s.origin)) await stop('页面离开授权站点，已结束共享。');
      else { s.frameId = params.frame.id; if (s.approved) await setControl(false); }
    } else if (method === 'Page.fileChooserOpened') {
      await stop('文件选择需要分享者在本机处理，共享已停止。');
    } else if (method === 'Page.javascriptDialogOpening') {
      await cdp(s, 'Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
      await stop('网页弹窗需要分享者处理，共享已停止。');
    } else if (method === 'Page.windowOpen') {
      await stop('网页尝试打开新窗口，共享已停止；新窗口不会被接管。');
    }
  })().catch(error => { if (current === s) void stop(`页面边界检查失败：${error.message}`); });
});
