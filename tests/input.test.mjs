import test from 'node:test';
import assert from 'node:assert/strict';
import { InputGate, parseInput, inputCommand, serverOrigin, sameOrigin } from '../extension/core.js';
const text = (seq = 1, generation = 1) => ({ v: 1, seq, generation, kind: 'text', text: '你好，世界' });
test('inputs require explicit owner control approval', () => {
  const gate = new InputGate(); assert.equal(gate.accept(text()), null);
  gate.setEnabled(true); assert.deepEqual(gate.accept(text()), text());
});
test('replays and stale authorization generations are rejected', () => {
  const gate = new InputGate(); gate.setEnabled(true);
  const accepted = gate.accept(text()); assert.ok(accepted); assert.equal(gate.accept(text()), null);
  gate.setEnabled(false); assert.equal(gate.current(accepted), false); assert.equal(gate.accept(text(2)), null);
  gate.setEnabled(true); assert.equal(gate.accept(text(3)), null); assert.ok(gate.accept(text(1, 3)));
});
test('malformed input, raw CDP and extra fields are rejected', () => {
  for (const message of [null, [], '{', { ...text(), method: 'Runtime.evaluate' }, { ...text(), tabId: 42 },
    { ...text(), kind: 'Runtime.evaluate' }, { ...text(), seq: NaN }, { ...text(), seq: 0 }, { ...text(), generation: -1 },
    { ...text(), text: 'a'.repeat(1025) }, { ...text(), text: '\u0000' }]) assert.equal(parseInput(message), null);
});
test('coordinates, button state and scroll magnitudes are bounded', () => {
  const pointer = { v: 1, seq: 1, generation: 1, kind: 'pointer', phase: 'down', x: 0.5, y: 0.5, buttons: 1, clicks: 1 };
  assert.ok(parseInput(pointer));
  for (const change of [{ x: -1 }, { y: Infinity }, { x: 1.01 }, { buttons: 2 }, { buttons: 0 }, { phase: 'click' }]) {
    assert.equal(parseInput({ ...pointer, ...change }), null);
  }
  const wheel = { v: 1, seq: 1, generation: 1, kind: 'wheel', x: 0.5, y: 0.5, dx: 0, dy: 1501 };
  assert.equal(parseInput(wheel), null);
});
test('only allowlisted editing keys, never Ctrl/Alt/Meta/system commands', () => {
  const key = { v: 1, seq: 1, generation: 1, kind: 'key', key: 'Enter', phase: 'down', shift: false };
  assert.ok(parseInput(key));
  for (const name of ['Control', 'Alt', 'Meta', 'F12', 'F5', 'toString', 'constructor']) assert.equal(parseInput({ ...key, key: name }), null);
  assert.equal(parseInput({ ...key, ctrl: true }), null);
});
test('CDP commands target CSS viewport coordinates and committed Unicode text', () => {
  assert.deepEqual(inputCommand(text(), null), ['Input.insertText', { text: '你好，世界' }]);
  const pointer = { kind: 'pointer', phase: 'down', x: 0.5, y: 0.25, buttons: 1, clicks: 1 };
  const [method, params] = inputCommand(pointer, { width: 1200, height: 800 });
  assert.equal(method, 'Input.dispatchMouseEvent'); assert.equal(params.x, 600); assert.equal(params.y, 200);
  assert.throws(() => inputCommand(pointer, { width: 0, height: 800 }));
});
test('input rate limits refill over time and reset on a new grant', () => {
  let now = 0; const gate = new InputGate(() => now); gate.setEnabled(true);
  for (let i = 1; i <= 180; i++) assert.ok(gate.accept(text(i)));
  assert.equal(gate.accept(text(181)), null); now += 1000; assert.ok(gate.accept(text(182)));
});
test('LAN HTTP and optional HTTPS service origins are accepted', () => {
  assert.equal(serverOrigin('http://127.0.0.1:18787'), 'http://127.0.0.1:18787');
  assert.equal(serverOrigin('https://share.example.test/'), 'https://share.example.test');
  assert.equal(serverOrigin('http://192.168.1.5:18787'), 'http://192.168.1.5:18787');
  assert.equal(serverOrigin('http://share.example.lan:18787'), 'http://share.example.lan:18787');
  for (const bad of ['http://a.test/path', 'https://a.test/path', 'https://u:p@a.test', 'file:///x', 'https://a.test/#x']) assert.throws(() => serverOrigin(bad));
  assert.equal(sameOrigin('https://a.test/account', 'https://a.test'), true);
  assert.equal(sameOrigin('https://a.test.evil.test', 'https://a.test'), false);
  assert.equal(sameOrigin('javascript:alert(1)', 'https://a.test'), false);
});

test('wildcard listen addresses cannot become browser service origins', () => {
  for (const url of ['http://0.0.0.0:18787', 'http://[::]:18787', 'http://0:18787', 'https://0.0.0.0:18787', 'https://[::]:18787', 'https://0:18787']) {
    assert.throws(() => serverOrigin(url));
  }
});
