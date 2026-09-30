// Runs production MV3 worker/offscreen/tabCapture in a disposable Chrome profile.
// The copied manifest pregrants ONLY the test service host; the test extension ID
// is allowlisted to automate tabCapture invocation in headless Chrome. No normal
// profile, account page, browser security flags or production manifest are changed.
import assert from 'node:assert/strict';
import { multiTabScenario } from './multi-tab-scenario.mjs';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,cp,mkdir} from 'node:fs/promises';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {tmpdir,networkInterfaces} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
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
    return { targetId, sessionId, command, async evaluate(expression) {
      const r = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    } };
  }
}
const headed=process.argv.includes('--headed'),lan=process.argv.includes('--lan-http');
const report={scope:'Production chrome.tabCapture/getUserMedia/offscreen/replaceTrack/WebRTC/receiver; isolated extension auto-grant only',mode:headed?'headed':'headless',lan,checks:[],sizes:[]};
const check=message=>{report.checks.push(message);console.log('PASS',message);};
const profile=await mkdtemp(join(tmpdir(),'swm-tab-capture-'));
let browser,control,server,source,viewer,popup,reference,alternateHost;
async function waitFor(fn,label,timeout=15000){const until=Date.now()+timeout;let last;while(Date.now()<until){try{const r=await fn();if(r)return r;}catch(e){last=e;}await delay(80);}throw new Error(label+(last?': '+last.message:''));}
async function attach(targetId){
 const {sessionId}=await control.command('Target.attachToTarget',{targetId,flatten:true});
 const command=(m,p)=>control.command(m,p,sessionId);await command('Runtime.enable');
 return {targetId,command,async evaluate(expression){const r=await command('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}};
}
try {
 await mkdir('.local',{recursive:true});
 const probe=createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
 const ip=lan?(process.env.SWM_TEST_LAN_IP||Object.values(networkInterfaces()).flat().find(x=>x?.family==='IPv4'&&!x.internal&&!x.address.startsWith('169.254.'))?.address):'127.0.0.1';
 assert.ok(ip,'No LAN address'); const origin=process.env.SWM_TEST_REMOTE_ORIGIN||`http://${ip}:${port}`,admin=process.env.SWM_TEST_REMOTE_ADMIN||'tab-capture-fixture-'.repeat(4);
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('SWM_')));
 Object.assign(env,{SWM_BIND:`0.0.0.0:${port}`,SWM_PUBLIC_ORIGIN:origin,SWM_ADMIN_TOKEN:admin});
 if (!process.env.SWM_TEST_REMOTE_ORIGIN) server=spawn(process.env.SWM_TEST_BINARY||resolve('target/debug/share-my-window'+(process.platform==='win32'?'.exe':'')),[],{env,stdio:'ignore',windowsHide:true});
 report.server=await waitFor(async()=>{const r=await fetch(origin+'/health');return r.ok?await r.json():null;},'test service'); report.hostPlatform=process.platform;
 const extArg=process.argv.indexOf('--extension');const extension=join(profile,'extension');
 await cp(resolve(extArg>=0?process.argv[extArg+1]:'extension'),extension,{recursive:true});
 const manifest=JSON.parse(await readFile(join(extension,'manifest.json'),'utf8'));
 report.extensionVersion=manifest.version;
 const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'});
 manifest.key=publicKey.toString('base64');manifest.host_permissions=[`${new URL(origin).protocol}//${new URL(origin).hostname}/*`];await writeFile(join(extension,'manifest.json'),JSON.stringify(manifest));
 const testId=createHash('sha256').update(publicKey).digest('hex').slice(0,32).replace(/[0-9a-f]/g,x=>String.fromCharCode(97+parseInt(x,16)));
 const native=process.argv.includes('--native-landscape')?'1400,900':'960,1100';
 const flags=['--no-first-run','--no-default-browser-check','--disable-sync','--disable-background-networking','--enable-unsafe-extension-debugging',`--allowlisted-extension-id=${testId}`,'--remote-debugging-port=0',`--user-data-dir=${profile}`,`--window-size=${native}`,'about:blank'];
 if(!headed)flags.unshift('--headless=new');
 browser=spawn(process.env.SWM_TEST_BROWSER||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':'/usr/bin/google-chrome'),flags,{stdio:'ignore',windowsHide:true});
 const endpoint=await waitFor(async()=>{const l=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).trim().split(/\r?\n/);return `ws://127.0.0.1:${l[0]}${l[1]}`;},'test browser');
 control=new CDP(await websocket(endpoint));report.browser=await control.command('Browser.getVersion');
 const {id}=await control.command('Extensions.loadUnpacked',{path:extension});
 if(process.argv.includes('--multi-tab')) {
   await multiTabScenario({control,attach,waitFor,origin,admin,id,check,report}); report.passed=true;
 } else {
 const {targetId}=await control.command('Target.createTarget',{url:origin+'/test-page'});
 source=await attach(targetId);await waitFor(()=>source.evaluate("!!document.querySelector('#editor')"),'fixture');
 report.sourceBefore=await source.evaluate('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})');
 report.windowBefore=(await control.command('Browser.getWindowForTarget',{targetId})).bounds;
 reference=await control.page('about:blank');
 await source.evaluate(`(()=>{globalThis.originalFixture='unchanged';document.querySelector('#editor').value='';const colors=['rgb(230,40,40)','rgb(40,210,70)','rgb(40,80,230)','rgb(220,210,40)'];globalThis.cornerClicks=[];colors.forEach((color,i)=>{const e=document.createElement('button');e.id='corner-'+i;e.style.cssText='position:fixed;width:64px;height:64px;padding:0;border:0;border-radius:0;z-index:999999;background:'+color+';'+(i%2?'right:0':'left:0')+';'+(i<2?'top:0':'bottom:0');e.onclick=()=>cornerClicks.push(i);document.body.appendChild(e);});return true;})()`);
 await control.command('Target.activateTarget',{targetId});
 const tab=await waitFor(async()=>(await control.command('Target.getTargets',{filter:[{type:'tab',exclude:false}]})).targetInfos.find(t=>t.url===origin+'/test-page'),'tab target');
 async function openPopup(){
   // The popup is scoped to the selected source tab, not the browser globally.
   await control.command('Target.activateTarget',{targetId});
   const previous=(await control.command('Target.getTargets')).targetInfos.find(t=>t.url===`chrome-extension://${id}/popup.html`);
   if(previous) await control.command('Target.closeTarget',{targetId:previous.targetId});
   let pt;
   if(!pt){
     await control.command('Extensions.triggerAction',{id,targetId:tab.targetId});
     pt=await waitFor(async()=>(await control.command('Target.getTargets')).targetInfos.find(t=>t.url===`chrome-extension://${id}/popup.html`),'extension popup');
   }
   const page=await attach(pt.targetId);await waitFor(()=>page.evaluate("document.readyState==='complete'&&!!document.querySelector('#server')"),'popup ready');await delay(200);return page;
 }
 popup=await openPopup();
 await popup.evaluate(`document.querySelector('#server').value=${JSON.stringify(origin)};document.querySelector('#admin').value=${JSON.stringify(admin)};document.querySelector('#degradation').value='maintain-framerate';document.querySelector('#start').click();true`);
 const invite=await waitFor(()=>popup.evaluate("document.querySelector('#invite').value"),'share link');
 await waitFor(()=>popup.evaluate("document.querySelector('#quality').textContent.includes('流畅优先')"),'selected video policy');
 check('Selected degradation preference reaches the real share session');
 viewer=await control.page(invite);
 await waitFor(()=>viewer.evaluate("document.querySelector('#video').videoWidth>0 && document.querySelector('#placeholder').hidden"),'decoded production capture');
 check('Production extension shares a real existing tab with automatic receiver control');
 await viewer.command('Page.reload',{ignoreCache:true});
 await waitFor(()=>viewer.evaluate("document.querySelector('#video').videoWidth>0 && document.querySelector('#placeholder').hidden"),'receiver refresh reconnect');
 check('Receiver refresh reconnects from session storage without a new link');
 const previousViewer=viewer;
 viewer=await control.page(invite);
 await waitFor(()=>viewer.evaluate("document.querySelector('#video').videoWidth>0 && document.querySelector('#placeholder').hidden"),'replacement viewer capture');
 await waitFor(()=>previousViewer.evaluate("document.querySelector('#video').srcObject===null"),'previous viewer replaced');
 check('Opening the same link in a newer browser connection replaces the previous viewer');
 await control.command('Target.closeTarget',{targetId:previousViewer.targetId}).catch(()=>{});
 const alternateRoom=await (await fetch(origin+'/api/rooms',{method:'POST',headers:{Authorization:`Bearer ${admin}`}})).json();
 alternateHost=await websocket(origin.replace('http:','ws:')+'/ws');const alternateInbox=[];
 alternateHost.addEventListener('message',e=>alternateInbox.push(JSON.parse(e.data)));
 const alternateTake=type=>{const i=alternateInbox.findIndex(m=>m.type===type);return i<0?null:alternateInbox.splice(i,1)[0];};
 alternateHost.send(JSON.stringify({type:'join',role:'host',room:alternateRoom.room,token:alternateRoom.hostToken,name:''}));
 await waitFor(()=>alternateTake('joined'),'alternate host joins');
 const alternateInvite=`${origin}/#room=${alternateRoom.room}&token=${alternateRoom.viewerToken}`;
 await viewer.evaluate(`location.href=${JSON.stringify(alternateInvite)};true`);
 await waitFor(()=>alternateTake('pending'),'same-tab alternate invite joins');
 await waitFor(()=>viewer.evaluate(`location.hash===''&&sessionStorage.getItem('share-my-window-invite')?.includes(${JSON.stringify(alternateRoom.room)})`),'alternate invite persisted and scrubbed');
 check('Same receiver tab switches from one invitation to another without a reload');
 alternateHost.send(JSON.stringify({type:'end'}));
 await waitFor(()=>viewer.evaluate("document.querySelector('#status').textContent.includes('分享已结束')"),'alternate room closed');
 await viewer.evaluate(`location.href=${JSON.stringify(invite)};true`);
 await waitFor(()=>viewer.evaluate("document.querySelector('#video').videoWidth>0 && document.querySelector('#placeholder').hidden"),'same-tab return to original share',25000);
 await waitFor(()=>viewer.evaluate(`location.hash===''&&sessionStorage.getItem('share-my-window-invite')?.includes(${JSON.stringify(new URL(invite).hash.match(/room=([^&]+)/)[1])})`),'original invite restored');
 alternateHost.close();alternateHost=null;
 check('Same receiver tab can return to the original invitation after switching rooms');
 if(headed){
   await source.evaluate(`(()=>{globalThis.imagePaste=null;document.addEventListener('paste',e=>{const item=[...e.clipboardData.items].find(x=>x.type.startsWith('image/'));if(item){const file=item.getAsFile();globalThis.imagePaste={type:item.type,size:file?.size||0};}},{capture:true});document.querySelector('#editor').focus();return true;})()`);
   const png=[137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1,8,6,0,0,0,31,21,196,137,0,0,0,13,73,68,65,84,120,156,99,248,207,192,240,31,0,5,0,1,255,137,153,61,29,0,0,0,0,73,69,78,68,174,66,96,130];
   await viewer.evaluate(`(()=>{const file=new File([Uint8Array.from(${JSON.stringify(png)})],'pixel.png',{type:'image/png'}),dt=new DataTransfer();dt.items.add(file);return document.querySelector('#keyboard-sink').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));})()`);
   await waitFor(()=>source.evaluate("imagePaste?.type==='image/png'&&imagePaste.size>0"),'image clipboard paste',10000);
   check('PNG clipboard image crosses the real DataChannel and reaches the source page paste event');
 }
 if(lan){assert.equal(await viewer.evaluate('isSecureContext'),false);check('Production capture also works with a LAN HTTP receiver');}
 async function size(width,height,dpr){
   await viewer.command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:false});
   const expected=[Math.round(width*dpr),Math.round(height*dpr)];
   await waitFor(async()=>{const a=await viewer.evaluate("[document.querySelector('#video').videoWidth,document.querySelector('#video').videoHeight]");return Math.abs(a[0]-expected[0])<=2&&Math.abs(a[1]-expected[1])<=2;},`decoded frame ${expected.join('x')}`,10000);
   const page=await source.evaluate('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})');
   assert.equal(page.width,width);assert.equal(page.height,height);assert.equal(page.dpr,dpr);
   const rgb=[[230,40,40],[40,210,70],[40,80,230],[220,210,40]];
   let pixels;
   await waitFor(async()=>{pixels=await viewer.evaluate(`(()=>{const v=document.querySelector('#video'),c=document.createElement('canvas');c.width=v.videoWidth;c.height=v.videoHeight;const x=c.getContext('2d');x.drawImage(v,0,0);const k=${24*dpr};return [[k,k],[c.width-k,k],[k,c.height-k],[c.width-k,c.height-k]].map(([a,b])=>Array.from(x.getImageData(Math.floor(a),Math.floor(b),1,1).data).slice(0,3));})()`);return pixels.every((p,i)=>p.every((c,j)=>Math.abs(c-rgb[i][j])<65));},'all four corners visible: no black bars, clipping or transposition');
   const video=await viewer.evaluate("({width:document.querySelector('#video').videoWidth,height:document.querySelector('#video').videoHeight,diagnostics:document.querySelector('#dimensions').title})");
   report.sizes.push({width,height,dpr,video,pixels});console.log('FRAME',JSON.stringify(report.sizes.at(-1)));
   for(const [x,y] of [[24,24],[width-24,24],[24,height-24],[width-24,height-24]]){
     for(const type of ['mousePressed','mouseReleased'])await viewer.command('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
   }
   await waitFor(async()=>await source.evaluate('cornerClicks.length')>=report.sizes.length*4,'corner clicks arrive');
 }
 for(const value of [[1600,900,1],[800,1200,1],[1440,900,2],[1912,948,1]])await size(...value);
 check('Landscape/portrait/HiDPI frames match receiver geometry with all four uncropped corners');
 assert.deepEqual(await source.evaluate('cornerClicks'),Array.from({length:4},()=>[0,1,2,3]).flat());
 check('Clicks near every video corner map to the original page after each resize');
 const box=await source.evaluate("document.querySelector('#editor').getBoundingClientRect().toJSON()");
 for(const type of ['mousePressed','mouseReleased'])await viewer.command('Input.dispatchMouseEvent',{type,x:box.x+40,y:box.y+20,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
 await viewer.command('Input.insertText',{text:'resize remains usable'});
 await waitFor(async()=>await source.evaluate("document.querySelector('#editor').value")==='resize remains usable','typing after recapture');
 assert.equal(await source.evaluate('originalFixture'),'unchanged');check('Recapture keeps the document state and direct typing; no reload or reconnection');
 await delay(1900);const shot=await viewer.command('Page.captureScreenshot',{format:'png'});await writeFile(`.local/capture-fixed-${report.mode}${lan?'-lan':''}.png`,Buffer.from(shot.data,'base64'));
 await viewer.evaluate("document.querySelector('#leave').click();true");
 await waitFor(()=>viewer.evaluate("document.querySelector('#video').srcObject===null"),'viewer media cleanup');
 popup=await openPopup();
 await waitFor(()=>popup.evaluate("document.querySelector('#state').textContent.includes('等待')"),'host remains waiting after viewer leaves');
 assert.equal(await source.evaluate('innerWidth'),1912);
 assert.equal(await source.evaluate('innerHeight'),948);
 check('Viewer disconnect leaves the share alive and waiting for the same link');
 await popup.evaluate("document.querySelector('#stop').click();true");
 await waitFor(()=>popup.evaluate("!document.querySelector('#setup').hidden"),'host share stopped');
 // Returning to the source updates Chrome's per-tab infobar layout. This is
 // a test action after stop, NOT a focus/activation call in production code.
 await control.command('Target.activateTarget',{targetId});
 // Chrome's real debugging infobar changes available tab height. Compare with
 // an unemulated tab in the same window, not with a pre-infobar height.
 await waitFor(async()=>{const v=await source.evaluate('({width:innerWidth,height:innerHeight})');const n=await reference.evaluate('({width:innerWidth,height:innerHeight})');report.nativeAfter=n;return Math.abs(v.width-n.width)<=2&&Math.abs(v.height-n.height)<=2;},'source native viewport restored');
 report.windowAfter=(await control.command('Browser.getWindowForTarget',{targetId})).bounds;
 assert.deepEqual(report.windowAfter,report.windowBefore,'native source window must not be resized');
 report.sourceAfter=await source.evaluate('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})');check('Host stop cleans capture tracks and restores the source viewport');report.passed=true;
 }
} catch(error){report.passed=false;report.error=error.stack;if(source)report.sourceAfter=await source.evaluate('({width:innerWidth,height:innerHeight,dpr:devicePixelRatio})').catch(()=>null);console.error('RESTORE',JSON.stringify({before:report.sourceBefore,after:report.sourceAfter}));process.exitCode=1;console.error('FAIL',error.stack);if(viewer){report.actual=await viewer.evaluate("({width:innerWidth,height:innerHeight,video:[document.querySelector('#video').videoWidth,document.querySelector('#video').videoHeight],notice:document.querySelector('#notice').textContent})").catch(()=>null);console.error('ACTUAL',JSON.stringify(report.actual));}}
finally{alternateHost?.close();if(control){await control.command('Browser.close').catch(()=>{});control.ws.close();}if(browser?.pid&&process.platform==='win32')await new Promise(r=>spawn('taskkill',['/PID',String(browser.pid),'/T','/F'],{stdio:'ignore',windowsHide:true}).on('close',r));if(process.platform!=='win32')browser?.kill();server?.kill();await delay(250);await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100}).catch(()=>{});report.finishedAt=new Date().toISOString();await writeFile(`.local/capture-${report.mode}${lan?'-lan':''}${process.argv.includes('--multi-tab')?'-multi':''}.json`,JSON.stringify(report,null,2));}
