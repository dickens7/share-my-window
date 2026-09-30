// Bundle the notices shipped with the locked native-target dependency graph.
// This intentionally includes build/test dependencies as a conservative superset.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function capture(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || `${command} failed`);
  return result.stdout;
}

export function writeThirdPartyNotices(destination, target) {
  const host = target || /^host: (.+)$/m.exec(capture('rustc', ['-vV']))?.[1]?.trim();
  if (!host) throw new Error('Could not determine the native Rust target.');
  const metadata = JSON.parse(capture('cargo', ['metadata', '--locked', '--format-version', '1', '--filter-platform', host]));
  const packages = metadata.packages.filter(pkg => pkg.source).sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
  const output = [
    '# Third-party notices', '',
    `Build target: ${host}. Generated from Cargo.lock; includes runtime, build, and test dependencies.`,
    'Dependency license expressions and the license/notice texts supplied with each crate follow. The project MIT license does not replace these dependency terms.', '',
  ];
  for (const pkg of packages) {
    const directory = dirname(pkg.manifest_path);
    const names = readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isFile() && /^(LICENSE|LICENCE|COPYING|NOTICE)(?:[.\-_]|$)/i.test(entry.name)).map(entry => entry.name);
    if (pkg.license_file && existsSync(join(directory, pkg.license_file)) && !names.includes(pkg.license_file)) names.push(pkg.license_file);
    if (!names.length) throw new Error(`No license text found for ${pkg.name} ${pkg.version}; review before distributing.`);
    output.push(`## ${pkg.name} ${pkg.version}`, '', `License expression: ${pkg.license || 'See supplied license file'}`, `Source: https://crates.io/crates/${pkg.name}/${pkg.version}`, '');
    for (const name of names.sort()) {
      output.push(`### ${name.replaceAll('\\', '/')}`, '', '````text', readFileSync(join(directory, name), 'utf8').trim(), '````', '');
    }
  }
  writeFileSync(destination, output.join('\n') + '\n');
  return packages.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Usage: node scripts/third-party-notices.mjs <output-file>');
  console.log(`Wrote notices for ${writeThirdPartyNotices(resolve(process.argv[2]))} crates.`);
}
