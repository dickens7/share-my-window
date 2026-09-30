// Inspect the binary itself; a static PIE may legitimately have PT_DYNAMIC.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function inspectStaticElf(data) {
  const require = (condition, message) => { if (!condition) throw new Error(message); };
  const range = (offset, size) => {
    require(Number.isSafeInteger(offset) && Number.isSafeInteger(size) && offset >= 0 && size >= 0
      && offset <= data.length && size <= data.length - offset, 'Truncated or invalid ELF range');
  };
  range(0, 64);
  require(data.subarray(0, 4).equals(Buffer.from([0x7f, 69, 76, 70])) && data[4] === 2 && data[5] === 1
    && data[6] === 1, 'Expected a little-endian ELF64 binary');
  const type = data.readUInt16LE(16);
  require([2, 3].includes(type) && data.readUInt16LE(18) === 62, 'Expected a Linux x86_64 executable');
  const offset = Number(data.readBigUInt64LE(32)), size = data.readUInt16LE(54), count = data.readUInt16LE(56);
  require(size >= 56 && count > 0 && count < 65535, 'Invalid ELF program header table');
  range(offset, size * count);
  for (let i = 0; i < count; i++) {
    const header = offset + i * size, kind = data.readUInt32LE(header);
    require(kind !== 3, 'Not static: ELF contains PT_INTERP (a dynamic loader)');
    const start = Number(data.readBigUInt64LE(header + 8)), length = Number(data.readBigUInt64LE(header + 32));
    range(start, length);
    if (kind !== 2) continue;
    require(length % 16 === 0, 'Invalid ELF dynamic segment');
    let terminated = false;
    for (let position = start; position < start + length; position += 16) {
      const tag = data.readBigInt64LE(position);
      require(tag !== 1n, 'Not static: ELF contains DT_NEEDED (a shared library dependency)');
      if (tag === 0n) { terminated = true; break; }
    }
    require(terminated, 'Unterminated ELF dynamic segment');
  }
  return { format: 'ELF64', architecture: 'x86_64', static: true, pie: type === 3 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Usage: node scripts/static-elf.mjs <binary>');
  console.log(JSON.stringify(inspectStaticElf(readFileSync(process.argv[2]))));
}
