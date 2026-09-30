import { IMAGE_TYPES, MAX_IMAGE_BYTES } from './host-clipboard.js';
// Reserve declared bytes across all peers. One in-flight image per receiver.
let reserved = 0;
const MAX_RESERVED = 64 * 1024 * 1024;
export function receiveClipboard(channel, { current, epoch, deliver, notice }) {
  let transfer = null, pending = false, closed = false, timer;
  const reset = () => { clearTimeout(timer); if (transfer) reserved -= transfer.size; transfer = null; };
  const close = () => { closed = true; reset(); channel.onmessage = null; };
  const fail = error => { reset(); if (!closed && current()) notice(error.message || '图片粘贴失败。'); };
  channel.binaryType = 'arraybuffer';
  channel.onclose = close;
  channel.onmessage = ({ data }) => {
    if (closed || !current()) { reset(); return; }
    try {
      if (pending) throw new Error('上一张图片仍在粘贴，请完成后再试。');
      if (transfer && transfer.generation !== epoch()) { reset(); throw new Error('图片接收会话已变化。'); }
      if (typeof data === 'string') {
        if (data.length > 1024) throw new Error('剪贴板消息过大。');
        const m = JSON.parse(data);
        if (m.type === 'clipboard-start') {
          if (transfer || typeof m.id !== 'string' || !/^[\w-]{1,80}$/.test(m.id) || !IMAGE_TYPES.has(m.mime)
            || !Number.isInteger(m.size) || m.size <= 0 || m.size > MAX_IMAGE_BYTES) throw new Error('剪贴板图片无效或过大。');
          if (reserved + m.size > MAX_RESERVED) throw new Error('同时接收的图片过多，请稍后重试。');
          reserved += m.size;
          transfer = { id: m.id, mime: m.mime, size: m.size, received: 0, chunks: [], generation: epoch() };
          timer = setTimeout(() => fail(new Error('图片传输超时。')), 15000);
        } else if (m.type === 'clipboard-end') {
          if (!transfer || m.id !== transfer.id || transfer.received !== transfer.size) throw new Error('剪贴板图片不完整。');
          const image = transfer; transfer = null; clearTimeout(timer); pending = true;
          const valid = () => !closed && current() && epoch() === image.generation;
          void Promise.resolve().then(async () => {
            if (!valid()) return;
            await deliver(new Blob(image.chunks, { type: image.mime }), image.generation);
          }).catch(error => { if (valid()) notice(error.message || '图片粘贴失败。'); })
            .finally(() => { reserved -= image.size; pending = false; });
        } else throw new Error('未知剪贴板消息。');
      } else {
        if (!transfer || !(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength > 65536
          || transfer.received + data.byteLength > transfer.size) throw new Error('剪贴板图片数据无效。');
        transfer.received += data.byteLength; transfer.chunks.push(data);
      }
    } catch (error) { fail(error); }
  };
  return { close };
}
