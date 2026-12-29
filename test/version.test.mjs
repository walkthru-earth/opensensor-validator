// Stores of another version of stac-opensensor than the pinned one, and how the fixture of the pinned version was made.
import assert from 'node:assert/strict';
import { cpSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MODES, validate } from '../src/index.mjs';
import { OLD_STORE, STORE, filesOf, madeStore } from '../scripts/fixtures.mjs';
import { CORES3, Copy, EPAPER, FILE, MONTH, spec } from './store.mjs';

const OLD = 'https://walkthru-earth.github.io/stac-opensensor/v0.1.0/';
// The number comes from the pin, so that a new one needs no change here.
const PINNED = /\/v([^/]+)\/$/.exec(JSON.parse(readFileSync(new URL('../spec.json', import.meta.url), 'utf8')).published)[1];
const SENTENCE = `it is written for stac-opensensor v0.1.0 and this tool checks only v${PINNED}. That alone does not mean that it is broken`;
const collection = `${EPAPER}/collection.json`;
const old = (t) => {
  const store = new Copy(t);
  cpSync(OLD_STORE, store.root, { recursive: true });
  return store;
};
const errorsOf = (report) => report.findings.filter((f) => f.severity === 'error').map(({ rule, path, message }) => [rule, path, message]);
const named = (report, rule) => report.findings.filter((f) => f.rule === rule).map((f) => f.message);

test('the fixture of the pinned version is the one that npm run fixtures makes', () => {
  const [made, there] = [madeStore(), filesOf(STORE)];
  assert.deepEqual([...there.keys()], [...made.keys()]);
  for (const [name, bytes] of made) assert.ok(bytes.equals(there.get(name)), `${name} is old, run npm run fixtures`);
});

test('real files of v0.1.0 fail with the version as the only reason', async (t) => {
  const store = old(t);
  const stems = store.files().filter((path) => path.endsWith('.parquet')).map((path) => path.slice(0, -'.parquet'.length));
  assert.equal(stems.length, 4);
  for (const mode of MODES) {
    const report = await validate(store.root, { mode });
    const want = [
      ...[CORES3, EPAPER].map((thing) => ['OST-COL-001', `${thing}/collection.json`, SENTENCE]),
      ...stems.map((stem) => ['OST-ITM-001', `${stem}.json`, SENTENCE]),
      ...(mode === 'json' ? [] : stems.map((stem) => ['OST-PQT-008', `${stem}.parquet`, SENTENCE])),
    ];
    assert.deepEqual(errorsOf(report).sort(), want.sort(), mode);
    assert.deepEqual([report.result, report.complete, named(report, 'OST-DOC-003')], ['fail', true, []], mode);
  }
});

test('an older file beside newer ones is the only one that fails', async (t) => {
  const store = new Copy(t);
  for (const end of ['json', 'parquet']) store.write(`${FILE}.${end}`, filesOf(OLD_STORE).get(`${FILE}.${end}`));
  const report = await validate(store.root, { mode: 'deep' });
  assert.deepEqual(errorsOf(report).sort(), [['OST-ITM-001', `${FILE}.json`, SENTENCE], ['OST-PQT-008', `${FILE}.parquet`, SENTENCE]]);
});

test('the other faults of an older document are still named', async (t) => {
  const store = old(t);
  store.json(collection, (d) => { d['opensensor:primary'] = 'nothing'; });
  store.json(`${FILE}.json`, (d) => { delete d.properties['opensensor:boot_id']; });
  store.key(FILE, 'opensensor', (d) => { delete d.clock; });
  const report = await validate(store.root);
  const messages = new Map(errorsOf(report).map(([rule, path, message]) => [`${rule} ${path}`, message]));
  for (const [key, fault] of [[`OST-COL-001 ${collection}`, /primary nothing is not a column/], [`OST-ITM-001 ${FILE}.json`, /opensensor:boot_id/], [`OST-PQT-008 ${FILE}.parquet`, /'clock'/]]) {
    assert.ok(messages.get(key).startsWith(`${SENTENCE}. Checked as v${PINNED} it also has these faults, `), messages.get(key));
    assert.match(messages.get(key), fault);
    assert.doesNotMatch(messages.get(key), /must be equal to constant|must match pattern/);
  }
});

test('a document that names one schema of each version is not one of the pinned version', async (t) => {
  const store = new Copy(t);
  store.json(collection, (d) => { d.stac_extensions = d.stac_extensions.map((url) => url.replace(`v${PINNED}/schema.json`, 'v0.1.0/schema.json')); });
  assert.deepEqual(errorsOf(await validate(store.root)), [['OST-COL-001', collection, SENTENCE]]);
});

test('an older schema beside both of the pinned version is an extension that nobody checks', async (t) => {
  const store = new Copy(t);
  for (const path of [collection, `${MONTH}/catalog.json`]) store.json(path, (d) => { d.stac_extensions.push(`${OLD}schema.json`); });
  // A Catalog names no schema of the profile, so an older one there is unknown too.
  const report = await validate(store.root);
  assert.deepEqual([errorsOf(report), named(report, 'OST-DOC-003')], [[], [`${OLD}schema.json`, `${OLD}schema.json`]]);
});

test('text that is no version of the spec keeps the message of the schema', () => {
  const footer = (version) => spec.footer({ version }, 20).join();
  for (const version of ['0.1', 'v0.1.0', '0.1.0\n', '0.1.0-x', '123456.1.0', '', 1, null, undefined]) assert.doesNotMatch(footer(version), /is written for/, String(version));
  // A newer one too, for a caller with an old copy of this tool.
  assert.ok(footer('0.99.0').startsWith(SENTENCE.replace('v0.1.0', 'v0.99.0')));
  // Any patch of the minor is fine.
  assert.doesNotMatch(footer(PINNED.replace(/\d+$/, '7')), /is written for|data\/version/);
  for (const url of [`${OLD}footer.json`, `${OLD}schema.json#`, `x${OLD}schema.json`, OLD.replace('.github.io', 'xgithub.io')]) {
    assert.doesNotMatch(spec.profile('x', { type: 'Feature', stac_extensions: [url] }).join(), /is written for/, url);
  }
});
