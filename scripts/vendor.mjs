#!/usr/bin/env node
// Fills vendor/ from the pins in spec.json, or checks it. spec.json is the only place that names a version.
//   npm run vendor -- --check             compare vendor/ with spec.json, no network
//   npm run vendor                        fetch what is missing, and check every SHA-256
//   npm run vendor -- --commit <40 hex>   move to another stac-opensensor commit and write its digests
// The files of stac-opensensor come from its Git commit, never from its published pages, which can be older.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const pinFile = join(root, 'spec.json');
const pin = JSON.parse(readFileSync(pinFile, 'utf8'));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const schemaPath = (url) => join(root, 'vendor/schemas', url.slice('https://'.length));
const specPath = (name) => join(root, 'vendor/stac-opensensor', name);

const { values } = parseArgs({ options: { check: { type: 'boolean' }, commit: { type: 'string' } } });
if (values.commit !== undefined) {
  if (!/^[0-9a-f]{40}$/.test(values.commit)) throw new Error('--commit takes a full 40 character commit');
  pin.commit = values.commit;
  for (const name of Object.keys(pin.files)) pin.files[name] = '';
}
const raw = pin.repository.replace('https://github.com/', 'https://raw.githubusercontent.com/');
const wanted = [
  ...Object.entries(pin.files).map(([name, digest]) => ({ url: `${raw}/${pin.commit}/${name}`, file: specPath(name), digest, name })),
  ...Object.entries(pin.schemas).map(([url, digest]) => ({ url, file: schemaPath(url), digest })),
  ...Object.entries(pin.licenses).map(([name, { url, sha256: digest }]) => ({ url, file: join(root, 'vendor/licenses', name), digest })),
];
const problems = [];
for (const { url, file, digest, name } of wanted) {
  if (existsSync(file) && digest !== '') {
    if (sha256(readFileSync(file)) !== digest) problems.push(`${file} does not hash to the digest in spec.json`);
    continue;
  }
  if (values.check) {
    problems.push(`${file} is missing`);
    continue;
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (digest === '') pin.files[name] = sha256(bytes);
  else if (sha256(bytes) !== digest) throw new Error(`${url} hashes to ${sha256(bytes)}, spec.json says ${digest}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}
if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
if (values.commit !== undefined) writeFileSync(pinFile, `${JSON.stringify(pin, null, 2)}\n`);
console.log(`${wanted.length} files match spec.json, stac-opensensor ${pin.commit}`);
