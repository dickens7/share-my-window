import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pasteHostImage, MAX_IMAGE_BYTES } from '../extension/host-clipboard.js';
const unexpected = () => assert.fail('Invalid image must not reach clipboard mutation');
const callbacks = { valid() {}, beforeWrite: unexpected, paste: unexpected };
test('host clipboard rejects unsupported and oversized images before desktop operations', async () => {
  await assert.rejects(pasteHostImage(new Blob(['x'], { type: 'text/html' }), callbacks));
  await assert.rejects(pasteHostImage(new Blob([], { type: 'image/png' }), callbacks));
  await assert.rejects(pasteHostImage(new Blob([new Uint8Array(MAX_IMAGE_BYTES+1)], { type: 'image/png' }), callbacks));
});
test('host clipboard closes oversized decoded bitmaps and rejects canceled jobs', async () => {
  const previous=globalThis.createImageBitmap;let closed=0,decoded=0;
  globalThis.createImageBitmap=async()=>{decoded++;return {width:8192,height:8192,close(){closed++;}};};
  try {
    await assert.rejects(pasteHostImage(new Blob([1],{type:'image/png'}),callbacks));
    assert.equal(closed,1);
    await assert.rejects(pasteHostImage(new Blob([1],{type:'image/png'}),{...callbacks,valid(){throw new Error('canceled');}}),/canceled/);
    assert.equal(decoded,1);
  } finally { if(previous)globalThis.createImageBitmap=previous;else delete globalThis.createImageBitmap; }
});
test('server and host image code have no native-server clipboard bridge', async () => {
  const server=await readFile(new URL('../src/lib.rs',import.meta.url),'utf8');
  const host=await readFile(new URL('../extension/host-clipboard.js',import.meta.url),'utf8');
  const media=await readFile(new URL('../extension/offscreen.js',import.meta.url),'utf8');
  assert.doesNotMatch(server,/SetClipboardData|OpenClipboard|native_clipboard|MAX_CLIPBOARD_DIB/);
  assert.doesNotMatch(host+media,/fetch\s*\(|application\/x-windows-dib|ClipboardEvent/);
  assert.match(server,/clipboard-moved-to-host/);
});
