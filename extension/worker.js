import { InputGate, degradationPreference, serverOrigin, pageOrigin } from './core.js';
import { PageController } from './page-control.js';

// One reservation per tab, retained until all asynchronous cleanup has finished.
const sessions = new Map(), tabs = new Map(), reasons = new Map();
const popupUrl = chrome.runtime.getURL('popup.html');
const engineUrl = chrome.runtime.getURL('offscreen.html');
const live = s => Boolean(s && !s.ended && sessions.get(s.id) === s);
const alive = s => { if (!live(s)) throw new Error('共享已结束。'); };
const cdp = (s, method, params = {}) => chrome.debugger.sendCommand({ tabId: s.tabId }, method, params);
const badge = (tabId, text) => chrome.action.setBadgeText({ tabId, text }).catch(() => {});
const engine = async (s, command, extra = {}) => {
  const response = await chrome.runtime.sendMessage({ target: 'offscreen', sessionId: s.id, command, ...extra });
  if (!response?.ok) throw new Error(response?.error || '媒体引擎不可用。'); return response.value;
};
let documentOpen = false, documentChain = Promise.resolve(), storageChain = Promise.resolve();
function documentOperation(operation) {
  const task = documentChain.catch(() => {}).then(operation); documentChain = task; return task;
}
function ensureDocument() {
  return documentOperation(async () => {
    if (documentOpen) return;
    await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA', 'WEB_RTC', 'BLOBS', 'CLIPBOARD', 'IFRAME_SCRIPTING'],
      justification: 'Maintain independent shared tabs and decode explicitly pasted clipboard images.' });
    documentOpen = true;
  });
}
function persist() {
  const task = storageChain.catch(() => {}).then(() => chrome.storage.session.set({ activeTabIds: [...tabs.keys()] }));
  storageChain = task; return task;
}
async function recover() {
  const [saved, legacy] = await Promise.all([chrome.storage.session.get('activeTabIds'), chrome.storage.session.get('activeTabId')]);
  const ids = new Set([...(Array.isArray(saved.activeTabIds) ? saved.activeTabIds : []), legacy.activeTabId].filter(Number.isInteger));
  for (const tabId of ids) {
    for (const [method, params] of [['Emulation.clearDeviceMetricsOverride', {}], ['Emulation.setFocusEmulationEnabled', { enabled: false }], ['Page.setInterceptFileChooserDialog', { enabled: false }]]) {
      await chrome.debugger.sendCommand({ tabId }, method, params).catch(() => {});
    }
    await chrome.debugger.detach({ tabId }).catch(() => {}); await badge(tabId, '');
  }
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length) await chrome.offscreen.closeDocument();
  await chrome.storage.session.remove('activeTabId'); await chrome.storage.session.remove('activeTabIds');
  await chrome.action.setBadgeText({ text: '' }).catch(() => {});
}
const ready = recover();
function summary(s) {
  return { active: !s.ended, busy: s.initializing || s.ended, sessionId: s.id, tabId: s.tabId,
    title: s.title, origin: s.origin, status: s.ended ? 'stopping' : s.status,
    degradationPreference: s.degradationPreference, stats: s.stats || null,
    invite: s.room && !s.ended ? `${s.server}/#room=${s.room.room}&token=${s.room.viewerToken}` : '' };
}
function view(tabId) {
  const s = tabs.get(tabId);
  return { ...(s ? summary(s) : { active: false, busy: false, tabId, reason: reasons.get(tabId) || '' }),
    sessions: [...sessions.values()].map(summary) };
}
async function start(message) {
  if (!Number.isInteger(message.tabId)) throw new Error('没有可共享的标签页。');
  if (tabs.has(message.tabId)) throw new Error('此标签页已有共享正在运行或清理。');
  if (sessions.size >= 32) throw new Error('同时分享的标签页数量已达上限。');
  const server = serverOrigin(message.server), admin = message.admin;
  if (typeof admin !== 'string' || admin.length < 32 || admin.length > 512) throw new Error('请填写服务控制台中的连接令牌。');
  const preference = degradationPreference(message.degradationPreference || 'balanced');
  const s = { id: crypto.randomUUID(), tabId: message.tabId, title: '共享标签页', origin: '', server,
    degradationPreference: preference, gate: new InputGate(), status: 'starting', room: null,
    attached: false, queue: [], drain: null, stats: null, ended: false, initializing: true };
  sessions.set(s.id, s); tabs.set(s.tabId, s); reasons.delete(s.tabId);
  s.startTask = begin(s, admin);
  try { await s.startTask; alive(s); return view(s.tabId); }
  catch (error) { await stop(s, error.message); throw error; }
  finally { s.initializing = false; }
}
async function begin(s, admin) {
  const tab = await chrome.tabs.get(s.tabId); alive(s);
  s.title = tab.title || s.title; s.origin = pageOrigin(tab.url);
  await ensureDocument(); alive(s);
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: s.tabId }); alive(s);
  await engine(s, 'capture', { streamId, width: tab.width, height: tab.height, degradationPreference: s.degradationPreference }); alive(s);
  await persist(); alive(s);
  await chrome.debugger.attach({ tabId: s.tabId }, '1.3'); s.attached = true; alive(s);
  s.page = new PageController((method, params) => cdp(s, method, params), async payload => {
    if (live(s)) await engine(s, payload.type === 'viewport' ? 'resize' : 'feedback', { payload });
  }, () => live(s));
  await s.page.initialize(); alive(s);
  let response;
  try {
    response = await fetch(s.server + '/api/rooms', { method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { Authorization: `Bearer ${admin}` }, signal: AbortSignal.timeout(8000) });
  } catch { throw new Error(`无法连接 ${s.server}。请确认服务已启动、浏览器代理已对该 IP 直连。`); }
  if (!response.ok) throw new Error(`连接服务失败（HTTP ${response.status}），请检查地址与连接令牌。`);
  const room = await response.json();
  if (room.publicOrigin !== s.server || !['room', 'hostToken', 'viewerToken'].every(key => /^[a-f0-9]{64}$/.test(room[key]))
    || !Number.isFinite(room.expiresAt) || room.expiresAt < 0 || room.expiresAt > 0 && room.expiresAt <= Date.now()) throw new Error('服务返回了无效的分享链接。');
  s.room = room; alive(s);
  if (room.inputProtocol !== 2 || room.sessionProtocol !== 1) throw new Error('服务端版本过旧，请升级并重启 share-my-window 服务后再分享。');
  await engine(s, 'connect', { server: s.server, room }); alive(s);
  if (s.status === 'starting') s.status = 'waiting';
  if (room.expiresAt) s.expiry = setTimeout(() => void stop(s, '共享已结束。'), room.expiresAt - Date.now());
  await badge(s.tabId, s.status === 'waiting' ? 'ON' : 'LIVE');
}
function enqueue(s, raw) {
  if (!live(s)) return;
  const input = s.gate.accept(raw); if (!input) return;
  const last = s.queue.at(-1);
  if (last && (input.kind === 'resize' && last.kind === 'resize' || input.kind === 'pointer' && input.phase === 'move' && last.kind === 'pointer' && last.phase === 'move')) s.queue[s.queue.length - 1] = input;
  else s.queue.push(input);
  if (s.queue.length > 1024) { void stop(s, '输入连接积压，请重新连接。'); return; }
  pump(s);
}
function pump(s) {
  if (s.drain || !live(s) || !s.queue.length) return;
  s.drain = drain(s).finally(() => {
    s.drain = null;
    // Input may arrive after drain's last loop check but before this finalizer.
    pump(s);
  });
}
async function drain(s) {
  while (live(s) && s.queue.length) {
    const input = s.queue.shift();
    if (input.kind === 'clipboard') { await performPaste(s, input); continue; }
    if (!s.gate.current(input)) continue;
    try { await s.page.dispatch(input); }
    catch (error) {
      if (live(s)) await engine(s, 'feedback', { payload: { type: 'notice', text: `页面暂时无法执行该操作：${error.message}` } }).catch(() => {});
    }
  }
}
function stop(s, reason = '共享已结束。') {
  if (!s) return Promise.resolve();
  if (s.stopTask) return s.stopTask;
  s.ended = true; reasons.set(s.tabId, reason);
  s.gate.setEnabled(false); cancelQueue(s); clearTimeout(s.expiry);
  s.stopTask = (async () => {
    // Cancel the engine promptly, then wait for late startup resources to settle.
    await engine(s, 'stop', { reason }).catch(() => {});
    await s.startTask?.catch(() => {});
    await cleanup(s, reason);
  })();
  return s.stopTask;
}
async function cleanup(s, reason) {
  await engine(s, 'stop', { reason }).catch(() => {});
  if (s.drain) await s.drain;
  await s.page?.close().catch(() => {});
  if (s.attached) await chrome.debugger.detach({ tabId: s.tabId }).catch(() => {});
  if (s.room) await fetch(s.server + '/api/rooms/' + s.room.room, { method: 'DELETE', credentials: 'omit',
    headers: { Authorization: `Bearer ${s.room.hostToken}` }, signal: AbortSignal.timeout(3000) }).catch(() => {});
  await badge(s.tabId, '');
  if (tabs.get(s.tabId) === s) tabs.delete(s.tabId);
  sessions.delete(s.id);
  await persist().catch(() => {});
  await documentOperation(async () => {
    if (sessions.size || !documentOpen) return;
    await chrome.offscreen.closeDocument(); documentOpen = false;
  }).catch(() => {});
}
function assertPaste(s, job) {
  if (!live(s) || !s.gate.enabled || s.gate.generation !== job.generation
    || s.clipboardQueued !== job || (s.navigation || 0) !== job.navigation) throw new Error('图片粘贴会话或页面已变化。');
}
function queuePaste(s, message) {
  if (typeof message.jobId !== 'string' || !/^[a-f0-9-]{36}$/.test(message.jobId)
    || !s.gate.enabled || s.gate.generation !== message.generation || s.clipboardQueued
    || s.queue.length >= 1024) throw new Error('图片粘贴事务无效或正在处理中。');
  return new Promise((resolve, reject) => {
    const job = { kind: 'clipboard', jobId: message.jobId, generation: message.generation,
      navigation: s.navigation || 0, resolve, reject, delivered: false };
    s.clipboardQueued = job; s.queue.push(job); pump(s);
  });
}
async function performPaste(s, job) {
  try {
    assertPaste(s, job); s.clipboardActive = job;
    await engine(s, 'clipboard-commit', { jobId: job.jobId, generation: job.generation });
    if (!job.delivered) throw new Error('浏览器未执行图片粘贴。');
    job.resolve();
  } catch (error) { job.reject(error); }
  finally {
    if (s.clipboardActive === job) s.clipboardActive = null;
    if (s.clipboardQueued === job) s.clipboardQueued = null;
  }
}
function activePaste(s, message) {
  const job = s.clipboardActive;
  if (!job || job.jobId !== message.jobId || job.generation !== message.generation || job.delivered) throw new Error('图片粘贴事务已失效。');
  assertPaste(s, job); return job;
}
async function deliverPaste(s, message) {
  const job = activePaste(s, message);
  job.delivered = true;
  await s.page.paste(() => { assertPaste(s, job); });
}
function cancelQueue(s) {
  for (const job of s.queue) if (job.kind === 'clipboard') {
    job.reject(new Error('图片粘贴已取消。'));
    if (s.clipboardQueued === job) s.clipboardQueued = null;
  }
  s.queue.length = 0;
}

async function handle(message, sender) {
  await ready;
  if (sender.id !== chrome.runtime.id) throw new Error('无效的扩展消息。');
  if (sender.url === engineUrl) {
    const s = sessions.get(message.sessionId);
    if (message.command === 'heartbeat') return { alive: live(s) };
    if (!live(s)) throw new Error('共享会话已失效。');
    switch (message.command) {
      case 'capture-id': return chrome.tabCapture.getMediaStreamId({ targetTabId: s.tabId });
      case 'input': enqueue(s, message.raw); break;
      case 'pending':
        s.status = 'connecting'; s.stats = null;
        await engine(s, 'gate', { gate: s.gate.setEnabled(false) }); break;
      case 'approved':
        s.status = 'connecting'; await engine(s, 'gate', { gate: s.gate.setEnabled(true) }); break;
      case 'connected': s.status = 'connected'; await badge(s.tabId, 'LIVE'); break;
      case 'waiting':
        s.status = 'waiting'; s.stats = null;
        await engine(s, 'gate', { gate: s.gate.setEnabled(false) }); await badge(s.tabId, 'ON'); break;
      case 'stats': s.stats = message.stats || null; break;
      case 'clipboard-paste': return queuePaste(s, message);
      case 'clipboard-ready': activePaste(s, message); break;
      case 'clipboard-deliver': await deliverPaste(s, message); break;
      case 'ended': void stop(s, message.reason || '连接已结束。'); break;
      default: throw new Error('未知媒体消息。');
    }
    return null;
  }
  if (sender.url !== popupUrl) throw new Error('无效的控制面板消息。');
  if (!Number.isInteger(message.tabId)) throw new Error('必须指定当前标签页。');
  switch (message.command) {
    case 'status': return view(message.tabId);
    case 'start': return start(message);
    case 'stop': {
      const s = tabs.get(message.tabId);
      if (s && s.id !== message.sessionId) throw new Error('分享会话已变化，请刷新面板后重试。');
      await stop(s); return view(message.tabId);
    }
    default: throw new Error('未知命令。');
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== 'worker') return;
  handle(message, sender).then(value => reply({ ok: true, value }), error => reply({ ok: false, error: error.message })); return true;
});
chrome.debugger.onDetach.addListener(source => {
  const s = tabs.get(source.tabId);
  if (live(s)) void stop(s, '页面调试连接已关闭。');
});
chrome.tabs.onRemoved.addListener(tabId => {
  const s = tabs.get(tabId);
  void stop(s, '原标签页已关闭。').finally(() => reasons.delete(tabId));
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  const s = tabs.get(tabId); if (!live(s)) return;
  if (change.title) s.title = change.title;
  if (change.url) { try { s.origin = pageOrigin(change.url); } catch {} }
});
chrome.debugger.onEvent.addListener((source, method, params) => {
  const s = tabs.get(source.tabId); if (!live(s) || !s.page || source.sessionId) return;
  if (method === 'Page.frameNavigated' && !params.frame.parentId) s.navigation = (s.navigation || 0) + 1;
  void (async () => {
    if (method === 'Page.frameNavigated' && !params.frame.parentId) await s.page.navigated();
    else if (method === 'Page.javascriptDialogOpening') await engine(s, 'feedback', { payload: {
      type: 'dialog', dialogType: params.type, message: params.message, defaultPrompt: params.defaultPrompt || '',
    } });
    else if (method === 'Page.fileChooserOpened') await engine(s, 'feedback', { payload: { type: 'notice', text: '当前版本尚未实现远端文件上传，其他操作可继续。' } });
  })().catch(() => {});
});
