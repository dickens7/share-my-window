// Isolated browser acceptance: real captured tab, real WebRTC, real receiver
// DOM events and the production PageController. Never uses the user's profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer as netServer } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir, networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { InputGate } from '../extension/core.js';
import { PageController } from '../extension/page-control.js';

const browserPath = process.env.SWM_TEST_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
if (!existsSync(browserPath)) throw new Error('Set SWM_TEST_BROWSER to an installed Chromium browser.');
const lan = process.argv.includes('--lan-http');
const lanIp = process.env.SWM_TEST_LAN_IP || Object.values(networkInterfaces()).flat().find(x => x?.family === 'IPv4' && !x.internal && !x.address.startsWith('169.254.'))?.address;
if (lan && !lanIp) throw new Error('No LAN IPv4 address available.');
const profile = await mkdtemp(join(tmpdir(), 'swm-ux-v2-'));
await mkdir('.local', { recursive: true });
const report = { scope: 'Real getDisplayMedia tab capture, WebRTC, receiver DOM/IME and production CDP controller; NOT chrome.tabCapture or the Roxy profile/Windows IME UI', mode: lan ? 'lan-http' : 'loopback', checks: [], sizes: [] };
const check = label => { report.checks.push(label); console.log('PASS', label); };
let server, browser, control, owner, source, capturer, controller, poll, pollBusy = false, engineStopped = false, inputError;
const captureServer = httpServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>SWM Capture Transport</title><p>Isolated tab capture transport</p>'); });
async function waitFor(fn, label, timeout = 15000) {
  let last;
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (inputError) throw inputError;
    try { const value = await fn(); if (value) return value; } catch (e) { last = e; }
    await delay(40);
  }
  throw new Error(`Timeout: ${label}${last ? '; ' + last.message : ''}`);
}
async function freePort() {
  const probe = netServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port; await new Promise(r => probe.close(r)); return port;
}
async function websocket(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); }); return ws;
}
class CDP {
  constructor(ws) {
    this.ws = ws; this.serial = 0; this.pending = new Map();
    ws.addEventListener('message', e => {
      const data = JSON.parse(e.data), pending = this.pending.get(data.id); if (!pending) return;
      this.pending.delete(data.id); clearTimeout(pending.timer);
      if (data.error) pending.reject(new Error(data.error.message)); else pending.resolve(data.result);
    });
  }
  command(method, params = {}, sessionId) {
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 12000);
      this.pending.set(id, { resolve, reject, timer }); this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  async page(url) {
    const { targetId } = await this.command('Target.createTarget', { url });
    const { sessionId } = await this.command('Target.attachToTarget', { targetId, flatten: true });
    const command = (method, params) => this.command(method, params, sessionId);
    await command('Runtime.enable'); await command('Page.enable');
    return { command, async evaluate(expression) {
      const r = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    } };
  }
}
try {
  const port = await freePort(), origin = `http://${lan ? lanIp : '127.0.0.1'}:${port}`, admin = 'isolated-ux-v2-'.repeat(5);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SWM_')));
  Object.assign(env, { SWM_BIND: `0.0.0.0:${port}`, SWM_PUBLIC_ORIGIN: origin, SWM_ADMIN_TOKEN: admin });
  server = spawn(process.env.SWM_TEST_BINARY || resolve('target/debug/share-my-window.exe'), [], { env, stdio: 'ignore', windowsHide: true });
  await waitFor(async () => (await fetch(origin + '/health')).ok, 'service');
  await new Promise(r => captureServer.listen(0, '127.0.0.1', r));
  const captureOrigin = `http://127.0.0.1:${captureServer.address().port}`;
  browser = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-sync', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--auto-select-tab-capture-source-by-title=SWM Source Fixture', '--window-size=1280,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
  const endpoint = await waitFor(async () => {
    const lines = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
    return `ws://127.0.0.1:${lines[0]}${lines[1]}`;
  }, 'isolated browser');
  control = new CDP(await websocket(endpoint)); report.browser = await control.command('Browser.getVersion');
  console.log('Browser', report.browser.product);
  source = await control.page(origin + '/test-page');
  await waitFor(() => source.evaluate("!!document.querySelector('#editor')"), 'source fixture');
  await source.evaluate("document.title='SWM Source Fixture'; globalThis.originalState='kept'; document.cookie='swm_test_session=existing; path=/'; document.querySelector('#editor').value=''; true");
  capturer = await control.page(captureOrigin);
  const captureSettings = await capturer.evaluate(`(async () => {
    globalThis.smoke = { media: await navigator.mediaDevices.getDisplayMedia({ audio: false, video: { frameRate: { ideal: 60 }, width: { ideal: 1920 }, height: { ideal: 1080 } } }), ice: [], inputs: [] };
    smoke.media.getVideoTracks()[0].contentHint = 'detail';
    return smoke.media.getVideoTracks()[0].getSettings();
  })()`);
  assert.equal(captureSettings.displaySurface, 'browser'); report.initialCapture = captureSettings;
  check('Real tab surface captured, not a synthetic canvas');
  const sourceOriginal = await source.evaluate('({width:innerWidth,height:innerHeight})');
  const pageCommands = [];
  controller = new PageController(async (method, params) => { pageCommands.push(method); return source.command(method, params); }, async payload => {
    if (payload.type === 'viewport') await capturer.evaluate(`smoke.media.getVideoTracks()[0].applyConstraints({width:{ideal:${payload.pixelWidth}},height:{ideal:${payload.pixelHeight}},frameRate:{ideal:60,max:60},resizeMode:'none'}).catch(()=>{}).then(()=>true)`);
    await capturer.evaluate(`smoke.channel?.readyState === 'open' && smoke.channel.send(${JSON.stringify(JSON.stringify(payload))}); true`);
  }, () => !engineStopped);
  await controller.initialize();
  const gate = new InputGate(); gate.setEnabled(true);
  poll = setInterval(async () => {
    if (pollBusy || engineStopped) return; pollBusy = true;
    try {
      const frames = await capturer.evaluate('smoke.inputs.splice(0)');
      for (const frame of frames) { const input = gate.accept(frame); if (input) await controller.dispatch(input); }
    } catch (e) { if (!engineStopped) inputError = e; }
    finally { pollBusy = false; }
  }, 15);
  const room = await (await fetch(origin + '/api/rooms', { method: 'POST', headers: { Authorization: `Bearer ${admin}` } })).json();
  assert.equal(room.expiresAt, 0); assert.equal(room.inputProtocol, 2); check('No default fifteen-minute disconnect');
  owner = await websocket(origin.replace('http:', 'ws:') + '/ws'); const inbox = [];
  owner.addEventListener('message', e => {
    const message = JSON.parse(e.data); inbox.push(message);
    // Same automatic handshake as production offscreen; there is no UI action.
    if (message.type === 'pending') owner.send(JSON.stringify({ type: 'approve' }));
  });
  const send = m => owner.send(JSON.stringify(m));
  const take = type => { const i = inbox.findIndex(m => m.type === type); return i < 0 ? null : inbox.splice(i,1)[0]; };
  send({ type: 'join', role: 'host', room: room.room, token: room.hostToken, name: '' }); await waitFor(() => take('joined'), 'owner connection');
  const viewer = await control.page(`${origin}/#room=${room.room}&token=${room.viewerToken}`);
  await waitFor(() => take('approved'), 'automatic viewer join');
  check('Opening the link joins automatically, without name, request or approval clicks');
  if (lan) { assert.equal(await viewer.evaluate('isSecureContext'), false); check('LAN HTTP receiver requires no secure-context bypass'); }
  const offer = await capturer.evaluate(`(async () => {
    const pc = smoke.pc = new RTCPeerConnection({iceServers:[]});
    pc.onicecandidate = e => smoke.ice.push(e.candidate?.toJSON() || null);
    const sender = pc.addTrack(smoke.media.getVideoTracks()[0], smoke.media);
    const ch = smoke.channel = pc.createDataChannel('control', {ordered:true});
    ch.onopen = () => ch.send(${JSON.stringify(JSON.stringify(gate.snapshot()))});
    ch.onmessage = e => smoke.inputs.push(e.data);
    await pc.setLocalDescription(await pc.createOffer());
    const p = sender.getParameters(); p.degradationPreference='maintain-resolution';
    p.encodings.forEach(x=>{x.scaleResolutionDownBy=1; x.maxFramerate=60;}); await sender.setParameters(p).catch(()=>{});
    return pc.localDescription.toJSON();
  })()`);
  send({ type: 'signal', kind: 'offer', value: offer });
  let answered = false; const pendingIce = [];
  await waitFor(async () => {
    for (const ice of await capturer.evaluate('smoke.ice.splice(0)')) send({ type: 'signal', kind: 'ice', value: ice });
    let m;
    while ((m = take('signal'))) {
      if (m.kind === 'answer') {
        await capturer.evaluate(`smoke.pc.setRemoteDescription(${JSON.stringify(m.value)}).then(()=>true)`); answered = true;
        for (const ice of pendingIce.splice(0)) await capturer.evaluate(`smoke.pc.addIceCandidate(${JSON.stringify(ice)}).then(()=>true)`);
      } else if (m.kind === 'ice') {
        if (answered) await capturer.evaluate(`smoke.pc.addIceCandidate(${JSON.stringify(m.value)}).then(()=>true)`); else pendingIce.push(m.value);
      }
    }
    return viewer.evaluate("document.querySelector('#video').videoWidth > 0 && document.querySelector('#placeholder').hidden");
  }, 'real captured-tab video', 25000);
  check('Real captured tab decoded over WebRTC');
  assert.equal(await viewer.evaluate("!!document.querySelector('#control, #send-text, #text, #name')"), false);
  check('No control switches or visible remote-text submission UI');
  async function resize(width, height, dpr) {
    await viewer.command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false });
    await waitFor(async () => {
      const actual = await source.evaluate('({w:innerWidth,h:innerHeight,dpr:devicePixelRatio})');
      return actual.w === width && actual.h === height && actual.dpr === dpr;
    }, 'source CSS viewport follows receiver');
    await waitFor(async () => {
      const actual = await viewer.evaluate("({w:document.querySelector('#video').videoWidth,h:document.querySelector('#video').videoHeight})");
      return Math.abs(actual.w - width*dpr) <= 2 && Math.abs(actual.h - height*dpr) <= 2;
    }, 'capture resolution follows CSS size and DPR', 12000);
    const layout = await viewer.evaluate("({w:innerWidth,h:innerHeight,r:document.querySelector('#video').getBoundingClientRect().toJSON(),scroll:document.documentElement.scrollHeight})");
    assert.equal(layout.r.x, 0); assert.equal(layout.r.y, 0); assert.equal(layout.r.width, width); assert.equal(layout.r.height, height); assert.equal(layout.scroll, height);
    report.sizes.push({width,height,dpr,video:await viewer.evaluate("({width:document.querySelector('#video').videoWidth,height:document.querySelector('#video').videoHeight})")});
  }
  await resize(1200, 800, 1); await resize(800, 1000, 1.5); await resize(1440, 900, 2);
  check('Landscape, portrait and HiDPI resize update layout AND encoded pixels without page margins');
  async function clickRemote(selector) {
    const box = await source.evaluate(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`);
    const v = await source.evaluate('({width:innerWidth,height:innerHeight})');
    const target = await viewer.evaluate(`(()=>{const v=document.querySelector('#video'),r=v.getBoundingClientRect();const s=Math.min(r.width/v.videoWidth,r.height/v.videoHeight);return {x:r.x+(r.width-v.videoWidth*s)/2+${(box.x+Math.min(box.width/2,60))/v.width}*v.videoWidth*s,y:r.y+(r.height-v.videoHeight*s)/2+${(box.y+box.height/2)/v.height}*v.videoHeight*s};})()`);
    for (const type of ['mousePressed','mouseReleased']) await viewer.command('Input.dispatchMouseEvent', {type,...target,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
    await delay(100);
  }
  const value = selector => source.evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
  await clickRemote('#count'); await waitFor(async () => await source.evaluate("document.querySelector('#counter').textContent") === '1', 'remote click');
  check('Clicking the displayed page operates the source directly');
  await clickRemote('#editor');
  for (const type of ['keyDown','keyUp']) await viewer.command('Input.dispatchKeyEvent', { type, key:'a',code:'KeyA',windowsVirtualKeyCode:65,...(type==='keyDown'?{text:'a'}:{}) });
  await waitFor(async () => await value('#editor') === 'a', 'direct ASCII typing');
  await viewer.command('Input.imeSetComposition', {text:'ni',selectionStart:2,selectionEnd:2});
  await waitFor(async () => (await value('#editor')).includes('ni'), 'inline IME preview');
  await viewer.command('Input.imeSetComposition', {text:'你好',selectionStart:2,selectionEnd:2});
  await viewer.command('Input.insertText', {text:'你好'});
  await waitFor(async () => await value('#editor') === 'a你好', 'IME single commit');
  await delay(200); assert.equal(await value('#editor'), 'a你好');
  check('Native browser composition events preview Chinese in-place and commit it exactly once');
  async function key(key, code, keyCode, modifiers = 0) {
    for (const type of ['rawKeyDown','keyUp']) await viewer.command('Input.dispatchKeyEvent', {type,key,code,windowsVirtualKeyCode:keyCode,modifiers});
    await delay(80);
  }
  await key('a','KeyA',65,2); await viewer.command('Input.insertText',{text:'replace'});
  await waitFor(async () => await value('#editor') === 'replace', 'Ctrl+A selection replacement');
  await key('Backspace','Backspace',8); await waitFor(async () => await value('#editor') === 'replac', 'Backspace');
  check('Ctrl+A and Backspace behave as normal page editing');
  await viewer.evaluate("window.dispatchEvent(new Event('blur')); document.querySelector('#keyboard-sink').focus(); true");
  await viewer.command('Input.insertText',{text:'!'}); await waitFor(async () => await value('#editor') === 'replac!', 'typing after focus return');
  check('Returning after blur does not require re-enabling control');
  await viewer.evaluate("(()=>{const e=new ClipboardEvent('paste',{clipboardData:new DataTransfer(),bubbles:true,cancelable:true});e.clipboardData.setData('text/plain',' 粘贴🙂');document.querySelector('#keyboard-sink').dispatchEvent(e);return true;})()");
  await waitFor(async () => (await value('#editor')).endsWith(' 粘贴🙂'), 'inline paste');
  check('Plain-text paste uses the displayed page, including Unicode and emoji');
  await key('a','KeyA',65,2); await delay(180);
  const copied = await viewer.evaluate("(()=>{const d=new DataTransfer();document.querySelector('#keyboard-sink').dispatchEvent(new ClipboardEvent('copy',{clipboardData:d,bubbles:true,cancelable:true}));return d.getData('text/plain');})()");
  assert.equal(copied, await value('#editor')); check('Page selection is available to the receiver copy event on HTTP');
  await clickRemote('#multiline');
  await viewer.command('Input.insertText',{text:'first'}); await key('Enter','Enter',13); await viewer.command('Input.insertText',{text:'second'});
  await waitFor(async () => await value('#multiline') === 'first\nsecond', 'multiline Enter');
  check('Enter edits multi-line text directly');
  await clickRemote('#editable'); await viewer.command('Input.insertText',{text:'富文本直接输入'});
  await waitFor(async () => await source.evaluate("document.querySelector('#editable').textContent") === '富文本直接输入', 'contenteditable text');
  check('Contenteditable fields accept direct text without an extra input panel');
  assert.equal(await source.evaluate('globalThis.originalState'), 'kept'); assert.ok((await source.evaluate('document.cookie')).includes('swm_test_session=existing'));
  check('Original document state and test login cookie remain intact');
  await delay(2200);
  const shot = await viewer.command('Page.captureScreenshot',{format:'png'});
  await writeFile('.local/receiver-ux-v2.png',Buffer.from(shot.data,'base64'));
  const endPoint = await viewer.evaluate("document.querySelector('#leave').click(); true");
  assert.equal(endPoint, true);
  await waitFor(() => viewer.evaluate("document.querySelector('#video').srcObject === null"), 'end clears video');
  engineStopped = true; clearInterval(poll); await waitFor(() => !pollBusy, 'input drain'); await controller.close();
  const restored = await source.evaluate('({width:innerWidth,height:innerHeight})');
  report.restore = { before: sourceOriginal, after: restored };
  // Chromium can round an odd backing-surface edge by one CSS pixel when a
  // HiDPI override is cleared. The native layout, not the emulated size, must return.
  assert.ok(Math.abs(restored.width-sourceOriginal.width)<=2 && Math.abs(restored.height-sourceOriginal.height)<=2, JSON.stringify(report.restore));
  assert.equal(pageCommands.some(m => ['Page.navigate','Page.reload','Page.bringToFront','Browser.setWindowBounds'].includes(m)),false);
  check('Stop clears media and restores the source viewport without moving its browser window');
  report.passed = true;
} catch (error) {
  report.passed = false; report.error = error.stack; process.exitCode = 1; console.error('FAIL', error.stack);
  if (source) report.source = await source.evaluate('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})').catch(()=>null);
  if (capturer) report.capture = await capturer.evaluate('smoke.media.getVideoTracks()[0].getSettings()').catch(()=>null);
} finally {
  engineStopped = true; clearInterval(poll); owner?.close();
  await controller?.close().catch(()=>{});
  if (control) { await control.command('Browser.close').catch(()=>{}); control.ws.close(); }
  if (browser?.pid) await new Promise(r => spawn('taskkill',['/PID',String(browser.pid),'/T','/F'],{stdio:'ignore',windowsHide:true}).on('close',r));
  server?.kill(); captureServer.close();
  await delay(250); await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100}).catch(()=>{});
  report.finishedAt = new Date().toISOString(); await writeFile(`.local/ux-v2-${report.mode}.json`,JSON.stringify(report,null,2));
}
