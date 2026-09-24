import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import https from 'node:https';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const binary = process.env.SWM_TEST_BINARY || resolve('target/debug/share-my-window' + (process.platform === 'win32' ? '.exe' : ''));
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SWM_')));
function rejected(extra, pattern) {
  const result = spawnSync(binary, [], { env: { ...baseEnv, ...extra }, encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.ifError(result.error);
  assert.notEqual(result.status, 0, 'unsafe configuration must not start');
  assert.match(result.stderr, pattern);
}
test('default startup requires TLS and gives the new high-port loopback alternative', () => {
  rejected({}, /0\.0\.0\.0:18787 requires TLS/);
  rejected({}, /SWM_BIND=127\.0\.0\.1:18787/);
});
test('wildcard listener requires an explicit public address before reading certificate files', () => {
  rejected({ SWM_TLS_CERT: 'not-read.pem', SWM_TLS_KEY: 'not-read.key' }, /SWM_PUBLIC_ORIGIN is required/);
});
test('wildcard invitation addresses and incomplete TLS fail closed', () => {
  for (const origin of ['https://0.0.0.0:18787', 'https://[::]:18787']) {
    rejected({ SWM_TLS_CERT: 'c', SWM_TLS_KEY: 'k', SWM_PUBLIC_ORIGIN: origin }, /real address/);
  }
  rejected({ SWM_TLS_CERT: 'c' }, /provided together/);
});

const openssl = process.env.SWM_TEST_OPENSSL || (process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : '/usr/bin/openssl');
function request(origin, path, ca, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = https.request(origin + path, { ca, headers, method, servername: 'localhost', rejectUnauthorized: true }, response => {
      let body = '';
      response.setEncoding('utf8'); response.on('data', data => body += data);
      response.on('end', () => resolve({ status: response.statusCode, body }));
    });
    req.setTimeout(1500, () => req.destroy(new Error('TLS request timeout')));
    req.on('error', reject); req.end();
  });
}
test('real wildcard TLS listener validates certificates, serves HTTPS and preserves Host/auth checks', { skip: !existsSync(openssl) }, async t => {
  const temporary = mkdtempSync(join(tmpdir(), 'swm-tls-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const certPath = join(temporary, 'test-cert.pem'), keyPath = join(temporary, 'test-key.pem');
  const certificate = spawnSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', keyPath, '-out', certPath],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  assert.ifError(certificate.error); assert.equal(certificate.status, 0, certificate.stderr);
  const cert = readFileSync(certPath);
  const useDefaultBind = process.env.SWM_TEST_DEFAULT_BIND === '1';
  let port = 18787;
  if (!useDefaultBind) {
    const probe = createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  }
  const origin = `https://127.0.0.1:${port}`;
  const server = spawn(binary, [], { env: { ...baseEnv, ...(useDefaultBind ? {} : { SWM_BIND: `0.0.0.0:${port}` }), SWM_PUBLIC_ORIGIN: origin,
    SWM_TLS_CERT: certPath, SWM_TLS_KEY: keyPath, SWM_ADMIN_TOKEN: randomBytes(32).toString('hex') }, windowsHide: true });
  const ended = new Promise(resolve => server.once('exit', resolve));
  let output = ''; server.stdout.on('data', data => output += data); server.stderr.on('data', data => output += data);
  t.after(async () => { if (server.exitCode === null) server.kill(); await ended; });
  let health;
  for (let attempt = 0; attempt < 40; attempt++) {
    try { health = await request(origin, '/health', cert); break; } catch {}
    if (server.exitCode !== null) throw new Error(output);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(health?.status, 200, output);
  assert.equal(JSON.parse(health.body).ok, true);
  assert.ok(output.includes(`Configured listener: 0.0.0.0:${port}`));
  if (process.platform === 'win32') {
    const state = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-NetTCPConnection -State Listen -OwningProcess ${server.pid} | Select-Object LocalAddress,LocalPort | ConvertTo-Json -Compress`],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.ifError(state.error); assert.equal(state.status, 0, state.stderr);
    const listeners = [JSON.parse(state.stdout)].flat();
    assert.ok(listeners.some(item => item.LocalAddress === '0.0.0.0' && item.LocalPort === port));
    console.log(`Verified Windows TCP listener 0.0.0.0:${port}; SWM_BIND ${useDefaultBind ? 'unset (default)' : 'explicit'}`);
  }
  assert.equal((await request(origin, '/health', cert, { Host: 'attacker.invalid' })).status, 403);
  assert.equal((await request(origin, '/api/rooms', cert, {}, 'POST')).status, 401);
  // A client without the test trust anchor MUST fail, never disable verification.
  await assert.rejects(request(origin, '/health', undefined), /self.signed|certificate/i);
});
