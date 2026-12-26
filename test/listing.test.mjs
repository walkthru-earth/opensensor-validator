// What a long listing keeps in memory, and links that are newer than the listing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { LIMITS } from '../src/core/http.mjs';
import { listMonth, listThing } from '../src/core/listing.mjs';
import { validate } from '../src/index.mjs';
import { Months, monthsBack, run } from './months.mjs';
import { EPAPER, Copy, DAY, FILE, MONTH } from './store.mjs';
import { BASE, limits, newRules, server } from './web.mjs';

test('the names of a listing do not keep its pages in memory', async () => {
  setFlagsFromString('--expose_gc');
  const gc = runInNewContext('gc');
  const used = () => {
    gc();
    const { heapUsed, external } = process.memoryUsage();
    return heapUsed + external;
  };
  const PAGES = 60;
  const month = 'year=2026/month=12/';
  for (const [name, letter, list] of [['Thing', 'x', listThing], ['month', 'x', (store, place) => listMonth(store, place, month)], ['Thing, wide letters', '\u0639', listThing]]) {
    let page = 0;
    let most = 0;
    const before = used();
    // One name on each page, and the rest of the page is of no use.
    const filler = letter.repeat(900_000);
    const store = {
      budget: { limits: LIMITS },
      request: async () => {
        page += 1;
        if (page % 10 === 0) most = Math.max(most, used() - before);
        const more = page < PAGES;
        return { bytes: new TextEncoder().encode(`<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${page}</NextContinuationToken>` : ''}<Owner>${filler}</Owner><Contents><Key>a/${month}day=23/data_0000_${page + 10}.json</Key><Size>1</Size></Contents></ListBucketResult>`) };
      },
    };
    const found = [...await list(store, { bucketUrl: 'https://example.org/b', folder: 'a/' })];
    assert.equal(found.length, PAGES, name);
    assert.ok(most < 25e6, `${name}, ${Math.round(most / 1e6)} MB for ${PAGES} names`);
  }
});

const make = () => new Months(monthsBack('2026-12', 2));
const link = (rel, href) => ({ rel, href, type: rel === 'item' ? 'application/geo+json' : 'application/json', title: 'x' });

test('a File Item that is newer than the listing is not said to be missing', async () => {
  for (const maxMonths of [undefined, 1]) {
    const store = make();
    const [month] = store.months;
    const late = store.read(`${EPAPER}/${month}/day=23/data_0000.json`).toString().replaceAll('data_0000', 'data_0015').replaceAll('T00:00:', 'T00:15:').replaceAll('T00:14:', 'T00:29:');
    const special = (url) => {
      // The Catalog is the first thing that is read after the listing and names the new Item.
      if (url.pathname.endsWith(`${month}/catalog.json`) && !store.files().includes(`${EPAPER}/${month}/day=23/data_0015.json`)) {
        store.set(`${month}/day=23/data_0015.json`, late);
        store.json(`${month}/catalog.json`, (d) => { d.links.push(link('item', './day=23/data_0015.json')); });
      }
      return undefined;
    };
    const { rules, report, asked } = await run(store, { mode: 'json', maxMonths, special });
    assert.deepEqual(rules, maxMonths ? ['CRL-012'] : [], String(maxMonths));
    assert.equal(report.result, 'pass');
    assert.equal(asked.filter((path) => path.endsWith('data_0015.json')).length, 1);
  }
});

test('a month Catalog that is newer than the listing is not said to be missing', async () => {
  const store = make();
  const next = new Months(['year=2026/month=12', 'year=2026/month=11', 'year=2026/month=10']);
  const old = new Months(['year=2026/month=11', 'year=2026/month=10']);
  const special = (url) => {
    if (url.pathname.endsWith('/year=2026/catalog.json')) for (const path of next.files()) old.set(path.slice(EPAPER.length + 1), next.read(path));
    return undefined;
  };
  assert.deepEqual((await run(old, { mode: 'json', maxMonths: 1, special })).rules, ['CRL-012']);
  // One that is really gone stays an error.
  store.remove(store.months[0]);
  const { rules, report } = await run(store, { mode: 'json', maxMonths: 1 });
  assert.deepEqual([rules, report.result], [['LNK-001'], 'fail']);
});

test('the read before a missing document can fail, and then nobody knows', async (t) => {
  const store = new Copy(t);
  store.remove(`${FILE}.json`);
  store.remove(`${FILE}.parquet`);
  for (const maxMonths of [undefined, 1]) {
    const special = (url) => (url.pathname.endsWith('data_0315.json') ? new Response('', { status: 503 }) : undefined);
    const report = await validate(BASE, { maxMonths, limits, fetcher: server(store, { special }).fetcher });
    assert.deepEqual([newRules(report), report.result], [['CRL-001'], 'incomplete']);
    const gone = await validate(BASE, { maxMonths, limits, fetcher: server(store).fetcher });
    assert.deepEqual([newRules(gone), gone.result], [['LNK-001'], 'fail']);
  }
});

test('very many missing documents cost 20 reads and are all named', async (t) => {
  const store = new Copy(t);
  store.json(`${MONTH}/catalog.json`, (d) => { for (let i = 0; i < 9000; i += 1) d.links.push(link('item', `./day=${String(i % 100).padStart(2, '0')}/data_0000_${String(2 + (i % 90)).padStart(2, '0')}.json`)); });
  const isOld = (href) => /data_0000_\d\d\.json$/.test(href);
  for (const maxMonths of [undefined, 1]) {
    const { fetcher, seen } = server(store);
    const report = await validate(BASE, { mode: 'json', maxMonths, limits, fetcher });
    assert.equal(seen.filter(({ href }) => isOld(href)).length, 20);
    assert.equal(report.summary.by_rule['OST-LNK-001'], 900);
    assert.equal(report.result, 'fail');
    // When some of the first ones are there after all, the listing is behind, and it proves nothing about the others.
    const good = store.read(`${DAY}/data_0300_02.json`);
    const late = await validate(BASE, { mode: 'json', maxMonths, limits, fetcher: server(store, { special: (url) => (isOld(url.pathname) && !/day=23/.test(url.pathname) ? new Response(good) : undefined) }).fetcher });
    assert.equal(late.summary.by_rule['OST-LNK-001'], undefined);
    assert.equal(late.complete, false);
    assert.match(late.findings.find((f) => f.rule === 'OST-CRL-008').message, /880 linked documents/);
    // When none of them can be read, nothing is said about the others either.
    const busy = await validate(BASE, { mode: 'json', maxMonths, limits: { ...limits, tries: 1 }, fetcher: server(store, { special: (url) => (isOld(url.pathname) ? new Response('', { status: 503 }) : undefined) }).fetcher });
    assert.deepEqual([newRules(busy), busy.result], [['CRL-001', 'CRL-008'], 'incomplete']);
    // One that is there and broken shows that the listing is behind too.
    const broken = await validate(BASE, { mode: 'json', maxMonths, limits, fetcher: server(store, { special: (url) => (/day=01\/data_0000/.test(url.pathname) ? new Response('{') : undefined) }).fetcher });
    assert.ok(newRules(broken).includes('CRL-008') && newRules(broken).includes('DOC-001'));
    // One that is there and one that is gone. The one is a fault, and the others stay unknown.
    const mixed = await validate(BASE, { mode: 'json', maxMonths, limits, fetcher: server(store, { special: (url) => (/day=0[1-9]\/data_0000/.test(url.pathname) ? new Response(good) : undefined) }).fetcher });
    assert.ok(mixed.summary.by_rule['OST-LNK-001'] > 0 && mixed.summary.by_rule['OST-LNK-001'] < 20);
    assert.ok(newRules(mixed).includes('CRL-008'));
  }
});
