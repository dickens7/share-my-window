import { InputGate, degradationPreference, serverOrigin, pageOrigin } from './core.js';
import { PageController } from './page-control.js';

let current = null, starting = false, stopping = null, lastReason = '';
const popupUrl = chrome.runtime.getURL('popup.html');
const engineUrl = chrome.runtime.getURL('offscreen.html');
const cdp = (s, method, params = {}) => chrome.debugger.sendCommand({ tabId: s.tabId }, method, params);
const engine = async (s, command, extra = {}) => {
  const response = await chrome.runtime.sendMessage({ target: 'offscreen', sessionId: s.id, command, ...extra });
  if (!response?.ok) throw new Error(response?.error || '媒体引擎不可用。'); return response.value;
};
const alive = s => { if (current !== s) throw new Error('共享已结束。'); };
const badge = text => chrome.action.setBadgeText({ text }).catch(() => {});
async function recover() {
  const saved = await chrome.storage.session.get('activeTabId');
  if (Number.isInteger(saved.activeTabId)) {
    await chrome.debugger.sendCommand({ tabId: saved.activeTabId }, 'Emulation.clearDeviceMetricsOverride').catch(() => {});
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
    degradationPreference: s.degradationPreference, stats: s.stats || null,
    invite: s.room ? `${s.server}/#room=${s.room.room}&token=${s.room.viewerToken}` : '' };
}
async function start(message) {
  if (current || starting || stopping) throw new Error('已有共享正在运行或清理。');
  if (!Number.isInteger(message.tabId)) throw new Error('没有可共享的标签页。');
  const server = serverOrigin(message.server), admin = message.admin;
  if (typeof admin !== 'string' || admin.length < 32 || admin.length > 512) throw new Error('请填写服务控制台中的连接令牌。');
  starting = true; let s;
  try {
    const tab = await chrome.tabs.get(message.tabId);
    s = { id: crypto.randomUUID(), tabId: tab.id, title: tab.title || '共享标签页', origin: pageOrigin(tab.url), server,
      degradationPreference: degradationPreference(message.degradationPreference || 'balanced'),
      gate: new InputGate(), status: 'starting', room: null, attached: false, queue: [], drain: null, stats: null };
    current = s;
    await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA', 'WEB_RTC', 'BLOBS'],
      justification: 'Share the original tab and decode explicitly pasted clipboard images.' });
    alive(s);
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: s.tabId });
    await engine(s, 'capture', { streamId, width: tab.width, height: tab.height, degradationPreference: s.degradationPreference }); alive(s);
    await chrome.storage.session.set({ activeTabId: s.tabId });
    await chrome.debugger.attach({ tabId: s.tabId }, '1.3'); s.attached = true; alive(s);
    s.page = new PageController((method, params) => cdp(s, method, params), async payload => {
      if (current !== s) return;
      await engine(s, payload.type === 'viewport' ? 'resize' : 'feedback', { payload });
    }, () => current === s);
    await s.page.initialize(); alive(s);
    let response;
    try {
      response = await fetch(server + '/api/rooms', { method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { Authorization: `Bearer ${admin}` }, signal: AbortSignal.timeout(8000) });
    } catch { throw new Error(`无法连接 ${server}。请确认服务已启动、浏览器代理已对该 IP 直连。`); }
    if (!response.ok) throw new Error(`连接服务失败（HTTP ${response.status}），请检查地址与连接令牌。`);
    const room = await response.json();
    if (room.publicOrigin !== server || !['room', 'hostToken', 'viewerToken'].every(key => /^[a-f0-9]{64}$/.test(room[key]))
      || !Number.isFinite(room.expiresAt) || room.expiresAt < 0 || room.expiresAt > 0 && room.expiresAt <= Date.now()) throw new Error('服务返回了无效的分享链接。');
    s.room = room; alive(s);
    if (room.inputProtocol !== 2 || room.sessionProtocol !== 1) {
      throw new Error('服务端版本过旧，请升级并重启 share-my-window 服务后再分享。');
    }
    await engine(s, 'connect', { server, room }); alive(s);
    if (s.status === 'starting') s.status = 'waiting'; lastReason = '';
    if (room.expiresAt) s.expiry = setTimeout(() => void stop('共享已结束。'), room.expiresAt - Date.now());
    await badge(s.status === 'waiting' ? 'ON' : 'LIVE'); return view();
  } catch (error) {
    if (s && current === s) await stop(error.message);
    else if (s) { if (stopping) await stopping; await cleanup(s); }
    lastReason = error.message; throw error;
  } finally { starting = false; }
}
function enqueue(raw) {
  const s = current; if (!s) return;
  const input = s.gate.accept(raw); if (!input) return;
  // Coalesce only consecutive transient updates; never reorder clicks/typing.
  const last = s.queue.at(-1);
  if (last && (input.kind === 'resize' && last.kind === 'resize' || input.kind === 'pointer' && input.phase === 'move' && last.kind === 'pointer' && last.phase === 'move')) s.queue[s.queue.length - 1] = input;
  else s.queue.push(input);
  if (s.queue.length > 1024) { void stop('输入连接积压，请重新连接。'); return; }
  if (!s.drain) s.drain = drain(s).finally(() => { s.drain = null; });
}
async function drain(s) {
  while (current === s && s.queue.length) {
    const input = s.queue.shift(); if (!s.gate.current(input)) continue;
    try { await s.page.dispatch(input); }
    catch (error) {
      if (current === s) await engine(s, 'feedback', { payload: { type: 'notice', text: `页面暂时无法执行该操作：${error.message}` } }).catch(() => {});
    }
  }
}
function stop(reason = '共享已结束。') {
  if (stopping) return stopping;
  const s = current; current = null; lastReason = reason;
  if (!s) return Promise.resolve();
  s.gate.setEnabled(false); s.queue.length = 0; clearTimeout(s.expiry);
  stopping = cleanup(s, reason).finally(() => { stopping = null; }); return stopping;
}
async function cleanup(s, reason = lastReason) {
  await engine(s, 'stop', { reason }).catch(() => {});
  if (s.drain) await s.drain;
  await s.page?.close().catch(() => {});
  if (s.attached) await chrome.debugger.detach({ tabId: s.tabId }).catch(() => {});
  if (s.room) await fetch(s.server + '/api/rooms/' + s.room.room, { method: 'DELETE', credentials: 'omit',
    headers: { Authorization: `Bearer ${s.room.hostToken}` }, signal: AbortSignal.timeout(3000) }).catch(() => {});
  await chrome.offscreen.closeDocument().catch(() => {});
  await chrome.storage.session.remove('activeTabId'); await badge('');
}
async function handle(message, sender) {
  await ready;
  if (sender.id !== chrome.runtime.id) throw new Error('无效的扩展消息。');
  if (sender.url === engineUrl) {
    if (message.command === 'heartbeat') return { alive: current?.id === message.sessionId };
    const s = current; if (!s || s.id !== message.sessionId) return null;
    switch (message.command) {
      case 'capture-id': return chrome.tabCapture.getMediaStreamId({ targetTabId: s.tabId });
      case 'input': enqueue(message.raw); break;
      case 'pending':
        s.status = 'connecting'; s.stats = null;
        await engine(s, 'gate', { gate: s.gate.setEnabled(false) }); break;
      case 'approved':
        // Sharing the link is the only user decision. A reconnect gets a new
        // generation so queued input from the replaced viewer cannot replay.
        s.status = 'connecting'; await engine(s, 'gate', { gate: s.gate.setEnabled(true) }); break;
      case 'connected': s.status = 'connected'; await badge('LIVE'); break;
      case 'waiting':
        s.status = 'waiting'; s.stats = null;
        await engine(s, 'gate', { gate: s.gate.setEnabled(false) }); await badge('ON'); break;
      case 'stats': s.stats = message.stats || null; break;
      case 'clipboard-paste': await s.page.paste(); break;
      case 'ended': void stop(message.reason || '连接已结束。'); break;
      default: throw new Error('未知媒体消息。');
    }
    return null;
  }
  if (sender.url !== popupUrl) throw new Error('无效的控制面板消息。');
  switch (message.command) {
    case 'status': return view();
    case 'start': return start(message);
    case 'stop': await stop(); return view();
    default: throw new Error('未知命令。');
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== 'worker') return;
  handle(message, sender).then(value => reply({ ok: true, value }), error => reply({ ok: false, error: error.message })); return true;
});
chrome.debugger.onDetach.addListener(source => { if (current?.tabId === source.tabId) void stop('页面调试连接已关闭。'); });
chrome.tabs.onRemoved.addListener(tabId => { if (current?.tabId === tabId) void stop('原标签页已关闭。'); });
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (current?.tabId !== tabId) return;
  if (change.title) current.title = change.title;
  if (change.url) { try { current.origin = pageOrigin(change.url); } catch {} }
});
chrome.debugger.onEvent.addListener((source, method, params) => {
  const s = current; if (!s || source.tabId !== s.tabId || source.sessionId) return;
  void (async () => {
    if (method === 'Page.frameNavigated' && !params.frame.parentId) await s.page.navigated();
    else if (method === 'Page.javascriptDialogOpening') await engine(s, 'feedback', { payload: {
      type: 'dialog', dialogType: params.type, message: params.message, defaultPrompt: params.defaultPrompt || '',
    } });
    else if (method === 'Page.fileChooserOpened') await engine(s, 'feedback', { payload: { type: 'notice', text: '当前版本尚未实现远端文件上传，其他操作可继续。' } });
    // Normal in-tab navigation and window.open no longer revoke or stop sharing.
  })().catch(() => {});
});
