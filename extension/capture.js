// tabCapture fixes its source geometry when getUserMedia opens the stream.
// applyConstraints() alone can report requested sizes while emitting transposed
// or letterboxed frames. Open a fresh stream with an explicit physical rectangle.
export function captureConstraints(streamId, width, height) {
  if (typeof streamId !== 'string' || !streamId) throw new Error('Missing tab capture stream id.');
  if (![width, height].every(n => Number.isInteger(n) && n >= 16 && n <= 8192)) throw new Error('Invalid capture dimensions.');
  return { audio: false, video: { mandatory: {
    chromeMediaSource: 'tab', chromeMediaSourceId: streamId,
    minWidth: width, maxWidth: width, minHeight: height, maxHeight: height, maxFrameRate: 60,
  } } };
}
export function videoEncodingPolicy({ source = 'tab', degradationPreference = 'balanced', width = 1280, height = 720 } = {}) {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1280;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 720;
  const pixels = safeWidth * safeHeight;
  const contentHint = degradationPreference === 'maintain-framerate' ? 'motion' : 'detail';
  if (source === 'debugger') {
    const highDetail = degradationPreference === 'maintain-resolution';
    return {
      contentHint,
      degradationPreference,
      scaleResolutionDownBy: 1,
      maxFramerate: 30,
      maxBitrate: Math.min(highDetail ? 10_000_000 : 8_000_000,
        Math.max(highDetail ? 3_000_000 : 2_500_000, Math.round(pixels * (highDetail ? 3 : 2.5)))),
    };
  }
  if (degradationPreference === 'maintain-resolution') {
    return {
      contentHint,
      degradationPreference,
      scaleResolutionDownBy: 1,
      maxFramerate: 30,
      maxBitrate: Math.min(14_000_000, Math.max(4_000_000, Math.round(pixels * 4))),
    };
  }
  return {
    contentHint,
    degradationPreference,
    scaleResolutionDownBy: 1,
    maxFramerate: 60,
    maxBitrate: Math.min(12_000_000, Math.max(3_000_000, Math.round(pixels * 3))),
  };
}
export function stopCapture(media) {
  for (const track of media?.getTracks() || []) { track.onended = null; track.stop(); }
}
