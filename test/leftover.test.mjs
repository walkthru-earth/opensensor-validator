// A folder of the future that holds only what the host writes, such as the Catalog that is left after an owner removed the
// files with a wrong date. With a listing it is no future folder of OST-NAM-004 and is checked as in a plain run.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { validate } from '../src/index.mjs';
import { Months, monthsBack, run } from './months.mjs';
import { Copy, DAY, EPAPER } from './store.mjs';
import { BASE, limits, newRules, server } from './web.mjs';

const NOW = '2026-10-24T12:00:00Z';
// None of these leaves out a present file of a store with two months of two files.
const PART = [{ maxFiles: 9 }, { maxMonths: 3 }, { maxMonths: 3, maxFiles: 9 }];
const MONTHS = [{ maxMonths: 3 }, { maxMonths: 3, maxFiles: 9 }];
const YEAR = 'year=2027/month=05';
const LATER = 'year=2026/month=12';
const link = (rel, href) => ({ rel, href, type: rel === 'item' ? 'application/geo+json' : 'application/json', title: 'x' });
const of = (report, rule) => report.findings.filter((f) => f.rule === `OST-${rule}`);
const named = (report) => of(report, 'NAM-004').map((f) => f.path);
// COL-006 compares with all files, so only a plain run has it.
const facts = (report) => report.findings.filter((f) => f.rule !== 'OST-COL-006').map((f) => [f.rule, f.path, f.message]);
const check = (store, options) => run(store, { mode: 'json', now: NOW, ...options });
const lists = (asked, folder) => asked.filter((path) => path === `list ${folder}/`).length;
// The files of this month are gone. The host has written its Catalog again, unless isStale.
const leftover = (month, { isStale = false, present = monthsBack('2026-10', 2) } = {}) => {
  const store = new Months([month, ...present], 2);
  store.remove(`${month}/day=`);
  if (!isStale) store.json(`${month}/catalog.json`, (d) => { d.links = d.links.filter((l) => l.rel !== 'item'); });
  return store;
};
const same = async (store, options, name) => {
  const plain = await check(store);
  const part = await check(store, options);
  assert.deepEqual(facts(part.report), facts(plain.report), name);
  assert.deepEqual([part.report.result, part.report.complete, part.report.partial, part.report.counts], [plain.report.result, plain.report.complete, false, plain.report.counts], name);
  return part;
};

for (const month of [YEAR, LATER]) {
  const folder = month === YEAR ? 'year=2027/' : `${LATER}/`;

  test(`a leftover Catalog is no future folder with a listing, ${folder}`, async () => {
    const store = leftover(month);
    for (const options of PART) {
      const name = JSON.stringify(options);
      const { report, asked } = await same(store, options, name);
      assert.deepEqual([named(report), report.result, report.partial], [[], 'pass', false], name);
      assert.ok(asked.includes(`${month}/catalog.json`), name);
    }
    // It takes no place of a present month or file.
    for (const options of [{ maxFiles: 2 }, { maxMonths: 1 }]) {
      const { report, asked } = await check(store, options);
      assert.deepEqual([report.counts.items, named(report), report.partial], [2, [], true]);
      assert.ok(asked.includes('year=2026/month=10/day=23/data_0000.json'));
    }
  });

  test(`without a listing a leftover Catalog stays a future folder, ${folder}`, async () => {
    const store = leftover(month);
    assert.deepEqual(named((await check(store, { list: false })).report), []);
    for (const options of PART) {
      const { report } = await check(store, { list: false, ...options });
      assert.deepEqual([named(report), report.result, report.partial], [[folder], 'pass', true], JSON.stringify(options));
      assert.match(of(report, 'NAM-004')[0].message, /It is known from a link only$/);
    }
  });

  test(`one data file or one File Item makes it a future folder, ${folder}`, async () => {
    for (const end of ['json', 'parquet']) {
      const store = leftover(month);
      store.set(`${month}/day=02/data_0000.${end}`, 'x');
      for (const options of PART) {
        const { report, asked } = await check(store, options);
        assert.deepEqual([named(report), report.partial], [[folder], true], `${end} ${JSON.stringify(options)}`);
        assert.ok(!asked.includes(`${month}/catalog.json`));
      }
    }
  });

  test(`a fault of a leftover Catalog is found as in a plain run, ${folder}`, async () => {
    const parent = month === YEAR ? 'collection.json' : 'year=2026/catalog.json';
    const cases = {
      'links to the removed files': [leftover(month, { isStale: true }), 'LNK-001'],
      'no guide': [(() => { const s = leftover(month); s.remove(`${month}/README.md`); return s; })(), 'FIL-002'],
      'a wrong id': [(() => { const s = leftover(month); s.json(`${month}/catalog.json`, (d) => { d.id = d.id.replace(/\d\d$/, '01'); }); return s; })(), 'CAT-002'],
      'no Catalog': [(() => { const s = leftover(month); s.remove(`${month}/catalog.json`); return s; })(), 'LNK-001'],
      'a link to a month that is gone': [(() => { const s = leftover(month); s.json(`${month.split('/')[0]}/catalog.json`, (d) => { d.links.push(link('child', './month=11/catalog.json')); }); return s; })(), 'LNK-001'],
      'a file with a wrong name': [(() => { const s = leftover(month); s.set(`${month}/day=02/other.parquet`, 'x'); return s; })(), 'NAM-001'],
      'a day that is no date': [(() => { const s = leftover(month); s.set(`${month}/day=77/data_0000.parquet`, 'x'); return s; })(), 'NAM-002'],
      'an unknown file': [(() => { const s = leftover(month); s.set(`${month}/notes.txt`, 'x'); return s; })(), 'NAM-003'],
      // Nothing leads to the Catalog, and no run says anything about it.
      'no link of the parent': [(() => { const s = leftover(month); s.json(parent, (d) => { d.links = d.links.filter((l) => !l.href?.includes(month === YEAR ? 'year=2027' : 'month=12')); if (month === YEAR) d.updated = '2026-10-23T00:29:59.243677Z'; }); return s; })(), undefined],
    };
    for (const [name, [store, rule]] of Object.entries(cases)) {
      for (const options of PART) {
        const { report } = await same(store, options, `${name} ${JSON.stringify(options)}`);
        assert.deepEqual(newRules(report), rule ? [rule] : [], name);
      }
    }
  });

  test(`a listing of a future folder that fails or is cut is no proof, ${folder}`, async () => {
    const at = `opensensor-space/dev/${EPAPER}/${folder}`;
    const page = (inner, more = '<IsTruncated>false</IsTruncated>') => new Response(`<ListBucketResult>${more}${inner}</ListBucketResult>`);
    const key = `<Contents><Key>${at}catalog.json</Key></Contents>`;
    const store = leftover(month);
    for (const [name, answer] of Object.entries({
      'HTTP 500': () => new Response('', { status: 500 }),
      'a refusal': () => new Response('', { status: 403 }),
      'nothing in it': () => page(''),
      'more pages': () => page(key, '<IsTruncated>true</IsTruncated><NextContinuationToken>a</NextContinuationToken>'),
      'no end': () => new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${key}`),
      'a page that does not say whether it is the last': () => page(key, ''),
    })) {
      for (const options of MONTHS) {
        const { report, asked } = await check(store, { ...options, special: (url) => (url.searchParams.get('prefix') === at ? answer() : undefined) });
        // The present months are still listed, and the run promised nothing about the folder.
        assert.deepEqual([named(report), report.result, report.partial, report.listing, newRules(report)], [[folder], 'pass', true, true, ['NAM-004']], name);
        assert.ok(lists(asked, 'year=2026/month=09') === 1, name);
      }
    }
    // The one listing of a run with maxFiles.
    const { report } = await check(store, { maxFiles: 9, special: (url) => (url.searchParams.has('list-type') ? new Response('', { status: 500 }) : undefined) });
    assert.deepEqual([named(report), report.result, report.partial], [[folder], 'incomplete', true]);
  });
}

test('a Thing with only a leftover has no file, and no file of the future', async () => {
  const store = leftover(LATER, { present: [] });
  for (const options of PART) {
    const { report } = await check(store, options);
    assert.deepEqual([named(report), report.result, report.partial], [[], 'incomplete', false]);
    assert.doesNotMatch(of(report, 'CRL-009')[0].message, /time of the run/);
  }
});

test('after one failed listing of a future folder no other one is listed', async () => {
  const store = leftover(LATER);
  store.set('year=2027/README.md', 'x');
  const { report, asked } = await check(store, { maxMonths: 3, special: (url) => (url.searchParams.get('prefix')?.endsWith('year=2027/') ? new Response('', { status: 500 }) : undefined) });
  assert.deepEqual([named(report), lists(asked, LATER), lists(asked, 'year=2026/month=10')], [[`${LATER}/`, 'year=2027/'], 0, 1]);
});

test('a leftover does not keep a wrong template link from being judged', async (t) => {
  const store = new Copy(t);
  for (const stem of [`${DAY}/data_0300`, `${DAY}/data_0300_02`, `${DAY}/data_0315`]) store.key(stem, 'opensensor', (d) => { d.template.sha256 = 'b'.repeat(64); });
  mkdirSync(store.at(`${EPAPER}/year=2027`));
  store.write(`${EPAPER}/year=2027/catalog.json`, '{');
  store.json(`${EPAPER}/collection.json`, (d) => { d.links.push(link('child', './year=2027/catalog.json')); });
  for (const options of PART) {
    const report = await validate(store.root, { now: '2026-12-24T12:00:00Z', ...options });
    assert.ok(newRules(report).includes('COL-008') && !newRules(report).includes('CRL-008'), JSON.stringify(options));
  }
});

test('a File Item that came to a leftover after the listing is a future one', async () => {
  const store = new Months([YEAR, ...monthsBack('2026-10', 2)], 2);
  const old = { files: () => store.files().filter((path) => !path.includes(`${YEAR}/day=`)), read: (path) => store.read(path) };
  const [now, before] = [server(store), server(old, { pageSize: 1000 })];
  const fetcher = (href, options) => (new URL(href).searchParams.has('list-type') ? before : now).fetcher(href, options);
  for (const options of PART) {
    const report = await validate(`${BASE}${EPAPER}/`, { mode: 'json', now: NOW, limits, fetcher, ...options });
    assert.deepEqual([named(report), report.partial, of(report, 'LNK-001')], [['year=2027/'], true, []], JSON.stringify(options));
  }
});

test('a future folder with links that could not be read is not said to have files', async () => {
  const start = 'more than one day after the time of the run';
  for (const [month, folder] of [[YEAR, 'year=2027/'], [LATER, `${LATER}/`]]) {
    for (const status of [403, 500]) {
      for (const options of [{}, ...PART]) {
        const name = JSON.stringify([folder, status, options]);
        // unread are the File Items whose read fails. The others are gone or, when one is there, came after the listing.
        const text = async (store, unread, hidden) => {
          const special = (url) => (unread.some((end) => url.pathname.endsWith(`${month}/day=23/${end}`)) ? new Response('', { status }) : undefined);
          const files = store.files();
          const { fetcher } = server({ files: () => files, read: (path) => store.read(path) }, { pageSize: 1000, special: (url, headers) => {
            if (hidden && url.pathname.endsWith(hidden)) return new Response(hidden.endsWith('.json') ? item : 'x');
            return special(url, headers);
          } });
          const report = await validate(`${BASE}${EPAPER}/`, { mode: 'json', now: NOW, limits, fetcher, ...options });
          assert.deepEqual(named(report), [folder], name);
          assert.deepEqual([report.partial, report.complete], [options.maxFiles !== undefined || options.maxMonths !== undefined, unread.length === 0], name);
          return of(report, 'NAM-004')[0].message;
        };
        const full = new Months([month, ...monthsBack('2026-10', 2)], 2);
        const item = full.read(`${EPAPER}/${month}/day=23/data_0000.json`);
        const stale = leftover(month, { isStale: true });
        assert.equal(await text(stale, ['data_0000.json', 'data_0015.json']), `2 linked File Items of the folder could not be read, and it starts ${start}`, name);
        assert.equal(await text(stale, ['data_0015.json']), `1 linked File Item of the folder could not be read, and it starts ${start}`, name);
        // One that came after the listing was read. Its data file is gone, and only a run without the options asks for that.
        const plain = options.maxFiles === undefined && options.maxMonths === undefined ? '' : ', so it was not looked into';
        const came = plain === '' ? 'the data file of 1 linked File Item of the folder is not in the store, and it starts' : 'the folder has 1 file and starts';
        assert.equal(await text(stale, [], `${month}/day=23/data_0000.json`), `${came} ${start}${plain}`, name);
        // Files of the listing are counted as before, also when a read of one fails.
        assert.match(await text(full, []), new RegExp(`^the folder (has 2 files and )?starts ${start}${plain}$`), name);
      }
    }
  }
});

const STARTS = 'more than one day after the time of the run';
const KNOWN = '. It is known from a link only';
const left = (options) => (Object.keys(options).length === 0 ? '' : ', so it was not looked into');
// Answers the documents with these ends with a status, and gives the texts of OST-NAM-004 by path. failed are the documents
// that OST-CRL-001 has to name.
const texts = async (store, ends, status, options, failed = ends) => {
  const { report } = await check(store, { ...options, special: (url) => (ends.some((end) => url.pathname.endsWith(end)) ? new Response('', { status }) : undefined) });
  assert.deepEqual(of(report, 'CRL-001').map((f) => f.path), failed, JSON.stringify([ends, status, options]));
  return Object.fromEntries(of(report, 'NAM-004').map((f) => [f.path, f.message]));
};
const EDGE = 'year=2026/month=10/day=23';

test('one future file whose linked File Item could not be read is not said to be there', async () => {
  // The margin ends in this day, so a finding names one file of it and not the day.
  const now = '2026-10-22T00:05:00Z';
  const [stem, data] = [`${EDGE}/data_0015`, `${EDGE}/data_0015.parquet`];
  for (const options of [{}, { maxFiles: 9 }, { maxMonths: 3 }, { maxMonths: 3, maxFiles: 9 }]) {
    const full = new Months(monthsBack('2026-10', 2), 2);
    const store = new Months(monthsBack('2026-10', 2), 2);
    store.remove(stem);
    for (const status of [403, 500]) {
      const name = JSON.stringify([status, options]);
      const unread = `the linked File Item could not be read, and it starts ${STARTS}`;
      assert.deepEqual(await texts(store, [`${stem}.json`], status, { now, ...options }), { [data]: unread }, name);
      assert.deepEqual(await texts(store, [`${stem}.json`], status, { now, list: false, ...options }), { [data]: unread + KNOWN }, name);
      // A file of the listing is there, also when a read of it fails. With an option it is not read.
      assert.deepEqual(await texts(full, [`${stem}.json`], status, { now, ...options }, left(options) === '' ? [`${stem}.json`] : []), { [data]: `the file starts ${STARTS}${left(options)}` }, name);
    }
    // A dead link has only its own finding with a listing.
    assert.deepEqual(await texts(store, [], 404, { now, ...options }), {});
    assert.deepEqual(await texts(full, [], 404, { now, list: false, ...options }), { [data]: `the file starts ${STARTS}${left(options)}${KNOWN}` });
  }
});

test('a future data file of the listing keeps its text when its File Item is not there and could not be read', async () => {
  const [item, data] = [`${EDGE}/data_0015.json`, `${EDGE}/data_0015.parquet`];
  const store = new Months(monthsBack('2026-10', 2), 2);
  store.remove(item);
  for (const options of [{}, ...PART]) {
    for (const status of [403, 500]) {
      const name = JSON.stringify([status, options]);
      assert.deepEqual(await texts(store, [item], status, { now: '2026-10-22T00:05:00Z', ...options }), { [data]: `the file starts ${STARTS}${left(options)}` }, name);
      assert.deepEqual(await texts(store, [item], status, { now: '2026-10-21T12:00:00Z', ...options }), { [`${EDGE}/`]: `the folder has 2 files and starts ${STARTS}${left(options)}` }, name);
    }
  }
});

test('a Thing below the root has the text of a failed read too', async (t) => {
  const thing = new Months(monthsBack('2026-10', 2), 2);
  thing.remove(`${EDGE}/data_0015`);
  const root = new Copy(t);
  root.json('catalog.json', (d) => { d.links = d.links.filter((l) => l.rel !== 'child' || l.href.includes(EPAPER)); });
  const own = ['AGENTS.md', 'README.md', 'catalog.json'];
  const store = { files: () => [...own, ...thing.files()], read: (path) => (own.includes(path) ? root : thing).read(path) };
  const path = `${EPAPER}/${EDGE}/data_0015`;
  for (const options of [{}, ...PART]) {
    for (const list of [true, false]) {
      const { fetcher } = server(store, { list, pageSize: 1000, special: (url) => (url.pathname.endsWith(`${path}.json`) ? new Response('', { status: 403 }) : undefined) });
      const report = await validate(BASE, { mode: 'json', now: '2026-10-22T00:05:00Z', limits, fetcher, ...options });
      const name = JSON.stringify([list, options]);
      assert.deepEqual(of(report, 'CRL-001').map((f) => f.path), [`${path}.json`], name);
      assert.deepEqual(of(report, 'NAM-004').map((f) => [f.path, f.message]), [[`${path}.parquet`, `the linked File Item could not be read, and it starts ${STARTS}${list ? '' : KNOWN}`]], name);
    }
  }
});

test('without a listing a future folder with links that could not be read is not said to have files', async () => {
  const now = '2026-10-21T12:00:00Z';
  const store = new Months(monthsBack('2026-10', 2), 2);
  const [first, second] = ['data_0000.json', 'data_0015.json'].map((file) => `${EDGE}/${file}`);
  for (const options of [{}, ...PART]) {
    for (const status of [403, 500]) {
      const name = JSON.stringify([status, options]);
      const ask = (ends) => texts(store, ends, status, { now, list: false, ...options });
      assert.deepEqual(await ask([first, second]), { [`${EDGE}/`]: `2 linked File Items of the folder could not be read, and it starts ${STARTS}${KNOWN}` }, name);
      assert.deepEqual(await ask([second]), { [`${EDGE}/`]: `1 linked File Item of the folder could not be read, and it starts ${STARTS}${KNOWN}` }, name);
      assert.deepEqual(await ask([]), { [`${EDGE}/`]: `the folder has 2 files and starts ${STARTS}${left(options)}${KNOWN}` }, name);
    }
  }
});

test('without a listing a future folder whose Catalog could not be read says so', async () => {
  for (const [month, folder] of [[YEAR, 'year=2027'], [LATER, LATER]]) {
    const store = new Months([month, ...monthsBack('2026-10', 2)], 2);
    for (const options of PART) {
      for (const status of [403, 500]) {
        const ask = (ends) => texts(store, ends, status, { list: false, ...options });
        assert.deepEqual(await ask([`${folder}/catalog.json`]), { [`${folder}/`]: `the linked Catalog of the folder could not be read, and it starts ${STARTS}${KNOWN}` });
        assert.deepEqual(await ask([]), { [`${folder}/`]: `the folder starts ${STARTS}${left(options)}${KNOWN}` });
      }
    }
  }
});

test('a text with failed reads still counts the links that were not asked for', async () => {
  const store = new Months(monthsBack('2026-10', 2), 21);
  const first = `${EDGE}/data_0000.json`;
  for (const options of [{ maxFiles: 99 }, { maxMonths: 3 }]) {
    assert.deepEqual(await texts(store, [first], 403, { now: '2026-10-21T12:00:00Z', list: false, ...options }), {
      [`${EDGE}/`]: `1 linked File Item of the folder could not be read, and it starts ${STARTS}${KNOWN}. 1 of its linked documents was not asked for, 1 in the whole Thing`,
    });
  }
});

// A store with count files on its day 23, without those that start with one of these names.
const without = (count, ...names) => {
  const store = new Months(monthsBack('2026-10', 2), count);
  for (const name of names) store.remove(`${EDGE}/${name}`);
  return store;
};

test('without a listing one future file that is gone is not said to be there', async () => {
  const data = `${EDGE}/data_0015.parquet`;
  const ask = async (store, options, ends = [], status = 403) => (await texts(store, ends, status, { now: '2026-10-22T00:05:00Z', list: false, ...options }))[data];
  for (const options of [{}, ...PART]) {
    assert.equal(await ask(without(2, 'data_0015.json'), options), `the linked File Item is not in the store, and it starts ${STARTS}${KNOWN}`, JSON.stringify(options));
  }
  for (const mode of ['header', 'deep']) {
    assert.equal(await ask(without(2), { mode }), `the file starts ${STARTS}${KNOWN}`, mode);
    assert.equal(await ask(without(2, 'data_0015.parquet'), { mode }), `the data file of the linked File Item is not in the store, and it starts ${STARTS}${KNOWN}`, mode);
    for (const status of [403, 500]) {
      assert.equal(await ask(without(2), { mode }, [data], status), `the data file of the linked File Item could not be read, and it starts ${STARTS}${KNOWN}`, `${mode} ${status}`);
    }
  }
});

test('without a listing the files of a future folder that are gone are not counted', async () => {
  const folder = `${EDGE}/`;
  const ask = async (store, options, names = []) => (await texts(store, names.map((name) => folder + name), 403, { now: '2026-10-21T12:00:00Z', list: false, ...options }))[folder];
  for (const options of [{}, ...PART]) {
    const name = JSON.stringify(options);
    assert.equal(await ask(without(3, 'data_0015.json'), options), `the folder has 2 files and starts ${STARTS}${left(options)}${KNOWN}`, name);
    assert.equal(await ask(without(2, 'data_0015.json'), options), `the folder has 1 file and starts ${STARTS}${left(options)}${KNOWN}`, name);
    assert.equal(await ask(without(2, 'data_'), options), `2 linked File Items of the folder are not in the store, and it starts ${STARTS}${KNOWN}`, name);
    // A failed read is said before one that is gone.
    assert.equal(await ask(without(3, 'data_0015.json'), options, ['data_0030.json']), `1 linked File Item of the folder could not be read, and it starts ${STARTS}${KNOWN}`, name);
  }
  const [first, second] = ['data_0000.parquet', 'data_0015.parquet'];
  for (const mode of ['header', 'deep']) {
    assert.equal(await ask(without(2, first), { mode }), `the folder has 1 file and starts ${STARTS}${KNOWN}`, mode);
    assert.equal(await ask(without(2, first, second), { mode }), `the data files of 2 linked File Items of the folder are not in the store, and it starts ${STARTS}${KNOWN}`, mode);
    assert.equal(await ask(without(2, first, 'data_0015.json'), { mode }), `1 linked File Item of the folder is not in the store, and it starts ${STARTS}${KNOWN}`, mode);
    assert.equal(await ask(without(2), { mode }, [first, second]), `the data files of 2 linked File Items of the folder could not be read, and it starts ${STARTS}${KNOWN}`, mode);
    // A failed read of a data file is said before a File Item that is gone, and that of a File Item before both.
    assert.equal(await ask(without(2, 'data_0000.json'), { mode }, [second]), `the data file of 1 linked File Item of the folder could not be read, and it starts ${STARTS}${KNOWN}`, mode);
    assert.equal(await ask(without(2), { mode }, ['data_0000.json', second]), `1 linked File Item of the folder could not be read, and it starts ${STARTS}${KNOWN}`, mode);
    assert.equal(await ask(without(3, first), { mode }, [second]), `the data file of 1 linked File Item of the folder could not be read, and it starts ${STARTS}${KNOWN}`, mode);
  }
});

test('without a listing a future folder whose Catalog is gone says so', async () => {
  for (const [month, folder] of [[YEAR, 'year=2027'], [LATER, LATER]]) {
    const store = new Months([month, ...monthsBack('2026-10', 2)], 2);
    store.remove(`${folder}/catalog.json`);
    for (const options of PART) {
      assert.deepEqual(await texts(store, [], 404, { list: false, ...options }), { [`${folder}/`]: `the linked Catalog of the folder is not in the store, and it starts ${STARTS}${KNOWN}` }, JSON.stringify([folder, options]));
    }
  }
});

test('a future File Item that came after the listing does not prove its data file', async () => {
  const [item, data] = [`${EDGE}/data_0015.json`, `${EDGE}/data_0015.parquet`];
  const doc = without(2).read(`${EPAPER}/${item}`);
  const store = without(2, 'data_0015');
  for (const mode of ['json', 'header', 'deep']) {
    for (const [status, end, rule, path] of [[404, 'is not in the store', 'PAR-001', item], [403, 'could not be read', 'CRL-001', data], [500, 'could not be read', 'CRL-001', data]]) {
      const name = `${mode} ${status}`;
      const special = (url) => {
        if (url.pathname.endsWith(item)) return new Response(doc);
        return url.pathname.endsWith(data) ? new Response('', { status }) : undefined;
      };
      const { report } = await check(store, { mode, now: '2026-10-22T00:05:00Z', special });
      assert.deepEqual(of(report, 'NAM-004').map((f) => [f.path, f.message]), [[data, `the data file of the linked File Item ${end}, and it starts ${STARTS}`]], name);
      assert.deepEqual(of(report, rule).map((f) => f.path), [path], name);
    }
  }
});

test('the data file of a late future File Item that is not usable can be gone too', async () => {
  const [item, data] = [`${EDGE}/data_0015.json`, `${EDGE}/data_0015.parquet`];
  for (const mode of ['json', 'header', 'deep']) {
    const { report } = await check(without(2, 'data_0015'), { mode, now: '2026-10-22T00:05:00Z', special: (url) => (url.pathname.endsWith(item) ? new Response('x') : undefined) });
    assert.deepEqual(of(report, 'NAM-004').map((f) => [f.path, f.message]), [[data, `the data file of the linked File Item is not in the store, and it starts ${STARTS}`]], mode);
    assert.deepEqual([of(report, 'PAR-001'), of(report, 'CRL-008').map((f) => f.path)], [[], [data]], mode);
  }
});

test('very many leftovers cost a few reads, and those that were not looked at are named', async (t) => {
  const store = leftover(YEAR);
  const from = store.files().filter((path) => path.startsWith(`${EPAPER}/year=2027/`)).map((path) => path.slice(EPAPER.length + 1));
  for (let year = 2028; year < 2527; year += 1) for (const path of from) store.set(path.replaceAll('2027', String(year)), store.read(`${EPAPER}/${path}`).toString().replaceAll('2027', String(year)));
  store.json('collection.json', (d) => { d.updated = '2526-05-23T00:29:59.243677Z'; for (let year = 2028; year < 2527; year += 1) d.links.push(link('child', `./year=${year}/catalog.json`)); });
  const alone = new Months(monthsBack('2026-10', 2), 2);
  for (const options of PART) {
    const { report, asked } = await check(store, options);
    // Each of the ten years has two Catalogs with two guides each.
    const most = (await check(alone, options)).asked.length + 60 + (options.maxMonths ? 10 : 5);
    assert.ok(asked.length <= most, `${asked.length} ${most}`);
    assert.deepEqual([report.summary.by_rule['OST-NAM-004'], report.partial, report.result, named(report)[0]], [490, true, 'pass', 'year=2037/'], JSON.stringify(options));
    assert.equal(asked.filter((path) => /^list year=2[0-5]\d\d\/$/.test(path)).length, options.maxMonths ? 10 : 0);
  }
  // A local folder costs no reads of a store, so all of them are looked at.
  const folder = mkdtempSync(join(tmpdir(), 'opensensor-leftover-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const path of store.files().filter((name) => !/year=2[1-5]/.test(name))) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), store.read(path));
  }
  for (const options of PART) assert.deepEqual(named(await validate(join(folder, EPAPER), { mode: 'json', now: NOW, ...options })), []);
});

test('a run that stops while it lists the future folders still names them', async (t) => {
  const store = leftover(YEAR);
  const { now } = Date;
  for (const options of MONTHS) {
    let isOver = false;
    const clock = t.mock.method(Date, 'now', () => now() + (isOver ? 3_600_000 : 0));
    const { report } = await check(store, { ...options, special: (url) => {
      if (!url.searchParams.get('prefix')?.endsWith('year=2027/')) return undefined;
      isOver = true;
      return new Response('', { status: 500 });
    } });
    clock.mock.restore();
    assert.deepEqual([named(report), report.partial, report.complete, newRules(report).includes('CRL-002')], [['year=2027/'], true, false, true]);
  }
});
