// The field listed of a finding. It is false when a full listing of the Thing does not have the file.
import assert from 'node:assert/strict';
import { readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { LIMITS } from '../src/core/http.mjs';
import { Report } from '../src/core/report.mjs';
import { validate } from '../src/index.mjs';
import { THING, Months, monthsBack } from './months.mjs';
import { CORES3, Copy, DAY, EPAPER, FILE, MONTH } from './store.mjs';
import { BASE, limits, newRules, server } from './web.mjs';

const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
addFormats(ajv);
const fits = ajv.compile(JSON.parse(readFileSync(new URL('../schema/report.schema.json', import.meta.url), 'utf8')));
const MONTHS = [undefined, 1];
const LOST = `${DAY}/data_0300_02`;
const link = (href) => ({ rel: 'item', href, type: 'application/geo+json', title: 'x' });
const isListing = (href) => new URL(href).searchParams.has('list-type');
const prefixOf = (href) => new URL(href).searchParams.get('prefix') ?? '';

// Answers with this status for each object that the store does not have, as some stores do with 403.
const missingAs = (store, status, options) => {
  const { fetcher } = server(store, { pageSize: 1000, ...options });
  return async (href, given) => {
    const answer = await fetcher(href, given);
    return answer.status === 404 && !isListing(href) ? new Response('', { status }) : answer;
  };
};
const check = async (fetcher, { target = BASE, ...options } = {}) => {
  const report = await validate(target, { fetcher, ...options, limits: { ...limits, tries: 1, ...options.limits } });
  assert.ok(fits(report), ajv.errorsText(fits.errors));
  return report;
};
// The findings with the field, as rule and path. The schema allows no other value than false.
const marked = (report) => report.findings.filter((f) => Object.hasOwn(f, 'listed')).map((f) => `${f.rule.slice(4)} ${f.path}`);

// A dead link with no data file and a data file that lost its File Item. more adds that many dead links of an older day.
const damaged = (t, more = 0) => {
  const store = new Copy(t);
  for (const end of ['json', 'parquet']) store.remove(`${FILE}.${end}`);
  store.remove(`${LOST}.json`);
  if (more > 0) store.json(`${MONTH}/catalog.json`, (d) => { for (let i = 0; i < more; i += 1) d.links.push(link(`./day=22/data_0000_${String(i + 2).padStart(2, '0')}.json`)); });
  return store;
};

test('a file that a full listing does not have and that could not be read has listed false', async (t) => {
  const store = damaged(t);
  for (const maxMonths of MONTHS) {
    for (const mode of ['json', 'header', 'deep']) {
      for (const status of [403, 503]) {
        const report = await check(missingAs(store, status), { mode, maxMonths });
        const name = `${maxMonths} ${mode} ${status}`;
        assert.deepEqual(marked(report), [`CRL-001 ${LOST}.json`, `CRL-001 ${FILE}.json`, `CRL-001 ${FILE}.parquet`], name);
        assert.deepEqual([report.result, report.complete, report.summary.by_rule['OST-CRL-001']], ['incomplete', false, 3], name);
        assert.deepEqual(report.findings.filter((f) => 'listed' in f).map((f) => [f.severity, f.listed]), Array(3).fill(['error', false]), name);
      }
      // With 404 the store says that they are gone, and the rules for that say enough.
      const gone = await check(missingAs(store, 404), { mode, maxMonths });
      assert.deepEqual([marked(gone), gone.result], [[], 'fail'], `${maxMonths} ${mode}`);
      assert.deepEqual(newRules(gone).filter((rule) => rule !== 'PAR-003'), mode === 'json' ? ['LNK-001'] : ['LNK-001', 'PAR-002']);
    }
  }
});

test('the first of the linked documents that were not read has listed false', async (t) => {
  const store = damaged(t, 30);
  const first = (nth) => `CRL-008 ${MONTH}/day=22/data_0000_${nth}.json`;
  for (const maxMonths of MONTHS) {
    const report = await check(missingAs(store, 403), { maxMonths });
    // 20 dead links with their data files and the lost File Item.
    assert.equal(marked(report).filter((name) => name.startsWith('CRL-001')).length, 41, String(maxMonths));
    assert.deepEqual(marked(report).filter((name) => name.startsWith('CRL-008')), [first(12)], String(maxMonths));
    // With 404 for all but one of them, the ones that are gone have no field. The lost File Item is now one of the 20.
    const fetcher = missingAs(store, 404);
    const mixed = await check((href, options) => (href.endsWith('data_0315.json') ? new Response('', { status: 503 }) : fetcher(href, options)), { maxMonths });
    assert.deepEqual(marked(mixed), [`CRL-001 ${FILE}.json`, first(13)], String(maxMonths));
    assert.equal(mixed.summary.by_rule['OST-LNK-001'], 19);
  }
});

test('a listed file that gives no answer has no such field', async (t) => {
  const store = new Copy(t);
  for (const maxMonths of MONTHS) {
    for (const status of [403, 503]) {
      const { fetcher } = server(store);
      const report = await check((href, options) => (href.includes('/day=23/') ? new Response('', { status }) : fetcher(href, options)), { maxMonths });
      assert.deepEqual([marked(report), report.summary.by_rule['OST-CRL-001'] > 3], [[], true], `${maxMonths} ${status}`);
    }
  }
});

test('a linked file in a folder that is no date is in the listing, so it has no such field', async (t) => {
  const odd = `${MONTH}/day=32/data_0000`;
  for (const ends of [['json', 'parquet'], ['json'], ['parquet'], []]) {
    const store = new Months(monthsBack('2026-12', 1));
    for (const end of ends) store.set(`${odd.slice(EPAPER.length + 1)}.${end}`, 'x');
    store.json('year=2026/month=12/catalog.json', (d) => { d.links.push(link('./day=32/data_0000.json')); });
    for (const maxMonths of MONTHS) {
      const { fetcher } = server(store, { pageSize: 1000 });
      const report = await check((href, options) => (href.includes('/day=32/') ? new Response('', { status: 403 }) : fetcher(href, options)), { target: THING, mode: 'json', maxMonths });
      assert.equal(report.summary.by_rule['OST-CRL-001'], 2);
      const wanted = ['json', 'parquet'].filter((end) => !ends.includes(end));
      assert.deepEqual(marked(report), wanted.map((end) => `CRL-001 ${odd.slice(EPAPER.length + 1)}.${end}`), `${ends} ${maxMonths}`);
    }
  }
  // The same when it is the first of those that were not read.
  const store = damaged(t, 30);
  store.json(`${MONTH}/catalog.json`, (d) => { d.links = d.links.filter((l) => !l.href.includes('day=22')); for (let i = 2; i < 32; i += 1) d.links.push(link(`./day=00/data_0000_${String(i).padStart(2, '0')}.json`)); });
  const all = store.files();
  const names = Array.from({ length: 30 }, (_, i) => `${MONTH}/day=00/data_0000_${String(i + 2).padStart(2, '0')}.json`);
  const listed = { files: () => [...all, ...names].sort(), read: (path) => (names.includes(path) ? Buffer.from('x') : store.read(path)) };
  for (const maxMonths of MONTHS) {
    const { fetcher } = server(listed, { pageSize: 1000 });
    const report = await check(async (href, options) => (href.includes('/day=00/') ? new Response('', { status: 403 }) : fetcher(href, options)), { mode: 'json', maxMonths });
    assert.equal(report.findings.find((f) => f.rule === 'OST-CRL-008').path, `${MONTH}/day=00/data_0000_13.json`);
    assert.ok(!marked(report).some((name) => name.endsWith('.json') && name.includes('day=00')), String(maxMonths));
  }
});

test('no finding has the field without a full listing', async (t) => {
  const store = damaged(t, 30);
  const at = (start) => (href) => isListing(href) && prefixOf(href).endsWith(start);
  const answers = (when, status) => (href) => (when(href) ? new Response('', { status }) : undefined);
  const cases = [
    ['switched off', { list: false }],
    ['refused', {}, answers(isListing, 403)],
    ['failed', {}, answers(isListing, 500)],
    ['more names than the limit', { limits: { listNames: 5 } }],
    ['more pages than the limit', { limits: { listPages: 1 } }, undefined, 3],
    ['a page that fails', {}, answers((href) => new URL(href).searchParams.has('continuation-token'), 500), 3],
  ];
  for (const maxMonths of MONTHS) {
    const more = maxMonths ? [['the month failed', {}, answers(at('month=12/'), 500)], ['the year failed', {}, answers(at('year=2026/'), 500)]] : [];
    for (const [name, options, own = () => undefined, pageSize = 1000] of [...cases, ...more]) {
      const fetcher = missingAs(store, 403, { pageSize });
      const report = await check((href, given) => own(href) ?? fetcher(href, given), { maxMonths, ...options });
      assert.deepEqual([marked(report), report.listing], [[], false], `${name} ${maxMonths}`);
    }
  }
  // What is behind a symbolic link is not in the list of a local folder, and nobody knows whether it is there.
  symlinkSync(tmpdir(), store.at(`${MONTH}/day=22`));
  for (const maxMonths of MONTHS) {
    const report = await validate(store.root, { maxMonths });
    assert.ok(newRules(report).includes('CRL-008') && newRules(report).includes('CRL-011'));
    assert.deepEqual(marked(report), []);
  }
});

test('a later part of the listing that fails takes the field from the findings before it', async () => {
  const store = new Months(monthsBack('2026-12', 3), 2);
  const [first, second] = store.months;
  store.remove(`${first}/day=23/data_0000.json`);
  store.remove(`${first}/day=23/data_0015.`);
  // The two fail after the files of the first month were checked.
  store.set('year=2026/foo/notes.txt', 'x');
  const wanted = [`CRL-001 ${first}/day=23/data_0000.json`, `CRL-001 ${first}/day=23/data_0015.json`, `CRL-001 ${first}/day=23/data_0015.parquet`];
  for (const [part, status] of [[undefined, 0], [`${second}/`, 500], [`${second}/`, 403], ['year=2026/foo/', 500]]) {
    const fetcher = missingAs(store, 403);
    const report = await check((href, options) => (part && isListing(href) && prefixOf(href).endsWith(part) ? new Response('', { status }) : fetcher(href, options)), { target: THING, maxMonths: 2 });
    assert.deepEqual([marked(report), report.listing], part ? [[], false] : [wanted, true], `${part} ${status}`);
    assert.ok(report.findings.some((f) => f.rule === 'OST-CRL-001' && f.path === `${first}/day=23/data_0000.json`));
  }
});

test('each Thing has the field by its own listing', async (t) => {
  const store = damaged(t);
  const other = store.files().find((path) => path.startsWith(CORES3) && path.endsWith('.parquet')).slice(0, -8);
  store.remove(`${other}.json`);
  for (const maxMonths of MONTHS) {
    for (const [refused, wanted] of [[undefined, 4], [CORES3, 3], [EPAPER, 1]]) {
      const fetcher = missingAs(store, 403);
      const report = await check((href, options) => (refused && isListing(href) && prefixOf(href).includes(refused) ? new Response('', { status: 403 }) : fetcher(href, options)), { maxMonths });
      assert.equal(marked(report).length, wanted, `${refused} ${maxMonths}`);
      assert.ok(!marked(report).some((name) => refused && name.includes(refused)));
    }
  }
  // The listing of one Thing fails after its files were checked, and that of the other one is full.
  const foo = `${EPAPER}/year=2026/foo/`;
  const whole = store.files();
  const files = { files: () => [...whole, `${foo}notes.txt`].sort(), read: (path) => (path.startsWith(foo) ? Buffer.from('x') : store.read(path)) };
  const fetcher = missingAs(files, 403);
  const report = await check((href, options) => (isListing(href) && prefixOf(href).endsWith('/foo/') ? new Response('', { status: 500 }) : fetcher(href, options)), { maxMonths: 1 });
  assert.deepEqual(marked(report), [`CRL-001 ${other}.json`]);
});

test('a folder out of place that is not listed in full takes no field away', async () => {
  const store = new Months(monthsBack('2026-12', 1));
  store.remove('year=2026/month=12/day=23/data_0000.');
  for (let i = 0; i < 1100; i += 1) store.set(`year=2026/foo/${i}.txt`, 'x');
  const report = await check(missingAs(store, 403), { target: THING, maxMonths: 1 });
  assert.ok(report.findings.some((f) => f.rule === 'OST-CRL-008' && f.path === 'year=2026/foo/'));
  assert.deepEqual([marked(report).length, report.listing], [2, true]);
});

test('the stop after ten years with no month takes no field away, since the month of the file was listed', async () => {
  const store = new Months(['year=2026/month=12', 'year=2010/month=05']);
  store.remove('year=2026/month=12/day=23/data_0000.');
  // With a listing only a folder counts as a year, so these have a file and no month.
  for (let year = 2025; year > 2010; year -= 1) store.set(`year=${year}/README.md`, 'x');
  const report = await check(missingAs(store, 403), { target: THING, mode: 'json', maxMonths: 3 });
  assert.ok(report.findings.some((f) => f.rule === 'OST-CRL-008' && /older years were not looked at/.test(f.message)));
  assert.deepEqual(marked(report), ['CRL-001 year=2026/month=12/day=23/data_0000.json', 'CRL-001 year=2026/month=12/day=23/data_0000.parquet']);
});

test('no other finding about a file that is not in the listing has the field', async (t) => {
  // A File Item that came after the listing and is over a limit of the tool.
  const store = damaged(t);
  for (const maxMonths of MONTHS) {
    const fetcher = missingAs(store, 403);
    const large = await check((href, options) => (href.endsWith('data_0315.json') ? new Response('x'.repeat(LIMITS.jsonBytes + 1)) : fetcher(href, options)), { maxMonths });
    assert.ok(large.findings.some((f) => f.rule === 'OST-CRL-008' && f.path === `${FILE}.json`));
    assert.ok(!marked(large).some((name) => name.startsWith('CRL-008')), String(maxMonths));
  }
});

// Two months of two years. The Collection links a year that is not there and the Catalog of 2026 such a month. broken are
// folders that are there and lost their Catalog, which its parent links.
const child = (href) => ({ rel: 'child', href, type: 'application/json', title: 'x' });
const DEAD = ['year=2026/month=11', 'year=2027'];
const catalogs = (dead = DEAD, broken = []) => {
  const store = new Months(['year=2026/month=12', 'year=2025/month=05']);
  for (const folder of dead) {
    const [year, month] = folder.split('/');
    store.json(month ? `${year}/catalog.json` : 'collection.json', (d) => { d.links.push(child(`./${month ?? year}/catalog.json`)); });
  }
  // Its guides name the months.
  store.catalog('year=2026/', JSON.parse(store.read(`${EPAPER}/year=2026/catalog.json`)));
  for (const folder of broken) store.remove(`${folder}/catalog.json`);
  return store;
};
// The two findings of a dead Catalog whose folder is not listed either. The second says that nothing below it was checked.
const both = (paths) => ['CRL-001', 'CRL-008'].flatMap((rule) => paths.map((path) => `${rule} ${path}`));
const failed = (report, rule = 'OST-CRL-001') => report.findings.filter((f) => f.rule === rule).map((f) => f.path);
// No folder of these is later than the run, unless a test gives another time.
const thing = (fetcher, options) => check(fetcher, { target: THING, mode: 'json', now: '2099-01-01T00:00:00Z', ...options });

test('a linked Catalog that a full listing does not have and that could not be read has listed false', async () => {
  for (const [dead, broken] of [[DEAD, []], [[], ['year=2026/month=12']], [[], ['year=2026']], [['year=2027'], ['year=2025', 'year=2026/month=12']]]) {
    const store = catalogs(dead, broken);
    const paths = [...dead, ...broken].map((folder) => `${folder}/catalog.json`).sort();
    for (const maxMonths of [undefined, 2, 9]) {
      for (const status of [403, 503]) {
        const report = await thing(missingAs(store, status), { maxMonths });
        const name = `${paths} ${maxMonths} ${status}`;
        const second = maxMonths ? dead.map((folder) => `CRL-008 ${folder}/catalog.json`) : [];
        assert.deepEqual([failed(report), marked(report)], [paths, [...paths.map((path) => `CRL-001 ${path}`), ...second]], name);
        assert.deepEqual(failed(report, 'OST-CRL-008').map((path) => `CRL-008 ${path}`), second, name);
        // A year after the extent is a fault of its own, OST-COL-001.
        assert.deepEqual([report.listing, report.result, report.complete], [true, dead.includes('year=2027') ? 'fail' : 'incomplete', false], name);
      }
      const gone = await thing(missingAs(store, 404), { maxMonths });
      assert.deepEqual([marked(gone), failed(gone, 'OST-LNK-001')], [[], paths], `${paths} ${maxMonths}`);
    }
  }
});

test('a linked Catalog of each Thing in a store has listed false on both of its findings', async (t) => {
  // The path of a finding begins with the folder of the Thing, so the rule about the Catalog has to be found by that path.
  const store = new Copy(t);
  for (const folder of [EPAPER, CORES3]) store.json(`${folder}/collection.json`, (d) => { d.links.push(child('./year=2027/catalog.json')); });
  const paths = [EPAPER, CORES3].map((folder) => `${folder}/year=2027/catalog.json`).sort();
  const report = await check(missingAs(store, 403), { mode: 'json', maxMonths: 1, now: '2099-01-01T00:00:00Z' });
  assert.deepEqual([marked(report), report.listing], [both(paths), true]);
});

test('a Catalog that is listed and gives no answer has no such field', async () => {
  const store = catalogs();
  for (const maxMonths of [undefined, 2]) {
    for (const folder of ['year=2026', 'year=2026/month=12', 'year=2025/month=05']) {
      for (const status of [403, 503]) {
        const fetcher = missingAs(store, 403);
        const report = await thing((href, options) => (href.endsWith(`${EPAPER}/${folder}/catalog.json`) ? new Response('', { status }) : fetcher(href, options)), { maxMonths });
        assert.ok(failed(report).includes(`${folder}/catalog.json`));
        assert.ok(!marked(report).some((name) => name.endsWith(` ${folder}/catalog.json`)), `${folder} ${maxMonths}`);
        assert.ok(marked(report).includes('CRL-001 year=2027/catalog.json'));
      }
    }
  }
});

test('a Catalog that no document links has no such field', async () => {
  // The year has File Items, and the Collection does not link it. Its month is linked only by a Catalog that is gone.
  const store = catalogs([], ['year=2026', 'year=2026/month=12']);
  store.json('collection.json', (d) => { d.links = d.links.filter((l) => !l.href.includes('year=2026')); });
  for (const maxMonths of [undefined, 2]) {
    const report = await thing(missingAs(store, 403), { maxMonths });
    assert.deepEqual([failed(report), marked(report)], [['year=2026/catalog.json', 'year=2026/month=12/catalog.json'], []], String(maxMonths));
  }
});

test('a month Catalog that its year does not link has no such field', async () => {
  // The Catalog of the year is listed and read. The month has File Items, so its Catalog is asked for.
  const store = catalogs([], ['year=2026/month=12']);
  store.json('year=2026/catalog.json', (d) => { d.links = d.links.filter((l) => !l.href.includes('month=12')); });
  for (const maxMonths of [undefined, 2]) {
    const report = await thing(missingAs(store, 403), { maxMonths });
    assert.deepEqual([failed(report), marked(report), report.listing], [['year=2026/month=12/catalog.json'], [], true], String(maxMonths));
  }
});

test('a File Item that a newer month Catalog links has no such field, nor has its data file', async () => {
  const month = 'year=2026/month=12';
  const stem = `${month}/day=23/data_0015`;
  // What of the two files the listing has.
  for (const ends of [[], ['parquet']]) {
    for (const isNewer of [true, false]) {
      const store = new Months([month], 2);
      const late = store.read(`${EPAPER}/${month}/catalog.json`);
      if (isNewer) store.remove(`${month}/catalog.json`);
      for (const end of ['json', 'parquet']) if (!ends.includes(end)) store.remove(`${stem}.${end}`);
      const fetcher = missingAs(store, 403);
      for (const mode of ['json', 'header', 'deep']) {
        for (const options of [{}, { maxMonths: 1 }, { maxFiles: 1 }]) {
          const report = await thing((href, given) => {
            if (href.endsWith(`${month}/catalog.json`)) return new Response(late);
            return href.includes(stem) ? new Response('', { status: 503 }) : fetcher(href, given);
          }, { mode, ...options });
          const name = `${ends} ${isNewer} ${mode} ${JSON.stringify(options)}`;
          assert.ok(failed(report).includes(`${stem}.json`) && report.listing, name);
          const wanted = ['json', 'parquet'].filter((end) => !ends.includes(end)).map((end) => `CRL-001 ${stem}.${end}`);
          assert.deepEqual(marked(report), isNewer ? [] : wanted, name);
        }
      }
    }
  }
});

test('a File Item that a newer month Catalog links when it is read again has no such field', async () => {
  const month = 'year=2026/month=12';
  const [first, second] = ['0000', '0015'].map((time) => `${month}/day=23/data_${time}.json`);
  for (const isNewer of [true, false]) {
    const store = new Months([month], 2);
    const [catalog, item] = [`${month}/catalog.json`, first].map((path) => store.read(`${EPAPER}/${path}`));
    const none = JSON.parse(catalog);
    none.links = none.links.filter((l) => l.rel !== 'item');
    // The listing has the two data files only. One File Item comes, and the Catalog then links both.
    store.remove(first);
    store.remove(second);
    if (isNewer) store.remove(`${month}/catalog.json`);
    const fetcher = missingAs(store, 403);
    let reads = 0;
    const report = await thing((href, options) => {
      if (href.endsWith(first)) return new Response(item);
      if (!href.endsWith(`${month}/catalog.json`)) return fetcher(href, options);
      reads += 1;
      return new Response(reads === 1 ? JSON.stringify(none) : catalog);
    }, { mode: 'header' });
    assert.deepEqual([reads, failed(report), report.listing], [2, [second], true]);
    assert.deepEqual(marked(report), isNewer ? [] : [`CRL-001 ${second}`]);
  }
});

test('the first unread File Item of a newer month Catalog has no such field', async (t) => {
  const store = damaged(t, 30);
  const late = store.read(`${MONTH}/catalog.json`);
  store.remove(`${MONTH}/catalog.json`);
  for (const maxMonths of MONTHS) {
    const fetcher = missingAs(store, 403);
    const report = await check((href, options) => (href.endsWith(`${MONTH}/catalog.json`) ? new Response(late) : fetcher(href, options)), { maxMonths });
    assert.ok(failed(report, 'OST-CRL-008').some((path) => path.includes('/day=22/')));
    // The lost File Item of a listed data file is linked by it too, so nothing here is known to be stale.
    assert.deepEqual(marked(report), [], String(maxMonths));
  }
});

test('a Catalog without a full listing of the Thing has no such field', async () => {
  const store = catalogs(DEAD, ['year=2026/month=12']);
  store.set('year=2026/foo/notes.txt', 'x');
  const part = (end, status = 500) => (href) => (isListing(href) && prefixOf(href).endsWith(end) ? new Response('', { status }) : undefined);
  const cases = [['off', { list: false }], ['refused', {}, part('', 403)], ['failed', {}, part('')], ['a limit', { limits: { listNames: 3 } }]];
  for (const maxMonths of [undefined, 2]) {
    const more = maxMonths ? ['year=2026/', 'year=2026/month=12/', 'year=2025/', 'year=2025/month=05/', 'year=2026/foo/'].map((end) => [end, {}, part(end)]) : [];
    for (const [name, options, own = () => undefined] of [...cases, ...more]) {
      const fetcher = missingAs(store, 403);
      const report = await thing((href, given) => own(href) ?? fetcher(href, given), { maxMonths, ...options });
      assert.ok(failed(report).some((path) => path.endsWith('catalog.json')), `${name} ${maxMonths}`);
      assert.deepEqual([marked(report), report.listing], [[], false], `${name} ${maxMonths}`);
    }
  }
});

test('a year whose link came during the run has no such field', async () => {
  // The listing is older than the link, so it does not show that the link is stale. years is how many come.
  for (const [years, maxMonths] of [[1, undefined], [1, 2], [30, 2]]) {
    for (const hasFile of [false, true]) {
      const store = catalogs(['year=2024']);
      if (hasFile) store.set('year=2027/month=01/day=23/data_0000.json', 'x');
      const fetcher = missingAs(store, 403);
      let isLinked = false;
      const report = await thing((href, options) => {
        if (isListing(href) && !isLinked) {
          isLinked = true;
          store.json('collection.json', (d) => { for (let i = 0; i < years; i += 1) d.links.push(child(`./year=${2027 + i}/catalog.json`)); });
        }
        return fetcher(href, options);
      }, { maxMonths });
      const late = [...failed(report), ...failed(report, 'OST-CRL-008')].filter((path) => /^year=20[2-5]\d\/catalog/.test(path) && path > 'year=2027');
      assert.ok(late.length >= Math.min(years, 20), `${years} ${maxMonths} ${hasFile}`);
      assert.ok(!marked(report).some((name) => late.some((path) => name.endsWith(` ${path}`))), `${years} ${maxMonths} ${hasFile} ${marked(report)}`);
    }
  }
});

test('a year whose link went away during the run has no such field', async () => {
  for (const maxMonths of [undefined, 2]) {
    const store = catalogs([], ['year=2026']);
    const fetcher = missingAs(store, 403);
    const report = await thing((href, options) => {
      if (isListing(href)) store.json('collection.json', (d) => { d.links = d.links.filter((l) => !l.href.includes('year=2026')); });
      return fetcher(href, options);
    }, { maxMonths });
    assert.deepEqual([failed(report), marked(report), report.listing], [['year=2026/catalog.json'], [], true], String(maxMonths));
  }
});

// With maxFiles what starts after the margin is not opened. A link to such a folder that is not there is still asked for.
const LATER = { now: '2026-06-01T00:00:00Z' };

test('a linked Catalog of a later folder has the field like any other', async () => {
  const store = catalogs();
  store.json('year=2025/month=05/catalog.json', (d) => { d.links.push(link('./day=31/data_0000.json')); });
  const paths = DEAD.map((folder) => `${folder}/catalog.json`);
  for (const maxFiles of [1, 5]) {
    // The year 2026 is a later folder that is there, so nothing looks into it.
    const now = '2025-01-01T00:00:00Z';
    assert.deepEqual(marked(await thing(missingAs(store, 403), { maxFiles, now })), both(['year=2027/catalog.json']), String(maxFiles));
    for (const maxMonths of [undefined, 2]) {
      const report = await thing(missingAs(store, 403), { ...LATER, maxFiles, maxMonths });
      assert.deepEqual(marked(report).filter((name) => name.endsWith('catalog.json')), both(paths), `${maxFiles} ${maxMonths}`);
      // Without a listing a link is all there is.
      const blind = await thing(missingAs(store, 403), { ...LATER, maxFiles, maxMonths, list: false });
      assert.ok(failed(blind).includes('year=2027/catalog.json'));
      assert.deepEqual(marked(blind), []);
    }
  }
});

test('a dead link to a later File Item has the field when its month was listed', async () => {
  const store = catalogs([]);
  store.json('year=2026/month=12/catalog.json', (d) => { d.links.push(link('./day=30/data_0000.json')); });
  for (const options of [{ maxFiles: 1 }, { maxMonths: 1 }]) {
    const at = { ...options, now: '2026-12-24T00:00:00Z' };
    assert.deepEqual(marked(await thing(missingAs(store, 403), at)), ['CRL-001 year=2026/month=12/day=30/data_0000.json']);
    const blind = await thing(missingAs(store, 403), { ...at, list: false });
    assert.deepEqual([failed(blind), marked(blind)], [['year=2026/month=12/day=30/data_0000.json'], []]);
  }
});

test('a later year or month whose link came during the run has no such field', async () => {
  for (const maxMonths of [undefined, 2]) {
    // The year 2028 is linked when the listing is there, and 2027 was linked before it.
    const store = catalogs(['year=2027']);
    const fetcher = missingAs(store, 403);
    let isLinked = false;
    const report = await thing((href, options) => {
      if (isListing(href) && !isLinked) {
        isLinked = true;
        store.json('collection.json', (d) => { d.links.push(child('./year=2028/catalog.json')); });
      }
      return fetcher(href, options);
    }, { ...LATER, maxFiles: 1, maxMonths });
    assert.deepEqual([failed(report), marked(report)], [['year=2027/catalog.json', 'year=2028/catalog.json'], both(['year=2027/catalog.json'])], String(maxMonths));
    // The Catalog of 2026 came after the listing, and so did its link to a month.
    const half = catalogs(['year=2026/month=11']);
    const late = half.read(`${EPAPER}/year=2026/catalog.json`);
    half.remove('year=2026/catalog.json');
    const other = missingAs(half, 403);
    const second = await thing((href, options) => (href.endsWith('year=2026/catalog.json') ? new Response(late) : other(href, options)), { ...LATER, maxFiles: 1, maxMonths });
    assert.deepEqual([failed(second), marked(second)], [['year=2026/month=11/catalog.json'], []], String(maxMonths));
  }
});

test('the first of the Catalogs that were not read has listed false', async () => {
  const store = catalogs(Array.from({ length: 30 }, (_, i) => `year=${2027 + i}`));
  const all = await thing(missingAs(store, 403));
  assert.deepEqual([marked(all).length, failed(all).length, failed(all, 'OST-CRL-008')], [30, 30, []]);
  const newest = await thing(missingAs(store, 403), { maxMonths: 2 });
  // The 20 that were read have two each.
  assert.deepEqual([marked(newest).length, failed(newest).length, failed(newest, 'OST-CRL-008').length], [41, 20, 21]);
  assert.ok(marked(newest).includes('CRL-008 year=2036/catalog.json'));
});

test('a Catalog that came after the listing or is over a limit of the tool has no such field', async () => {
  const store = catalogs(['year=2027']);
  const late = store.read(`${EPAPER}/year=2026/catalog.json`);
  for (const maxMonths of [undefined, 2]) {
    for (const body of [late, 'x'.repeat(LIMITS.jsonBytes + 1), '{', '{"type":"Collection"}']) {
      const fetcher = missingAs(store, 403);
      const report = await thing((href, options) => (href.endsWith('year=2027/catalog.json') ? new Response(body) : fetcher(href, options)), { maxMonths });
      // The late one links a month too, and that link is as new.
      assert.deepEqual(failed(report).filter((path) => path.endsWith('catalog.json')), body === late && !maxMonths ? ['year=2027/month=12/catalog.json'] : []);
      assert.deepEqual(marked(report), [], `${maxMonths} ${body.length}`);
    }
  }
  // The same when the folder of the year is listed and its Catalog is not.
  const half = catalogs([], ['year=2026']);
  const doc = JSON.parse(late);
  doc.links.push(child('./month=10/catalog.json'));
  half.remove('year=2026/month=12/catalog.json');
  for (const maxMonths of [undefined, 2]) {
    const fetcher = missingAs(half, 403);
    const report = await thing((href, options) => (href.endsWith('year=2026/catalog.json') ? new Response(JSON.stringify(doc)) : fetcher(href, options)), { maxMonths });
    assert.deepEqual(failed(report).filter((path) => path.endsWith('catalog.json')), ['year=2026/month=10/catalog.json', 'year=2026/month=12/catalog.json']);
    assert.deepEqual(marked(report).filter((name) => name.endsWith('catalog.json')), [], String(maxMonths));
  }
});

test('the field changes no count, no order and no limit of the report', () => {
  const make = (facts) => {
    const report = new Report();
    for (let i = 1100; i > 0; i -= 1) {
      report.add('CRL-001', `x/${i}`, 'one', facts);
      report.add('CRL-001', `x/${i}`, 'two');
    }
    return report.finish({});
  };
  const plain = make();
  const field = make({ isUnlisted: () => true });
  assert.ok(field.findings.every((f) => f.listed === false && f.message === 'one'));
  assert.deepEqual({ ...field, findings: field.findings.map(({ listed, ...rest }) => rest) }, plain);
  assert.deepEqual(make({ isUnlisted: () => false }), plain);
});

test('the schema of the report allows no other value than false', async (t) => {
  const report = await check(missingAs(damaged(t), 403));
  const finding = report.findings.find((f) => f.listed === false);
  for (const value of [true, null, 'false']) assert.equal(fits({ ...report, findings: [{ ...finding, listed: value }] }), false, String(value));
});
