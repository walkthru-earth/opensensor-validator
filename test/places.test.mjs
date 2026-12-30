// The member places of a report. Where each fixed Thing was, by the cell and the times of the File Items that were read.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { gridDisk } from 'h3-js';
import { validate } from '../src/index.mjs';
import { Months, monthsBack, run as runWeb } from './months.mjs';
import { Places } from '../src/core/places.mjs';
import { CORES3, Copy, DAY, EPAPER, spec } from './store.mjs';

const schema = JSON.parse(readFileSync(new URL('../schema/report.schema.json', import.meta.url), 'utf8'));
const isReport = addFormats(new Ajv({ strict: false })).compile(schema);
const NOW = '2026-12-24T00:00:00Z';
const FILES = ['data_0300', 'data_0300_02', 'data_0315'].map((name) => `${DAY}/${name}`);
const HOME = 'H3-883e62b129fffff';
const NEXT = 'H3-883e62b167fffff';

// Sets the cell of the File Items, one for each file in the order of FILES. Only what places reads is changed.
const placed = (t, codes, edit = () => {}) => {
  const store = new Copy(t);
  codes.forEach((code, i) => store.json(`${FILES[i]}.json`, (doc) => { doc.properties['grid:code'] = code; edit(doc, i); }));
  return store;
};
const run = async (store, options) => {
  const report = await validate(store.at(EPAPER), { mode: 'json', now: NOW, ...options });
  assert.ok(isReport(report), JSON.stringify(isReport.errors));
  assert.equal(report.places.length <= 1, true);
  return report.places[0];
};
const times = (store, i) => {
  const { start_datetime: start, end_datetime: end } = JSON.parse(store.read(`${FILES[i]}.json`)).properties;
  return { start, end };
};
const cells = (place) => place.stays.map((s) => [s.grid_code, s.files]);

test('a Thing that stays has one stay from its first to its last file', async (t) => {
  const store = placed(t, [HOME, HOME, HOME]);
  assert.deepEqual(await run(store), {
    path: 'collection.json', stays_left_out: 0, stays: [{ grid_code: HOME, start: times(store, 0).start, end: times(store, 2).end, files: 3 }],
  });
});

test('each change of the cell is a movement, also one back to an old cell', async (t) => {
  const store = placed(t, [HOME, NEXT, HOME]);
  assert.deepEqual((await run(store)).stays, [HOME, NEXT, HOME].map((grid_code, i) => ({ grid_code, ...times(store, i), files: 1 })));
  assert.deepEqual(cells(await run(placed(t, [HOME, NEXT, NEXT]))), [[HOME, 1], [NEXT, 2]]);
});

test('the order is that of the start times and not that of the names', async (t) => {
  const store = placed(t, [HOME, HOME, NEXT], (doc, i) => {
    if (i === 2) Object.assign(doc.properties, { start_datetime: '2026-12-23T02:00:00Z', end_datetime: '2026-12-23T02:10:00Z' });
  });
  assert.deepEqual(cells(await run(store)), [[NEXT, 1], [HOME, 2]]);
});

test('with maxFiles the last stay is still the newest one', async (t) => {
  const store = placed(t, [HOME, HOME, NEXT]);
  assert.deepEqual(cells(await run(store, { maxFiles: 1 })), [[NEXT, 1]]);
  assert.deepEqual(cells(await run(store, { maxFiles: 2 })), [[HOME, 1], [NEXT, 1]]);
  assert.deepEqual(cells(await run(store, { maxFiles: 2, maxMonths: 1 })), [[HOME, 1], [NEXT, 1]]);
});

test('header and deep mode have the same places as json mode', async (t) => {
  const store = placed(t, [HOME, NEXT, NEXT]);
  const json = await run(store);
  for (const mode of ['header', 'deep']) assert.deepEqual(await run(store, { mode }), json);
});

test('an Item with no usable cell or time does not count, and does not stop the others', async (t) => {
  for (const code of [undefined, null, 8, {}, [HOME], 'H3-', '883e62b129fffff', 'H3-873e62b12ffffff', 'H3-88ffffffffffffff', `${HOME}\n`, 'H3-883E62B129FFFFF']) {
    assert.deepEqual(cells(await run(placed(t, [HOME, code, HOME]))), [[HOME, 2]], String(code));
  }
  for (const wrong of [{ start_datetime: null }, { end_datetime: 'x' }, { start_datetime: 5 }, { start_datetime: '+012026-12-23T03:00Z', end_datetime: '+012026-12-23T03:00Z' }, { start_datetime: '-000001-12-23T03:00Z' },
    { start_datetime: '+275760-09-13T00:00.999999Z', end_datetime: '+275760-09-13T00:00.999999Z' }, { start_datetime: '2026-13-41T03:00:00Z' },
    { end_datetime: '9999-12-31T23:59:59.999999Z' }, { start_datetime: '0000-01-01T00:00:00Z' }, { start_datetime: '2026-12-23T03:59:00Z', end_datetime: '2026-12-23T03:00:00Z' }]) {
    const store = placed(t, [HOME, NEXT, HOME], (doc, i) => { if (i === 1) Object.assign(doc.properties, wrong); });
    assert.deepEqual(cells(await run(store)), [[HOME, 2]], JSON.stringify(wrong));
  }
  const store = placed(t, [HOME, NEXT, HOME], (doc, i) => { if (i === 1) doc.properties = null; });
  assert.deepEqual(cells(await run(store)), [[HOME, 2]]);
});

test('a moving Thing and a Thing with no Item have no place', async (t) => {
  assert.equal(await run(placed(t, [HOME, HOME, HOME], (doc) => { doc.properties['opensensor:mobility'] = 'moving'; })), undefined);
  const empty = new Copy(t);
  empty.remove(`${EPAPER}/year=2026`);
  assert.equal(await run(empty), undefined);
});

test('a time when the Thing was moving ends a stay and is none itself', async (t) => {
  const during = (at) => (doc, i) => {
    if (i !== at) return;
    doc.properties['opensensor:mobility'] = 'moving';
    delete doc.properties['grid:code'];
  };
  assert.deepEqual(cells(await run(placed(t, [HOME, HOME, HOME], during(1)))), [[HOME, 1], [HOME, 1]]);
  assert.deepEqual(cells(await run(placed(t, [HOME, HOME, HOME], during(2)))), [[HOME, 2]]);
});

test('a Thing whose Collection does not say fixed has no place', async (t) => {
  for (const mobility of ['moving', undefined, null]) {
    const store = placed(t, [HOME, NEXT, HOME]);
    store.json(`${EPAPER}/collection.json`, (doc) => { doc['opensensor:mobility'] = mobility; });
    assert.equal(await run(store), undefined);
  }
});

test('Items of the same start and end come in the order of their ids, and times compare as instants', async (t) => {
  const same = (doc) => Object.assign(doc.properties, { start_datetime: '2026-12-23T03:00:00Z', end_datetime: '2026-12-23T03:10:00Z' });
  for (const codes of [[HOME, NEXT, HOME], [NEXT, HOME, NEXT], [NEXT, NEXT, HOME]]) {
    assert.deepEqual((await run(placed(t, codes, same))).stays.map((s) => s.grid_code), codes.filter((code, i) => code !== codes[i - 1]));
  }
  // As text the time with a fraction comes first.
  const starts = ['2026-12-23T03:00:00.5Z', '2026-12-23T03:00:00Z', '2026-12-23T03:15:00Z'];
  const store = placed(t, [HOME, NEXT, HOME], (doc, i) => Object.assign(doc.properties, { start_datetime: starts[i], end_datetime: '2026-12-23T03:20:00Z' }));
  assert.deepEqual(cells(await run(store)), [[NEXT, 1], [HOME, 2]]);
});

test('a store with two Things names each one by the path of its Collection', async (t) => {
  const store = new Copy(t);
  const { places } = await validate(store.root, { mode: 'json', now: NOW });
  assert.deepEqual(places.map(({ path }) => path), [CORES3, EPAPER].map((thing) => `${thing}/collection.json`));
});

test('a Thing that is added twice counts its files once, and Things with no stay use up no place', () => {
  const places = new Places(spec.canonical);
  const item = (mobility, cell) => ({ properties: { 'opensensor:mobility': mobility, 'grid:code': cell, start_datetime: '2026-12-23T03:00:00Z', end_datetime: '2026-12-23T03:10:00Z' } });
  for (let i = 0; i < 1000; i += 1) places.add(`a${i}`, 'x', item('moving'));
  for (let i = 0; i < 3; i += 1) places.add('b', 'x', item('fixed', HOME));
  assert.deepEqual(places.finish(), { places: [{ path: 'b', stays: [{ grid_code: HOME, start: '2026-12-23T03:00:00Z', end: '2026-12-23T03:10:00Z', files: 1 }], stays_left_out: 0 }], places_left_out: 0 });
  for (let i = 0; i < 1001; i += 1) places.add(`c${i}`, 'x', item('fixed', NEXT));
  const { places: held, places_left_out: left } = places.finish();
  assert.deepEqual([held.length, left], [1000, 2]);
});

test('a report holds the newest 100 stays of a Thing and counts the others', async (t) => {
  const store = new Copy(t);
  const doc = store.read(`${FILES[0]}.json`).toString();
  const other = gridDisk('883e62b129fffff', 1).find((cell) => cell !== '883e62b129fffff');
  const pad = (n) => String(n).padStart(2, '0');
  for (let i = 0; i < 90; i += 1) {
    for (const day of ['21', '22']) {
      const name = `data_${pad(Math.floor(i / 4))}${pad((i % 4) * 15)}`;
      const item = JSON.parse(doc);
      const at = (minute) => `2026-12-${day}T${pad(Math.floor(i / 4))}:${pad((i % 4) * 15 + minute)}:00Z`;
      Object.assign(item.properties, { 'grid:code': i % 2 ? HOME : `H3-${other}`, start_datetime: at(0), end_datetime: at(14) });
      const folder = `${EPAPER}/year=2026/month=12/day=${day}`;
      mkdirSync(store.at(folder), { recursive: true });
      store.write(`${folder}/${name}.json`, JSON.stringify(item));
      store.write(`${folder}/${name}.parquet`, store.read(`${FILES[0]}.parquet`));
    }
  }
  const place = await run(store);
  assert.equal(place.stays.length, 100);
  // 90 stays on each of the two days. The last one goes on with the three files of the fixture, which have the same cell.
  assert.equal(place.stays_left_out, 80);
  assert.deepEqual([place.stays.at(-1).grid_code, place.stays.at(-1).files], [HOME, 4]);
  assert.equal(place.stays.at(-1).end, times(store, 2).end);
});

test('places on the web are those of the folder', async () => {
  const months = new Months(monthsBack('2026-12', 3), 2);
  for (const [options, files, first] of [[{}, 6, '2026-10-23'], [{ maxMonths: 2 }, 4, '2026-11-23'], [{ maxFiles: 1 }, 1, '2026-12-23'], [{ list: false }, 6, '2026-10-23']]) {
    const { report: { places } } = await runWeb(months, { mode: 'json', now: NOW, ...options });
    assert.equal(places.length, 1);
    assert.equal(places[0].path, 'collection.json');
    assert.deepEqual(places[0].stays.map((s) => [s.files, s.start.slice(0, 10), s.end.slice(0, 10)]), [[files, first, '2026-12-23']]);
  }
});
