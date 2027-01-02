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
const MINOR = PINNED.replace(/\.\d+$/, '');
const SENTENCE = `it is written for stac-opensensor v0.1.0 and this tool checks only v${MINOR}.x. That alone does not mean that it is broken`;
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

// Other patches than the pinned one, an older or a newer one and one that no spec has yet.
const PATCHES = ['0', '1', '12'].map((patch) => `${MINOR}.${patch}`).filter((version) => version !== PINNED);
// Writes documents and data files as those of another version. A File Item and its data file keep the same one.
const setVersion = (store, version, paths = store.files()) => {
  for (const path of paths) {
    if (path.endsWith('.parquet')) store.key(path.slice(0, -'.parquet'.length), 'opensensor', (d) => { d.version = version; });
    else if (/collection\.json$|\/data_\w+\.json$/.test(path)) store.json(path, (d) => { d.stac_extensions = d.stac_extensions.map((url) => url.replace(`/stac-opensensor/v${PINNED}/`, `/stac-opensensor/v${version}/`)); });
  }
};
const plain = ({ summary, result, complete, counts }) => ({ summary, result, complete, counts });

test('a store of any patch of the pinned version gets the same report', async (t) => {
  const want = new Map(await Promise.all(MODES.map(async (mode) => [mode, plain(await validate(new Copy(t).root, { mode }))])));
  for (const version of PATCHES) {
    const store = new Copy(t);
    setVersion(store, version);
    assert.ok(store.read(collection).includes(`/v${version}/schema.json`) && store.read(`${FILE}.parquet`).includes(`"version":"${version}"`));
    for (const mode of MODES) assert.deepEqual(plain(await validate(store.root, { mode })), want.get(mode), `${version} ${mode}`);
  }
});

test('files of different patches stand side by side in one Thing', async (t) => {
  const want = plain(await validate(new Copy(t).root, { mode: 'deep' }));
  const pair = ['json', 'parquet'].map((end) => `${FILE}.${end}`);
  for (const version of PATCHES) {
    // A new file beside old ones with the old and with the new Collection, and an old file beside new ones.
    for (const paths of [pair, [collection, ...pair], [collection], undefined]) {
      const store = new Copy(t);
      if (paths) setVersion(store, version, paths);
      else setVersion(store, version, store.files().filter((path) => !pair.includes(path)));
      assert.deepEqual(plain(await validate(store.root, { mode: 'deep' })), want, `${version} ${paths}`);
    }
  }
});

test('another patch hides no fault', async (t) => {
  for (const version of PATCHES) {
    const reports = [PINNED, version].map(async (one) => {
      const store = new Copy(t);
      store.json(collection, (d) => { d['opensensor:primary'] = 'nothing'; });
      store.json(`${FILE}.json`, (d) => { delete d.properties['opensensor:boot_id']; });
      store.key(FILE, 'opensensor', (d) => { delete d.clock; });
      setVersion(store, one);
      return validate(store.root, { mode: 'deep' });
    });
    const [want, got] = (await Promise.all(reports)).map(errorsOf);
    assert.ok(want.length >= 3);
    assert.deepEqual(got, want);
  }
});

test('a name of an extension counts the same beside another patch', async (t) => {
  const extra = `${OLD}schema.json`;
  for (const version of PATCHES) {
    const store = new Copy(t);
    setVersion(store, version);
    store.json(collection, (d) => { d.stac_extensions.push(extra, `https://walkthru-earth.github.io/stac-opensensor/v${PINNED}/schema.json`); });
    const report = await validate(store.root);
    assert.deepEqual([errorsOf(report), named(report, 'OST-DOC-003')], [[], [extra]]);
    // A name that is there twice is a fault.
    for (const of of [/table/, /profile/]) {
      const twice = new Copy(t);
      setVersion(twice, version);
      twice.json(collection, (d) => { d.stac_extensions.push(d.stac_extensions.find((url) => of.test(url))); });
      const errors = errorsOf(await validate(twice.root));
      assert.deepEqual(errors.map(([rule]) => rule), ['OST-DOC-002'], String(of));
      assert.match(errors[0][2], /duplicate items/);
    }
    // So is a schema of the pinned version that is there twice beside them.
    for (const name of ['schema', 'profile']) {
      const twice = new Copy(t);
      setVersion(twice, version);
      const again = `https://walkthru-earth.github.io/stac-opensensor/v${PINNED}/${name}.json`;
      twice.json(collection, (d) => { d.stac_extensions.push(again, again); });
      const errors = errorsOf(await validate(twice.root));
      assert.ok(errors.length > 0 && errors.every(([, path]) => path === collection), `${version} ${name}`);
      assert.ok(errors.some(([rule, , message]) => rule === 'OST-DOC-002' && /duplicate items/.test(message)));
    }
  }
});

test('a document names both schemas of one version', async (t) => {
  for (const version of PATCHES) {
    for (const [name, other] of [['profile', 'schema'], ['schema', 'profile']]) {
      const store = new Copy(t);
      for (const path of [collection, `${FILE}.json`]) store.json(path, (d) => { d.stac_extensions = d.stac_extensions.map((url) => url.replace(`v${PINNED}/${name}.json`, `v${version}/${name}.json`)); });
      const of = { [name]: version, [other]: PINNED };
      const message = `it names profile.json of v${of.profile} and schema.json of v${of.schema}, and a document has both of one version`;
      assert.deepEqual(errorsOf(await validate(store.root)).sort(), [['OST-COL-001', collection, message], ['OST-ITM-001', `${FILE}.json`, message]]);
      // One of the two alone is a fault too, as for the pinned version.
      const few = new Copy(t);
      setVersion(few, version, [collection]);
      few.json(collection, (d) => { d.stac_extensions = d.stac_extensions.filter((url) => !url.endsWith(`v${version}/${name}.json`)); });
      const [[rule, path, text], ...more] = errorsOf(await validate(few.root));
      assert.deepEqual([rule, path, more], ['OST-COL-001', collection, []]);
      assert.match(text, /stac_extensions must contain at least 1 valid item/);
    }
  }
});

test('another minor and a text that is no version are no patch of the pinned version', async (t) => {
  const [major, minor] = MINOR.split('.').map(Number);
  for (const version of [`${major}.${minor + 1}.0`, `${major + 1}.${minor}.0`, `${MINOR}0.1`]) {
    const store = new Copy(t);
    setVersion(store, version, [collection, `${FILE}.json`, `${FILE}.parquet`]);
    const text = SENTENCE.replace('v0.1.0', `v${version}`);
    assert.deepEqual(errorsOf(await validate(store.root)).sort(), [['OST-COL-001', collection, text], ['OST-ITM-001', `${FILE}.json`, text], ['OST-PQT-008', `${FILE}.parquet`, text]]);
  }
  for (const version of [`${MINOR}.01`, `${MINOR}.1-rc1`, `${MINOR}.123456`, `${MINOR}.`, MINOR]) {
    const store = new Copy(t);
    setVersion(store, version, [collection]);
    const report = await validate(store.root);
    assert.deepEqual(errorsOf(report).map(([rule]) => rule), ['OST-COL-001'], version);
    assert.equal(named(report, 'OST-DOC-003').length, 1, version);
  }
});

test('an older File Item beside a newer data file still differs from the one that the spec builds', async (t) => {
  const store = new Copy(t);
  setVersion(store, '0.1.0', [`${FILE}.json`]);
  const errors = errorsOf(await validate(store.root, { mode: 'deep' }));
  assert.deepEqual(errors.map(([rule, path]) => [rule, path]), [['OST-ITM-001', `${FILE}.json`], ['OST-ITM-011', `${FILE}.json`]]);
  assert.equal(errors[0][2], SENTENCE);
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
