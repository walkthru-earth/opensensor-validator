// When a board sent its files, and not when it made them. A board that was offline sends old files one after the other, and its
// Collection after the last one. Until then a data file with no File Item and a Collection that is behind are no fault.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exitCodeOf, validate } from '../src/index.mjs';
import { Months, run } from './months.mjs';
import { Copy, DAY, EPAPER, FILE, MONTH as FOLDER } from './store.mjs';
import { BASE, HOST, limits, newRules, server } from './web.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();
const COLLECTION = `${EPAPER}/collection.json`;
const LONE = `${FILE}.parquet`;
// The store says the time in its listing, in its answers or in both.
const SAYS = [(uploaded) => ({ uploaded }), (uploaded) => ({ uploaded, answered: () => undefined }), (uploaded) => ({ uploaded: () => undefined, answered: uploaded })];
const ofCollection = (rules) => rules.filter((rule) => /^COL|^CRL-008/.test(rule));

// A data file and its File Item

// The last data file has no File Item, and no Catalog links one yet.
const lone = (t, stems = [FILE]) => {
  const store = new Copy(t);
  for (const stem of stems) store.remove(`${stem}.json`);
  store.json(`${FOLDER}/catalog.json`, (d) => { d.links = d.links.filter(({ href }) => !stems.some((stem) => stem.endsWith(href.slice(1, -5)))); });
  return store;
};
const NOW = Date.parse('2026-12-24T12:00:00Z');
const check = (store, dates, options) => validate(BASE, { now: iso(NOW), fetcher: server(store, { ...dates, pageSize: 1000 }).fetcher, limits, ...options });
// All else was there long before.
const since = (ms, path = LONE) => (one) => NOW - (one === path ? ms : 20 * HOUR);

test('a data file of a board that sends old files is no fault before its File Item comes', async (t) => {
  const store = lone(t);
  for (const says of SAYS) {
    for (const options of [{}, { mode: 'deep' }, { maxFiles: 1 }, { maxMonths: 1 }]) {
      const fits = async (ms) => {
        const report = await check(store, says(since(ms)), options);
        return [newRules(report).filter((rule) => /^PAR|^CRL-013/.test(rule)).join(), report.result];
      };
      // The time is in both directions, since a file can come while the run reads.
      for (const ms of [0, 10 * 1000, 74 * MINUTE, 75 * MINUTE, -75 * MINUTE]) assert.deepEqual(await fits(ms), ['CRL-013', 'incomplete'], String(ms));
      for (const ms of [75 * MINUTE + 1000, -75 * MINUTE - 1000, 20 * HOUR, -9000 * HOUR]) assert.deepEqual(await fits(ms), ['PAR-002', 'fail'], String(ms));
    }
  }
});

test('the finding names the data file and when it was uploaded', async (t) => {
  const report = await check(lone(t), { uploaded: since(MINUTE) });
  const [finding, ...others] = report.findings.filter(({ rule }) => !['OST-COL-006', 'OST-PQT-011'].includes(rule));
  assert.deepEqual(others, []);
  assert.deepEqual([finding.rule, finding.severity, finding.path], ['OST-CRL-013', 'warning', LONE]);
  assert.match(finding.message, /data_0315\.json is not in the store\. This file was uploaded at 2026-12-24T11:59:00\.000Z, so the board/);
  assert.deepEqual([report.complete, exitCodeOf(report)], [false, 2]);
  await assert.rejects(validate(BASE, { severity: { 'OST-CRL-013': 'info' } }), /cannot change/);
});

test('each data file is judged by its own upload', async (t) => {
  const old = `${DAY}/data_0300`;
  const report = await check(lone(t, [FILE, old]), { uploaded: since(MINUTE) });
  const of = (rule) => report.findings.filter((f) => f.rule === rule).map(({ path }) => path);
  assert.deepEqual([of('OST-CRL-013'), of('OST-PAR-002'), report.result], [[LONE], [`${old}.parquet`], 'fail']);
});

test('without an upload time the end of the data file counts, 30 minutes before and after the run', async (t) => {
  const store = lone(t);
  const { end_datetime: text } = JSON.parse(new Copy(t).read(`${FILE}.json`)).properties;
  const end = Date.parse(text);
  const NONE = [{}, { uploaded: () => 'yesterday' }, { uploaded: () => '2026-13-45T99:00:00Z' }];
  for (const [ms, rule] of [[30 * MINUTE - 1000, 'CRL-013'], [-30 * MINUTE + 1000, 'CRL-013'], [30 * MINUTE + 1000, 'PAR-002'], [-30 * MINUTE - 1000, 'PAR-002'], [20 * HOUR, 'PAR-002']]) {
    const now = iso(end + ms);
    const reports = [await validate(store.root, { now }), ...await Promise.all(NONE.map((dates) => check(store, dates, { now })))];
    for (const report of reports) assert.deepEqual(newRules(report), [rule], `${ms}`);
  }
  // A known one wins, also when the file ended just now.
  assert.deepEqual(newRules(await check(store, { uploaded: () => end - 20 * HOUR }, { now: iso(end + MINUTE) })), ['PAR-002']);
});

test('a host that gives the time of the answer hides no fault', async (t) => {
  const store = lone(t);
  const answer = (modified, date) => {
    const { fetcher } = server(store, { answered: () => NOW - modified, pageSize: 1000 });
    return async (...asked) => {
      const response = await fetcher(...asked);
      response.headers.set('date', new Date(NOW - date).toUTCString());
      return response;
    };
  };
  const rules = async (...times) => newRules(await validate(BASE, { now: iso(NOW), fetcher: answer(...times), limits }));
  assert.deepEqual(await rules(0, 0), ['PAR-002']);
  assert.deepEqual(await rules(2000, 0), ['CRL-013']);
  // The listing comes from the store itself, so it wins.
  assert.deepEqual(newRules(await check(store, { uploaded: since(20 * HOUR), answered: since(MINUTE) })), ['PAR-002']);
  assert.deepEqual(newRules(await check(store, { uploaded: since(MINUTE), answered: since(20 * HOUR) })), ['CRL-013']);
});

test('a File Item that could not be read is a failed read and nothing else', async (t) => {
  const special = (url) => (url.pathname.endsWith(`${FILE}.json`) ? new Response('', { status: 403 }) : undefined);
  assert.deepEqual(newRules(await check(lone(t), { uploaded: since(MINUTE), special })), ['CRL-001']);
});

test('the member thing calls such a data file a gap and no fault', async (t) => {
  const { fetcher } = server(lone(t), { uploaded: since(MINUTE), pageSize: 1000 });
  const report = await validate(`${BASE}${EPAPER}/`, { thing: true, bucket: `${HOST}/walkthru-earth`, now: iso(NOW), fetcher, limits });
  assert.deepEqual([report.thing.collection, report.thing.files, report.thing.data_files, report.thing.items], ['pass', 'gap', { read: 3, good: 2, bad: 0 }, { read: 2, good: 2, bad: 0 }]);
});

// The Collection

const MONTH = 'year=2026/month=12';
const startOf = (path) => {
  const [, hour, minute] = /data_(\d\d)(\d\d)\./.exec(path) ?? [];
  return hour === undefined ? undefined : Date.parse(`2026-12-23T${hour}:${minute}:00Z`);
};
// Files from 00:00 to 09:45, with the Collection of the one at lastSeen.
const behind = (lastSeen) => {
  const store = new Months([MONTH], 40);
  const { end_datetime: end } = JSON.parse(store.read(`${EPAPER}/${MONTH}/day=23/data_${lastSeen}.json`)).properties;
  store.json('collection.json', (d) => { d.updated = end; });
  return store;
};
const PARTS = [{}, { maxFiles: 24, maxMonths: 3 }, { maxFiles: 2 }];
const rulesAt = async (store, now, dates, options) => ofCollection((await run(store, { mode: 'json', now: iso(now), ...dates, ...options })).rules);

// A board that was offline after 03:00 and sends from begin on, one file each step.
const catchUp = (begin, step) => (path) => {
  const start = startOf(path);
  if (start === undefined || start <= Date.parse('2026-12-23T03:00:00Z')) return Date.parse('2026-12-23T03:20:00Z');
  return begin + ((start - Date.parse('2026-12-23T03:15:00Z')) / (15 * MINUTE)) * step;
};

test('a Collection is no fault while the board still sends old files', async () => {
  const begin = Date.parse('2026-12-24T09:00:00Z');
  const uploaded = catchUp(begin, 8500);
  for (const says of SAYS) {
    for (const options of PARTS) {
      for (const ms of [5 * MINUTE, 7 * HOUR]) assert.deepEqual(await rulesAt(behind('0300'), begin + ms, says(uploaded), options), ['CRL-008'], `${ms}`);
      // The board had its time.
      assert.deepEqual(await rulesAt(behind('0300'), begin + 9 * HOUR, says(uploaded), options), ['COL-003']);
      assert.deepEqual(await rulesAt(behind('0945'), begin + 5 * MINUTE, says(uploaded), options), []);
    }
  }
  // Without the times nobody can tell it from a board that stopped.
  assert.deepEqual(await rulesAt(behind('0300'), begin + 5 * MINUTE), ['COL-003']);
});

test('the finding names the newest File Item that the Collection does not know', async () => {
  const begin = Date.parse('2026-12-24T09:00:00Z');
  const { report } = await run(behind('0300'), { mode: 'json', now: iso(begin + 5 * MINUTE), uploaded: catchUp(begin, 8500) });
  const [finding] = report.findings.filter(({ rule }) => rule === 'OST-CRL-008');
  assert.deepEqual([finding.path, report.result, report.summary.error], ['collection.json', 'incomplete', 0]);
  assert.match(finding.message, /data_0945\.json is newer, and the board can still be about to write the Collection/);
});

test('the oldest upload decides, also of a File Item that was not read', async () => {
  // 20 minutes for each file, so the newest one is always new.
  const begin = Date.parse('2026-12-24T09:00:00Z');
  const uploaded = catchUp(begin, 20 * MINUTE);
  for (const options of PARTS) {
    assert.deepEqual(await rulesAt(behind('0300'), begin + 8 * HOUR, { uploaded }, options), ['CRL-008']);
    assert.deepEqual(await rulesAt(behind('0300'), begin + 8 * HOUR + 1000, { uploaded }, options), ['COL-003']);
  }
});

test('a board that sends new files and never its Collection is found after 75 minutes', async () => {
  // Each file goes up 16 minutes after its start.
  const uploaded = (path) => (startOf(path) ?? 0) + 16 * MINUTE;
  const first = Date.parse('2026-12-23T08:31:00Z');
  for (const options of PARTS) {
    assert.deepEqual(await rulesAt(behind('0800'), first + 75 * MINUTE, { uploaded }, options), ['CRL-008']);
    assert.deepEqual(await rulesAt(behind('0800'), first + 75 * MINUTE + 1000, { uploaded }, options), ['COL-003']);
  }
});

test('the first new file after the old ones starts the 75 minutes', async () => {
  // The board comes back at 09:50 and its last file, of 09:45, goes up 5 minutes after its end.
  const last = Date.parse('2026-12-23T10:05:00Z');
  const uploaded = (path) => (path.includes('data_0945') ? last : catchUp(last - 26 * 20_000, 20_000)(path));
  for (const options of PARTS) {
    // The one before it went up less than 30 minutes after its end too, some seconds earlier.
    assert.deepEqual(await rulesAt(behind('0300'), last + 74 * MINUTE, { uploaded }, options), ['CRL-008']);
    assert.deepEqual(await rulesAt(behind('0300'), last + 75 * MINUTE + 1000, { uploaded }, options), ['COL-003']);
  }
});

test('an upload time that is far ahead of the run hides nothing', async () => {
  const now = Date.parse('2026-12-24T09:00:00Z');
  for (const ahead of [9 * HOUR, 9000 * HOUR]) assert.deepEqual(await rulesAt(behind('0300'), now, { uploaded: () => now + ahead }), ['COL-003']);
  // A clock of the board that is ahead makes no old files, so the short time counts.
  const store = behind('0300');
  const early = Date.parse('2026-12-23T01:00:00Z');
  assert.deepEqual(await rulesAt(store, early + 74 * MINUTE, { uploaded: () => early }), ['CRL-008']);
  assert.deepEqual(await rulesAt(store, early + 76 * MINUTE, { uploaded: () => early }), ['COL-003']);
});

test('a file that the run leaves out or that has a wrong name says nothing about the Collection', async () => {
  const begin = Date.parse('2026-12-24T09:00:00Z');
  for (const [name, options] of [['year=2030/month=01/day=01/data_0000', { maxFiles: 24 }], [`${MONTH}/day=23/data_0959`, {}], ['year=2026/month=13/day=01/data_0000', {}]]) {
    const store = behind('0300');
    store.set(`${name}.json`, store.read(`${EPAPER}/${MONTH}/day=23/data_0945.json`));
    store.set(`${name}.parquet`, 'x');
    const uploaded = (path) => (path.includes(name) ? begin - 100 * HOUR : catchUp(begin, 8500)(path));
    assert.deepEqual(await rulesAt(store, begin + 5 * MINUTE, { uploaded }, options), ['CRL-008'], name);
  }
});

test('a file with no upload time does not speak for the others', async () => {
  const now = Date.parse('2026-12-23T10:05:00Z');
  const uploaded = (path) => (path.includes('data_0945') ? undefined : catchUp(now - 10 * MINUTE, 20_000)(path));
  assert.deepEqual(await rulesAt(behind('0300'), now, { uploaded }), ['CRL-008']);
  // That one ended more than 30 minutes ago, so it is a fault. The others can still come.
  assert.deepEqual(await rulesAt(behind('0300'), now + HOUR, { uploaded }), ['COL-003', 'CRL-008']);
});

test('the second file of a window counts by its end, and one with no usable end by its window', async (t) => {
  const store = new Copy(t);
  const { end_datetime: end } = JSON.parse(store.read(`${DAY}/data_0300.json`)).properties;
  store.json(COLLECTION, (d) => { d.updated = end; });
  const at = async (ms, options) => ofCollection(newRules(await check(store, { uploaded: (path) => NOW - (path.includes('data_0300_02') ? ms : MINUTE) }, options)));
  assert.deepEqual(await at(MINUTE), ['CRL-008']);
  assert.deepEqual(await at(9 * HOUR), ['COL-003']);
  store.json(`${DAY}/data_0300_02.json`, (d) => { d.properties.end_datetime = 'x'; });
  store.json(COLLECTION, (d) => { d.updated = '2026-12-23T02:59:00Z'; });
  // With no listing only the files that were read are known.
  assert.deepEqual(await at(MINUTE, { list: false }), ['CRL-008']);
  assert.deepEqual(await at(9 * HOUR, { list: false }), ['COL-003']);
});

test('a file whose Item has no usable end is newer by its footer', async (t) => {
  const store = new Copy(t);
  const { end_datetime: end } = JSON.parse(store.read(`${DAY}/data_0300.json`)).properties;
  for (const name of ['json', 'parquet']) store.remove(`${FILE}.${name}`);
  store.json(COLLECTION, (d) => { d.updated = end; });
  store.key(`${DAY}/data_0300_02`, 'opensensor', (d) => { d.template.sha256 = 'b'.repeat(64); d.thing.mobility = 'moving'; });
  store.json(`${DAY}/data_0300_02.json`, (d) => { d.properties.end_datetime = 'x'; });
  const at = async (ms) => newRules(await check(store, { uploaded: () => NOW - ms })).filter((rule) => /^COL|^CRL-008/.test(rule));
  assert.deepEqual(await at(MINUTE), ['CRL-008']);
  assert.deepEqual(await at(9 * HOUR), ['COL-008', 'COL-009']);
});

test('an old upload in an older month counts when the file limit was met before it', async () => {
  const older = 'year=2026/month=11';
  const store = new Months([MONTH, older], 2);
  store.json('collection.json', (d) => { d.updated = JSON.parse(store.read(`${EPAPER}/${older}/day=23/data_0000.json`)).properties.end_datetime; });
  const now = Date.parse('2026-12-24T09:00:00Z');
  const uploaded = (path) => now - (path.includes(older) ? 9 * HOUR : MINUTE);
  for (const options of [{}, { maxFiles: 1 }, { maxMonths: 2 }, { maxFiles: 1, maxMonths: 2 }]) assert.deepEqual(await rulesAt(store, now, { uploaded }, options), ['COL-003'], JSON.stringify(options));
  // That month was not looked at.
  assert.deepEqual(await rulesAt(store, now, { uploaded }, { maxFiles: 1, maxMonths: 1 }), ['CRL-008']);
});

test('the place, the template and the mobility wait for the Collection too', async (t) => {
  const store = new Copy(t);
  const { end_datetime: end } = JSON.parse(store.read(`${DAY}/data_0300_02.json`)).properties;
  store.json(COLLECTION, (d) => { d.updated = end; });
  store.key(FILE, 'opensensor', (d) => { d.template.sha256 = 'b'.repeat(64); d.thing.mobility = 'moving'; });
  store.json(`${FILE}.json`, (d) => { d.bbox = d.bbox.map((v) => v + 5); });
  const at = async (ms) => newRules(await check(store, { uploaded: (path) => NOW - (path.startsWith(FILE) ? ms : 20 * HOUR) })).filter((rule) => /^COL|^CRL/.test(rule));
  assert.deepEqual(await at(MINUTE), ['CRL-008']);
  assert.deepEqual(await at(9 * HOUR), ['COL-003', 'COL-005', 'COL-008', 'COL-009']);
});
