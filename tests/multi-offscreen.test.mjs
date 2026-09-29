import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

test('two media sessions isolate recapture, peers and complete clipboard transactions', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const old = Object.fromEntries(['chrome', 'WebSocket', 'RTCPeerConnection', 'document', 'createImageBitmap', 'fetch'].map(k => [k, globalThis[k]]));
  const id = 'a'.repeat(32), sockets = [], peers = [], tracks = [], messages = [], operations = [];
  let listener, releasePaste, holdPaste = false;
  const rpc = (sessionId, command, extra = {}) => new Promise(resolve => listener(
    { target: 'offscreen', sessionId, command, ...extra }, { id, url: `chrome-extension://${id}/worker.js` }, resolve));
  const until = async fn => { for (let i = 0; i < 100; i++) { if (fn()) return; await delay(5); } assert.fail('media condition timed out'); };
  globalThis.chrome = { runtime: { id, getURL: p => `chrome-extension://${id}/${p}`,
    onMessage: { addListener: fn => { listener = fn; } }, sendMessage: async m => {
      messages.push(m);
      if (m.command === 'capture-id') return { ok: true, value: 'renew-' + m.sessionId };
      if (m.command === 'approved') await rpc(m.sessionId, 'gate', { gate: { type: 'gate', generation: 1, enabled: true } });
      if (m.command === 'clipboard-paste') {
        operations.push('paste-' + m.sessionId); assert.equal(m.generation, 1);
        if (holdPaste) await new Promise(resolve => { releasePaste = resolve; });
      }
      return { ok: true, value: { alive: true } };
    } } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async c => {
    const m = c.video.mandatory, track = { source: m.chromeMediaSourceId, readyState: 'live', stop() { this.readyState = 'ended'; },
      getSettings: () => ({ width: m.maxWidth, height: m.maxHeight }) };
    tracks.push(track); return { getTracks: () => [track], getVideoTracks: () => [track] };
  } } } });
  globalThis.WebSocket = class {
    static OPEN = 1;
    constructor() { sockets.push(this); this.readyState = 1; queueMicrotask(() => this.onopen()); }
    send(raw) { if (JSON.parse(raw).type === 'join') queueMicrotask(() => this.onmessage({ data: '{"type":"joined"}' })); }
    close() { this.readyState = 3; }
  };
  globalThis.RTCPeerConnection = class {
    constructor() { peers.push(this); this.channels = []; this.replacements = 0; }
    addTrack(track) { this.track = track; return { getParameters: () => ({}), setParameters: async () => {},
      replaceTrack: async track => { this.track = track; this.replacements++; } }; }
    createDataChannel(label) { const c = { label, readyState: 'open', send() {}, close() { this.readyState = 'closed'; } }; this.channels.push(c); return c; }
    async createOffer() { return { type: 'offer', sdp: 'fixture' }; }
    async setLocalDescription(sdp) { this.localDescription = { toJSON: () => sdp }; }
    close() { this.closed = true; }
  };
  globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  globalThis.document = { createElement: () => ({ getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray([255, 0, 0, 255]) }) }) }) };
  globalThis.fetch = async url => { operations.push('write-' + new URL(url).pathname.split('/')[3]); return { ok: true }; };
  const clipboard = (peer, name) => {
    const c = peer.channels.find(c => c.label === 'clipboard');
    c.onmessage({ data: JSON.stringify({ type: 'clipboard-start', id: name, mime: 'image/png', size: 1 }) });
    c.onmessage({ data: new Uint8Array([1]).buffer });
    c.onmessage({ data: JSON.stringify({ type: 'clipboard-end', id: name }) });
  };
  try {
    await import('../extension/offscreen.js');
    for (const s of ['A', 'B']) assert.equal((await rpc(s, 'capture', { streamId: s, width: 1000, height: 800, degradationPreference: 'balanced' })).ok, true);
    assert.equal((await rpc('A', 'capture', { streamId: 'duplicate', degradationPreference: 'balanced' })).ok, false);
    for (const s of ['A', 'B']) {
      assert.equal((await rpc(s, 'connect', { server: 'http://127.0.0.1:18787', room: { room: s, hostToken: 'fixture', expiresAt: 0 } })).ok, true);
      sockets.at(-1).onmessage({ data: '{"type":"approved"}' }); await until(() => peers.length === (s === 'A' ? 1 : 2));
    }
    await until(() => peers.every(p => p.channels.length === 2));
    assert.equal((await rpc('A', 'resize', { payload: { pixelWidth: 800, pixelHeight: 1200 } })).ok, true);
    assert.equal(peers[0].replacements, 1); assert.equal(peers[1].replacements, 0);
    assert.equal(tracks[0].readyState, 'ended'); assert.equal(tracks[1].readyState, 'live');
    assert.equal(peers[0].track.source, 'renew-A'); assert.equal(peers[1].track.source, 'B');
    peers[0].channels[0].onmessage({ data: 'from-A' }); peers[1].channels[0].onmessage({ data: 'from-B' });
    await until(() => messages.filter(m => m.command === 'input').length === 2);
    assert.deepEqual(messages.filter(m => m.command === 'input').map(m => [m.sessionId, m.raw]), [['A', 'from-A'], ['B', 'from-B']]);
    holdPaste = true; clipboard(peers[0], 'first-A'); await until(() => Boolean(releasePaste));
    clipboard(peers[1], 'first-B'); await delay(20);
    assert.deepEqual(operations, ['write-A', 'paste-A'], 'B must wait for A paste, not just A clipboard write');
    holdPaste = false; releasePaste(); releasePaste = null;
    await until(() => operations.length === 4);
    assert.deepEqual(operations, ['write-A', 'paste-A', 'write-B', 'paste-B']);
    holdPaste = true; clipboard(peers[0], 'second-A'); await until(() => Boolean(releasePaste));
    clipboard(peers[1], 'cancel-B'); await rpc('B', 'stop');
    holdPaste = false; releasePaste(); releasePaste = null; await delay(20);
    assert.equal(operations.filter(x => x === 'write-B').length, 1, 'queued clipboard work is canceled with its session');
    assert.equal(peers[1].closed, true); assert.equal(peers[0].closed, undefined);
    assert.equal(peers[0].track.readyState, 'live'); await rpc('A', 'stop');
    assert.ok(tracks.every(t => t.readyState === 'ended'));
  } finally {
    releasePaste?.(); if (listener) { await rpc('A', 'stop'); await rpc('B', 'stop'); }
    if (saved) Object.defineProperty(globalThis, 'navigator', saved); else delete globalThis.navigator;
    Object.assign(globalThis, old);
  }
});
