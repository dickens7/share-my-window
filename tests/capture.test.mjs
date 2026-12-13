import test from 'node:test';
import assert from 'node:assert/strict';
import { captureConstraints, stopCapture } from '../extension/capture.js';
import { PageController } from '../extension/page-control.js';
test('tab capture opens a fixed physical rectangle, not square maxima or advisory ideals', () => {
  for (const [w,h] of [[1600,900],[800,1200],[2880,1800]]) {
    const m = captureConstraints('tab-id',w,h).video.mandatory;
    assert.equal(m.minWidth,w); assert.equal(m.maxWidth,w);
    assert.equal(m.minHeight,h); assert.equal(m.maxHeight,h);
    assert.equal(m.chromeMediaSource,'tab'); assert.equal(m.maxFrameRate,60);
  }
  assert.throws(()=>captureConstraints('',1200,800));
  assert.throws(()=>captureConstraints('id',0,900));
});
test('replacing capture stops its tracks without treating it as session termination', () => {
  let stopped=0; const track={onended:()=>assert.fail('manual stop must not end sharing'),stop(){stopped++;}};
  stopCapture({getTracks:()=>[track]}); assert.equal(stopped,1); assert.equal(track.onended,null);
});
test('failed capture resize can retry identical geometry and still restores emulation', async () => {
  const commands=[]; let fail=true;
  const controller=new PageController(async(m)=>{commands.push(m);}, async()=>{if(fail)throw new Error('temporary capture failure');});
  const size={width:1600,height:900,dpr:1};
  await assert.rejects(controller.fit(size)); assert.equal(controller.resize,null);
  fail=false; await controller.fit(size); assert.equal(controller.resize.width,1600);
  await controller.close(); assert.ok(commands.includes('Emulation.clearDeviceMetricsOverride'));
  const broken=new PageController(async(m)=>commands.push(m), async()=>{throw new Error('stop during resize');});
  await assert.rejects(broken.fit(size)); await broken.close();
  assert.equal(commands.filter(m=>m==='Emulation.clearDeviceMetricsOverride').length,2);
});
test('resize repair reapplies identical page metrics', async () => {
  const commands = [];
  const controller = new PageController(async method => { commands.push(method); }, async () => {});
  const size = { kind: 'resize', width: 1600, height: 900, dpr: 1 };
  await controller.dispatch(size);
  await controller.dispatch({ ...size, repair: true });
  assert.equal(commands.filter(method => method === 'Emulation.setDeviceMetricsOverride').length, 2);
});
