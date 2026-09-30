// Host-browser clipboard only. No server request, native helper or page script injection.
// Chromium copies an ImageDocument as a real image/png plus HTML. Async Clipboard
// requires focus, whereas an offscreen document cannot be focused. Do not use
// img.decode() here: it may wait indefinitely for painting in an offscreen frame.
export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
let clipboardChain = Promise.resolve();
function load(element, begin) {
  return new Promise((resolve, reject) => {
    const finish = error => { clearTimeout(timer); element.onload = element.onerror = null; error ? reject(error) : resolve(); };
    const timer = setTimeout(() => finish(new Error('分享端图片解码超时。')), 5000);
    element.onload = () => finish();
    element.onerror = () => finish(new Error('分享端无法解码这张图片。'));
    try { begin(); } catch (error) { finish(error); }
  });
}
async function normalizedImage(blob) {
  if (!IMAGE_TYPES.has(blob.type) || !blob.size || blob.size > MAX_IMAGE_BYTES) throw new Error('图片格式或大小不受支持。');
  const bitmap = await createImageBitmap(blob);
  try {
    const pixels = bitmap.width * bitmap.height;
    if (!pixels || !Number.isSafeInteger(pixels) || pixels > MAX_IMAGE_PIXELS) throw new Error('剪贴板图片尺寸过大。');
    const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext('2d'); if (!context) throw new Error('分享端无法处理图片。');
    context.drawImage(bitmap, 0, 0);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!png || png.size > MAX_IMAGE_BYTES) throw new Error('转换后的 PNG 图片过大。');
    return { png, dataUrl: canvas.toDataURL('image/png'), width: bitmap.width, height: bitmap.height };
  } finally { bitmap.close(); }
}

export function pasteHostImage(blob, { valid, beforeWrite, paste }) {
  const operation = async () => {
    valid();
    const { png, dataUrl, width, height } = await normalizedImage(blob); valid();
    const url = URL.createObjectURL(png), frame = document.createElement('iframe');
    frame.tabIndex = -1; frame.title = 'Local clipboard image';
    try {
      await load(frame, () => { frame.src = url; document.body.append(frame); }); valid();
      const doc = frame.contentDocument, image = doc?.querySelector('img');
      if (!image) throw new Error('此浏览器不支持后台原生图片复制。');
      // Use self-contained HTML as well as PNG. A revoked extension blob URL
      // would produce broken images in editors that prefer the HTML format.
      await load(image, () => { image.src = dataUrl; }); valid();
      if (!image.complete || image.naturalWidth !== width || image.naturalHeight !== height) throw new Error('图片解码结果无效。');
      doc.getSelection()?.removeAllRanges();
      await beforeWrite(); valid();
      if (!doc.execCommand('copy')) throw new Error('分享端无法写入图片剪贴板，请检查扩展的 clipboardWrite 权限或浏览器策略。');
      valid(); await paste();
    } finally { frame.remove(); URL.revokeObjectURL(url); }
  };
  const task = clipboardChain.catch(() => {}).then(operation);
  clipboardChain = task.catch(() => {}); return task;
}
