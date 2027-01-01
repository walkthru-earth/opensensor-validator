// The option thing, for the folder of one Thing that can have no Collection yet, and the member thing of its report.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { Report } from '../src/core/report.mjs';
import { MODES, exitCodeOf, textOf, validate } from '../src/index.mjs';
import { CORES3, Copy, DAY, EPAPER, FILE, MONTH } from './store.mjs';
import { BASE, HOST, hiding, limits, server } from './web.mjs';

const schema = JSON.parse(readFileSync(new URL('../schema/report.schema.json', import.meta.url), 'utf8'));
const isReport = addFormats(new Ajv({ strict: false, allowUnionTypes: true })).compile(schema);
const NOW = '2026-12-24T00:00:00Z';
const BUCKET = `${HOST}/walkthru-earth`;
const YEAR = `${EPAPER}/year=2026`;
const FILES = ['data_0300', 'data_0300_02', 'data_0315'];
const PARTS = [{}, { maxMonths: 1 }];
const GUIDES = ['README.md', 'AGENTS.md'];

// A Thing as a board leaves it before its first Collection. With catalogs the host has written some already.
const young = (t, { catalogs = false } = {}) => {
  const store = new Copy(t);
  for (const name of ['collection.json', 'thumbnail.png', ...GUIDES]) store.remove(`${EPAPER}/${name}`);
  if (!catalogs) for (const folder of [YEAR, MONTH]) for (const name of ['catalog.json', ...GUIDES]) store.remove(`${folder}/${name}`);
  return store;
};
const rulesOf = (report) => Object.keys(report.summary.by_rule).map((id) => id.slice(4)).filter((id) => id !== 'PQT-011').sort();
const fitting = (report) => {
  assert.ok(isReport(report), JSON.stringify(isReport.errors));
  return report;
};
const local = async (store, options) => fitting(await validate(store.at(EPAPER), { thing: true, now: NOW, ...options }));
const web = async (fetcher, options) => fitting(await validate(`${BASE}${EPAPER}/collection.json`, { thing: true, bucket: BUCKET, now: NOW, fetcher, ...options, limits: { ...limits, tries: 1, ...options?.limits } }));
const both = async (store, options) => [await local(store, options), await web(server(store).fetcher, options)];
const counts = (read, good, bad) => ({ read, good, bad });
const GOOD = { collection: 'missing', files: 'good', data_files: counts(3, 3, 0), items: counts(3, 3, 0) };
const messageOf = (report, id) => report.findings.find((f) => f.rule === `OST-${id}`)?.message;
// Answers in another way for some addresses. Listings have no path of a Thing.
const failing = (store, pattern, status) => server(store, { special: (url) => (pattern.test(url.pathname) ? new Response('', { status }) : undefined) });

test('a Thing with no Collection yet passes on its files and the report says that it is not there', async (t) => {
  for (const catalogs of [false, true]) {
    const store = young(t, { catalogs });
    for (const mode of ['header', 'deep']) {
      for (const part of PARTS) {
        for (const report of await both(store, { mode, ...part })) {
          assert.deepEqual(rulesOf(report), ['COL-010']);
          assert.deepEqual(report.thing, GOOD);
          assert.deepEqual([report.result, report.complete, report.partial, report.listing, exitCodeOf(report)], ['pass', true, false, true, 0]);
          assert.deepEqual(report.findings.find((f) => f.rule === 'OST-COL-010').severity, 'info');
          assert.match(messageOf(report, 'COL-010'), catalogs ? /nothing was compared with it$/ : /2 year or month folders with File Items have no Catalog yet/);
          assert.match(textOf(report), /^Collection not there yet, files good, data files 3 read, 3 good, 0 with a fault, File Items 3 read, 3 good, 0 with a fault$/m);
        }
      }
    }
  }
});

test('json mode reads no data file, so nothing is good', async (t) => {
  for (const report of await both(young(t), { mode: 'json' })) {
    assert.deepEqual(rulesOf(report), ['COL-010']);
    assert.deepEqual(report.thing, { ...GOOD, data_files: counts(0, 0, 0), items: counts(3, 0, 0), files: 'gap' });
  }
});

test('only the newest files are read when the caller asks for that', async (t) => {
  for (const part of PARTS) {
    for (const report of await both(young(t), { maxFiles: 1, ...part })) {
      assert.deepEqual(rulesOf(report), ['COL-010', 'CRL-003']);
      assert.deepEqual([report.partial, report.counts.data_files], [true, 1]);
      assert.deepEqual(report.thing, { ...GOOD, data_files: counts(1, 1, 0), items: counts(1, 1, 0) });
    }
  }
});

// The member, the reads and the times are the only difference.
const strip = ({ thing, transfer, started, duration_ms, ...rest }) => rest;
test('with a Collection the option changes nothing but the member thing', async (t) => {
  const edits = [
    () => {},
    (s) => s.json(`${EPAPER}/collection.json`, (d) => { d.updated = '2026-12-23T03:20:00Z'; }),
    (s) => s.remove(`${MONTH}/catalog.json`),
    (s) => s.write(`${FILE}.parquet`, 'no'),
  ];
  const states = ['pass', 'fail', 'pass', 'pass'];
  for (const [i, edit] of edits.entries()) {
    const store = new Copy(t);
    edit(store);
    for (const mode of MODES) {
      for (const part of PARTS) {
        const options = { mode, now: NOW, ...part };
        const pairs = [[await validate(store.at(EPAPER), options), await local(store, options)]];
        for (const bucket of [BUCKET, undefined]) {
          const { fetcher } = server(store);
          pairs.push([await validate(`${BASE}${EPAPER}/`, { ...options, fetcher, limits }), fitting(await validate(`${BASE}${EPAPER}/`, { ...options, fetcher, limits, thing: true, bucket }))]);
        }
        for (const [old, now] of pairs) {
          assert.equal(Object.hasOwn(old, 'thing'), false);
          assert.deepEqual(strip(now), strip(old));
          assert.equal(now.thing.collection, states[i]);
          if (i === 0) assert.equal(now.thing.files, mode === 'json' ? 'gap' : 'good');
        }
      }
    }
  }
});

test('without the option a Thing with no Collection gives no report, as before', async (t) => {
  const store = young(t);
  await assert.rejects(validate(store.at(EPAPER), { now: NOW }), { message: /has no catalog\.json or collection\.json$/ });
  await assert.rejects(validate(`${BASE}${EPAPER}/`, { fetcher: server(store).fetcher, limits }), { message: /has no catalog\.json or collection\.json$/ });
});

// name, edit, the rules next to COL-010, and the two counts
const faults = [
  ['a broken data file', (s) => s.write(`${FILE}.parquet`, 'no'), ['PQT-001'], counts(2, 2, 1), counts(3, 2, 0)],
  ['a data file of another Thing', (s) => s.key(FILE, 'opensensor', (d) => { d.thing.id = CORES3.slice(6); }), ['PQT-008'], counts(3, 2, 1), counts(3, 3, 0)],
  ['a File Item with a wrong row count', (s) => s.json(`${FILE}.json`, (d) => { d.assets.data['table:row_count'] = 1; }), ['ITM-005'], counts(3, 3, 0), counts(3, 2, 1)],
  ['a File Item that is no JSON', (s) => s.write(`${FILE}.json`, '{'), ['DOC-001'], counts(3, 3, 0), counts(2, 2, 1)],
  ['a File Item that is not there', (s) => s.remove(`${FILE}.json`), ['PAR-002'], counts(3, 2, 1), counts(2, 2, 0)],
  ['a data file that is not there', (s) => s.remove(`${FILE}.parquet`), ['PAR-001'], counts(2, 2, 0), counts(3, 2, 1)],
  ['a data file with a wrong name', (s) => s.write(`${DAY}/data_0316.parquet`, 'x'), ['NAM-001'], counts(3, 3, 1), counts(3, 3, 0)],
  ['a data file in no day folder', (s) => s.write(`${MONTH}/data_0315.parquet`, 'x'), ['NAM-002'], counts(3, 3, 1), counts(3, 3, 0)],
];
for (const [name, edit, rules, data, items] of faults) {
  test(`${name} is a fault that the member names`, async (t) => {
    const store = young(t);
    edit(store);
    for (const part of PARTS) {
      for (const report of await both(store, part)) {
        assert.deepEqual(rulesOf(report), ['COL-010', ...rules]);
        assert.equal(report.result, 'fail');
        assert.deepEqual(report.thing, { collection: 'missing', files: 'fault', data_files: data, items });
      }
    }
  });
}

test('a good data file and a good File Item are both needed', async (t) => {
  const lone = (end) => {
    const store = young(t);
    for (const name of FILES) store.remove(`${DAY}/${name}.${end}`);
    return store;
  };
  for (const report of await both(lone('json'))) {
    assert.deepEqual(report.thing, { collection: 'missing', files: 'fault', data_files: counts(3, 0, 3), items: counts(0, 0, 0) });
  }
  for (const report of await both(lone('parquet'))) {
    assert.deepEqual(report.thing, { collection: 'missing', files: 'fault', data_files: counts(0, 0, 0), items: counts(3, 0, 3) });
  }
  // The profile allows a file with no position and no File Item. It is good and it is not enough.
  const store = lone('json');
  for (const name of FILES.slice(1)) store.remove(`${DAY}/${name}.parquet`);
  const stem = `${DAY}/${FILES[0]}`;
  store.write(`${stem}.json`, '{"assets":{"data":{}}}');
  await store.rows(stem, (rows) => { for (const column of ['h3_cell_id', 'location_source', 'geometry']) rows[column].fill(null); }, { item: false });
  store.key(stem, 'geo', (d) => { delete d.columns.geometry.bbox; });
  store.remove(`${stem}.json`);
  for (const report of await both(store)) {
    assert.deepEqual(rulesOf(report), ['COL-010', 'PAR-003']);
    assert.deepEqual(report.thing, { collection: 'missing', files: 'none', data_files: counts(1, 1, 0), items: counts(0, 0, 0) });
  }
});

test('an empty folder is never good', async (t) => {
  const store = young(t);
  store.remove(YEAR);
  const nothing = { collection: 'missing', files: 'none', data_files: counts(0, 0, 0), items: counts(0, 0, 0) };
  for (const part of PARTS) {
    for (const report of await both(store, part)) {
      assert.deepEqual(rulesOf(report), ['COL-010', 'CRL-009']);
      assert.deepEqual([report.result, report.complete, report.thing], ['incomplete', false, nothing]);
    }
  }
});

test('on the web the files are found only with a listing', async (t) => {
  const store = young(t);
  for (const part of PARTS) {
    for (const [options, reason] of [[{ bucket: undefined }, /the option bucket was not given/], [{ list: false }, /switched off/]]) {
      const report = await web(server(store).fetcher, { ...options, ...part });
      assert.deepEqual(rulesOf(report), ['COL-010', 'CRL-004', 'CRL-009']);
      assert.match(messageOf(report, 'CRL-004'), reason);
      assert.deepEqual([report.result, report.thing.files], ['incomplete', 'gap']);
    }
    const refused = await web(server(store, { list: false }).fetcher, part);
    assert.deepEqual([rulesOf(refused), refused.result, refused.thing.files], [['COL-010', 'CRL-004', 'CRL-009'], 'incomplete', 'gap']);
  }
});

test('the bucket leads to no address but the folder and its listing', async (t) => {
  const { fetcher, seen } = server(young(t));
  await web(fetcher);
  for (const { href } of seen) {
    const { origin, pathname, searchParams } = new URL(href);
    assert.equal(origin, HOST);
    if (searchParams.has('list-type')) assert.ok(searchParams.get('prefix').endsWith(`${EPAPER}/`));
    else assert.ok(pathname.includes(EPAPER), href);
  }
});

test('a failed read is no fault and nothing good', async (t) => {
  const store = young(t);
  for (const part of PARTS) {
    const data = await web(failing(store, /\.parquet$/, 503).fetcher, part);
    assert.deepEqual([data.result, rulesOf(data)], ['incomplete', ['COL-010', 'CRL-001']]);
    assert.deepEqual(data.thing, { collection: 'missing', files: 'gap', data_files: counts(0, 0, 0), items: counts(3, 0, 0) });
    const one = await web(failing(store, /data_0315\.parquet$/, 503).fetcher, part);
    assert.deepEqual([one.result, one.complete, one.thing], ['incomplete', false, { ...GOOD, files: 'gap', data_files: counts(2, 2, 0), items: counts(3, 2, 0) }]);
  }
});

test('a store that gives no clear answer for the Collection gives an incomplete run, with the files checked', async (t) => {
  const store = young(t);
  for (const status of [403, 503]) {
    for (const part of PARTS) {
      const report = await web(failing(store, /collection\.json$/, status).fetcher, part);
      assert.deepEqual([rulesOf(report), report.result], [['CRL-001'], 'incomplete']);
      assert.equal(report.findings.find((f) => f.rule === 'OST-CRL-001').listed, false);
      assert.deepEqual(report.thing, { ...GOOD, collection: 'incomplete' });
    }
  }
});

test('a Collection that comes before the listing is checked as usual', async (t) => {
  for (const part of PARTS) {
    const store = new Copy(t);
    for (const [late, rules, state] of [[1, ['COL-006'], 'pass'], [Infinity, ['CRL-001'], 'incomplete']]) {
      let asked = 0;
      const { fetcher } = server(store, { special: (url) => {
        if (!url.pathname.endsWith('/collection.json')) return undefined;
        asked += 1;
        return asked <= late ? new Response('', { status: 404 }) : undefined;
      } });
      const report = await web(fetcher, part);
      assert.deepEqual(rulesOf(report).filter((id) => id !== 'COL-006' || state === 'pass'), part.maxMonths ? rules.filter((id) => id !== 'COL-006') : rules);
      assert.deepEqual(report.thing, { ...GOOD, collection: state });
    }
  }
});

test('a broken Collection is a fault of the Collection, and the files are still found', async (t) => {
  const store = new Copy(t);
  store.write(`${EPAPER}/collection.json`, '{');
  for (const part of PARTS) {
    for (const report of await both(store, part)) {
      assert.deepEqual([rulesOf(report), report.result], [['DOC-001'], 'fail']);
      assert.deepEqual(report.thing, { ...GOOD, collection: 'fail' });
    }
  }
});

test('a Catalog that is there is checked, and a missing month is a fault once the year has one', async (t) => {
  for (const part of PARTS) {
    const store = young(t, { catalogs: true });
    store.json(`${YEAR}/catalog.json`, (d) => { d.links = d.links.filter((l) => l.rel !== 'child'); });
    store.remove(`${MONTH}/catalog.json`);
    for (const report of await both(store, part)) assert.deepEqual([rulesOf(report), report.thing], [['COL-010', 'LNK-003'], GOOD]);
  }
});

test('a File Item that came after the listing is checked with no second look for the Collection', async (t) => {
  const store = young(t, { catalogs: true });
  for (const part of PARTS) {
    const report = await web(hiding(store, /data_0315\./).fetcher, part);
    assert.deepEqual([rulesOf(report), report.thing], [['COL-010'], GOOD]);
  }
});

test('a run that stops before the files are compared gives nothing good', async (t) => {
  const store = young(t);
  let stopped = 0;
  for (let totalBytes = 2_000; totalBytes <= 62_000; totalBytes += 4_000) {
    for (const part of PARTS) {
      for (const report of await both(store, { ...part, mode: 'deep', limits: { totalBytes, concurrency: 1 } })) {
        if (rulesOf(report).includes('CRL-002')) {
          stopped += report.counts.data_files > 0;
          assert.deepEqual([report.result, report.thing.files, report.thing.data_files.good], ['incomplete', 'gap', 0]);
        } else assert.deepEqual(report.thing, GOOD);
      }
    }
  }
  assert.ok(stopped > 0);
});

test('a stop after a late file came takes back what was good before it', async (t) => {
  // With a Collection, which is read again between the late file and the comparison.
  const store = new Copy(t);
  const late = hiding(store, /data_0300_02\./).fetcher;
  for (const part of PARTS) {
    const whole = await web(late, part);
    assert.deepEqual([whole.thing.files, whole.counts.data_files], ['good', 3]);
    let stopped = 0;
    for (let totalBytes = whole.transfer.bytes - 30_000; totalBytes < whole.transfer.bytes; totalBytes += 1_000) {
      const report = await web(late, { ...part, limits: { totalBytes, concurrency: 1 } });
      const isLast = report.findings.some((f) => f.rule === 'OST-CRL-002') && report.counts.data_files === 3;
      if (report.summary.by_rule['OST-CRL-002']) assert.equal(report.thing.files, 'gap');
      const isTaken = report.thing.data_files.good === 0;
      if (isLast && isTaken) stopped += 1;
      if (isTaken) assert.deepEqual([report.thing.data_files.good, report.thing.items.good, report.thing.collection], [0, 0, 'incomplete']);
      else assert.equal(report.thing.data_files.good, report.counts.data_files, String(totalBytes));
    }
    assert.ok(stopped > 0);
  }
});

test('in deep mode a File Item whose rows were not read is not good', async (t) => {
  for (const report of await both(young(t), { mode: 'deep', limits: { cells: 1 } })) {
    assert.deepEqual([report.result, rulesOf(report)], ['incomplete', ['COL-010', 'CRL-008']]);
    assert.deepEqual(report.thing, { ...GOOD, data_files: counts(3, 0, 0), items: counts(3, 0, 0), files: 'gap' });
  }
});

test('the first File Item can come after the listing while the host has no Catalog', async (t) => {
  const store = young(t);
  for (const part of PARTS) {
    const report = await web(hiding(store, /\/data_[^/]*\.json$/).fetcher, part);
    assert.deepEqual([rulesOf(report), report.result, report.thing], [['COL-010'], 'pass', GOOD]);
    assert.match(messageOf(report, 'COL-010'), /2 year or month folders/);
  }
});

// One good pair stands beside what was not checked. The first way is a listed File Item that the store does not give, and no
// rule names its data file then.
test('files that nobody checked are a gap beside good ones', async (t) => {
  const store = young(t);
  for (const name of FILES.slice(1)) store.write(`${DAY}/${name}.parquet`, 'no');
  const gone = server(store, { special: (url) => (/data_(0300_02|0315)\.json$/.test(url.pathname) ? new Response('', { status: 404 }) : undefined) });
  for (const part of PARTS) {
    const report = await web(gone.fetcher, part);
    assert.deepEqual([rulesOf(report), report.complete], [['COL-010', 'LNK-001'], true]);
    assert.deepEqual(report.thing, { collection: 'missing', files: 'gap', data_files: counts(1, 1, 0), items: counts(1, 1, 0) });
  }
  // A footer beyond the limit, and a data file that answers 403.
  const good = young(t);
  for (const part of PARTS) {
    for (const report of [await web(failing(good, /data_0315\.parquet$/, 403).fetcher, part), ...await both(good, { ...part, limits: { footerBytes: 1 } })]) {
      assert.deepEqual([report.result, report.complete, report.thing.files], ['incomplete', false, 'gap']);
    }
  }
});

test('files that were left out are a gap only when they start in the future', async (t) => {
  const store = young(t);
  for (const part of [{ maxFiles: 200 }, { maxMonths: 1 }]) {
    for (const report of await both(store, { ...part, now: '2026-12-22T03:05:00Z' })) {
      assert.deepEqual([rulesOf(report), report.complete, report.thing.files, report.thing.data_files], [['COL-010', 'NAM-004'], true, 'gap', counts(2, 2, 0)]);
    }
    // Here no file is left. Without the two options all of them are read.
    for (const report of await both(store, { ...part, now: '2026-12-01T00:00:00Z' })) assert.equal(report.thing.files, 'gap');
  }
  for (const report of await both(store, { now: '2026-12-01T00:00:00Z' })) assert.deepEqual(report.thing, GOOD);
  for (const report of await both(store, { maxFiles: 1 })) assert.deepEqual([report.partial, report.thing.files], [true, 'good']);
});

test('a folder that was not looked into is a gap', async (t) => {
  const store = young(t);
  for (let i = 0; i < 12; i += 1) {
    mkdirSync(store.at(`${EPAPER}/other${i}`));
    store.write(`${EPAPER}/other${i}/x.txt`, 'x');
  }
  const report = await web(server(store).fetcher, { maxMonths: 1 });
  assert.deepEqual([rulesOf(report).includes('CRL-008'), report.thing], [true, { ...GOOD, files: 'gap' }]);
});

test('what the host wrote changes nothing about the files', async (t) => {
  const behind = young(t, { catalogs: true });
  behind.json(`${MONTH}/catalog.json`, (d) => { d.links = d.links.filter((l) => !l.href?.includes('data_0315')); });
  for (const mode of ['header', 'deep']) {
    for (const part of PARTS) {
      // A link that is missing is no fault of the File Item, and neither is a Catalog or a guide that cannot be read.
      for (const report of await both(behind, { mode, ...part })) {
        assert.deepEqual([rulesOf(report), report.result, report.thing], [['COL-010', 'LNK-002'], 'fail', GOOD]);
      }
      const report = await web(failing(behind, /(catalog\.json|\.md)$/, 503).fetcher, { mode, ...part });
      assert.deepEqual([rulesOf(report), report.complete, report.thing], [['COL-010', 'CRL-001'], false, GOOD]);
    }
  }
});

test('without a listing a dead link of a Catalog is no gap, and a Catalog that cannot be read is one', async (t) => {
  const store = new Copy(t);
  for (const end of ['json', 'parquet']) store.remove(`${FILE}.${end}`);
  for (const part of PARTS) {
    const options = { list: false, ...part };
    const report = await web(server(store).fetcher, options);
    assert.ok(rulesOf(report).includes('LNK-001'));
    assert.deepEqual([report.thing.files, report.thing.data_files], ['good', counts(2, 2, 0)]);
    assert.equal((await web(failing(store, /month=12\/catalog\.json$/, 503).fetcher, options)).thing.files, 'gap');
  }
});

// The word for a good pair beside one document that was not read, with a listing and without one.
test('only a document that can hide a file makes a gap', () => {
  const [year, month] = ['year=2026', 'year=2026/month=12'];
  const cases = [
    ['CRL-001', 'collection.json', 'good', 'good'], ['CRL-008', 'README.md', 'good', 'good'], ['CRL-001', `${month}/AGENTS.md`, 'good', 'good'],
    ['CRL-001', 'picture.png', 'good', 'good'], ['CRL-011', 'items.parquet', 'good', 'good'],
    ['CRL-001', `${year}/catalog.json`, 'good', 'gap'], ['CRL-010', `${month}/catalog.json`, 'good', 'gap'], ['CRL-008', `${month}/catalog.json`, 'gap', 'gap'],
    ['CRL-001', '', 'gap', 'gap'], ['CRL-008', '', 'gap', 'gap'], ['CRL-008', 'other/', 'gap', 'gap'], ['CRL-011', year, 'gap', 'gap'],
    ['CRL-008', `${month}/day=23/data_0000.json`, 'gap', 'gap'], ['CRL-001', `${month}/day=23/README.md`, 'gap', 'gap'], ['CRL-002', '/store/collection.json', 'gap', 'gap'],
    ['CRL-004', '', 'good', 'good'], ['LNK-001', `${month}/catalog.json`, 'good', 'good'],
  ];
  for (const [rule, path, ...words] of cases) {
    for (const [i, isListed] of [true, false].entries()) {
      const report = new Report();
      report.pictures.add('picture.png');
      report.add(rule, path, 'x');
      const pairs = [{ stem: `${month}/day=23/data_0315`, facts: {}, hasItem: true, isCompared: true }];
      assert.equal(report.thingOf({ label: (name) => name }, { pairs }, isListed).files, words[i], `${rule} ${path} ${isListed}`);
    }
  }
});

// No known store makes this check stop, so the report is made by hand.
test('nothing is good when the comparison of the files stopped on a value', () => {
  const store = { label: (path) => path };
  const pairs = [{ stem: FILES[0], facts: {}, hasItem: true, isCompared: true }];
  const report = new Report();
  Object.assign(report.counts, { items: 1, data_files: 1 });
  assert.deepEqual(report.thingOf(store, { pairs }, true), { collection: 'pass', files: 'good', data_files: counts(1, 1, 0), items: counts(1, 1, 0) });
  report.add('CRL-010', '', 'x');
  assert.deepEqual(report.thingOf(store, { pairs }, true), { collection: 'incomplete', files: 'gap', data_files: counts(1, 0, 0), items: counts(1, 0, 0) });
});

test('the faults that the report leaves out still count', async (t) => {
  const store = young(t);
  for (let i = 0; i < 1100; i += 1) store.write(`${DAY}/x${i}.parquet`, 'x');
  const report = await local(store);
  assert.deepEqual(report.findings_left_out, { 'OST-NAM-001': { board: 100 } });
  assert.deepEqual(report.thing.data_files, counts(3, 3, 1100));
});

test('a hostile folder is held by the same limits', async (t) => {
  const store = young(t);
  const big = await web(server(store).fetcher, { limits: { listNames: 3 } });
  assert.deepEqual([big.result, big.thing.files, rulesOf(big)], ['incomplete', 'gap', ['COL-010', 'CRL-008', 'CRL-009']]);
  // Names beside the prefix, with an escape sequence, and as another Thing.
  const keys = ['../x', `opensensor-space/dev/${CORES3}/year=2026/month=12/day=23/data_0000.json`, `opensensor-space/dev/${EPAPER}/\u001b[31m/../../data.parquet`];
  const page = `<ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((key) => `<Contents><Key>${key}</Key></Contents>`).join('')}</ListBucketResult>`;
  const { fetcher, seen } = server(store, { special: (url) => (url.searchParams.has('list-type') ? new Response(page) : undefined) });
  const odd = await web(fetcher);
  assert.deepEqual([odd.result, odd.thing.files], ['incomplete', 'none']);
  assert.ok(!JSON.stringify(odd).includes('\\u001b'));
  assert.equal(seen.filter(({ href }) => !href.includes('list-type')).length, 1);

  symlinkSync('/etc/hostname', store.at(`${EPAPER}/collection.json`));
  mkdirSync(store.at(`${EPAPER}/thing=x`));
  const link = await local(store);
  assert.deepEqual([rulesOf(link).includes('CRL-011'), link.result, link.thing.collection], [true, 'fail', 'incomplete']);
});

test('the severity that the caller gave decides what is a fault', async (t) => {
  const store = young(t);
  store.remove(`${FILE}.json`);
  const report = await local(store, { severity: { 'OST-PAR-002': 'warning' } });
  assert.deepEqual([report.result, report.thing.files, report.thing.data_files], ['pass', 'good', counts(3, 3, 0)]);
});

test('a wrong use of the two options is refused', async (t) => {
  const store = young(t);
  const { fetcher } = server(store);
  const at = `${BASE}${EPAPER}/`;
  const cases = [
    [store.root, { thing: true }, /the target is a folder whose name is thing=/],
    [BASE, { thing: true, fetcher }, /the target is a folder whose name is thing=/],
    [`${at}catalog.json`, { thing: true, fetcher }, /the target is a folder whose name is thing=/],
    [store.at('thing=x'), { thing: true }, /does not exist/],
    [join(store.at(CORES3.replace('6', '7')), 'collection.json'), { thing: true }, /does not exist/],
    [at, { thing: 'yes', fetcher }, /thing is true or false/],
    [at, { bucket: BUCKET, fetcher }, /bucket is only for a run with thing/],
    [store.at(EPAPER), { thing: true, bucket: BUCKET }, /bucket is for a target on the web/],
    ...[7, 'x', `${BUCKET}?x`, 'http://data.source.coop/walkthru-earth', 'https://127.0.0.1/x'].map((bucket) => [at, { thing: true, bucket, fetcher }, /bucket is a public https URL/]),
    ...[`${HOST}/other`, 'https://example.org/walkthru-earth', `${HOST}/walkthru`, at].map((bucket) => [at, { thing: true, bucket, fetcher }, /is not the address of a bucket that holds/]),
  ];
  for (const [target, options, message] of cases) await assert.rejects(validate(target, options), { constructor: (await import('../src/index.mjs')).EntryError, message }, `${target} ${JSON.stringify(options)}`);
  // An address can write a letter as an escape.
  for (const bucket of [`${BUCKET}/`, BUCKET, `${HOST}/%77alkthru-earth`]) assert.equal((await web(fetcher, { bucket })).thing.files, 'good');
});
