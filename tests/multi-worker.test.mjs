import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

test('independent tab sessions isolate lifecycle, inputs, recovery and startup races', async () => {
  const old = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  const id = 'a'.repeat(32), base = `chrome-extension://${id}/`, server = 'http://127.0.0.1:18787';
  const commands = [], events = [], gates = new Map(), hooks = {}, deleted = [];
  const storage = new Map([['activeTabIds', [70, 80]], ['activeTabId', 90]]);
  let listener, documentOpen = true, creates = 0, closes = 0, roomNumber = 0, holdAttach;
  const event = name => ({ addListener: fn => { hooks[name] = fn; } });
  globalThis.chrome = {
    runtime: { id, getURL: p => base + p, getContexts: async () => documentOpen ? [{}] : [],
      onMessage: { addListener: fn => { listener = fn; } }, sendMessage: async m => {
        events.push(m); if (m.command === 'gate') gates.set(m.sessionId, m.gate); return { ok: true };
      } },
    storage: { session: { get: async k => ({ [k]: storage.get(k) }),
      set: async data => { await delay(1); Object.entries(data).forEach(([k, v]) => storage.set(k, v)); },
      remove: async k => storage.delete(k) } },
    action: { setBadgeText: async p => events.push({ command: 'badge', ...p }) },
    offscreen: { createDocument: async () => { assert.equal(documentOpen, false); await delay(5); creates++; documentOpen = true; },
      closeDocument: async () => { closes++; await delay(2); documentOpen = false; } },
    tabs: { get: async tabId => ({ id: tabId, title: `Tab ${tabId}`, url: 'https://fixture.test/' + tabId, width: 1000, height: 800 }),
      onRemoved: event('removed'), onUpdated: event('updated') },
    tabCapture: { getMediaStreamId: async p => { events.push({ command: 'stream', ...p }); return 'stream-' + p.targetTabId; } },
    debugger: { onDetach: event('detach'), onEvent: event('event'),
      attach: async p => { commands.push({ method: 'attach', ...p }); if (p.tabId === 7 && holdAttach) await holdAttach(); },
      detach: async p => commands.push({ method: 'detach', ...p }),
      sendCommand: async (p, method, params) => {
        commands.push({ ...p, method, params });
        if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 1000, clientHeight: 800 } };
        if (method === 'Runtime.evaluate') return { result: { value: { cursor: 'text', selection: '', editable: true } } };
        return {};
      } },
  };
  globalThis.fetch = async (url, options) => {
    if (options.method === 'DELETE') { deleted.push(url); return new Response(null, { status: 204 }); }
    const n = (++roomNumber).toString(16).padStart(64, '0');
    return new Response(JSON.stringify({ room: n, hostToken: 'b'.repeat(64), viewerToken: n,
      publicOrigin: server, expiresAt: 0, inputProtocol: 2, sessionProtocol: 1 }), { status: 201 });
  };
  const rpc = (tabId, command, extra = {}, engine = false) => new Promise(resolve => listener(
    { target: 'worker', tabId, command, ...extra }, { id, url: base + (engine ? 'offscreen.html' : 'popup.html') }, resolve));
  const state = async tabId => (await rpc(tabId, 'status')).value;
  const start = tabId => rpc(tabId, 'start', { server, admin: 'x'.repeat(64) });
  const stop = s => rpc(s.tabId, 'stop', { sessionId: s.sessionId });
  const notify = (s, command, extra = {}) => rpc(s.tabId, command, { sessionId: s.sessionId, ...extra }, true);
  const until = async fn => { for (let i = 0; i < 100; i++) { if (await fn()) return; await delay(5); } assert.fail('condition timed out: ' + JSON.stringify(commands.slice(-12))); };
  const input = (s, seq, payload, generation = gates.get(s.sessionId).generation) => notify(s, 'input', {
    raw: JSON.stringify({ v: 2, seq, generation, ...payload }),
  });
  try {
    await import('../extension/worker.js');
    assert.equal((await state(9)).active, false);
    assert.deepEqual(commands.filter(c => c.method === 'detach').map(c => c.tabId), [70, 80, 90]);
    assert.equal(closes, 1, 'restart closes the orphan document and restores every saved tab');
    assert.equal((await rpc(undefined, 'stop')).ok, false, 'unscoped stop is forbidden');
    const [ra, rb] = await Promise.all([start(7), start(8)]);
    assert.equal(ra.ok, true, ra.error); assert.equal(rb.ok, true, rb.error);
    const a = ra.value, b = rb.value;
    assert.notEqual(a.sessionId, b.sessionId); assert.notEqual(a.invite, b.invite);
    assert.equal(creates, 1, 'concurrent startup creates just one offscreen document');
    assert.equal((await start(7)).ok, false, 'duplicate capture on the same tab is rejected');
    assert.deepEqual(storage.get('activeTabIds').sort(), [7, 8]);
    assert.equal((await state(9)).active, false); assert.equal((await state(9)).sessions.length, 2);
    for (const s of [a, b]) { await notify(s, 'approved'); await notify(s, 'connected'); }
    await input(a, 1, { kind: 'resize', width: 1100, height: 700, dpr: 1 });
    await input(b, 1, { kind: 'resize', width: 800, height: 950, dpr: 1.5 });
    await input(a, 2, { kind: 'text', text: 'only-A' }); await input(b, 2, { kind: 'text', text: 'only-B' });
    await until(() => commands.filter(c => c.method === 'Input.insertText').length === 2);
    assert.deepEqual(commands.filter(c => c.method === 'Input.insertText').map(c => [c.tabId, c.params.text]), [[7, 'only-A'], [8, 'only-B']]);
    assert.ok(commands.some(c => c.tabId === 8 && c.method === 'Emulation.setDeviceMetricsOverride' && c.params.width === 800));
    assert.equal(commands.some(c => c.tabId === 9), false, 'unshared tab has no debugger or input operations');
    await notify(a, 'stats', { stats: { fps: 51 } }); assert.equal((await state(8)).stats, null);
    const staleGeneration = gates.get(a.sessionId).generation;
    await notify(a, 'waiting'); await notify(a, 'approved');
    await input(a, 99, { kind: 'text', text: 'stale' }, staleGeneration); await delay(5);
    assert.equal(commands.some(c => c.params?.text === 'stale'), false);
    assert.equal((await rpc(7, 'stop', { sessionId: b.sessionId })).ok, false);
    assert.equal((await stop(a)).ok, true);
    assert.equal((await state(8)).status, 'connected'); assert.equal(closes, 1);
    assert.deepEqual(storage.get('activeTabIds'), [8]);
    assert.equal((await notify(a, 'capture-id')).ok, false, 'stale session cannot obtain a new stream');
    const restarted = (await start(7)).value;
    assert.notEqual(restarted.sessionId, a.sessionId);
    assert.equal((await stop(a)).ok, false, 'an old popup cannot stop the new session');
    hooks.removed(8); await until(async () => !(await state(8)).active && (await state(8)).sessions.length === 1);
    assert.equal((await state(7)).active, true); assert.equal(closes, 1);
    await stop(restarted); assert.equal(closes, 2);
    assert.equal(documentOpen, false); assert.deepEqual(storage.get('activeTabIds'), []);
    let releaseAttach, attached;
    const attaching = new Promise(resolve => { attached = resolve; });
    holdAttach = () => { attached(); return new Promise(resolve => { releaseAttach = resolve; }); };
    const pending = start(7); await attaching;
    const starting = await state(7), stopped = stop(starting);
    assert.equal((await start(7)).ok, false, 'same-tab reservation survives asynchronous cancellation');
    const survivor = (await start(8)).value;
    releaseAttach(); assert.equal((await pending).ok, false); await stopped; holdAttach = null;
    assert.equal((await state(8)).active, true); assert.equal(documentOpen, true);
    assert.deepEqual(storage.get('activeTabIds'), [8]); await stop(survivor);
    assert.equal(documentOpen, false); assert.equal(deleted.length, 4);
  } finally {
    holdAttach = null;
    if (listener) for (const s of (await state(9))?.sessions || []) await stop(s);
    Object.assign(globalThis, old);
  }
});
