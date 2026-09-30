// Verify the archive, then run ONLY its binary in an empty unprivileged chroot.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, mkdirSync, cpSync, chmodSync, rmSync, readdirSync, lstatSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { inspectStaticElf } from './static-elf.mjs';
if (process.platform !== 'linux' || !process.argv[2]) throw new Error('Usage (Linux): node scripts/test-linux-package.mjs <archive.tar.gz>');
const archive = resolve(process.argv[2]), name = basename(archive, '.tar.gz');
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');
assert.equal(readFileSync(archive + '.sha256', 'utf8').trim(), `${digest(archive)}  ${basename(archive)}`);
function run(command, args) {
  const r = spawnSync(command, args, { encoding: 'utf8', timeout: 30000 });
  if (r.error || r.status !== 0) throw new Error(r.error?.message || r.stderr || `${command} failed`);
  return r.stdout;
}
const expected = ['share-my-window', 'LICENSE', 'README.md', 'HOST_CLIPBOARD.md', 'MUSL-COPYRIGHT.txt', 'THIRD_PARTY_NOTICES.md', 'BUILD-INFO.json', 'SHA256SUMS.txt'];
const members = run('tar', ['-tzf', archive]).trim().split('\n');
assert.ok(members.every(p => p === name + '/' || expected.some(f => p === name + '/' + f)), 'Unexpected archive entry');
const temporary = mkdtempSync(join(tmpdir(), 'swm-static-')); chmodSync(temporary, 0o755);
let child, exited, output = '';
try {
  run('tar', ['-xzf', archive, '-C', temporary, '--no-same-owner']);
  const bundle = join(temporary, name);
  assert.deepEqual(readdirSync(bundle).sort(), expected.sort());
  for (const file of expected) assert.ok(lstatSync(join(bundle, file)).isFile(), 'Archive must contain regular files only');
  for (const line of readFileSync(join(bundle, 'SHA256SUMS.txt'), 'utf8').trim().split('\n')) {
    const [hash, file] = line.split('  '); assert.ok(expected.includes(file)); assert.equal(digest(join(bundle, file)), hash);
  }
  const info = JSON.parse(readFileSync(join(bundle, 'BUILD-INFO.json'), 'utf8'));
  assert.equal(info.target, 'x86_64-unknown-linux-musl');
  const binary = join(bundle, 'share-my-window'); inspectStaticElf(readFileSync(binary));
  assert.ok(lstatSync(binary).mode & 0o111, 'Executable mode must survive tar extraction');
  const root = join(temporary, 'root'); mkdirSync(root, { mode: 0o755 });
  cpSync(binary, join(root, 'share-my-window')); chmodSync(join(root, 'share-my-window'), 0o755);
  const probe = createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const origin = `http://127.0.0.1:${port}`, admin = randomBytes(32).toString('hex');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SWM_')));
  const args = ['chroot', '--userspec=65534:65534', root, '/share-my-window'];
  // sudo may filter the environment, so explicitly forward only these test values.
  const command = process.getuid() === 0 ? 'env' : 'sudo';
  const prefix = process.getuid() === 0 ? [] : ['-n', 'env'];
  child = spawn(command, [...prefix, `SWM_BIND=127.0.0.1:${port}`, `SWM_PUBLIC_ORIGIN=${origin}`, `SWM_ADMIN_TOKEN=${admin}`, ...args], { env });
  exited = new Promise(r => { child.once('exit', r); child.once('error', r); });
  child.on('error', e => { output += e.message; });
  child.stdout.on('data', b => { output += b; }); child.stderr.on('data', b => { output += b; });
  const request = (path, options = {}) => fetch(origin + path, { ...options, signal: AbortSignal.timeout(1500) });
  let health;
  for (let i = 0; i < 50; i++) {
    try { health = await request('/health'); break; } catch {}
    if (child.exitCode !== null) throw new Error(output);
    await delay(100);
  }
  assert.equal(health?.status, 200, output);
  assert.deepEqual(await health.json(), { ok: true, version: info.version });
  for (const path of ['/', '/viewer.js', '/viewer-core.js', '/direct-input.js', '/protocol.js', '/style.css', '/test-page', '/test-page.js']) {
    const response = await request(path); assert.equal(response.status, 200, path);
    assert.ok((await response.text()).length > 100, path + ' must be embedded');
  }
  assert.equal((await request('/api/rooms', { method: 'POST' })).status, 401);
  const room = await request('/api/rooms', { method: 'POST', headers: { Authorization: `Bearer ${admin}` } });
  assert.equal(room.status, 201); assert.equal((await room.json()).publicOrigin, origin);
  console.log('PASS archive hashes, executable permissions and static ELF');
  console.log('PASS server, embedded assets and authenticated room creation in empty chroot (uid 65534, no libc, loader or external assets)');
} finally {
  if (child && child.exitCode === null) {
    child.kill('SIGINT');
    await Promise.race([exited, delay(4000)]);
    if (child.exitCode === null) { child.kill('SIGKILL'); await exited; }
  }
  rmSync(temporary, { recursive: true, force: true });
}
