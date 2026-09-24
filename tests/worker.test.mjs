import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const id = 'a'.repeat(32), base = `chrome-extension://${id}/`;
let listener, lastGate, holdMetrics = null, holdTab = null;
const commands = [], events = [], storage = new Map();
const tab = { id: 7, title: 'Existing tab', url: 'https://site.test/existing-session' };
const eventSource = () => ({ addListener() {} });
const originalFetch = globalThis.fetch;
globalThis.chrome = {
  runtime: { id, getURL: path => base + path, getContexts: async () => [],
    onMessage: { addListener: fn => { listener = fn; } },
    sendMessage: async message => { events.push(message); if (message.command === 'gate') lastGate = message.gate; return { ok: true }; } },
  storage: { session: { get: async key => ({ [key]: storage.get(key) }), set: async data => Object.entries(data).forEach(([k,v]) => storage.set(k,v)), remove: async key => storage.delete(key) } },
  action: { setBadgeText: async () => {} },
  offscreen: { createDocument: async () => {}, closeDocument: async () => {} },
  tabCapture: { getMediaStreamId: async ({ targetTabId }) => { assert.equal(targetTabId, 7); return 'existing-tab-stream'; } },
  tabs: { get: async () => holdTab ? holdTab() : tab, onRemoved: eventSource(), onUpdated: eventSource() },
  debugger: { attach: async target => commands.push(['attach', target]), detach: async target => commands.push(['detach', target]),
    onEvent: eventSource(), onDetach: eventSource(),
    sendCommand: async (target, method, params) => {
      assert.deepEqual(target, { tabId: 7 }); commands.push([method, params]);
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: tab.url } } };
      if (method === 'Page.getLayoutMetrics') return holdMetrics ? holdMetrics() : { cssVisualViewport: { clientWidth: 1000, clientHeight: 800 } };
      return {};
    },
  },
};
globalThis.fetch = async (_url, options) => options.method === 'DELETE' ? new Response(null, { status: 204 }) :
  new Response(JSON.stringify({ room: 'a'.repeat(64), hostToken: 'b'.repeat(64), viewerToken: 'c'.repeat(64),
    publicOrigin: 'http://192.168.1.20:18787', expiresAt: Date.now() + 60000 }), { status: 201 });
await import('../extension/worker.js');
function rpc(command, extra = {}, fromEngine = false) {
  return new Promise(resolve => listener({ target: 'worker', command, ...extra }, { id, url: base + (fromEngine ? 'offscreen.html' : 'popup.html') }, resolve));
}
after(async () => { await rpc('stop'); globalThis.fetch = originalFetch; delete globalThis.chrome; });

test('worker preserves original tab and enforces approval, revocation and queued-input invalidation', async () => {
  const started = await rpc('start', { tabId: 7, server: 'http://192.168.1.20:18787', admin: 'x'.repeat(64) });
  assert.equal(started.ok, true); assert.equal(started.value.tabId, 7);
  const sessionId = events.find(message => message.command === 'capture').sessionId;
  const engine = (command, extra = {}) => rpc(command, { sessionId, ...extra }, true);
  await engine('pending', { name: 'Test guest' });
  await rpc('approve'); await engine('approved');
  const remoteText = (seq, generation, text = '测试输入') => JSON.stringify({ v: 1, seq, generation, kind: 'text', text });
  await engine('input', { raw: remoteText(1, 1) }); await delay(1);
  assert.equal(commands.some(([method]) => method === 'Input.insertText'), false);
  assert.equal((await rpc('grant')).ok, true);
  const generation = lastGate.generation;
  await engine('input', { raw: remoteText(1, generation) }); await delay(1);
  assert.equal(commands.filter(([method]) => method === 'Input.insertText').length, 1);
  await engine('input', { raw: JSON.stringify({ v: 1, seq: 2, generation, kind: 'text', text: 'forbidden', method: 'Runtime.evaluate' }) });
  assert.equal(commands.some(([method]) => method === 'Runtime.evaluate' || method === 'Page.bringToFront'), false);

  let unblock;
  holdMetrics = () => new Promise(resolve => { unblock = resolve; });
  await engine('input', { raw: JSON.stringify({ v: 1, seq: 2, generation, kind: 'pointer', phase: 'down', x: 0.5, y: 0.5, buttons: 1, clicks: 1 }) });
  await engine('input', { raw: remoteText(3, generation, 'queued-and-revoked') });
  const revoking = rpc('revoke'); await delay(1);
  assert.equal(lastGate.enabled, false);
  unblock({ cssVisualViewport: { clientWidth: 1000, clientHeight: 800 } });
  assert.equal((await revoking).ok, true); holdMetrics = null;
  await engine('input', { raw: remoteText(4, generation, 'stale') }); await delay(1);
  assert.equal(commands.filter(([method]) => method === 'Input.insertText').length, 1);
  assert.equal(commands.some(([method]) => method === 'Input.dispatchMouseEvent'), false);

  let resolveTab;
  holdTab = () => new Promise(resolve => { resolveTab = resolve; });
  const granting = rpc('grant');
  for (let i = 0; i < 10 && !resolveTab; i++) await delay(1);
  assert.ok(resolveTab);
  await rpc('revoke'); resolveTab(tab); await granting; holdTab = null;
  assert.equal((await rpc('status')).value.control, false, 'late grant must not undo a newer revoke');
  assert.equal(lastGate.enabled, false);
  await rpc('stop');
  assert.equal((await rpc('status')).value.active, false);
  assert.ok(commands.some(([method]) => method === 'detach'));
  assert.ok(!commands.some(([method]) => ['Page.navigate', 'Page.reload', 'Page.bringToFront', 'Runtime.evaluate'].includes(method)));
});
