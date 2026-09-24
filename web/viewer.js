import { parseInvite, videoPoint, wheelPixels, validGate } from './viewer-core.js';
import { EDIT_KEYS } from './protocol.js';
const $ = id => document.getElementById(id);
const video = $('video');
$('transport-warning').hidden = location.protocol !== 'http:';
let invitation = null, context = null, inputEnabled = false, composing = false;
let pressed = new Map(), pointerDown = false, lastPoint = null, lastMove = 0;
const notice = text => { $('notice').textContent = text; };
function status(text, live = false) { $('status').textContent = text; $('dot').classList.toggle('live', live); }
try { if (location.hash) invitation = parseInvite(location.href, location.origin); } catch (error) { notice(error.message); }
// Fragment secrets never reach HTTP and are removed before any connection attempt.
history.replaceState(null, '', location.pathname);
$('invite-ready').hidden = !invitation;
if (invitation) { $('invite').placeholder = '已读取一次性邀请'; $('placeholder-text').textContent = '点击“请求接入”，等待分享者批准'; }
function canInput() { return inputEnabled && context && !context.ended && context.gate.enabled && context.channel?.readyState === 'open'; }
function updateControls() {
  const granted = Boolean(context?.gate.enabled && context.channel?.readyState === 'open' && !context.ended);
  $('control').disabled = !granted;
  if (!granted) { inputEnabled = false; $('control').checked = false; }
  $('permission').textContent = granted ? (inputEnabled ? '已开启输入 · 点击画面后操作' : '房主已授权 · 勾选左侧开关以操作') : '仅观看 · 房主尚未授予控制';
  $('text').disabled = !canInput(); $('send-text').disabled = !canInput() || composing;
  document.querySelectorAll('[data-key]').forEach(button => button.disabled = !canInput());
  video.classList.toggle('interactive', Boolean(canInput()));
}
function sendInput(payload) {
  if (!canInput()) return false;
  const s = context;
  if (s.channel.bufferedAmount > 65536) { finish(s, '输入通道拥塞，已停止连接。'); return false; }
  try { s.channel.send(JSON.stringify({ v: 1, generation: s.gate.generation, seq: ++s.seq, ...payload })); return true; }
  catch { finish(s, '输入通道已断开。'); return false; }
}
function releaseLocalInput() {
  for (const [key, shift] of pressed) sendInput({ kind: 'key', phase: 'up', key, shift });
  pressed.clear();
  if (pointerDown && lastPoint) sendInput({ kind: 'pointer', phase: 'up', ...lastPoint, buttons: 0, clicks: 1 });
  pointerDown = false;
}
function signal(s, message) {
  if (s !== context || s.ended || s.ws?.readyState !== WebSocket.OPEN) throw new Error('信令连接已断开。');
  s.ws.send(JSON.stringify(message));
}
function finish(s, reason) {
  if (!s || s.ended) return;
  releaseLocalInput(); s.ended = true;
  clearTimeout(s.joinTimer); clearTimeout(s.peerTimer); clearInterval(s.ping);
  s.channel?.close(); s.pc?.close();
  if (s.ws?.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ type: 'end' }));
  s.ws?.close();
  for (const track of video.srcObject?.getTracks() || []) track.stop();
  video.pause(); video.srcObject = null;
  inputEnabled = false; pressed.clear(); pointerDown = false; invitation = null;
  $('control').checked = false; $('leave').disabled = true; $('join-panel').hidden = false; $('join').disabled = false;
  $('placeholder').hidden = false; $('placeholder-text').textContent = '连接已结束'; $('invite-ready').hidden = true;
  $('invite').value = ''; $('invite').placeholder = '请获取一份新的邀请';
  status('已断开'); notice(reason); updateControls();
}
async function makePeer(s, offer) {
  if (s.pc) throw new Error('重复连接协商。');
  const pc = new RTCPeerConnection({ iceServers: [] }); s.pc = pc;
  pc.onicecandidate = event => {
    try { signal(s, { type: 'signal', kind: 'ice', value: event.candidate?.toJSON() || null }); }
    catch (error) { finish(s, error.message); }
  };
  pc.ontrack = event => {
    video.srcObject = event.streams[0] || new MediaStream([event.track]);
    event.track.onended = () => finish(s, '分享者停止了画面传输。');
    void video.play().catch(() => notice('请点击画面开始播放。'));
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') { clearTimeout(s.peerTimer); status('已连接 · 原标签页画面', true); }
    if (['disconnected', 'failed', 'closed'].includes(pc.connectionState)) finish(s, '点对点连接中断。需要新的邀请和批准。');
  };
  pc.ondatachannel = event => {
    if (event.channel.label !== 'control' || s.channel) { event.channel.close(); finish(s, '收到未知数据通道。'); return; }
    const channel = event.channel; s.channel = channel;
    channel.onopen = updateControls;
    channel.onclose = () => finish(s, '分享者关闭了控制通道。');
    channel.onerror = () => finish(s, '控制通道出错。');
    channel.onmessage = event => {
      try {
        if (typeof event.data !== 'string' || event.data.length > 8192) throw new Error('权限消息无效。');
        const gate = JSON.parse(event.data);
        if (!validGate(gate) || gate.generation < s.gate.generation) throw new Error('权限消息无效。');
        if (gate.generation !== s.gate.generation) { pressed.clear(); pointerDown = false; s.seq = 0; }
        s.gate = gate;
        if (!gate.enabled) { inputEnabled = false; $('control').checked = false; }
        updateControls();
      } catch (error) { finish(s, error.message); }
    };
  };
  await pc.setRemoteDescription(offer);
  for (const ice of s.ice.splice(0)) await pc.addIceCandidate(ice);
  await pc.setLocalDescription(await pc.createAnswer());
  signal(s, { type: 'signal', kind: 'answer', value: pc.localDescription.toJSON() });
  s.peerTimer = setTimeout(() => finish(s, '点对点连接超时。请检查局域网连通性、防火墙和网络隔离设置。'), 25000);
}
async function receive(s, message) {
  if (s.ended) return;
  switch (message.type) {
    case 'joined': clearTimeout(s.joinTimer); status('等待分享者批准'); $('placeholder-text').textContent = '对方批准之前，不会传输画面'; break;
    case 'approved': s.approved = true; status('已获观看批准 · 正在连接'); $('placeholder-text').textContent = '正在建立点对点连接'; break;
    case 'signal':
      if (!s.approved) throw new Error('未经批准的连接协商。');
      if (message.kind === 'offer') await makePeer(s, message.value);
      else if (message.kind === 'ice') {
        if (s.pc?.remoteDescription) await s.pc.addIceCandidate(message.value);
        else { if (s.ice.length >= 128) throw new Error('ICE 消息过多。'); s.ice.push(message.value); }
      } else throw new Error('信令角色错误。');
      break;
    case 'pong': s.lastPong = Date.now(); break;
    case 'closed': finish(s, `共享已结束：${message.reason}。请让分享者生成新邀请。`); break;
    case 'error': finish(s, `接入失败：${message.code}。请确认邀请有效且未被使用。`); break;
    default: throw new Error('未知信令。');
  }
}
$('join-form').onsubmit = event => {
  event.preventDefault();
  if (context && !context.ended) return;
  try {
    if (typeof RTCPeerConnection !== 'function' || typeof WebSocket !== 'function') throw new Error('当前浏览器或策略不支持 WebRTC/WebSocket，请更换兼容浏览器或检查策略。');
    const invite = invitation || parseInvite($('invite').value.trim(), location.origin);
    const name = $('name').value.trim() || '访客';
    if ([...name].length > 64 || /[\x00-\x1F\x7F]/u.test(name)) throw new Error('请填写 64 字符以内的显示名。');
    $('invite').value = ''; invitation = null; notice('');
    const s = { ended: false, approved: false, gate: { enabled: false, generation: 0 }, seq: 0, ice: [], chain: Promise.resolve(), lastPong: Date.now() };
    context = s;
    const url = new URL('/ws', location.origin); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    s.ws = new WebSocket(url);
    s.ws.onopen = () => {
      signal(s, { type: 'join', role: 'viewer', room: invite.room, token: invite.token, name });
      invite.token = ''; invite.room = '';
      s.ping = setInterval(() => {
        if (Date.now() - s.lastPong > 45000) { finish(s, '配对服务失去响应。'); return; }
        try { signal(s, { type: 'ping' }); } catch { finish(s, '配对连接已断开。'); }
      }, 20000);
    };
    s.ws.onmessage = event => {
      try { const message = JSON.parse(event.data); s.chain = s.chain.then(() => receive(s, message)).catch(error => finish(s, error.message)); }
      catch { finish(s, '信令格式错误。'); }
    };
    s.ws.onerror = () => finish(s, '无法连接配对服务。请检查服务地址、防火墙；使用 HTTPS 时也请检查证书。');
    s.ws.onclose = () => finish(s, '配对连接已关闭。');
    s.joinTimer = setTimeout(() => finish(s, '接入请求超时。'), 8000);
    $('join-panel').hidden = true; $('leave').disabled = false;
    status('正在请求接入'); $('placeholder-text').textContent = '正在连接分享者';
  } catch (error) { notice(error.message); }
};
$('leave').onclick = () => finish(context, '你已断开共享。');
$('fullscreen').onclick = () => $('stage').requestFullscreen().catch(() => notice('浏览器未允许全屏。'));
$('control').onchange = () => { releaseLocalInput(); inputEnabled = $('control').checked; updateControls(); };
window.addEventListener('blur', () => { releaseLocalInput(); inputEnabled = false; $('control').checked = false; updateControls(); });
window.addEventListener('pagehide', () => finish(context, '接收页面已关闭。'));
video.addEventListener('loadeddata', () => { $('placeholder').hidden = true; });
video.addEventListener('click', () => { if (video.paused) void video.play().catch(() => {}); });
const point = event => videoPoint(event.clientX, event.clientY, video.getBoundingClientRect(), video.videoWidth, video.videoHeight);
video.addEventListener('pointerdown', event => {
  if (!canInput() || event.button !== 0) return;
  const p = point(event); if (!p) return;
  event.preventDefault(); video.focus(); video.setPointerCapture(event.pointerId);
  pointerDown = true; lastPoint = p;
  sendInput({ kind: 'pointer', phase: 'down', ...p, buttons: 1, clicks: Math.min(2, Math.max(1, event.detail)) });
});
video.addEventListener('pointermove', event => {
  if (!canInput() || performance.now() - lastMove < 33) return;
  const p = point(event); if (!p) return;
  lastMove = performance.now(); lastPoint = p;
  sendInput({ kind: 'pointer', phase: 'move', ...p, buttons: pointerDown ? 1 : 0, clicks: 1 });
});
video.addEventListener('pointerup', event => {
  if (!pointerDown) return;
  const p = point(event) || lastPoint; pointerDown = false;
  if (p) sendInput({ kind: 'pointer', phase: 'up', ...p, buttons: 0, clicks: Math.min(2, Math.max(1, event.detail)) });
});
video.addEventListener('pointercancel', releaseLocalInput);
video.addEventListener('blur', releaseLocalInput);
video.addEventListener('contextmenu', event => { if (canInput()) event.preventDefault(); });
video.addEventListener('wheel', event => {
  if (!canInput()) return;
  const p = point(event); if (!p) return;
  event.preventDefault();
  sendInput({ kind: 'wheel', ...p, dx: wheelPixels(event.deltaX, event.deltaMode, video.clientHeight), dy: wheelPixels(event.deltaY, event.deltaMode, video.clientHeight) });
}, { passive: false });
video.addEventListener('keydown', event => {
  if (!canInput() || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
  if (Object.hasOwn(EDIT_KEYS, event.key)) {
    event.preventDefault(); pressed.set(event.key, event.shiftKey);
    sendInput({ kind: 'key', phase: 'down', key: event.key, shift: event.shiftKey });
  } else if (event.key.length === 1) { event.preventDefault(); sendInput({ kind: 'text', text: event.key }); }
});
video.addEventListener('keyup', event => {
  if (!pressed.has(event.key)) return;
  event.preventDefault(); const shift = pressed.get(event.key); pressed.delete(event.key);
  sendInput({ kind: 'key', phase: 'up', key: event.key, shift });
});
$('text').addEventListener('compositionstart', () => { composing = true; updateControls(); });
$('text').addEventListener('compositionend', () => { composing = false; updateControls(); });
$('send-text').onclick = () => {
  if (!composing && $('text').value && sendInput({ kind: 'text', text: $('text').value })) $('text').value = '';
};
for (const button of document.querySelectorAll('[data-key]')) button.onclick = () => {
  const key = button.dataset.key;
  sendInput({ kind: 'key', phase: 'down', key, shift: false });
  sendInput({ kind: 'key', phase: 'up', key, shift: false });
};
updateControls();
