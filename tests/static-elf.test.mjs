import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectStaticElf } from '../scripts/static-elf.mjs';
function elf(kind = 1, type = 2, dynamicTag = 0n) {
  const b = Buffer.alloc(136);
  Buffer.from([0x7f, 69, 76, 70, 2, 1, 1]).copy(b);
  b.writeUInt16LE(type, 16); b.writeUInt16LE(62, 18);
  b.writeBigUInt64LE(64n, 32); b.writeUInt16LE(56, 54); b.writeUInt16LE(1, 56);
  b.writeUInt32LE(kind, 64); b.writeBigUInt64LE(120n, 72); b.writeBigUInt64LE(16n, 96);
  b.writeBigInt64LE(dynamicTag, 120); return b;
}
test('static ELF check accepts static executables and self-relocating static PIE', () => {
  assert.equal(inspectStaticElf(elf()).static, true);
  assert.equal(inspectStaticElf(elf(2, 3)).pie, true);
});
test('static ELF check rejects loaders, shared libraries, wrong machines and truncation', () => {
  assert.throws(() => inspectStaticElf(elf(3)), /PT_INTERP/);
  assert.throws(() => inspectStaticElf(elf(2, 3, 1n)), /DT_NEEDED/);
  assert.throws(() => inspectStaticElf(elf(2, 3, 30n)), /Unterminated/);
  const arm = elf(); arm.writeUInt16LE(183, 18);
  assert.throws(() => inspectStaticElf(arm), /x86_64/);
  assert.throws(() => inspectStaticElf(Buffer.alloc(10)), /Truncated/);
  assert.throws(() => inspectStaticElf(elf().subarray(0, 120)), /Truncated/);
  const badOffset = elf(); badOffset.writeBigUInt64LE(0xffffffffffffffffn, 32);
  assert.throws(() => inspectStaticElf(badOffset), /invalid ELF range/);
});
