import { captureConstraints, stopCapture } from './capture.js';

let active = null;
const workerUrl = chrome.runtime.getURL('worker.js');
async function notify(s, command, extra = {}) {
  const response = await chrome.runtime.sendMessage({ target: 'worker', sessionId: s.id, command, ...extra });
  if (!response?.ok) throw new Error(response?.error || '共享控制器不可用。');
  return response.value;
}
function signal(s, message) {
  if (s !== active || s.ws?.readyState !== WebSocket.OPEN) throw new Error('信令连接已断开。');
  s.ws.send(JSON.stringify(message));
}
function sendGate(s) {
  if (s.channel?.readyState === 'open') s.channel.send(JSON.stringify(s.gate));
}
function end(s, reason, report = true) {
  if (!s || s.ended) return;
  s.ended = true;
  if (active === s) active = null;
  stopCapture(s.media);
  clearInterval(s.ping); clearInterval(s.watchdog); clearTimeout(s.expiry); clearTimeout(s.negotiationTimer);
  s.channel?.close(); s.pc?.close();
  if (s.ws?.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ type: 'end' }));
  s.ws?.close();
  if (report) void notify(s, 'ended', { reason }).catch(() => {});
}
async function capture(message) {
  if (active) throw new Error('已有媒体会话。');
  const s = { id: message.sessionId, ended: false, gate: { type: 'gate', enabled: false, generation: 0 },
    pendingIce: [], signalChain: Promise.resolve(), inflight: 0, rateStart: performance.now(), rateCount: 0 };
  active = s;
  try {
    const width = Math.max(16, Math.min(8192, Math.round(message.width || 1280)));
    const height = Math.max(16, Math.min(8192, Math.round(message.height || 720)));
    const media = await navigator.mediaDevices.getUserMedia(captureConstraints(message.streamId, width, height));
    if (active !== s) { media.getTracks().forEach(track => track.stop()); throw new Error('共享已取消。'); }
    s.media = media; s.captureSize = { width, height };
    for (const track of media.getVideoTracks()) {
      track.contentHint = 'detail';
      track.onended = () => end(s, '标签页捕获已停止。');
    }
    s.watchdog = setInterval(() => {
      const timeout = setTimeout(() => end(s, '共享控制器失去响应。'), 5000);
      notify(s, 'heartbeat').then(result => { if (!result?.alive) end(s, '共享控制器已重启，旧授权失效。'); })
        .catch(() => end(s, '共享控制器不可用。')).finally(() => clearTimeout(timeout));
    }, 5000);
  } catch (error) { end(s, error.message, false); throw error; }
}
function sendFeedback(s, payload) {
  if (s.channel?.readyState === 'open' && !s.ended) s.channel.send(JSON.stringify(payload));
}
async function preferDetail(s) {
  if (!s.sender) return;
  try {
    const p = s.sender.getParameters(); p.degradationPreference = 'maintain-resolution';
    for (const encoding of p.encodings) { encoding.scaleResolutionDownBy = 1; encoding.maxFramerate = 60; }
    await s.sender.setParameters(p);
  } catch { /* Browser-specific encoder hints must not break the connection. */ }
}
async function resizeCapture(s, payload) {
  // Navigation callbacks can overlap the input queue. Serialize stream replacement.
  const operation = async () => {
    if (s.ended || active !== s) return;
    const width = payload.pixelWidth, height = payload.pixelHeight;
    const track = s.media?.getVideoTracks()[0];
    if (track?.readyState !== 'live' || s.captureSize?.width !== width || s.captureSize?.height !== height) {
      // A tab cannot have two active tabCapture requests. Stop only this source,
      // not the PeerConnection: the receiver retains the last frame while replacing.
      stopCapture(s.media);
      const streamId = await notify(s, 'capture-id');
      if (s.ended || active !== s) return;
      const media = await navigator.mediaDevices.getUserMedia(captureConstraints(streamId, width, height));
      if (s.ended || active !== s) { stopCapture(media); return; }
      const replacement = media.getVideoTracks()[0];
      replacement.contentHint = 'detail';
      replacement.onended = () => end(s, '标签页捕获已停止。');
      try { if (s.sender) await s.sender.replaceTrack(replacement); }
      catch (error) { stopCapture(media); throw error; }
      if (s.ended || active !== s) { stopCapture(media); return; }
      s.media = media; s.captureSize = { width, height };
      await preferDetail(s);
    }
    const settings = s.media.getVideoTracks()[0].getSettings();
    sendFeedback(s, { ...payload, captureWidth: settings.width, captureHeight: settings.height });
  };
  s.resizeChain = (s.resizeChain || Promise.resolve()).catch(() => {}).then(operation);
  return s.resizeChain;
}
async function startPeer(s) {
  if (s.pc) throw new Error('重复媒体授权。');
  const pc = new RTCPeerConnection({ iceServers: [] });
  s.pc = pc;
  pc.onicecandidate = event => {
    try { signal(s, { type: 'signal', kind: 'ice', value: event.candidate?.toJSON() || null }); }
    catch (error) { end(s, error.message); }
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') { clearTimeout(s.negotiationTimer); void notify(s, 'connected').catch(() => end(s, '控制器不可用。')); }
    if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) end(s, '连接已中断，请重新打开分享链接。');
  };
  pc.ondatachannel = event => { event.channel.close(); end(s, '拒绝未授权的数据通道。'); };
  for (const track of s.media.getVideoTracks()) s.sender = pc.addTrack(track, s.media);
  const channel = pc.createDataChannel('control', { ordered: true });
  s.channel = channel;
  channel.onopen = () => sendGate(s);
  channel.onclose = () => end(s, '控制通道已关闭。');
  channel.onerror = () => end(s, '控制通道出错。');
  channel.onmessage = event => {
    if (!s.gate.enabled || active !== s) return;
    if (typeof event.data !== 'string' || event.data.length > 131072) { end(s, '输入消息无效。'); return; }
    const now = performance.now();
    if (now - s.rateStart > 1000) { s.rateStart = now; s.rateCount = 0; }
    if (++s.rateCount > 2000 || s.inflight >= 1024) { end(s, '输入速率超限。'); return; }
    s.inflight++;
    void notify(s, 'input', { raw: event.data }).catch(() => end(s, '输入控制器不可用。')).finally(() => s.inflight--);
  };
  s.negotiationTimer = setTimeout(() => end(s, '局域网点对点连接超时，请检查网络和防火墙。'), 25000);
  await pc.setLocalDescription(await pc.createOffer());
  await preferDetail(s);
  signal(s, { type: 'signal', kind: 'offer', value: pc.localDescription.toJSON() });
}
async function onSignal(s, message) {
  if (active !== s) return;
  switch (message.type) {
    case 'pending': await notify(s, 'pending'); signal(s, { type: 'approve' }); break;
    case 'approved': await notify(s, 'approved'); await startPeer(s); break;
    case 'signal':
      if (message.kind === 'answer' && s.pc) {
        await s.pc.setRemoteDescription(message.value);
        for (const candidate of s.pendingIce.splice(0)) await s.pc.addIceCandidate(candidate);
      } else if (message.kind === 'ice') {
        if (s.pc?.remoteDescription) await s.pc.addIceCandidate(message.value);
        else { if (s.pendingIce.length >= 128) throw new Error('ICE 消息过多。'); s.pendingIce.push(message.value); }
      } else throw new Error('无效的信令角色。');
      break;
    case 'closed': end(s, `共享已结束：${message.reason}`); break;
    case 'error': end(s, `配对失败：${message.code}`); break;
    case 'pong': break;
    default: throw new Error('未知信令。');
  }
}
function connect(s, message) {
  if (s.ws) throw new Error('重复信令连接。');
  const url = new URL('/ws', message.server); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  s.ws = new WebSocket(url);
  if (message.room.expiresAt) s.expiry = setTimeout(() => end(s, '共享已结束。'), Math.max(1, message.room.expiresAt - Date.now()));
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { end(s, '配对连接超时。'); reject(new Error('配对连接超时。')); }, 8000);
    let joined = false;
    s.ws.onopen = () => signal(s, { type: 'join', role: 'host', room: message.room.room, token: message.room.hostToken, name: '' });
    s.ws.onmessage = event => {
      let incoming;
      try { incoming = JSON.parse(event.data); } catch { end(s, '无效信令。'); return; }
      if (incoming.type === 'joined') {
        if (joined) { end(s, '重复配对响应。'); return; }
        joined = true; clearTimeout(timeout);
        s.ping = setInterval(() => { try { signal(s, { type: 'ping' }); } catch { end(s, '配对连接已断开。'); } }, 20000);
        resolve(); return;
      }
      s.signalChain = s.signalChain.then(() => onSignal(s, incoming)).catch(error => end(s, error.message));
    };
    s.ws.onerror = () => { clearTimeout(timeout); reject(new Error('无法连接配对服务，请检查服务地址与代理直连规则。')); end(s, '配对连接失败。'); };
    s.ws.onclose = () => { clearTimeout(timeout); if (!joined) reject(new Error('配对连接被关闭。')); end(s, '信令连接已关闭。'); };
  });
}
async function handle(message, sender) {
  if (sender.id !== chrome.runtime.id || sender.tab || sender.url && sender.url !== workerUrl) throw new Error('拒绝非控制器消息。');
  if (message.command === 'capture') return capture(message);
  const s = active;
  if (!s || s.id !== message.sessionId) {
    if (message.command === 'stop') return;
    throw new Error('媒体会话已失效。');
  }
  switch (message.command) {
    case 'connect': return connect(s, message);
    case 'feedback': sendFeedback(s, message.payload); return;
    case 'resize': return resizeCapture(s, message.payload);
    case 'gate': s.gate = message.gate; sendGate(s); return;
    case 'stop': end(s, message.reason, false); return;
    default: throw new Error('未知媒体命令。');
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.target !== 'offscreen') return;
  handle(message, sender).then(value => reply({ ok: true, value }), error => reply({ ok: false, error: error.message }));
  return true;
});
