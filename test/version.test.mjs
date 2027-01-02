// Stores of another version of stac-opensensor than the pinned one, and how the fixture was made.
import assert from 'node:assert/strict';
import { cpSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MODES, validate } from '../src/index.mjs';
import { MADE, OLD_STORE, STORE, filesOf, madeStore } from '../scripts/fixtures.mjs';
import { CORES3, Copy, DAY, EPAPER, FILE, MONTH, setVersion, spec } from './store.mjs';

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

test('the fixture is the one that npm run fixtures makes', () => {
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

// Other patches than that of the fixture, the pinned one and one that no spec has yet.
const PATCHES = [PINNED, `${MINOR}.12`];
const isLater = (version) => Number(version.split('.')[2]) > Number(PINNED.split('.')[2]);
// Without the two infos that only a later patch has. One is that a Thing does not say whether it is indoors, and the other that
// the patch is later than the pinned one.
const plain = ({ summary: { info, by_rule: { 'OST-COL-012': silent = 0, 'OST-DOC-004': later = 0, ...rules }, ...summary }, result, complete, counts }) => ({ ...summary, info: info - silent - later, rules, result, complete, counts });

test('a store of any patch of the pinned minor version gets the same report', async (t) => {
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
    // The pair is the newest file of its Thing. The Collection names the version of that one, or it is behind and gives a warning.
    for (const [paths, isBehind] of [[pair, true], [[collection, ...pair], false], [[collection], true], [undefined, true]]) {
      const store = new Copy(t);
      if (paths) setVersion(store, version, paths);
      else setVersion(store, version, store.files().filter((path) => !pair.includes(path)));
      const report = await validate(store.root, { mode: 'deep' });
      const behind = report.findings.filter(({ rule }) => rule === 'OST-COL-013');
      assert.deepEqual(behind.map(({ severity, path }) => [severity, path]), isBehind ? [['warning', collection]] : []);
      if (isBehind) assert.deepEqual([behind[0].expected, behind[0].actual].sort(), [MADE, version].sort());
      const { 'OST-COL-013': warnings = 0, ...rules } = plain(report).rules;
      assert.deepEqual({ ...plain(report), warning: plain(report).warning - warnings, rules }, want, `${version} ${paths}`);
      // Once for each Thing, and never for a patch that the pinned schemas know.
      const other = paths ? 0 : 1;
      assert.equal(named(report, 'OST-DOC-004').length, isLater(version) ? 1 + other : 0);
    }
  }
});

test('another patch hides no fault', async (t) => {
  for (const version of PATCHES) {
    const reports = [MADE, version].map(async (one) => {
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

test('a document names both schemas of one version, and no other one', async (t) => {
  for (const version of PATCHES) {
    for (const name of ['profile', 'schema']) {
      // One of the two is of another patch.
      const two = new Copy(t);
      for (const path of [collection, `${FILE}.json`]) two.json(path, (d) => { d.stac_extensions = d.stac_extensions.map((url) => url.replace(`v${MADE}/${name}.json`, `v${version}/${name}.json`)); });
      const errors = errorsOf(await validate(two.root)).sort();
      assert.deepEqual(errors.map(([rule, path]) => [rule, path]), [['OST-COL-001', collection], ['OST-ITM-001', `${FILE}.json`]]);
      for (const [, , message] of errors) assert.match(message, /names two versions of the OpenSensor schemas/);
      // One of the two alone is a fault too.
      const few = new Copy(t);
      setVersion(few, version, [collection]);
      few.json(collection, (d) => { d.stac_extensions = d.stac_extensions.filter((url) => !url.endsWith(`v${version}/${name}.json`)); });
      const [[rule, path, text], ...more] = errorsOf(await validate(few.root));
      assert.deepEqual([rule, path, more], ['OST-COL-001', collection, []]);
      assert.doesNotMatch(text, /is written for/);
      assert.ok(text.includes('must match pattern') && text.includes(`/${name}\\.json$`), text);
    }
    // An extension that is there twice.
    for (const of of [/table/, /profile/]) {
      const twice = new Copy(t);
      setVersion(twice, version);
      twice.json(collection, (d) => { d.stac_extensions.push(d.stac_extensions.find((url) => of.test(url))); });
      const errors = errorsOf(await validate(twice.root));
      assert.deepEqual(errors.map(([rule]) => rule), ['OST-DOC-002'], String(of));
      assert.match(errors[0][2], /duplicate items/);
    }
    // So is a schema of an older patch that is there twice beside them.
    for (const name of ['schema', 'profile']) {
      const twice = new Copy(t);
      setVersion(twice, version);
      const again = `https://walkthru-earth.github.io/stac-opensensor/v${MADE}/${name}.json`;
      twice.json(collection, (d) => { d.stac_extensions.push(again, again); });
      const errors = errorsOf(await validate(twice.root));
      assert.deepEqual(errors.map(([rule, path]) => [rule, path]).sort(), [['OST-COL-001', collection], ['OST-DOC-002', collection]]);
      assert.ok(errors.some(([, , message]) => /duplicate items/.test(message)));
    }
  }
});

test('a field that only a later patch has is no fault there', async (t) => {
  const add = (store, version) => {
    setVersion(store, version);
    store.json(collection, (d) => {
      d['opensensor:new~/field'] = { a: 1 };
      Object.values(d['opensensor:scales'])[0].new = 1;
      for (const column of d.item_assets.data['table:columns']) {
        column['opensensor:hint'] = 'x';
        // Either of two forms, so the schema refuses equals in one of them.
        if (column['opensensor:valid_when']) column['opensensor:valid_when'].new = 'x';
      }
    });
    assert.ok(store.read(collection).includes('"equals"'));
    // A name on the way to the field can have the two signs that a path of a fault writes in another way.
    store.json(collection, (d) => { d.item_assets['a~/b'] = { ...d.item_assets.data, 'table:columns': [{ ...d.item_assets.data['table:columns'][0], 'opensensor:hint': 'x' }] }; });
    store.json(`${FILE}.json`, (d) => {
      d.properties['opensensor:new'] = 'x';
      for (const column of d.assets.data['table:columns']) column['opensensor:hint'] = 'x';
    });
    store.key(FILE, 'opensensor', (d) => { d.thing.new = 'x'; });
    return store;
  };
  for (const mode of MODES) {
    const late = await validate(add(new Copy(t), `${MINOR}.12`).root, { mode });
    assert.deepEqual([errorsOf(late), late.result, late.summary.by_rule['OST-DOC-004']], [[], 'pass', 2], mode);
    assert.match(named(late, 'OST-DOC-004')[0], /v0\.2\.12.* not checked/);
    // A patch that this tool knows has no such field.
    for (const version of [MADE, PINNED]) {
      const report = await validate(add(new Copy(t), version).root, { mode });
      const rules = new Set(errorsOf(report).map(([rule, path]) => `${rule} ${path}`));
      assert.ok(rules.has(`OST-COL-001 ${collection}`) && rules.has(`OST-ITM-001 ${FILE}.json`), `${version} ${[...rules]}`);
      assert.equal(named(report, 'OST-DOC-004').length, 0);
    }
  }
});

test('a data file of a later patch is named too when its File Item is of another one', async (t) => {
  const store = new Copy(t);
  setVersion(store, `${MINOR}.12`, [`${FILE}.parquet`]);
  for (const mode of MODES) assert.equal(named(await validate(store.root, { mode }), 'OST-DOC-004').length, mode === 'json' ? 0 : 1, mode);
});

test('a Thing with files of several later patches names them in one info', async (t) => {
  const store = new Copy(t);
  for (const [name, patch] of [['data_0300', 12], ['data_0300_02', 3], ['data_0315', 12]]) setVersion(store, `${MINOR}.${patch}`, ['json', 'parquet'].map((end) => `${DAY}/${name}.${end}`));
  for (const mode of MODES) assert.deepEqual(named(await validate(store.root, { mode }), 'OST-DOC-004').map((text) => /stac-opensensor (.*), and/.exec(text)[1]), [`v${MINOR}.3, v${MINOR}.12`], mode);
  // No more than a few of them, since a hostile store can name any number.
  const many = new Copy(t);
  const files = ['data_0300', 'data_0300_02', 'data_0315'].flatMap((name) => ['json', 'parquet'].map((end) => `${DAY}/${name}.${end}`));
  for (const [i, path] of [collection, ...files].entries()) setVersion(many, `${MINOR}.${i + 2}`, [path]);
  const [text, ...more] = named(await validate(many.root), 'OST-DOC-004');
  assert.ok(text.includes(`v${MINOR}.2, v${MINOR}.3, v${MINOR}.4, v${MINOR}.5, v${MINOR}.6 and 2 more, and a field`) && more.length === 0, text);
});

test('a later patch of another minor version is only the error for that version', async (t) => {
  const store = new Copy(t);
  setVersion(store, '0.3.9');
  const report = await validate(store.root, { mode: 'header' });
  assert.deepEqual([named(report, 'OST-DOC-004'), report.summary.by_rule['OST-COL-001'], report.summary.by_rule['OST-ITM-001']], [[], 2, 4]);
});

// Places of a File Item outside of the fields of the profile, each with what a later patch could put there.
const column = (d) => d.assets.data['table:columns'].find((c) => c.statistics?.mean !== undefined);
const ADDED = {
  'a field at the top': (d) => { d.new = { a: [1] }; },
  'a property with no prefix': (d) => { d.properties.created = '2026-12-23T00:00:00Z'; },
  'a field of the data asset': (d) => { d.assets.data.new = 1; },
  'a title of a link, which other parts have': (d) => { d.links[0].title = 'x'; },
  'a field of a column': (d) => { column(d).new = 1; },
  'a new statistic': (d) => { column(d).statistics.median = 1; },
  'another asset': (d) => { d.assets.more = { href: './more.json' }; },
  'another link first': (d) => { d.links.unshift({ rel: 'describedby', href: 'https://example.org/' }); },
  'a field of a link': (d) => { d.links[0].new = 1; },
  'another extension first': (d) => { d.stac_extensions.unshift('https://example.org/schema.json'); },
};

test('what a later patch adds to a File Item is no error in any mode, and stays one in a patch that is known', async (t) => {
  for (const [name, change] of Object.entries(ADDED)) {
    for (const version of [`${MINOR}.12`, PINNED, MADE]) {
      const store = new Copy(t);
      setVersion(store, version);
      store.json(`${FILE}.json`, change);
      for (const mode of isLater(version) ? MODES : ['deep']) {
        const report = await validate(store.root, { mode });
        const errors = errorsOf(report).map(([rule, path]) => [rule, path]);
        if (isLater(version)) assert.deepEqual([errors, report.result], [[], 'pass'], `${name} ${mode}`);
        else assert.ok(errors.length === 1 && /^OST-ITM-01[01]$/.test(errors[0][0]) && errors[0][1] === `${FILE}.json`, `${name} ${version} ${errors}`);
      }
    }
  }
});

test('a later patch hides no difference between a File Item and its rows', async (t) => {
  const faults = {
    'another value': ['ITM-010', (d) => { column(d).statistics.mean += 1; }],
    'a statistic is gone': ['ITM-010', (d) => { delete column(d).statistics.mean; }],
    'a column more': ['ITM-010', (d) => { d.assets.data['table:columns'].push({ name: 'more', type: 'int32' }); }],
    'a link is gone': ['ITM-011', (d) => { d.links.pop(); }],
    'a link is there twice': ['ITM-011', (d) => { d.links.push({ ...d.links.at(-1) }); }],
    'an extension is gone': ['ITM-011', (d) => { d.stac_extensions = d.stac_extensions.filter((url) => !url.includes('/file/')); }],
    'a point more': ['ITM-009', (d) => { d.geometry.coordinates[0].push(d.geometry.coordinates[0][0]); }],
    'a placement that the footer does not have': ['ITM-008', (d) => { d.properties['opensensor:placement'] = 'indoor'; }],
  };
  for (const [name, [rule, change]] of Object.entries(faults)) {
    const store = new Copy(t);
    setVersion(store, `${MINOR}.12`);
    store.json(`${FILE}.json`, (d) => { change(d); for (const add of Object.values(ADDED)) add(d); });
    const rules = errorsOf(await validate(store.root, { mode: 'deep' })).filter(([, path]) => path === `${FILE}.json`).map(([id]) => id);
    assert.ok(rules.includes(`OST-${rule}`), `${name} ${rules}`);
  }
});

test('a later patch hides no statistic of a column that has no value', async (t) => {
  const store = new Copy(t);
  const { name } = column(JSON.parse(store.read(`${FILE}.json`)));
  await store.rows(FILE, (rows) => { rows[name].fill(null); });
  setVersion(store, `${MINOR}.12`);
  const errors = async () => errorsOf(await validate(store.root, { mode: 'deep' }));
  assert.deepEqual(await errors(), []);
  store.json(`${FILE}.json`, (d) => {
    const { statistics } = d.assets.data['table:columns'].find((c) => c.name === name);
    assert.deepEqual(Object.keys(statistics), ['valid_percent']);
    statistics.mean = 1;
  });
  assert.deepEqual((await errors()).map(([rule, path]) => [rule, path]), [['OST-ITM-010', `${FILE}.json`]]);
});

test('a field that is not known hides no other fault', async (t) => {
  const store = new Copy(t);
  setVersion(store, `${MINOR}.12`);
  store.json(collection, (d) => { d['opensensor:new'] = 1; d['opensensor:mobility'] = 'flying'; });
  store.json(`${FILE}.json`, (d) => { d.properties['opensensor:new'] = 1; d.properties['opensensor:file_counter'] += 1; });
  const errors = errorsOf(await validate(store.root, { mode: 'deep' }));
  assert.deepEqual([...new Set(errors.map(([rule, path]) => `${rule} ${path}`))].sort(), [`OST-COL-001 ${collection}`, `OST-ITM-008 ${FILE}.json`]);
  for (const [, , message] of errors) assert.doesNotMatch(message, /opensensor:new|additional/);
});

test('the two forms of a gate do not fit together in a later patch either', async (t) => {
  const store = new Copy(t);
  setVersion(store, `${MINOR}.12`);
  store.json(collection, (d) => { Object.assign(d.item_assets.data['table:columns'].find((c) => c['opensensor:valid_when'])['opensensor:valid_when'], { equals: 1, finite: true, new: 1 }); });
  assert.deepEqual(errorsOf(await validate(store.root)).map(([rule, path]) => [rule, path]), [['OST-COL-001', collection]]);
});

test('a large document with very many new fields is not judged, and no fault', async (t) => {
  for (const [count, result] of [[40, 'pass'], [200, 'incomplete']]) {
    const store = new Copy(t);
    setVersion(store, `${MINOR}.12`);
    store.json(collection, (d) => {
      // Above the limit in bytes for a document that is checked fault by fault.
      d.description = 'x'.repeat(300 * 1024);
      for (let i = 0; i < count; i += 1) d[`opensensor:new${i}`] = i;
    });
    const report = await validate(store.root);
    assert.deepEqual([errorsOf(report), report.result], [[], result], String(count));
  }
});

test('a large File Item with very many new fields is not compared with its file, and no fault', async (t) => {
  for (const [count, result] of [[40, 'pass'], [200, 'incomplete']]) {
    const store = new Copy(t);
    setVersion(store, `${MINOR}.12`);
    store.json(`${FILE}.json`, (d) => {
      d.properties.new = { description: 'x'.repeat(300 * 1024) };
      for (let i = 0; i < count; i += 1) d.properties[`opensensor:new${i}`] = i;
    });
    for (const mode of MODES) {
      const report = await validate(store.root, { mode });
      assert.deepEqual([errorsOf(report), report.result], [[], result], `${count} ${mode}`);
    }
  }
});

test('a File Item has the version of the footer of its own file', async (t) => {
  for (const [end, item, footer] of [['json', PINNED, MADE], ['parquet', MADE, PINNED]]) {
    const store = new Copy(t);
    setVersion(store, PINNED, [`${FILE}.${end}`]);
    assert.deepEqual(errorsOf(await validate(store.root, { mode: 'json' })), []);
    for (const mode of ['header', 'deep']) {
      const report = await validate(store.root, { mode });
      assert.deepEqual(errorsOf(report), [['OST-ITM-008', `${FILE}.json`, `its version is ${item}, the footer says ${footer}`]], `${end} ${mode}`);
      // The Collection is compared with the footer, and not with a File Item that says something else.
      assert.equal(named(report, 'OST-COL-013').length, footer === MADE ? 0 : 1, `${end} ${mode}`);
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
  for (const version of [`${MINOR}.1-rc1`, `${MINOR}.`, MINOR]) {
    const store = new Copy(t);
    setVersion(store, version, [collection]);
    const report = await validate(store.root);
    assert.deepEqual(errorsOf(report).map(([rule]) => rule), ['OST-COL-001'], version);
    assert.equal(named(report, 'OST-DOC-003').length, 1, version);
  }
  // The pattern of the spec takes these two, and no release has such a name. So the run says that nobody knows the schemas.
  for (const version of [`${MINOR}.01`, `${MINOR}.123456`]) {
    const store = new Copy(t);
    setVersion(store, version, [collection]);
    const report = await validate(store.root);
    assert.deepEqual([errorsOf(report), named(report, 'OST-DOC-003').length], [[], 1], version);
  }
});

test('an older File Item beside a newer data file is not of the version of its footer', async (t) => {
  const store = new Copy(t);
  setVersion(store, '0.1.0', [`${FILE}.json`]);
  const errors = errorsOf(await validate(store.root, { mode: 'deep' }));
  assert.deepEqual(errors.map(([rule, path]) => [rule, path]), [['OST-ITM-001', `${FILE}.json`], ['OST-ITM-008', `${FILE}.json`]]);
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
  for (const name of ['schema', 'profile']) {
    const store = new Copy(t);
    store.json(collection, (d) => { d.stac_extensions = d.stac_extensions.map((url) => url.replace(`v${MADE}/${name}.json`, `v0.1.0/${name}.json`)); });
    assert.deepEqual(errorsOf(await validate(store.root)), [['OST-COL-001', collection, SENTENCE]], name);
  }
});

test('an older schema beside both of the minor version is one version too many', async (t) => {
  const store = new Copy(t);
  for (const path of [collection, `${MONTH}/catalog.json`]) store.json(path, (d) => { d.stac_extensions.push(`${OLD}schema.json`); });
  // A Catalog names no schema of the profile, so an older one there is only an extension that nobody checks.
  const report = await validate(store.root);
  assert.deepEqual(errorsOf(report), [['OST-COL-001', collection, 'stac_extensions names two versions of the OpenSensor schemas, 0.2.0 and 0.1.0']]);
  assert.deepEqual(named(report, 'OST-DOC-003'), [`${OLD}schema.json`, `${OLD}schema.json`]);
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
