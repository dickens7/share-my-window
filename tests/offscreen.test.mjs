import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

test('production offscreen automatically accepts, sends ready control and adapts capture detail', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const globals = { chrome: globalThis.chrome, WebSocket: globalThis.WebSocket, RTCPeerConnection: globalThis.RTCPeerConnection };
  let listener, socket, peer, channel, constraints, encoding, stopped = false;
  const notifications = [], messages = [], sentData = [];
  const track = { contentHint: '', onended: null, stop: () => { stopped = true; },
    applyConstraints: async c => { constraints = c; }, getSettings: () => ({ width: constraints?.width?.ideal || 1280, height: constraints?.height?.ideal || 720 }) };
  const media = { getTracks: () => [track], getVideoTracks: () => [track] };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async c => { assert.equal(c.video.mandatory.maxFrameRate, 60); return media; } } } });
  const id = 'a'.repeat(32);
  const rpc = (command, extra = {}) => new Promise(resolve => listener({ target: 'offscreen', sessionId: 'session', command, ...extra }, { id, url: `chrome-extension://${id}/worker.js` }, resolve));
  globalThis.chrome = { runtime: { id, getURL: p => `chrome-extension://${id}/${p}`, onMessage: { addListener: f => { listener = f; } }, sendMessage: async m => {
    notifications.push(m);
    if (m.command === 'approved') await rpc('gate', { gate: { type: 'gate', enabled: true, generation: 1 } });
    return { ok: true, value: { alive: true } };
  } } };
  globalThis.WebSocket = class {
    static OPEN = 1;
    constructor() { socket = this; this.readyState = 1; queueMicrotask(() => this.onopen()); }
    send(raw) { const m = JSON.parse(raw); messages.push(m); if (m.type === 'join') queueMicrotask(() => this.onmessage({ data: JSON.stringify({type:'joined'}) })); }
    close() { this.readyState = 3; }
  };
  globalThis.RTCPeerConnection = class {
    constructor() { peer = this; }
    addTrack() { return { getParameters: () => ({ encodings: [{}] }), setParameters: async p => { encoding = p; } }; }
    createDataChannel() { channel = { readyState: 'connecting', send: s => sentData.push(JSON.parse(s)), close() { this.readyState = 'closed'; } }; return channel; }
    async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
    async setLocalDescription(sdp) { this.localDescription = { toJSON: () => sdp }; }
    close() {}
  };
  try {
    await import('../extension/offscreen.js');
    assert.equal((await rpc('capture', {streamId:'original-tab'})).ok, true);
    assert.equal((await rpc('connect', {server:'http://192.168.1.20:18787', room:{room:'a'.repeat(64),hostToken:'b'.repeat(64),expiresAt:0}})).ok,true);
    socket.onmessage({data:JSON.stringify({type:'pending',name:''})}); await delay(10);
    assert.ok(messages.some(m=>m.type==='approve'), 'automatic handshake, no UI click');
    socket.onmessage({data:JSON.stringify({type:'approved'})}); await delay(10);
    assert.ok(messages.some(m=>m.type==='signal' && m.kind==='offer'));
    channel.readyState='open'; channel.onopen();
    assert.deepEqual(sentData[0],{type:'gate',enabled:true,generation:1});
    await rpc('resize',{payload:{type:'viewport',width:1440,height:900,dpr:2,pixelWidth:2880,pixelHeight:1800}});
    assert.equal(constraints.width.ideal,2880); assert.equal(constraints.height.ideal,1800); assert.equal(constraints.resizeMode,'none');
    assert.equal(encoding.degradationPreference,'maintain-resolution'); assert.equal(encoding.encodings[0].scaleResolutionDownBy,1);
    assert.ok(sentData.some(m=>m.type==='viewport' && m.captureWidth===2880));
    channel.onmessage({data:'{"input":"sample"}'}); await delay(5); assert.ok(notifications.some(m=>m.command==='input'));
    await rpc('stop'); assert.equal(stopped,true);
  } finally {
    await rpc('stop');
    if (saved) Object.defineProperty(globalThis,'navigator',saved); else delete globalThis.navigator;
    Object.assign(globalThis,globals);
  }
});
