// The mobility of a Thing, fixed or moving. Each file has its own, in its footer and its File Item, and the two have to agree.
// The Collection names that of the newest file with a File Item, so the older files of a Thing that changed are no fault.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cellToLatLng, gridDisk } from 'h3-js';
import { MODES, exitCodeOf, validate } from '../src/index.mjs';
import * as portolan from '../vendor/stac-opensensor/scripts/portolan.mjs';
import { Copy, DAY, EPAPER, FILE } from './store.mjs';
import { BASE, hiding, limits, newRules } from './web.mjs';

const COLLECTION = `${EPAPER}/collection.json`;
const FILES = ['data_0300', 'data_0300_02', 'data_0315'].map((name) => `${DAY}/${name}`);
const NOW = '2026-12-24T00:00:00Z';
const MOBILITY = 'opensensor:mobility';

const point = (cell) => {
  const [lat, lon] = cellToLatLng(cell);
  const bytes = Buffer.alloc(21);
  bytes.writeUInt8(1, 0);
  bytes.writeUInt32LE(1, 1);
  bytes.writeDoubleLE(lon, 5);
  bytes.writeDoubleLE(lat, 13);
  return new Uint8Array(bytes);
};
const setFooter = (store, stem, mobility) => store.key(stem, 'opensensor', (doc) => { doc.thing.mobility = mobility; });
// Makes a file as a moving board writes it, in two cells and with the File Item that the code of the spec builds. With no fix
// it has no located row and no File Item.
const move = async (store, stem, { hasFix = true } = {}) => {
  setFooter(store, stem, 'moving');
  let lats;
  let lons;
  await store.rows(stem, (rows) => {
    const home = rows.h3_cell_id.find((cell) => cell !== null);
    const cells = gridDisk(BigInt(home).toString(16), 1).slice(0, 2);
    [lats, lons] = [0, 1].map((i) => cells.map((cell) => cellToLatLng(cell)[i]));
    rows.h3_cell_id.forEach((_, i, { length }) => {
      const cell = cells[2 * i < length ? 0 : 1];
      rows.h3_cell_id[i] = hasFix ? BigInt(`0x${cell}`) : null;
      rows.geometry[i] = hasFix ? point(cell) : null;
      rows.location_source[i] = hasFix ? 2 : null;
    });
  }, { item: hasFix });
  // The box of the points, which the footer has only for located rows.
  store.key(stem, 'geo', ({ columns }) => {
    if (hasFix) columns.geometry.bbox = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
    else delete columns.geometry.bbox;
  });
};
// The Collection and its guides, as a board writes them for its newest file.
const setCollection = (store, mobility, edit = () => {}) => {
  store.json(COLLECTION, (doc) => {
    doc[MOBILITY] = mobility;
    const [box] = doc.extent.spatial.bbox;
    doc.extent.spatial.bbox[0] = [box[0] - 0.1, box[1] - 0.1, box[2] + 0.1, box[3] + 0.1];
    edit(doc);
  });
  const doc = JSON.parse(store.read(COLLECTION));
  store.write(`${EPAPER}/README.md`, portolan.renderCollectionReadme(doc));
  store.write(`${EPAPER}/AGENTS.md`, portolan.renderCollectionAgents(doc));
};
// A Thing with one word for each of its three files. last is that of the Collection.
const thing = async (t, words, last = words.at(-1)) => {
  const store = new Copy(t);
  for (const [i, word] of words.entries()) if (word === 'moving') await move(store, FILES[i]);
  setCollection(store, last);
  return store;
};
const check = (store, options) => validate(store.at(EPAPER), { now: NOW, ...options });
const one = (report, rule) => report.findings.filter((f) => f.rule === `OST-${rule}`);

test('a Thing that changed from fixed to moving, and one that changed back, has no fault', async (t) => {
  for (const words of [['fixed', 'fixed', 'moving'], ['fixed', 'moving', 'moving'], ['moving', 'moving', 'fixed'], ['fixed', 'moving', 'fixed'], ['moving', 'fixed', 'moving'], ['moving', 'moving', 'moving']]) {
    const store = await thing(t, words);
    assert.deepEqual(FILES.map((stem) => JSON.parse(store.read(`${stem}.json`)).properties[MOBILITY]), words);
    for (const mode of MODES) {
      const report = await check(store, { mode });
      assert.deepEqual([newRules(report), report.result, exitCodeOf(report)], [[], 'pass', 0], `${words} ${mode}`);
    }
  }
});

test('a file whose footer and File Item name another mobility is a fault, whatever the Collection says', async (t) => {
  for (const last of ['fixed', 'moving']) {
    for (const [i, stem] of FILES.entries()) {
      // The Item alone, and then the footer alone.
      const item = await thing(t, ['fixed', 'fixed', 'fixed'], last);
      item.json(`${stem}.json`, (doc) => { doc.properties[MOBILITY] = 'moving'; });
      const footer = await thing(t, ['fixed', 'fixed', 'fixed'], last);
      setFooter(footer, stem, 'moving');
      const back = await thing(t, FILES.map((_, n) => (n === i ? 'moving' : 'fixed')), last);
      back.json(`${stem}.json`, (doc) => { doc.properties[MOBILITY] = 'fixed'; });
      for (const store of [item, footer, back]) {
        for (const mode of ['header', 'deep']) {
          const report = await check(store, { mode });
          assert.deepEqual(one(report, 'ITM-008').map(({ path, severity }) => [path === `${stem.slice(EPAPER.length + 1)}.json`, severity]), [[true, 'error']], `${last} ${stem} ${mode}`);
          assert.equal(report.result, 'fail');
        }
      }
    }
  }
});

test('a Collection that does not name the mobility of the newest file is a warning', async (t) => {
  for (const [words, last] of [[['fixed', 'fixed', 'moving'], 'fixed'], [['moving', 'moving', 'fixed'], 'moving'], [['fixed', 'fixed', 'fixed'], 'moving']]) {
    const store = await thing(t, words, last);
    for (const mode of MODES) {
      for (const options of [{}, { maxFiles: 1 }]) {
        const report = await check(store, { mode, ...options });
        assert.deepEqual(newRules(report).filter((rule) => rule !== 'CRL-003'), ['COL-009'], `${words} ${last} ${mode}`);
        const [{ severity, path, message, expected, actual }] = one(report, 'COL-009');
        assert.deepEqual([severity, path, expected, actual, report.result], ['warning', 'collection.json', words[2], last, 'pass']);
        assert.match(message, /data_0315\.parquet$/);
      }
    }
  }
});

test('a newer file with no position has no File Item and does not count for the Collection', async (t) => {
  // The Thing was fixed, and now it moves and has no fix yet. A Collection that says moving is ahead of its latest file.
  for (const [last, wanted] of [['fixed', ['PAR-003']], ['moving', ['COL-009', 'PAR-003']]]) {
    const store = new Copy(t);
    const { end_datetime: updated } = JSON.parse(store.read(`${FILES[1]}.json`)).properties;
    await move(store, FILE, { hasFix: false });
    store.remove(`${FILE}.json`);
    store.json(`${DAY.replace(/\/day=.*/, '')}/catalog.json`, (doc) => { doc.links = doc.links.filter((l) => !l.href.endsWith('data_0315.json')); });
    setCollection(store, last, (doc) => { doc.updated = updated; });
    for (const mode of MODES) {
      // Also some seconds after the file, since a board with no fix writes the next one every 15 minutes.
      for (const now of [NOW, '2026-12-23T03:30:32Z']) {
        const report = await check(store, { mode, now });
        assert.deepEqual([newRules(report), report.result, exitCodeOf(report)], [wanted, 'pass', 0], `${last} ${mode} ${now}`);
        if (last === 'fixed') continue;
        const [{ severity, message, expected, actual }] = one(report, 'COL-009');
        assert.deepEqual([severity, expected, actual], ['warning', 'fixed', 'moving']);
        assert.match(message, /File Item is .*data_0300_02\.parquet$/);
      }
    }
  }
});

test('nothing is said about the mobility of the Collection when a newer file is not known', async (t) => {
  // The newest file cannot be read, and the ones before it are fixed.
  const broken = await thing(t, ['fixed', 'fixed', 'moving']);
  broken.write(`${FILE}.json`, '{');
  broken.write(`${FILE}.parquet`, 'x');
  // The newest file is on its way, and the Collection has the word of the one before it or already the new one.
  const { end_datetime: updated } = JSON.parse(broken.read(`${FILES[1]}.json`)).properties;
  const coming = await thing(t, ['fixed', 'fixed', 'moving'], 'fixed');
  coming.json(COLLECTION, (doc) => { doc.updated = updated; });
  const early = await thing(t, ['fixed', 'fixed', 'moving'], 'moving');
  early.json(COLLECTION, (doc) => { doc.updated = updated; });
  // The newest file starts long after the run and was left out.
  const ahead = await thing(t, ['fixed', 'fixed', 'moving']);
  for (const [store, options, known] of [[broken, {}, 'DOC-001'], [coming, { now: '2026-12-23T03:30:32Z' }, 'CRL-008'], [early, { now: '2026-12-23T03:30:32Z' }, 'CRL-008'], [ahead, { now: '2026-12-22T03:05:00Z', maxFiles: 5 }, 'NAM-004']]) {
    for (const mode of MODES) {
      const rules = newRules(await check(store, { mode, ...options }));
      assert.ok(rules.includes(known) && !rules.includes('COL-009'), `${mode} ${known} ${rules}`);
    }
  }
  assert.ok(newRules(await check(coming, { now: NOW })).includes('COL-009'));
});

test('a Collection with no usable mobility gives one finding of its own', async (t) => {
  for (const word of [undefined, null, 'parked', {}]) {
    const store = await thing(t, ['fixed', 'fixed', 'fixed']);
    store.json(COLLECTION, (doc) => { doc[MOBILITY] = word; });
    const rules = newRules(await check(store));
    assert.ok(rules.includes('COL-001') && !rules.includes('COL-009'), rules.join());
  }
});

test('a Collection that changes during the run is judged by its last read', async (t) => {
  const store = await thing(t, ['fixed', 'fixed', 'moving']);
  const { end_datetime: updated } = JSON.parse(store.read(`${FILES[1]}.json`)).properties;
  const old = (word) => JSON.stringify({ ...JSON.parse(store.read(COLLECTION)), updated, [MOBILITY]: word });
  // The board writes the newest file and its Collection after the listing. later is the answer to each read from then on.
  const run = (later) => {
    const { fetcher } = hiding(store, /data_0315/);
    let isLate = false;
    return validate(BASE, { now: NOW, limits, fetcher: (href, options) => {
      if (href.endsWith('data_0315.json')) isLate = true;
      return href.endsWith(COLLECTION) ? (isLate ? later() : new Response(old('fixed'))) : fetcher(href, options);
    } });
  };
  const good = newRules(await run(() => new Response(store.read(COLLECTION))));
  assert.ok(!good.includes('COL-009'), good.join());
  const stale = await run(() => new Response(old('fixed')));
  assert.equal(one(stale, 'COL-009').length, 1);
  // When that read fails nobody knows the word there is now.
  const unread = await run(() => new Response('', { status: 403 }));
  assert.deepEqual([one(unread, 'COL-009'), unread.result], [[], 'incomplete']);
  assert.match(one(unread, 'CRL-008').map((f) => f.message).join(), /mobility.* not judged/);
});
