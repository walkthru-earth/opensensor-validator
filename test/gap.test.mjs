// A board writes the data file, then its File Item and then the Collection. A run that reads the store between the last two
// sees a new File Item with a Collection of before it. That is no fault, and a Collection that stays behind is one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validate } from '../src/index.mjs';
import { Months, run } from './months.mjs';
import { Copy, DAY, EPAPER, FILE } from './store.mjs';
import { BASE, hiding, limits, newRules } from './web.mjs';

const COLLECTION = `${EPAPER}/collection.json`;
const MONTH = 'year=2026/month=12';
const open = (report) => report.findings.filter((f) => f.rule === 'OST-CRL-008' && f.path.endsWith('collection.json'));
const REGISTRY = { maxFiles: 24, maxMonths: 3 };

// The store of 2026-12-29 at 10:00:32, with the files from 00:00 to 09:45. The Collection has the end of the one at lastSeen.
const morning = (lastSeen) => {
  const store = new Months([MONTH], 40);
  store.json(`${MONTH}/day=23/data_0945.json`, (d) => { Object.assign(d.properties, { start_datetime: '2026-12-23T09:45:04.051783Z', end_datetime: '2026-12-23T09:59:54.059554Z' }); });
  const { end_datetime: end } = JSON.parse(store.read(`${EPAPER}/${MONTH}/day=23/data_${lastSeen}.json`)).properties;
  store.json('collection.json', (d) => { d.updated = end; });
  const moved = (text) => text.replaceAll('2026-12-23', '2026-12-29').replaceAll('day=23', 'day=29');
  const before = new Map(store.files().map((path) => [moved(path), path]));
  return {
    files: () => [...before.keys()],
    read: (path) => (/\.(json|md)$/.test(path) ? Buffer.from(moved(store.read(before.get(path)).toString())) : store.read(before.get(path))),
  };
};

test('a Collection that is still on its way is no fault, with the times of 2026-12-29', async () => {
  const now = '2026-12-29T10:00:32Z';
  for (const options of [{}, REGISTRY]) {
    const { report, rules } = await run(morning('0930'), { mode: 'json', now, ...options });
    assert.ok(!rules.includes('COL-003'), rules.join());
    assert.deepEqual([report.result, report.complete, report.summary.error], ['incomplete', false, 0]);
    assert.equal(open(report).length, 1);
    assert.match(open(report)[0].message, /data_0945\.json/);
    // Some seconds later the Collection is there.
    const { report: after } = await run(morning('0945'), { mode: 'json', now, ...options });
    assert.deepEqual([after.result, open(after)], ['pass', []]);
  }
});

test('a Collection that stopped is a fault, also while new files come', async () => {
  for (const options of [{}, REGISTRY]) {
    // The same store when no new File Item came for longer than the margin, and one day later.
    for (const now of ['2026-12-29T10:30:00Z', '2026-12-30T02:41:00Z']) {
      const { report, rules } = await run(morning('0930'), { mode: 'json', now, ...options });
      assert.ok(rules.includes('COL-003'), `${now} ${rules}`);
      assert.deepEqual([report.result, open(report)], ['fail', []], now);
    }
    // The newest File Item is new and the ones before it are not, so the board writes them without the Collection.
    const { report } = await run(morning('0815'), { mode: 'json', now: '2026-12-29T10:00:32Z', ...options });
    const [fault] = report.findings.filter((f) => f.rule === 'OST-COL-003');
    assert.equal(report.result, 'fail');
    assert.match(fault.message, /data_0915\.json/);
  }
});

test('a board clock that is hours ahead does not hide a Collection that stopped', async () => {
  // The files end up to 8 hours after the run, so each of the newest 24 is newer than the run.
  for (const options of [{}, REGISTRY]) {
    const { report, rules } = await run(morning('0000'), { mode: 'json', now: '2026-12-29T01:59:54Z', ...options });
    assert.ok(rules.includes('COL-003'), rules.join());
    assert.equal(report.result, 'fail');
  }
});

test('the margin is 30 minutes before and after the time of the run', async (t) => {
  const rules = async (now) => (await run(morning('0930'), { mode: 'json', now })).rules.filter((rule) => ['COL-003', 'CRL-008'].includes(rule));
  assert.deepEqual(await rules('2026-12-29T10:29:54.059Z'), ['CRL-008']);
  assert.deepEqual(await rules('2026-12-29T10:29:54.060Z'), ['COL-003']);
  // The run starts before the file ends.
  assert.deepEqual(await rules('2026-12-29T09:29:54.060Z'), ['CRL-008']);
  assert.deepEqual(await rules('2026-12-29T09:29:54.059Z'), ['COL-003']);
  // Exactly 30 minutes are within it.
  const { store, end } = beforeLast(t);
  store.json(COLLECTION, (d) => { d.updated = end; });
  store.json(`${FILE}.json`, (d) => { d.properties.end_datetime = '2026-12-23T03:29:59Z'; });
  for (const now of ['2026-12-23T03:59:59Z', '2026-12-23T02:59:59Z']) assert.deepEqual(ofCollection(await validate(store.root, { mode: 'json', now })), ['CRL-008'], now);
});

// The board has these three files of 03:00 to 03:29 and its Collection has the end of the second one.
const beforeLast = (t) => {
  const store = new Copy(t);
  const { end_datetime: end } = JSON.parse(store.read(`${DAY}/data_0300_02.json`)).properties;
  return { store, end };
};
const SOON = '2026-12-23T03:30:32Z';
const LATER = '2026-12-23T12:00:00Z';
const ofCollection = (report) => newRules(report).filter((rule) => /^COL|^CRL/.test(rule));

test('a new File Item in another place is no fault before the Collection has its box', async (t) => {
  const { store, end } = beforeLast(t);
  store.json(COLLECTION, (d) => { d.updated = end; });
  store.json(`${FILE}.json`, (d) => { d.bbox = d.bbox.map((v) => v + 5); });
  const at = async (now) => ofCollection(await validate(store.root, { mode: 'json', now }));
  assert.deepEqual(await at(SOON), ['CRL-008']);
  assert.deepEqual(await at(LATER), ['COL-003', 'COL-005']);
  // A Collection that knows the File Item has to cover it at once.
  const { end_datetime: updated } = JSON.parse(store.read(`${FILE}.json`)).properties;
  store.json(COLLECTION, (d) => { d.updated = updated; });
  assert.deepEqual(await at(SOON), ['COL-005']);
  // An older one outside of the box is a fault, whatever is on its way.
  store.json(COLLECTION, (d) => { d.updated = end; d.extent.spatial.bbox[0] = [10, 10, 11, 11]; });
  assert.deepEqual(await at('2026-12-23T03:50:00Z'), ['COL-005', 'CRL-008']);
});

test('the first file of a new template is no fault before the Collection has its link', async (t) => {
  const { store, end } = beforeLast(t);
  store.json(COLLECTION, (d) => { d.updated = end; });
  store.key(FILE, 'opensensor', (d) => { d.template.sha256 = 'b'.repeat(64); });
  const at = async (now) => ofCollection(await validate(store.root, { now }));
  assert.deepEqual(await at(SOON), ['CRL-008']);
  assert.deepEqual(await at(LATER), ['COL-003', 'COL-008']);
  // The older files name another template than the Collection too, so the new one explains nothing.
  for (const stem of [`${DAY}/data_0300`, `${DAY}/data_0300_02`]) store.key(stem, 'opensensor', (d) => { d.template.sha256 = 'c'.repeat(64); });
  assert.deepEqual(await at('2026-12-23T03:50:00Z'), ['COL-008', 'CRL-008']);
  // A Collection that knows the file has to name its template at once.
  const { end_datetime: updated } = JSON.parse(store.read(`${FILE}.json`)).properties;
  store.json(COLLECTION, (d) => { d.updated = updated; });
  assert.deepEqual(await at(SOON), ['COL-008']);
});

test('the template is judged by what the Collection can know', async (t) => {
  const { store, end } = beforeLast(t);
  const old = 'c'.repeat(64);
  store.json(COLLECTION, (d) => { d.updated = end; });
  // The new file has the template of the Collection and the older ones have another, such as after an update of the board.
  const updated = new Copy(t);
  updated.json(COLLECTION, (d) => { d.updated = end; });
  for (const stem of [`${DAY}/data_0300`, `${DAY}/data_0300_02`]) updated.key(stem, 'opensensor', (d) => { d.template.sha256 = old; });
  assert.deepEqual(ofCollection(await validate(updated.root, { now: SOON })), ['CRL-008']);
  // Only the new file is checked, so there is none to compare the link with.
  store.key(FILE, 'opensensor', (d) => { d.template.sha256 = old; });
  assert.deepEqual(ofCollection(await validate(store.root, { now: SOON, maxFiles: 1 })), ['CRL-003', 'CRL-008']);
  // An Item with no usable end is not compared with the extent. The template still says that it was not judged.
  const unclear = new Copy(t);
  unclear.json(COLLECTION, (d) => { d.updated = end; });
  unclear.key(FILE, 'opensensor', (d) => { d.template.sha256 = old; });
  unclear.json(`${FILE}.json`, (d) => { d.properties.end_datetime = 'x'; });
  assert.deepEqual(ofCollection(await validate(unclear.root, { now: SOON })), ['CRL-008']);
});

test('a Collection that got the end of the file during the run has to fit it', async (t) => {
  const { store, end } = beforeLast(t);
  store.key(FILE, 'opensensor', (d) => { d.template.sha256 = 'b'.repeat(64); });
  const before = JSON.stringify({ ...JSON.parse(store.read(COLLECTION)), updated: end });
  const { fetcher } = hiding(store, /data_0315/);
  let late = false;
  const report = await validate(BASE, { now: SOON, limits, fetcher: (href, options) => {
    if (href.endsWith('data_0315.json')) late = true;
    return href.endsWith(COLLECTION) && !late ? new Response(before) : fetcher(href, options);
  } });
  assert.deepEqual(ofCollection(report), ['COL-008']);
});
