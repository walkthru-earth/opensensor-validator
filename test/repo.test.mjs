// The command, the report schema, and the promises the documents make about this repository.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { EntryError, TOOL, textOf, validate } from '../src/index.mjs';
import { rulesText } from '../scripts/rules.mjs';
import { Copy, EPAPER, FILE, FIXTURE } from './store.mjs';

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

const wrongCalls = {
  'no target': [undefined],
  'a target that is null': [null],
  'a target that is not text': [{}],
  'a folder name that no system takes': ['a\0b'],
  'an address whose folder has a broken escape': ['https://example.org/%zz/'],
  'an address whose folder has an escape that is not UTF-8': ['https://example.org/%FF/catalog.json'],
  'options that are null': [FIXTURE, null],
  'options that are a list': [FIXTURE, []],
  'limits that are null': [FIXTURE, { limits: null }],
  'limits that are a list': [FIXTURE, { limits: [] }],
};
for (const [name, args] of Object.entries(wrongCalls)) {
  test(`a wrong call throws EntryError, ${name}`, () => assert.rejects(validate(...args), EntryError));
}

test('a folder name that cannot be decoded is named as the reason', async () => {
  for (const name of ['%zz', '%FF']) await assert.rejects(validate(`https://example.org/${name}/`), /the last folder of .* has a percent escape that is not UTF-8 text/);
});

test('an empty target is refused, also when the current folder is a store', () => {
  const run = (target) => spawnSync(process.execPath, [join(root, 'bin/cli.mjs'), target], { encoding: 'utf8', cwd: FIXTURE });
  assert.equal(run('.').status, 0);
  const empty = run('');
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /^the target is a folder or an https URL, as text$/m);
});

test('the JSON of the report is built once, and only when it is asked for', (t) => {
  // Writes a line for each time that a report becomes text.
  const watch = `data:text/javascript,${encodeURIComponent(`
    const { stringify } = JSON;
    JSON.stringify = (value, ...rest) => {
      if (value?.findings) process.stderr.write('built\\n');
      return stringify(value, ...rest);
    };
  `)}`;
  const output = join(new Copy(t).root, 'report.json');
  for (const [args, times] of [[[], 0], [['--all'], 0], [['--json'], 1], [['--output', output], 1], [['--json', '--output', output], 1]]) {
    const run = spawnSync(process.execPath, ['--import', watch, join(root, 'bin/cli.mjs'), ...args, FIXTURE], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, 'built\n'.repeat(times), args.join(' '));
  }
});

test('a caller can lower a rule, and the report and the text say so', (t) => {
  const store = new Copy(t);
  store.remove(`${EPAPER}/thumbnail.png`);
  assert.equal(cli(store.root).status, 1);
  const run = cli('--json', '--severity', 'OST-FIL-001=warning', '--severity', 'OST-LNK-002=info', store.root);
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.ok(checkReport(report), ajv.errorsText(checkReport.errors));
  assert.deepEqual(report.severity_changes, {
    'OST-FIL-001': { default: 'error', used: 'warning' }, 'OST-LNK-002': { default: 'error', used: 'info' },
  });
  assert.equal(report.findings.find((f) => f.rule === 'OST-FIL-001').severity, 'warning');
  assert.equal(report.summary.by_rule['OST-FIL-001'], 1);
  const shown = cli('--severity', 'OST-FIL-001=warning', store.root).stdout;
  assert.match(shown, /^warning \(error by default\) OST-FIL-001 /m);
  assert.match(shown, /severity changed by the caller, OST-FIL-001 from error to warning/);
});

test('a caller can raise a rule, and the default severities leave no trace', async () => {
  const raised = await validate(FIXTURE, { severity: { 'OST-COL-006': 'error' } });
  assert.equal(raised.result, 'fail');
  const same = await validate(FIXTURE, { severity: { 'OST-COL-006': 'warning' } });
  assert.deepEqual([same.result, same.severity_changes], ['pass', {}]);
});

test('no rule can be switched off, and an incomplete run cannot be hidden', async () => {
  for (const severity of [{ 'OST-FIL-001': 'off' }, { 'OST-FIL-001': false }, { 'OST-FIL-999': 'info' }, { constructor: 'info' }, { 'OST-CRL-001': 'info' }, { 'OST-CRL-002': 'info' }, ['info'], null, 'info']) {
    await assert.rejects(validate(FIXTURE, { severity }), EntryError, JSON.stringify(severity));
  }
  for (const given of ['OST-FIL-001', 'OST-FIL-001=off', 'OST-FIL-001=']) assert.equal(cli('--severity', given, FIXTURE).status, 2, given);
  assert.equal(cli('--severity', 'OST-FIL-001=info', '--severity', 'OST-FIL-001=error', FIXTURE).status, 2);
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

test('every vendored schema has its licence text and its notice', () => {
  const notices = text('THIRD_PARTY_NOTICES.md');
  const { schemas, licenses } = JSON.parse(text('spec.json'));
  for (const name of Object.keys(licenses)) {
    assert.match(text(`vendor/licenses/${name}`), /Apache License|MIT License/);
    assert.ok(notices.includes(`vendor/licenses/${name}`), name);
  }
  for (const host of new Set(Object.keys(schemas).map((url) => new URL(url).host))) assert.ok(notices.includes(`\`${host}/`), host);
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) assert.ok(notices.includes(`| ${name} |`) || notices.includes(`| ${name}, tests only |`), name);
});

test('the core imports nothing of Node, so it can run in a browser', () => {
  for (const name of readdirSync(join(root, 'src/core'))) assert.doesNotMatch(text(`src/core/${name}`), /from 'node:|\bprocess\.|\bBuffer\b/, name);
});

test('the name is only in package.json, the lock file and the documents', () => {
  const files = execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).trim().split('\n');
  const named = files.filter((path) => !path.startsWith('vendor/') && !path.startsWith('test/fixtures/') && text(path).includes(pkg.name));
  assert.deepEqual(named.sort(), ['AGENTS.md', 'README.md', 'package-lock.json', 'package.json']);
});

test('the version is the same in the package, the lock file and the list of changes', () => {
  const lock = JSON.parse(text('package-lock.json'));
  assert.deepEqual([lock.version, lock.packages[''].version, TOOL.version], [pkg.version, pkg.version, pkg.version]);
  // What is not released yet stands above it. Any other heading has to be the version.
  assert.equal(/^## (?!Unreleased$)(.+)$/m.exec(text('CHANGELOG.md'))[1], `v${pkg.version}`);
});

test('our files have no long dash and no email address', () => {
  const files = execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).trim().split('\n');
  for (const path of files.filter((p) => !/^(vendor|test\/fixtures|LICENSE|package-lock)/.test(p))) {
    assert.doesNotMatch(text(path), /[\u2013\u2014]/, path);
    assert.doesNotMatch(text(path), /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, path);
  }
});
