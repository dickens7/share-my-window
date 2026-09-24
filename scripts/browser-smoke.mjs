// Isolated headless browser only. Never opens or reuses the user's normal profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { inputCommand, parseInput } from '../extension/core.js';

const lanHttp = process.argv.includes('--lan-http');
const reportSuffix = lanHttp ? '-lan-http' : '';
const browserPath = process.env.SWM_TEST_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
if (!existsSync(browserPath)) throw new Error('Set SWM_TEST_BROWSER to a Chrome/Chromium executable. No browser is installed automatically.');
const profile = await mkdtemp(join(tmpdir(), 'swm-isolated-smoke-'));
await mkdir('.local', { recursive: true });
let server, browser, control, owner;
const report = { scope: 'Real headless WebRTC receiver + page CDP, NOT real tabCapture/extension or Windows focus validation', checks: [] };
const check = label => { report.checks.push(label); console.log('PASS', label); };
async function waitFor(fn, label, timeout = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeout) { try { const value = await fn(); if (value) return value; } catch {} await delay(60); }
  throw new Error('Timeout: ' + label);
}
async function freePort() {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve)); return port;
}
async function websocket(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  return ws;
}
class CDP {
  constructor(ws) {
    this.ws = ws; this.serial = 0; this.pending = new Map();
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (!message.id) return;
      const pending = this.pending.get(message.id); if (!pending) return;
      this.pending.delete(message.id); clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
    });
  }
  command(method, params = {}, sessionId) {
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 10000);
      this.pending.set(id, { resolve, reject, timer }); this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  async page(url) {
    const { targetId } = await this.command('Target.createTarget', { url });
    const { sessionId } = await this.command('Target.attachToTarget', { targetId, flatten: true });
    const command = (method, params) => this.command(method, params, sessionId);
    await command('Runtime.enable'); await command('Page.enable');
    return { command, async evaluate(expression) {
      const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    } };
  }
}
try {
  const port = await freePort(); let origin = `http://127.0.0.1:${port}`;
  const admin = 'isolated-smoke-test-'.repeat(4);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SWM_')));
  Object.assign(env, { SWM_ADMIN_TOKEN: admin, SWM_BIND: `127.0.0.1:${port}`, SWM_PUBLIC_ORIGIN: origin });
  if (lanHttp) { env.SWM_BIND = `0.0.0.0:${port}`; delete env.SWM_PUBLIC_ORIGIN; }
  server = spawn(process.env.SWM_TEST_BINARY || resolve('target/debug/share-my-window' + (process.platform === 'win32' ? '.exe' : '')), [], { env, windowsHide: true });
  let serverOutput = '';
  server.stdout.on('data', data => serverOutput += data); server.stderr.on('data', data => serverOutput += data);
  if (lanHttp) origin = await waitFor(() => serverOutput.match(/Share My Window \S+ - (http:\/\/[^\s]+)/)?.[1], 'LAN HTTP advertised address');
  report.transport = { mode: lanHttp ? 'LAN HTTP (non-secure browser context)' : 'loopback HTTP', origin };

  await waitFor(async () => (await fetch(origin + '/health')).ok, 'server');
  browser = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-sync', '--disable-background-networking', '--autoplay-policy=no-user-gesture-required',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1280,1100', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const endpoint = await waitFor(async () => {
    const data = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
    return `ws://127.0.0.1:${data[0]}${data[1]}`;
  }, 'isolated Chrome debugging endpoint');
  control = new CDP(await websocket(endpoint));
  report.browser = await control.command('Browser.getVersion');
  console.log('Browser', report.browser.product);
  const room = await (await fetch(origin + '/api/rooms', { method: 'POST', headers: { Authorization: `Bearer ${admin}` } })).json();
  owner = await websocket(origin.replace('http:', 'ws:') + '/ws');
  const inbox = [];
  owner.addEventListener('message', event => inbox.push(JSON.parse(event.data)));
  const send = message => owner.send(JSON.stringify(message));
  const take = type => { const i = inbox.findIndex(message => message.type === type); return i < 0 ? null : inbox.splice(i, 1)[0]; };
  send({ type: 'join', role: 'host', room: room.room, token: room.hostToken, name: '' });
  await waitFor(() => take('joined'), 'owner join');
  const host = await control.page(origin + '/test-page');
  await waitFor(() => host.evaluate("Boolean(document.querySelector('#source') && document.querySelector('#editor'))"), 'test fixture');
  await host.evaluate("document.cookie = 'swm_test_session=already-open; path=/; SameSite=Lax'; document.querySelector('#editor').value = 'Original state'; true");
  const viewer = await control.page(`${origin}/#room=${room.room}&token=${room.viewerToken}`);
  await waitFor(() => viewer.evaluate("Boolean(document.querySelector('#invite-ready') && !document.querySelector('#invite-ready').hidden)"), 'receiver initialization');
  report.transport.isSecureContext = await viewer.evaluate('window.isSecureContext');
  if (lanHttp) {
    assert.equal(report.transport.isSecureContext, false);
    assert.equal(await viewer.evaluate('typeof RTCPeerConnection'), 'function');
    assert.equal(await viewer.evaluate("document.querySelector('#transport-warning').hidden"), false);
    check('Real LAN HTTP receiver runs in a non-secure context without browser security bypass flags');
  }
  assert.equal(await viewer.evaluate('location.hash'), ''); check('Invitation removed from browser address bar');
  await viewer.evaluate("document.querySelector('#name').value = 'Isolated smoke'; document.querySelector('#join-form').requestSubmit(); true");
  await waitFor(() => take('pending'), 'approval request');
  assert.equal(await viewer.evaluate("document.querySelector('#video').srcObject === null"), true); check('No media before owner approval');
  send({ type: 'approve' }); await waitFor(() => take('approved'), 'owner approval');
  const offer = await host.evaluate(`(async () => {
    const s = globalThis.smoke = { pc: new RTCPeerConnection({ iceServers: [] }), ice: [], inputs: [] };
    s.pc.onicecandidate = event => s.ice.push(event.candidate?.toJSON() || null);
    const stream = document.querySelector('#source').captureStream(10);
    for (const track of stream.getTracks()) s.pc.addTrack(track, stream);
    s.channel = s.pc.createDataChannel('control', { ordered: true });
    s.channel.onopen = () => s.channel.send(JSON.stringify({ type: 'gate', enabled: false, generation: 1 }));
    s.channel.onmessage = event => s.inputs.push(JSON.parse(event.data));
    await s.pc.setLocalDescription(await s.pc.createOffer()); return s.pc.localDescription.toJSON();
  })()`);
  send({ type: 'signal', kind: 'offer', value: offer });
  let answered = false; const pendingIce = [];
  await waitFor(async () => {
    for (const ice of await host.evaluate('smoke.ice.splice(0)')) send({ type: 'signal', kind: 'ice', value: ice });
    let incoming;
    while ((incoming = take('signal'))) {
      if (incoming.kind === 'answer') {
        await host.evaluate(`smoke.pc.setRemoteDescription(${JSON.stringify(incoming.value)}).then(() => true)`); answered = true;
        for (const ice of pendingIce.splice(0)) await host.evaluate(`smoke.pc.addIceCandidate(${JSON.stringify(ice)}).then(() => true)`);
      } else if (incoming.kind === 'ice') {
        if (answered) await host.evaluate(`smoke.pc.addIceCandidate(${JSON.stringify(incoming.value)}).then(() => true)`);
        else pendingIce.push(incoming.value);
      }
    }
    return viewer.evaluate("document.querySelector('#video').videoWidth > 0 && document.querySelector('#placeholder').hidden");
  }, 'actual decoded WebRTC video', 22000);
  check('Real WebRTC video decoded from isolated canvas source');
  assert.equal(await viewer.evaluate("document.querySelector('#control').disabled"), true); check('Receiver initially read-only');
  await host.evaluate("smoke.channel.send(JSON.stringify({ type: 'gate', enabled: true, generation: 2 })); true");
  await waitFor(() => viewer.evaluate("!document.querySelector('#control').disabled"), 'grant received');
  await viewer.evaluate("document.querySelector('#control').click(); document.querySelector('#text').value = '你好，原标签页'; document.querySelector('#send-text').click(); true");
  const input = await waitFor(async () => (await host.evaluate('smoke.inputs'))[0], 'committed Chinese text');
  assert.ok(parseInput(input)); assert.equal(input.text, '你好，原标签页'); check('Committed Chinese text traverses the real DataChannel');

  // Validate the same production command mapper against an existing background page.
  const focusBefore = await viewer.evaluate('document.hasFocus()');
  const rectangle = await host.evaluate("JSON.stringify(document.querySelector('#editor').getBoundingClientRect().toJSON())");
  const r = JSON.parse(rectangle);
  const metrics = await host.command('Page.getLayoutMetrics');
  const v = metrics.cssVisualViewport;
  for (const phase of ['down', 'up']) {
    const pointer = { kind: 'pointer', phase, x: (r.x + r.width / 2) / v.clientWidth, y: (r.y + r.height / 2) / v.clientHeight, buttons: phase === 'down' ? 1 : 0, clicks: 1 };
    const [method, params] = inputCommand(pointer, { width: v.clientWidth, height: v.clientHeight });
    await host.command(method, params);
  }
  const [method, params] = inputCommand(input);
  await host.command(method, params);
  assert.ok((await host.evaluate("document.querySelector('#editor').value")).includes('你好，原标签页'));
  assert.ok((await host.evaluate('document.cookie')).includes('swm_test_session=already-open'));
  report.headlessDocumentFocus = { viewerBefore: focusBefore, viewerAfter: await viewer.evaluate('document.hasFocus()'), hostAfter: await host.evaluate('document.hasFocus()') };
  check('Production CDP mapper inserts Chinese into the existing page without reload; test session remains');

  const countBefore = (await host.evaluate('smoke.inputs')).length;
  await host.evaluate("smoke.channel.send(JSON.stringify({ type: 'gate', enabled: false, generation: 3 })); true");
  await waitFor(() => viewer.evaluate("document.querySelector('#control').disabled"), 'control revoked');
  await viewer.evaluate("document.querySelector('#text').disabled = false; document.querySelector('#text').value = 'must-not-send'; document.querySelector('#send-text').disabled = false; document.querySelector('#send-text').click(); true");
  await delay(100);
  assert.equal((await host.evaluate('smoke.inputs')).length, countBefore); check('Revocation disables input even when receiver DOM controls are re-enabled');
  const screenshot = await viewer.command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  await writeFile(`.local/receiver-smoke${reportSuffix}.png`, Buffer.from(screenshot.data, 'base64'));
  send({ type: 'end' });
  await waitFor(() => viewer.evaluate("document.querySelector('#video').srcObject === null && document.querySelector('#status').textContent === '已断开'"), 'end cleanup');
  check('Ending the session clears receiver media and control state');
  report.passed = true;
} catch (error) {
  report.passed = false; report.error = error.message; process.exitCode = 1; console.error('FAIL', error.message);
} finally {
  owner?.close();
  if (control) { await control.command('Browser.close').catch(() => {}); control.ws.close(); }
  if (browser?.pid) {
    if (process.platform === 'win32') await new Promise(resolve => spawn('taskkill', ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('close', resolve));
    else browser.kill();
  }
  server?.kill();
  await delay(200); await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  report.finishedAt = new Date().toISOString();
  await writeFile(`.local/browser-smoke-report${reportSuffix}.json`, JSON.stringify(report, null, 2));
}
