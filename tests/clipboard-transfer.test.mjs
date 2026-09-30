import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { receiveClipboard } from '../extension/clipboard-transfer.js';
function receiver(deliver = async () => {}) {
  const channel = {}, notices = []; let generation = 1, enabled = true;
  const owner = receiveClipboard(channel, { current: () => enabled, epoch: () => generation, deliver, notice: text => notices.push(text) });
  return { channel, notices, close: owner.close, replace: () => generation++, disable: () => { enabled = false; },
    send: data => channel.onmessage?.({ data }),
    start: (extra = {}) => channel.onmessage?.({ data: JSON.stringify({ type: 'clipboard-start', id: 'image-1', mime: 'image/png', size: 2, ...extra }) }),
    end: () => channel.onmessage?.({ data: '{"type":"clipboard-end","id":"image-1"}' }) };
}
test('image transfers are bounded, complete, generation-bound and single-flight', async () => {
  const images = []; let release;
  const r = receiver(async (blob, generation) => { images.push([blob, generation]); await new Promise(resolve => { release = resolve; }); });
  try {
    r.start(); r.send(new Uint8Array([1,2]).buffer); r.end(); await delay(1);
    assert.equal(images.length,1); assert.equal(images[0][1],1); assert.deepEqual([...new Uint8Array(await images[0][0].arrayBuffer())],[1,2]);
    r.start(); assert.equal(r.notices.length,1); release(); await delay(1);
    r.start(); r.send(new Uint8Array([1]).buffer); r.end(); assert.equal(r.notices.length,2);
    r.start(); r.send(new Uint8Array([1,2]).buffer); r.replace(); r.end(); await delay(1);
    assert.equal(images.length,1,'a replaced receiver must not finish its image');
    r.start(); r.send(new Uint8Array([1,2]).buffer); r.end(); r.close(); await delay(1);
    assert.equal(images.length,1,'closing cancels delivery before its microtask');
  } finally { release?.(); r.close(); }
});

test('malformed images and aggregate reservations cannot grow the clipboard queue unboundedly', () => {
  const r = receiver(); const others = [];
  try {
    for (const extra of [{mime:'text/html'},{size:0},{size:16*1024*1024+1},{id:'bad id'}]) r.start(extra);
    r.start(); r.send(new ArrayBuffer(0));
    r.start(); r.send(new ArrayBuffer(65537));
    assert.equal(r.notices.length,6);
    for (let i=0;i<4;i++) { const peer=receiver(); others.push(peer); peer.start({size:16*1024*1024}); assert.equal(peer.notices.length,0); }
    r.start(); assert.equal(r.notices.length,7,'aggregate limit rejects a fifth full-size reservation');
    others[0].close(); r.start(); assert.equal(r.notices.length,7,'closed transfers release their reservation');
    r.disable(); r.send(new Uint8Array([1,2]).buffer);
  } finally { r.close(); others.forEach(p=>p.close()); }
});
