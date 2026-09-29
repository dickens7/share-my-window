import { captureConstraints, stopCapture } from './capture.js';

const active = new Map();
// The native clipboard is shared by all sessions in this extension instance.
let clipboardChain = Promise.resolve();
const workerUrl = chrome.runtime.getURL('worker.js');
async function notify(s, command, extra = {}) {
  const response = await chrome.runtime.sendMessage({ target: 'worker', sessionId: s.id, command, ...extra });
  if (!response?.ok) throw new Error(response?.error || '共享控制器不可用。');
  return response.value;
}
function signal(s, message) {
  if (active.get(s.id) !== s || s.ws?.readyState !== WebSocket.OPEN) throw new Error('信令连接已断开。');
  s.ws.send(JSON.stringify(message));
}
function sendGate(s) {
  if (s.channel?.readyState === 'open') s.channel.send(JSON.stringify(s.gate));
}
function closePeer(s) {
  if (!s) return;
  s.peerGeneration = (s.peerGeneration || 0) + 1;
  clearTimeout(s.negotiationTimer); clearTimeout(s.disconnectTimer); clearInterval(s.statsTimer);
  s.negotiationTimer = null; s.disconnectTimer = null; s.statsTimer = null; s.statsPrevious = null; s.pendingIce = [];
  for (const channel of [s.channel, s.clipboardChannel]) {
    if (!channel) continue;
    channel.onopen = channel.onclose = channel.onerror = channel.onmessage = null;
    try { channel.close(); } catch {}
  }
  if (s.pc) {
    s.pc.onicecandidate = s.pc.onconnectionstatechange = s.pc.ondatachannel = null;
    try { s.pc.close(); } catch {}
  }
  s.channel = null; s.clipboardChannel = null; s.sender = null; s.pc = null;
}
function end(s, reason, report = true) {
  if (!s || s.ended) return;
  s.ended = true;
  if (active.get(s.id) === s) active.delete(s.id);
  closePeer(s); stopCapture(s.media);
  clearInterval(s.ping); clearInterval(s.watchdog); clearTimeout(s.expiry);
  if (s.ws?.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ type: 'end' }));
  s.ws?.close();
  if (report) void notify(s, 'ended', { reason }).catch(() => {});
}
async function capture(message) {
  if (typeof message.sessionId !== 'string' || !message.sessionId || active.has(message.sessionId)) throw new Error('无效或重复的媒体会话。');
  const allowed = ['balanced', 'maintain-framerate', 'maintain-resolution'];
  if (!allowed.includes(message.degradationPreference)) throw new Error('无效的视频质量策略。');
  const s = { id: message.sessionId, ended: false, gate: { type: 'gate', enabled: false, generation: 0 },
    degradationPreference: message.degradationPreference, peerGeneration: 0, signalChain: Promise.resolve(),
    inflight: 0, rateStart: performance.now(), rateCount: 0 };
  active.set(s.id, s);
  try {
    const width = Math.max(16, Math.min(8192, Math.round(message.width || 1280)));
    const height = Math.max(16, Math.min(8192, Math.round(message.height || 720)));
    const media = await navigator.mediaDevices.getUserMedia(captureConstraints(message.streamId, width, height));
    if (active.get(s.id) !== s) { media.getTracks().forEach(track => track.stop()); throw new Error('共享已取消。'); }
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
async function applyVideoPreference(s) {
  if (!s.sender) return;
  try {
    const p = s.sender.getParameters(); p.degradationPreference = s.degradationPreference;
    p.encodings ??= [{}];
    for (const encoding of p.encodings) { encoding.scaleResolutionDownBy = 1; encoding.maxFramerate = 60; }
    await s.sender.setParameters(p);
  } catch { /* Browser-specific encoder hints must not break the connection. */ }
}
async function resizeCapture(s, payload) {
  // Navigation callbacks can overlap the input queue. Serialize stream replacement.
  const operation = async () => {
    if (s.ended || active.get(s.id) !== s) return;
    const width = payload.pixelWidth, height = payload.pixelHeight;
    const track = s.media?.getVideoTracks()[0];
    if (track?.readyState !== 'live' || s.captureSize?.width !== width || s.captureSize?.height !== height) {
      // A tab cannot have two active tabCapture requests. Stop only this source,
      // not the PeerConnection: the receiver retains the last frame while replacing.
      stopCapture(s.media);
      const streamId = await notify(s, 'capture-id');
      if (s.ended || active.get(s.id) !== s) return;
      const media = await navigator.mediaDevices.getUserMedia(captureConstraints(streamId, width, height));
      if (s.ended || active.get(s.id) !== s) { stopCapture(media); return; }
      const replacement = media.getVideoTracks()[0];
      replacement.contentHint = 'detail';
      replacement.onended = () => end(s, '标签页捕获已停止。');
      try { if (s.sender) await s.sender.replaceTrack(replacement); }
      catch (error) { stopCapture(media); throw error; }
      if (s.ended || active.get(s.id) !== s) { stopCapture(media); return; }
      s.media = media; s.captureSize = { width, height };
      await applyVideoPreference(s);
    }
    const settings = s.media.getVideoTracks()[0].getSettings();
    sendFeedback(s, { ...payload, captureWidth: settings.width, captureHeight: settings.height });
  };
  s.resizeChain = (s.resizeChain || Promise.resolve()).catch(() => {}).then(operation);
  return s.resizeChain;
}
async function sampleStats(s, generation) {
  if (active.get(s.id) !== s || s.peerGeneration !== generation || !s.pc?.getStats) return;
  try {
    const report = await s.pc.getStats();
    const values = [...report.values()];
    const outbound = values.find(x => x.type === 'outbound-rtp' && !x.isRemote && (x.kind === 'video' || x.mediaType === 'video'));
    if (!outbound) return;
    const transport = values.find(x => x.type === 'transport');
    const pair = transport?.selectedCandidatePairId ? report.get(transport.selectedCandidatePairId)
      : values.find(x => x.type === 'candidate-pair' && x.state === 'succeeded' && x.nominated);
    const remote = values.find(x => x.type === 'remote-inbound-rtp' && (x.kind === 'video' || x.mediaType === 'video'));
    const codec = outbound.codecId ? report.get(outbound.codecId) : null;
    const now = performance.now(), previous = s.statsPrevious;
    let bitrateMbps = null, fps = Number.isFinite(outbound.framesPerSecond) ? Math.round(outbound.framesPerSecond) : null;
    if (previous && Number.isFinite(outbound.bytesSent) && now > previous.at) {
      bitrateMbps = Math.round(((outbound.bytesSent - previous.bytesSent) * 8 / (now - previous.at) / 1000) * 10) / 10;
      if (fps == null && Number.isFinite(outbound.framesEncoded) && Number.isFinite(previous.framesEncoded)) {
        fps = Math.round((outbound.framesEncoded - previous.framesEncoded) * 1000 / (now - previous.at));
      }
    }
    s.statsPrevious = { at: now, bytesSent: outbound.bytesSent || 0, framesEncoded: outbound.framesEncoded || 0 };
    const rtt = pair?.currentRoundTripTime ?? remote?.roundTripTime;
    await notify(s, 'stats', { stats: {
      fps, bitrateMbps, rttMs: Number.isFinite(rtt) ? Math.round(rtt * 1000) : null,
      qualityLimitationReason: outbound.qualityLimitationReason || 'none',
      codec: codec?.mimeType?.replace(/^video\//, '') || '',
      width: outbound.frameWidth || null, height: outbound.frameHeight || null,
    } });
  } catch { /* Stats are diagnostic only. */ }
}
function startStats(s, generation) {
  clearInterval(s.statsTimer); s.statsPrevious = null;
  void sampleStats(s, generation);
  s.statsTimer = setInterval(() => void sampleStats(s, generation), 1500);
}
const MAX_CLIPBOARD_IMAGE = 16 * 1024 * 1024;
const MAX_CLIPBOARD_PIXELS = 16 * 1024 * 1024;
const CLIPBOARD_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
async function clipboardDib(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    const { width, height } = bitmap, pixels = width * height;
    if (!width || !height || !Number.isSafeInteger(pixels) || pixels > MAX_CLIPBOARD_PIXELS) {
      throw new Error('剪贴板图片尺寸过大。');
    }
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true }); if (!ctx) throw new Error('无法处理剪贴板图片。');
    ctx.drawImage(bitmap, 0, 0);
    const rgba = ctx.getImageData(0, 0, width, height).data, imageBytes = pixels * 4;
    const buffer = new ArrayBuffer(40 + imageBytes), view = new DataView(buffer), dib = new Uint8Array(buffer);
    view.setUint32(0, 40, true); view.setInt32(4, width, true); view.setInt32(8, height, true);
    view.setUint16(12, 1, true); view.setUint16(14, 32, true); view.setUint32(16, 0, true);
    view.setUint32(20, imageBytes, true);
    for (let y = 0; y < height; y++) {
      const src = y * width * 4, dst = 40 + (height - 1 - y) * width * 4;
      for (let x = 0; x < width; x++) {
        const si = src + x * 4, di = dst + x * 4;
        dib[di] = rgba[si + 2]; dib[di + 1] = rgba[si + 1]; dib[di + 2] = rgba[si]; dib[di + 3] = rgba[si + 3];
      }
    }
    return dib;
  } finally { bitmap.close?.(); }
}
function writeClipboardImage(s, transfer, peerGeneration) {
  const generation = s.gate.generation;
  const valid = () => {
    if (active.get(s.id) !== s || s.peerGeneration !== peerGeneration || !s.gate.enabled || s.gate.generation !== generation) {
      throw new Error('图片粘贴的接收会话已失效。');
    }
  };
  const operation = async () => {
    valid();
    if (!s.server || !s.room?.room || !s.room?.hostToken) throw new Error('分享会话尚未准备好。');
    const dib = await clipboardDib(new Blob(transfer.chunks, { type: transfer.mime })); valid();
    const response = await fetch(`${s.server}/api/rooms/${s.room.room}/clipboard`, {
      method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { Authorization: `Bearer ${s.room.hostToken}`, 'Content-Type': 'application/x-windows-dib' },
      body: dib, signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(response.status === 501 ? '服务端平台不支持图片剪贴板。' : `写入分享端剪贴板失败（HTTP ${response.status}）。`);
    valid(); await notify(s, 'clipboard-paste', { generation });
    sendFeedback(s, { type: 'notice', text: '图片已粘贴到共享页面。' });
  };
  const task = clipboardChain.catch(() => {}).then(operation);
  clipboardChain = task.catch(() => {}); return task;
}
function setupClipboardChannel(s, channel, generation) {
  channel.binaryType = 'arraybuffer'; let transfer = null; let chain = Promise.resolve();
  channel.onmessage = event => {
    chain = chain.then(async () => {
      if (active.get(s.id) !== s || s.peerGeneration !== generation) return;
      if (typeof event.data === 'string') {
        if (event.data.length > 1024) throw new Error('剪贴板消息无效。');
        const message = JSON.parse(event.data);
        if (message.type === 'clipboard-start') {
          if (transfer || typeof message.id !== 'string' || message.id.length > 80 || !CLIPBOARD_IMAGE_TYPES.has(message.mime)
            || !Number.isInteger(message.size) || message.size <= 0 || message.size > MAX_CLIPBOARD_IMAGE) throw new Error('剪贴板图片无效或过大。');
          transfer = { id: message.id, mime: message.mime, size: message.size, received: 0, chunks: [] };
        } else if (message.type === 'clipboard-end') {
          if (!transfer || message.id !== transfer.id || transfer.received !== transfer.size) throw new Error('剪贴板图片不完整。');
          const complete = transfer; transfer = null; await writeClipboardImage(s, complete, generation);
        } else throw new Error('未知剪贴板消息。');
      } else {
        if (!transfer || !(event.data instanceof ArrayBuffer) || event.data.byteLength > 65536
          || transfer.received + event.data.byteLength > transfer.size) throw new Error('剪贴板图片数据无效。');
        transfer.received += event.data.byteLength; transfer.chunks.push(event.data);
      }
    }).catch(error => {
      transfer = null; sendFeedback(s, { type: 'notice', text: error.message || '图片粘贴失败。' });
    });
  };
}
async function peerLost(s, generation, reason) {
  if (active.get(s.id) !== s || s.peerGeneration !== generation) return;
  closePeer(s);
  await notify(s, 'waiting', { reason }).catch(() => end(s, '控制器不可用。'));
}
async function startPeer(s) {
  if (active.get(s.id) !== s || s.ended) return;
  closePeer(s);
  const generation = s.peerGeneration, pc = new RTCPeerConnection({ iceServers: [] });
  s.pc = pc; s.pendingIce = [];
  pc.onicecandidate = event => {
    if (active.get(s.id) !== s || s.peerGeneration !== generation) return;
    try { signal(s, { type: 'signal', kind: 'ice', value: event.candidate?.toJSON() || null }); }
    catch (error) { end(s, error.message); }
  };
  pc.onconnectionstatechange = () => {
    if (active.get(s.id) !== s || s.peerGeneration !== generation) return;
    if (pc.connectionState === 'connected') {
      clearTimeout(s.negotiationTimer); clearTimeout(s.disconnectTimer); startStats(s, generation);
      void notify(s, 'connected').catch(() => end(s, '控制器不可用。'));
    } else if (pc.connectionState === 'disconnected') {
      clearTimeout(s.disconnectTimer); s.disconnectTimer = setTimeout(() => void peerLost(s, generation, '连接暂时中断。'), 3000);
    } else if (['failed', 'closed'].includes(pc.connectionState)) void peerLost(s, generation, '连接已中断。');
  };
  pc.ondatachannel = event => event.channel.close();
  for (const track of s.media.getVideoTracks()) s.sender = pc.addTrack(track, s.media);
  const channel = pc.createDataChannel('control', { ordered: true });
  const clipboard = pc.createDataChannel('clipboard', { ordered: true });
  s.channel = channel; s.clipboardChannel = clipboard; setupClipboardChannel(s, clipboard, generation);
  channel.onopen = () => { if (s.peerGeneration === generation) sendGate(s); };
  channel.onclose = () => void peerLost(s, generation, '控制通道已关闭。');
  channel.onerror = () => void peerLost(s, generation, '控制通道出错。');
  channel.onmessage = event => {
    if (!s.gate.enabled || active.get(s.id) !== s || s.peerGeneration !== generation) return;
    if (typeof event.data !== 'string' || event.data.length > 131072) { void peerLost(s, generation, '输入消息无效。'); return; }
    const now = performance.now();
    if (now - s.rateStart > 1000) { s.rateStart = now; s.rateCount = 0; }
    if (++s.rateCount > 2000 || s.inflight >= 1024) { void peerLost(s, generation, '输入速率超限。'); return; }
    s.inflight++;
    void notify(s, 'input', { raw: event.data }).catch(() => end(s, '输入控制器不可用。')).finally(() => s.inflight--);
  };
  s.negotiationTimer = setTimeout(() => void peerLost(s, generation, '局域网点对点连接超时。'), 25000);
  await pc.setLocalDescription(await pc.createOffer());
  await applyVideoPreference(s);
  if (active.get(s.id) === s && s.peerGeneration === generation) signal(s, { type: 'signal', kind: 'offer', value: pc.localDescription.toJSON() });
}
async function onSignal(s, message) {
  if (active.get(s.id) !== s) return;
  switch (message.type) {
    case 'pending':
      await notify(s, 'pending'); closePeer(s); signal(s, { type: 'approve' }); break;
    case 'approved': await notify(s, 'approved'); await startPeer(s); break;
    case 'viewer_left':
      closePeer(s); await notify(s, 'waiting', { reason: message.reason || '接收端已断开。' }); break;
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
  s.server = message.server; s.room = message.room;
  const url = new URL('/ws', message.server); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  s.ws = new WebSocket(url);
  if (message.room.expiresAt) s.expiry = setTimeout(() => end(s, '共享已结束。'), Math.max(1, message.room.expiresAt - Date.now()));
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { end(s, '配对连接超时。'); reject(new Error('配对连接超时。')); }, 8000);
    let joined = false;
    s.ws.onopen = () => signal(s, { type: 'join', role: 'host', room: message.room.room, token: message.room.hostToken, name: '' });
    s.ws.onmessage = event => {
      if (active.get(s.id) !== s || s.ended) return;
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
  const s = active.get(message.sessionId);
  if (!s || s.ended) {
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
