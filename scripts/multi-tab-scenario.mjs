// Real extension scenario, invoked by extension-smoke.mjs --multi-tab.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { clipboardScenario } from './clipboard-scenario.mjs';
export async function multiTabScenario({ control, attach, waitFor, origin, admin, id, check, report }) {
  const pages = {}, shares = {}, viewers = {};
  for (const name of ['A', 'B', 'C']) {
    const page = await control.page(origin + '/test-page?multi=' + name); pages[name] = page;
    await waitFor(() => page.evaluate("!!document.querySelector('#editor')"), 'multi fixture ' + name);
    const color = name === 'A' ? 'rgb(230,40,40)' : 'rgb(40,210,70)';
    await page.evaluate(`(() => { document.title='Tab ${name} - independent sharing'; document.querySelector('#editor').value='';
      const marker=document.createElement('div'); marker.id='tab-identity';
      marker.style.cssText='position:fixed;left:0;top:0;width:64px;height:64px;z-index:999999;background:${color}';
      document.body.append(marker); globalThis.identity='${name}'; return true; })()`);
  }
  async function popupFor(name) {
    await control.command('Target.activateTarget', { targetId: pages[name].targetId });
    const old = (await control.command('Target.getTargets')).targetInfos.find(t => t.url === `chrome-extension://${id}/popup.html`);
    if (old) await control.command('Target.closeTarget', { targetId: old.targetId });
    const tab = await waitFor(async () => (await control.command('Target.getTargets', { filter: [{ type: 'tab', exclude: false }] })).targetInfos.find(t => t.url === origin + '/test-page?multi=' + name), 'source tab ' + name);
    await control.command('Extensions.triggerAction', { id, targetId: tab.targetId });
    const pt = await waitFor(async () => (await control.command('Target.getTargets')).targetInfos.find(t => t.url === `chrome-extension://${id}/popup.html`), 'multi popup');
    const popup = await attach(pt.targetId);
    await waitFor(() => popup.evaluate("document.readyState==='complete'&&document.querySelector('#current-tab').textContent.length>0"), 'multi popup ready');
    return popup;
  }
  for (const name of ['A', 'B']) {
    const popup = await popupFor(name);
    assert.equal(await popup.evaluate("document.querySelector('#setup').hidden"), false, 'a different tab has its own Start panel');
    await popup.evaluate(`document.querySelector('#server').value=${JSON.stringify(origin)}; document.querySelector('#admin').value=${JSON.stringify(admin)}; document.querySelector('#start').click(); true`);
    const invite = await waitFor(() => popup.evaluate("document.querySelector('#invite').value"), 'independent link ' + name);
    shares[name] = await popup.evaluate("(async () => { const [tab]=await chrome.tabs.query({active:true,currentWindow:true}); return (await chrome.runtime.sendMessage({target:'worker',command:'status',tabId:tab.id})).value; })()");
    viewers[name] = await control.page(invite);
    await waitFor(() => viewers[name].evaluate("document.querySelector('#video').videoWidth>0&&document.querySelector('#placeholder').hidden"), 'multi video ' + name);
  }
  assert.notEqual(shares.A.invite, shares.B.invite); assert.notEqual(shares.A.sessionId, shares.B.sessionId);
  check('Two source tabs have distinct live links and independent receiver connections');
  for (const [name, width, height] of [['A', 1100, 700], ['B', 800, 950]]) {
    await viewers[name].command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await waitFor(() => viewers[name].evaluate(`document.querySelector('#video').videoWidth===${width}&&document.querySelector('#video').videoHeight===${height}`), 'independent geometry ' + name);
    assert.deepEqual(await pages[name].evaluate('[innerWidth,innerHeight]'), [width, height]);
  }
  assert.deepEqual(await pages.A.evaluate('[innerWidth,innerHeight]'), [1100, 700]);
  check('Each receiver controls only its own source viewport and decoded video size');
  let popup = await popupFor('C');
  await waitFor(() => popup.evaluate("document.querySelector('#sharing-count').textContent==='2'"), 'two entries on unshared tab');
  assert.equal(await popup.evaluate("document.querySelector('#setup').hidden"), false);
  const captured = await popup.evaluate("chrome.tabCapture.getCapturedTabs().then(ts=>ts.filter(t=>t.status==='active').map(t=>t.tabId).sort((a,b)=>a-b))");
  assert.deepEqual(captured, [shares.A.tabId, shares.B.tabId].sort((a,b)=>a-b));
  const nativeC = await pages.C.evaluate('[innerWidth,innerHeight]');
  await pages.C.evaluate("document.querySelector('#editor').value='C-local-only'; true");
  const shot = await popup.command('Page.captureScreenshot', { format: 'png' });
  await writeFile(`.local/multi-tab-popup-${report.mode}.png`, Buffer.from(shot.data, 'base64'));
  async function type(name, text) {
    const box = await pages[name].evaluate("document.querySelector('#editor').getBoundingClientRect().toJSON()");
    for (const event of ['mousePressed', 'mouseReleased']) await viewers[name].command('Input.dispatchMouseEvent', {
      type: event, x: box.x + 30, y: box.y + 20, button: 'left', buttons: event === 'mousePressed' ? 1 : 0, clickCount: 1,
    });
    await viewers[name].command('Input.insertText', { text });
    await waitFor(() => pages[name].evaluate(`document.querySelector('#editor').value.includes(${JSON.stringify(text)})`), 'background input ' + name);
  }
  await Promise.all([type('A', 'receiver-A-only'), type('B', 'receiver-B-only')]);
  assert.equal(await pages.A.evaluate("document.querySelector('#editor').value"), 'receiver-A-only');
  assert.equal(await pages.B.evaluate("document.querySelector('#editor').value"), 'receiver-B-only');
  assert.equal(await pages.C.evaluate("document.querySelector('#editor').value"), 'C-local-only');
  assert.deepEqual(await pages.C.evaluate('[innerWidth,innerHeight]'), nativeC);
  assert.equal(await popup.evaluate("chrome.tabs.query({active:true,currentWindow:true}).then(ts=>ts[0].url.endsWith('multi=C'))"), true, 'remote input must not activate a shared source');
  check('Background A/B accept independent simultaneous inputs while unshared C remains unchanged');
  for (const [name, rgb] of [['A', [230, 40, 40]], ['B', [40, 210, 70]]]) {
    await waitFor(async () => {
      const pixel = await viewers[name].evaluate("(() => { const v=document.querySelector('#video'),c=document.createElement('canvas'); c.width=v.videoWidth;c.height=v.videoHeight; const x=c.getContext('2d');x.drawImage(v,0,0);return [...x.getImageData(32,32,1,1).data].slice(0,3); })()");
      return pixel.every((v, i) => Math.abs(v - rgb[i]) < 65);
    }, 'correct tab pixel ' + name);
  }
  check('Decoded video pixels identify A and B, even with C selected in the host browser');
  if (process.argv.includes('--clipboard')) await clipboardScenario({pages,viewers,popup,control,attach,waitFor,check});
  const streamB = await viewers.B.evaluate("document.querySelector('#video').srcObject.id");
  await viewers.A.command('Page.reload', { ignoreCache: true });
  await waitFor(() => viewers.A.evaluate("document.querySelector('#video').videoWidth>0&&document.querySelector('#placeholder').hidden"), 'A reconnect');
  assert.equal(await viewers.B.evaluate("document.querySelector('#video').srcObject.id"), streamB);
  check('Receiver A refresh reconnects without replacing receiver B media');
  popup = await popupFor('C');
  await waitFor(() => popup.evaluate(`Boolean(document.querySelector('#sharing-list li[data-tab-id="${shares.A.tabId}"]'))`), 'A list action');
  await popup.evaluate(`document.querySelector('#sharing-list li[data-tab-id="${shares.A.tabId}"] button:last-of-type').click(); true`);
  await waitFor(() => viewers.A.evaluate("document.querySelector('#video').srcObject===null"), 'only A ended');
  assert.equal(await viewers.B.evaluate("document.querySelector('#video').srcObject.id"), streamB);
  await type('B', 'B-still-works');
  await waitFor(() => popup.evaluate("document.querySelector('#sharing-count').textContent==='1'"), 'B remains listed');
  assert.deepEqual(await pages.B.evaluate('[innerWidth,innerHeight]'), [800, 950]);
  await waitFor(async () => {
    const actual = await pages.A.evaluate('[innerWidth,innerHeight]');
    return actual.every((v, i) => Math.abs(v - nativeC[i]) <= 2);
  }, 'only A returns to the native viewport');
  check('Stopping A from the list restores only A; B keeps its link, media and input');
  await control.command('Target.closeTarget', { targetId: pages.B.targetId });
  await waitFor(() => viewers.B.evaluate("document.querySelector('#video').srcObject===null"), 'B source closed');
  await waitFor(() => popup.evaluate("document.querySelector('#sharing-count').textContent==='0'"), 'all shares removed');
  await waitFor(() => popup.evaluate("chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']}).then(x=>x.length===0)"), 'last share releases offscreen');
  assert.equal(await pages.C.evaluate("document.querySelector('#editor').value"), 'C-local-only');
  check('Closing B ends only B; the final share releases the media document and C stays private');
  report.multiTab = { independentSessions: 2, unsharedTabs: 1, viewports: { A: [1100, 700], B: [800, 950] } };
}
