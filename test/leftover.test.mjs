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
