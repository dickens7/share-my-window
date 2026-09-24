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
export function stopCapture(media) {
  for (const track of media?.getTracks() || []) { track.onended = null; track.stop(); }
}
