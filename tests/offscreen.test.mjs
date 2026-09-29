import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
test('real offscreen code renews tab capture with exact geometry without reconnecting WebRTC', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis,'navigator');
  const globals = {chrome:globalThis.chrome,WebSocket:globalThis.WebSocket,RTCPeerConnection:globalThis.RTCPeerConnection,
    document:globalThis.document,createImageBitmap:globalThis.createImageBitmap,fetch:globalThis.fetch};
  let listener,socket,encoding,ids=0,replacements=0,connections=0;
  const notifications=[],messages=[],sent=[],opened=[],tracks=[],channels=[],clipboardPosts=[];
  const id='a'.repeat(32);
  const rpc=(command,extra={})=>new Promise(resolve=>listener({target:'offscreen',sessionId:'session',command,...extra},{id,url:`chrome-extension://${id}/worker.js`},resolve));
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{
    mediaDevices:{getUserMedia:async c=>{
      opened.push(c); const m=c.video.mandatory;
      const track={readyState:'live',contentHint:'',onended:null,stop(){this.readyState='ended';},getSettings:()=>({width:m.maxWidth,height:m.maxHeight})};
      tracks.push(track); return {getTracks:()=>[track],getVideoTracks:()=>[track]};
    }},
  }});
  globalThis.createImageBitmap=async()=>({width:1,height:1,close(){}});
  globalThis.document={createElement:tag=>tag==='canvas'?{
    width:0,height:0,getContext:()=>({drawImage(){},getImageData:()=>({data:new Uint8ClampedArray([255,0,0,255])})})
  }:{}};
  globalThis.fetch=async(url,options)=>{clipboardPosts.push({url,options});return {ok:true,status:204};};
  globalThis.chrome={runtime:{id,getURL:p=>`chrome-extension://${id}/${p}`,onMessage:{addListener:f=>{listener=f;}},sendMessage:async m=>{
    notifications.push(m);
    if(m.command==='capture-id')return {ok:true,value:`renewed-${++ids}`};
    if(m.command==='approved')await rpc('gate',{gate:{type:'gate',enabled:true,generation:1}});
    return {ok:true,value:{alive:true}};
  }}};
  globalThis.WebSocket=class {
    static OPEN=1;
    constructor(){socket=this;this.readyState=1;queueMicrotask(()=>this.onopen());}
    send(raw){const m=JSON.parse(raw);messages.push(m);if(m.type==='join')queueMicrotask(()=>this.onmessage({data:JSON.stringify({type:'joined'})}));}
    close(){this.readyState=3;}
  };
  globalThis.RTCPeerConnection=class {
    constructor(){connections++;}
    addTrack(){return {getParameters:()=>({encodings:[{}]}),setParameters:async p=>{encoding=p;},replaceTrack:async track=>{assert.equal(track.readyState,'live');replacements++;}};}
    createDataChannel(label){
      const channel={label,readyState:'connecting',bufferedAmount:0,
        send:data=>{if(label==='control'&&typeof data==='string')sent.push(JSON.parse(data));},
        close(){this.readyState='closed';}};
      channels.push(channel);return channel;
    }
    async createOffer(){return {type:'offer',sdp:'v=0'};}
    async setLocalDescription(sdp){this.localDescription={toJSON:()=>sdp};}
    close(){}
  };
  try {
    await import('../extension/offscreen.js');
    assert.equal((await rpc('capture',{streamId:'initial-tab',width:960,height:1100,degradationPreference:'maintain-framerate'})).ok,true);
    assert.equal(opened[0].video.mandatory.maxWidth,960);
    assert.equal((await rpc('connect',{server:'http://192.168.1.20:18787',room:{room:'a'.repeat(64),hostToken:'b'.repeat(64),expiresAt:0}})).ok,true);
    socket.onmessage({data:JSON.stringify({type:'pending'})});await delay(5);assert.ok(messages.some(m=>m.type==='approve'));
    socket.onmessage({data:JSON.stringify({type:'approved'})});await delay(5);
    const firstControl=channels.find(c=>c.label==='control'), firstClipboard=channels.find(c=>c.label==='clipboard');
    firstControl.readyState='open';firstControl.onopen();firstClipboard.readyState='open';assert.equal(sent[0].enabled,true);
    const payload={type:'viewport',width:1600,height:900,dpr:1,pixelWidth:1600,pixelHeight:900};
    assert.equal((await rpc('resize',{payload})).ok,true);
    assert.equal(ids,1);assert.equal(replacements,1);assert.equal(connections,1);
    assert.equal(tracks[0].readyState,'ended');assert.equal(tracks[0].onended,null);
    assert.equal(opened[1].video.mandatory.minWidth,1600);assert.equal(opened[1].video.mandatory.minHeight,900);
    assert.ok(sent.some(m=>m.type==='viewport'&&m.captureWidth===1600&&m.captureHeight===900));
    await rpc('resize',{payload});assert.equal(ids,1,'unchanged navigation geometry must not recapture');
    await Promise.all([rpc('resize',{payload:{...payload,pixelWidth:800,pixelHeight:1200}}),rpc('resize',{payload:{...payload,pixelWidth:2880,pixelHeight:1800}})]);
    assert.equal(ids,3);assert.equal(replacements,3);assert.equal(connections,1);
    assert.equal(tracks.at(-1).getSettings().width,2880);assert.equal(tracks.at(-1).readyState,'live');
    assert.equal(encoding.degradationPreference,'maintain-framerate');
    firstControl.onmessage({data:'{"input":"sample"}'});await delay(5);assert.ok(notifications.some(m=>m.command==='input'));
    firstClipboard.onmessage({data:JSON.stringify({type:'clipboard-start',id:'clip-1',mime:'image/png',size:3})});
    firstClipboard.onmessage({data:new Uint8Array([1,2,3]).buffer});
    firstClipboard.onmessage({data:JSON.stringify({type:'clipboard-end',id:'clip-1'})});await delay(5);
    assert.equal(clipboardPosts.length,1);
    assert.match(clipboardPosts[0].url,/\/api\/rooms\/a{64}\/clipboard$/);
    const dib=new Uint8Array(clipboardPosts[0].options.body);
    assert.equal(new DataView(dib.buffer,dib.byteOffset,dib.byteLength).getUint32(0,true),40);
    assert.deepEqual([...dib.slice(40,44)],[0,0,255,255]);
    assert.ok(notifications.some(m=>m.command==='clipboard-paste'));
    socket.onmessage({data:JSON.stringify({type:'pending'})});await delay(5);
    assert.equal(firstControl.readyState,'closed');assert.equal(firstClipboard.readyState,'closed');
    socket.onmessage({data:JSON.stringify({type:'approved'})});await delay(5);
    assert.equal(connections,2,'rejoining viewer creates a fresh peer without ending the share session');
    await rpc('stop');assert.ok(tracks.every(t=>t.readyState==='ended'));
  } finally {
    await rpc('stop'); if(saved)Object.defineProperty(globalThis,'navigator',saved);else delete globalThis.navigator;
    Object.assign(globalThis,globals);
  }
});
