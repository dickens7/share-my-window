import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve('scripts/configure-firewall.ps1');
const windows = process.platform === 'win32';
function run(args) {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
    { encoding: 'utf8', windowsHide: true, timeout: 20000 });
}
test('firewall script parses with native Windows PowerShell', { skip: !windows }, () => {
  const literal = "'" + script.replaceAll("'", "''") + "'";
  const result = run(['-Command', `$tokens=$null; $errors=$null; [void][System.Management.Automation.Language.Parser]::ParseFile(${literal},[ref]$tokens,[ref]$errors); if($errors.Count){ $errors | Out-String | Write-Error; exit 1 }`]);
  assert.ifError(result.error); assert.equal(result.status, 0, result.stderr);
});
test('firewall preview supports high port, exact program and LocalSubnet without elevation or mutation', { skip: !windows }, () => {
  const folder = mkdtempSync(join(tmpdir(), 'swm firewall test '));
  const executable = join(folder, 'share-my-window.exe');
  writeFileSync(executable, 'not executed; preview only');
  try {
    const result = run(['-File', script, '-ProgramPath', executable, '-WhatIf']);
    assert.ifError(result.error); assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /TCP 18787/); assert.match(result.stdout, /sources=LocalSubnet/);
    assert.ok(result.stdout.includes(executable));
    const custom = run(['-File', script, '-ProgramPath', executable, '-Port', '23456', '-WhatIf']);
    assert.equal(custom.status, 0, custom.stderr); assert.match(custom.stdout, /TCP 23456/);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
test('firewall rejects invalid ports and other executable names before a mutation', { skip: !windows }, () => {
  const result = run(['-File', script, '-Port', '70000', '-WhatIf']);
  assert.ifError(result.error); assert.notEqual(result.status, 0);
  const other = run(['-File', script, '-ProgramPath', process.execPath, '-WhatIf']);
  assert.notEqual(other.status, 0); assert.match(other.stderr, /share-my-window.exe/);
});
