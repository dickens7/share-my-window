import assert from 'node:assert/strict';
// Real receiver paste -> production DataChannel -> host native image paste.
export async function clipboardScenario({ pages, viewers, popup, control, attach, waitFor, check }) {
  for (const name of ['A', 'B']) await pages[name].evaluate(`(() => {
    const target=document.createElement('div'); target.id='image-target'; target.contentEditable='true';
    target.style.cssText='position:fixed;bottom:20px;right:20px;width:260px;height:150px;background:white;z-index:99999';
    document.body.append(target); globalThis.receivedImages=[];
    document.addEventListener('paste', e => {
      const file=[...e.clipboardData.items].find(i=>i.type.startsWith('image/'))?.getAsFile();
      if (!file) return;
      const record={trusted:e.isTrusted,type:file.type,target:e.target.id};
      createImageBitmap(file).then(bitmap=>{
        const c=document.createElement('canvas');c.width=bitmap.width;c.height=bitmap.height;
        const x=c.getContext('2d');x.drawImage(bitmap,0,0);
        Object.assign(record,{width:bitmap.width,height:bitmap.height,pixel:[...x.getImageData(0,0,1,1).data]});
        bitmap.close(); receivedImages.push(record);
      });
    },true); return true;
  })()`);
  const offscreenTarget = (await control.command('Target.getTargets')).targetInfos.find(t => t.url.endsWith('/offscreen.html'));
  const offscreen = await attach(offscreenTarget.targetId);
  await offscreen.command('Network.enable');
  const posts = [];
  const monitor = event => { const m=JSON.parse(event.data); if(m.method==='Network.requestWillBeSent' && m.params.request.method==='POST') posts.push(m.params.request.url); };
  control.ws.addEventListener('message', monitor);
  async function send(name, mime, color) {
    const box=await pages[name].evaluate("document.querySelector('#image-target').getBoundingClientRect().toJSON()");
    for(const type of ['mousePressed','mouseReleased']) await viewers[name].command('Input.dispatchMouseEvent', {
      type,x:box.x+20,y:box.y+20,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1,
    });
    await waitFor(()=>pages[name].evaluate("document.activeElement.id==='image-target'"),'image target focused '+name);
    await viewers[name].evaluate(`(async()=>{
      const c=document.createElement('canvas');c.width=8;c.height=8;const x=c.getContext('2d');
      x.fillStyle=${JSON.stringify(color)};x.fillRect(0,0,8,8);
      const blob=await new Promise(resolve=>c.toBlob(resolve,${JSON.stringify(mime)},1));
      const dt=new DataTransfer();dt.items.add(new File([blob],'fixture-image',{type:blob.type}));
      document.querySelector('#keyboard-sink').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));return true;
    })()`);
  }
  try {
    for (const [round, mime] of ['image/png','image/jpeg','image/webp','image/png'].entries()) {
      await Promise.all([send('A',mime,'rgb(230,30,30)'),send('B',mime,'rgb(30,220,50)')]);
      for (const [name, expected] of [['A',[230,30,30]],['B',[30,220,50]]]) {
        await waitFor(()=>pages[name].evaluate(`receivedImages.length===${round+1}`),'native image '+name+' '+mime);
        const image=await pages[name].evaluate('receivedImages.at(-1)');
        assert.equal(image.trusted,true);assert.equal(image.type,'image/png');assert.equal(image.target,'image-target');
        assert.deepEqual([image.width,image.height],[8,8]);
        assert.ok(expected.every((v,i)=>Math.abs(v-image.pixel[i])<25),'native pixels must identify the correct tab');
        await waitFor(()=>pages[name].evaluate("[...document.querySelectorAll('#image-target img')].some(i=>i.complete&&i.naturalWidth===8&&i.src.startsWith('data:image/png'))"),'default rich-text image remains valid '+name);
      }
      assert.equal(await popup.evaluate("chrome.tabs.query({active:true,currentWindow:true}).then(t=>t[0].url.endsWith('multi=C'))"),true);
      assert.equal(await pages.C.evaluate("document.querySelector('#editor').value"),'C-local-only');
    }
    assert.deepEqual(posts,[], 'image data must never be posted to the signaling server');
    await waitFor(()=>offscreen.evaluate("document.querySelectorAll('iframe').length===0"),'temporary clipboard frames released');
    const permissions=await popup.evaluate('chrome.runtime.getManifest().permissions');
    assert.ok(permissions.includes('clipboardWrite'));assert.ok(!permissions.includes('clipboardRead'));
    check('PNG/JPEG/WebP paste as trusted PNG files into background A/B, with correct pixels and C still selected');
    check('Native rich-text insertion survives temporary resource cleanup; no clipboard HTTP requests or clipboardRead permission');
  } finally { control.ws.removeEventListener('message',monitor); }
}
