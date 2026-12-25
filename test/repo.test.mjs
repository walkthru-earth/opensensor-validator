// The command, the report schema, and the promises the documents make about this repository.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { textOf, validate } from '../src/index.mjs';
import { rulesText } from '../scripts/rules.mjs';
import { Copy, FILE, FIXTURE } from './store.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const text = (path) => readFileSync(join(root, path), 'utf8');
const pkg = JSON.parse(text('package.json'));
const cli = (...args) => spawnSync(process.execPath, [join(root, 'bin/cli.mjs'), ...args], { encoding: 'utf8' });
const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
addFormats(ajv);
const checkReport = ajv.compile(JSON.parse(text('schema/report.schema.json')));

test('exit code 0 for a pass and a report that fits its schema', () => {
  const run = cli('--json', FIXTURE);
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.ok(checkReport(report), ajv.errorsText(checkReport.errors));
  assert.equal(report.spec.commit, JSON.parse(text('spec.json')).commit);
});

test('exit code 1 for a fault and a report that fits its schema', (t) => {
  const store = new Copy(t);
  store.remove(`${FILE}.json`);
  const run = cli('--json', store.root);
  assert.equal(run.status, 1);
  assert.ok(checkReport(JSON.parse(run.stdout)), ajv.errorsText(checkReport.errors));
  assert.match(cli(store.root).stdout, /error OST-PAR-002/);
});

test('exit code 2 for a wrong call and an incomplete run', () => {
  for (const args of [[], ['--mode', 'fast', FIXTURE], ['--nothing', FIXTURE], ['--max-files', '0', FIXTURE], ['/no/such/folder'], ['http://example.org/'], ['--max-bytes', '1000', FIXTURE]]) {
    assert.equal(cli(...args).status, 2, args.join(' '));
  }
});

test('control characters of a store never reach the output', async (t) => {
  const store = new Copy(t);
  store.json(`${FILE}.json`, (d) => { d.id = '\u001b[2J\n::error::x\u202e'; });
  const report = await validate(store.root);
  assert.equal(report.result, 'fail');
  // eslint-disable-next-line no-control-regex
  assert.doesNotMatch(textOf(report, { all: true }), /[\u0000-\u0009\u000b-\u001f\u202e]|^::/m);
});

test('a hostile File Item gives findings and no crash', async (t) => {
  const real = JSON.parse(readFileSync(join(FIXTURE, `${FILE}.json`), 'utf8'));
  const store = new Copy(t);
  for (const doc of [null, [], 'x', {}, { type: 'Feature' }, { ...real, properties: null }, { ...real, assets: { data: null } }, { ...real, bbox: 'x', links: {} }, { ...real, stac_extensions: [1, null, 'constructor'] }]) {
    store.write(`${FILE}.json`, JSON.stringify(doc));
    assert.equal((await validate(store.root, { mode: 'deep' })).result, 'fail', JSON.stringify(doc).slice(0, 60));
  }
});

test('RULES.md is the one the code gives', () => assert.equal(text('RULES.md'), rulesText()));

test('vendor/ has the digests of spec.json', () => {
  execFileSync(process.execPath, [join(root, 'scripts/vendor.mjs'), '--check']);
});

test('the core imports nothing of Node, so it can run in a browser', () => {
  for (const name of readdirSync(join(root, 'src/core'))) assert.doesNotMatch(text(`src/core/${name}`), /from 'node:|\bprocess\.|\bBuffer\b/, name);
});

test('the name is only in package.json, the lock file and the documents', () => {
  const files = execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).trim().split('\n');
  const named = files.filter((path) => !path.startsWith('vendor/') && !path.startsWith('test/fixtures/') && text(path).includes(pkg.name));
  assert.deepEqual(named.sort(), ['AGENTS.md', 'README.md', 'package-lock.json', 'package.json']);
});

test('our files have no long dash and no email address', () => {
  const files = execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).trim().split('\n');
  for (const path of files.filter((p) => !/^(vendor|test\/fixtures|LICENSE|package-lock)/.test(p))) {
    assert.doesNotMatch(text(path), /[\u2013\u2014]/, path);
    assert.doesNotMatch(text(path), /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, path);
  }
});
