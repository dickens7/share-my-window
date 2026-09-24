import { parseInvite, videoPoint, validGate } from './viewer-core.js';
import { PROTOCOL_VERSION } from './protocol.js';
import { DirectInput } from './direct-input.js';
const $ = id => document.getElementById(id);
const video = $('video'), stage = $('stage'), toolbar = $('toolbar');
let context = null, invitation = null, hideTimer, noticeTimer, resizeTimer;
function notice(text) {
  clearTimeout(noticeTimer); $('notice').textContent = text; $('notice').hidden = !text;
  if (text) noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 6500);
}
function status(text) { $('status').textContent = text; $('connection').textContent = text; }
function showToolbar() {
  toolbar.classList.remove('tucked'); clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { if (!toolbar.matches(':hover') && $('placeholder').hidden) toolbar.classList.add('tucked'); }, 1800);
}
const ready = () => Boolean(context && !context.ended && context.gate.enabled && context.channel?.readyState === 'open');
function sendInput(payload) {
  if (!ready()) return false;
  const s = context;
  try {
    if (s.channel.bufferedAmount > 1048576 && payload.kind === 'pointer' && payload.phase === 'move') return false;
    s.channel.send(JSON.stringify({ v: PROTOCOL_VERSION, generation: s.gate.generation, seq: ++s.seq, ...payload })); return true;
  } catch { finish(s, '连接已断开。'); return false; }
}
const input = new DirectInput({ surface: video, sink: $('keyboard-sink'), send: sendInput, ready, notice,
  point: e => videoPoint(e.clientX, e.clientY, video.getBoundingClientRect(), video.videoWidth, video.videoHeight) });
function sendSize(force = false) {
  if (!ready()) return;
  const rect = stage.getBoundingClientRect();
  const scale = Math.min(1, 8192 / Math.max(rect.width, rect.height));
  const size = { kind: 'resize', width: Math.max(16, Math.round(rect.width * scale)), height: Math.max(16, Math.round(rect.height * scale)), dpr: Math.max(.5, Math.min(4, devicePixelRatio || 1)) };
  const stamp = JSON.stringify(size);
  const acknowledged = context.viewport && ['width', 'height', 'dpr'].every(k => Math.abs(context.viewport[k] - size[k]) < .001);
  if (!force && context.lastSize === stamp && (acknowledged || Date.now() - context.sizeSentAt < 2000)) return;
  if (sendInput(size)) { context.lastSize = stamp; context.sizeSentAt = Date.now(); }
}
function signal(s, message) {
  if (s !== context || s.ended || s.ws?.readyState !== WebSocket.OPEN) throw new Error('连接已断开。');
  s.ws.send(JSON.stringify(message));
}
function finish(s, reason) {
  if (!s || s.ended) return;
  input.release(); s.ended = true;
  clearTimeout(s.joinTimer); clearTimeout(s.peerTimer); clearInterval(s.ping); clearInterval(s.displayPoll);
  s.channel?.close(); s.pc?.close();
  if (s.ws?.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ type: 'end' }));
  s.ws?.close();
  for (const track of video.srcObject?.getTracks() || []) track.stop();
  video.pause(); video.srcObject = null; video.style.cursor = 'default';
  $('page-dialog').close(); $('placeholder').hidden = false; $('join-form').hidden = false;
  $('leave').disabled = true; $('dimensions').textContent = ''; toolbar.classList.remove('tucked');
  status(reason || '共享已结束。');
}
async function makePeer(s, offer) {
  if (s.pc) throw new Error('重复连接协商。');
  const pc = new RTCPeerConnection({ iceServers: [] }); s.pc = pc;
  pc.onicecandidate = event => { try { signal(s, { type: 'signal', kind: 'ice', value: event.candidate?.toJSON() || null }); } catch (e) { finish(s, e.message); } };
  pc.ontrack = event => {
    video.srcObject = event.streams[0] || new MediaStream([event.track]);
    event.track.onended = () => finish(s, '分享者已结束共享。');
    void video.play().catch(() => notice('点击画面开始播放。'));
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') { clearTimeout(s.peerTimer); status('已连接'); showToolbar(); }
    if (['disconnected', 'failed', 'closed'].includes(pc.connectionState)) finish(s, '连接已断开，请重新获取分享链接。');
  };
  pc.ondatachannel = event => {
    if (event.channel.label !== 'control' || s.channel) { event.channel.close(); return; }
    const channel = event.channel; s.channel = channel;
    channel.onopen = () => { sendSize(true); input.focus(); };
    channel.onclose = () => finish(s, '共享已结束。');
    channel.onerror = () => finish(s, '连接出现错误。');
    channel.onmessage = event => {
      try {
        if (typeof event.data !== 'string' || event.data.length > 524288) return;
        const message = JSON.parse(event.data);
        if (message.type === 'gate') {
          if (!validGate(message) || message.generation < s.gate.generation) return;
          if (message.generation !== s.gate.generation) s.seq = 0;
          s.gate = message; sendSize(true); input.focus();
        } else if (message.type === 'surface') input.feedback(message);
        else if (message.type === 'viewport') { s.viewport = message; updateDimensions(); }
        else if (message.type === 'notice') notice(String(message.text || ''));
        else if (message.type === 'dialog') {
          input.release(); $('dialog-message').textContent = message.message;
          $('dialog-text').hidden = message.dialogType !== 'prompt'; $('dialog-text').value = message.defaultPrompt || '';
          $('dialog-cancel').hidden = message.dialogType === 'alert';
          if (!$('page-dialog').open) $('page-dialog').showModal();
        }
      } catch (e) { notice(e.message); }
    };
  };
  await pc.setRemoteDescription(offer);
  for (const ice of s.ice.splice(0)) await pc.addIceCandidate(ice);
  await pc.setLocalDescription(await pc.createAnswer());
  signal(s, { type: 'signal', kind: 'answer', value: pc.localDescription.toJSON() });
  s.peerTimer = setTimeout(() => finish(s, '画面连接超时，请检查两端网络。'), 25000);
}
async function receive(s, message) {
  if (s.ended) return;
  switch (message.type) {
    case 'joined': clearTimeout(s.joinTimer); status('正在连接共享页面…'); break;
    case 'approved': s.accepted = true; break;
    case 'signal':
      if (!s.accepted) throw new Error('连接尚未准备好。');
      if (message.kind === 'offer') await makePeer(s, message.value);
      else if (message.kind === 'ice') {
        if (s.pc?.remoteDescription) await s.pc.addIceCandidate(message.value);
        else s.ice.push(message.value);
      }
      break;
    case 'pong': s.lastPong = Date.now(); break;
    case 'closed': finish(s, '分享已结束。'); break;
    case 'error': finish(s, `连接失败：${message.code}。请确认分享链接仍然有效。`); break;
  }
}
function connect(invite) {
  if (context && !context.ended) return;
  try {
    if (typeof RTCPeerConnection === 'undefined') throw new Error('当前浏览器不支持 WebRTC，请使用 Chrome 或 Edge。');
    const s = { ended: false, accepted: false, gate: { enabled: false, generation: 0 }, seq: 0, ice: [], chain: Promise.resolve(), lastPong: Date.now() };
    context = s;
    const url = new URL('/ws', location.origin); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    s.ws = new WebSocket(url);
    s.ws.onopen = () => {
      signal(s, { type: 'join', role: 'viewer', room: invite.room, token: invite.token, name: '' });
      s.ping = setInterval(() => {
        if (Date.now() - s.lastPong > 45000) { finish(s, '服务已断开。'); return; }
        try { signal(s, { type: 'ping' }); } catch { finish(s, '服务已断开。'); }
      }, 20000);
      s.displayPoll = setInterval(() => sendSize(), 1000);
    };
    s.ws.onmessage = event => {
      try { const message = JSON.parse(event.data); s.chain = s.chain.then(() => receive(s, message)).catch(e => finish(s, e.message)); }
      catch { finish(s, '连接数据错误。'); }
    };
    s.ws.onerror = () => finish(s, '无法连接分享服务，请检查地址和浏览器代理。');
    s.ws.onclose = () => finish(s, '分享已结束。');
    s.joinTimer = setTimeout(() => finish(s, '服务连接超时。'), 8000);
    $('join-form').hidden = true; $('leave').disabled = false; status('正在连接共享页面…');
  } catch (e) { status(e.message); $('join-form').hidden = false; }
}
function updateDimensions() {
  $('dimensions').textContent = video.videoWidth ? `${video.videoWidth} × ${video.videoHeight}` : '';
  const v = context?.viewport;
  $('dimensions').title = v ? `页面 ${v.width} × ${v.height} · 采集 ${v.captureWidth || '?'} × ${v.captureHeight || '?'} · 视频 ${video.videoWidth} × ${video.videoHeight}` : '';
}
$('leave').onclick = () => finish(context, '已断开连接。');
$('fullscreen').onclick = () => {
  const promise = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  promise.catch(() => notice('可使用浏览器 F11 全屏。'));
};
$('join-form').onsubmit = e => { e.preventDefault(); try { connect(parseInvite($('invite').value.trim(), location.origin)); } catch (error) { status(error.message); } };
$('page-dialog').addEventListener('close', () => { if (ready()) { sendInput({ kind: 'dialog', accept: $('page-dialog').returnValue === 'ok', text: $('dialog-text').value }); input.focus(); } });
video.addEventListener('loadeddata', () => { $('placeholder').hidden = true; showToolbar(); updateDimensions(); });
video.addEventListener('resize', updateDimensions);
video.addEventListener('click', () => { if (video.paused) void video.play().catch(() => {}); });
window.addEventListener('pagehide', () => finish(context, '接收页面已关闭。'));
window.addEventListener('pointermove', e => { if (e.clientY < 12) showToolbar(); });
toolbar.addEventListener('pointerleave', showToolbar);
new ResizeObserver(() => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => sendSize(), 80); }).observe(stage);
window.visualViewport?.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => sendSize(), 80); });
try { if (location.hash) invitation = parseInvite(location.href, location.origin); } catch (error) { status(error.message); }
history.replaceState(null, '', location.pathname);
if (invitation) connect(invitation);
else { status('打开分享者发来的链接，即可使用共享页面。'); $('join-form').hidden = false; }
