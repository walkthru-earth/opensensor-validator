// What a long listing keeps in memory, and links that are newer than the listing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { LIMITS } from '../src/core/http.mjs';
import { isSameFolder, listMonth, listThing, listingOf, placeIn } from '../src/core/listing.mjs';
import { validate } from '../src/index.mjs';
import { Months, monthsBack, run } from './months.mjs';
import { CORES3, EPAPER, Copy, DAY, FILE, MONTH, spec } from './store.mjs';
import { BASE, HOST, PREFIX, limits, newRules, server } from './web.mjs';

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
        store.set(`${month}/day=23/data_0015.parquet`, 'x');
        store.json('collection.json', (d) => { d.updated = JSON.parse(late).properties.end_datetime; });
        store.json(`${month}/catalog.json`, (d) => { d.links.push(link('item', './day=23/data_0015.json')); });
      }
      return undefined;
    };
    const { rules, report, asked } = await run(store, { mode: 'json', maxMonths, special });
    assert.deepEqual(rules, maxMonths ? ['CRL-012'] : [], String(maxMonths));
    assert.equal(report.result, 'pass');
    assert.equal(report.counts.items, maxMonths ? 2 : 3);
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
  // Its files were not listed and so not looked at, which the run says.
  const late = await run(old, { mode: 'json', maxMonths: 1, special });
  assert.deepEqual([late.rules, late.report.result], [['CRL-008', 'CRL-012'], 'incomplete']);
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
    // The second one is about its data file.
    assert.deepEqual([newRules(report), report.result], [['CRL-001', 'CRL-008'], 'incomplete']);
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
    const broken = await validate(BASE, { mode: 'json', maxMonths, limits, fetcher: server(store, { special: (url) => (/day=99\/data_0000/.test(url.pathname) ? new Response('{') : undefined) }).fetcher });
    assert.ok(newRules(broken).includes('CRL-008') && newRules(broken).includes('DOC-001'));
    // One that is there and one that is gone. The one is a fault, and the others stay unknown.
    const mixed = await validate(BASE, { mode: 'json', maxMonths, limits, fetcher: server(store, { special: (url) => (/day=9[0-8]\/data_0000/.test(url.pathname) ? new Response(good) : undefined) }).fetcher });
    assert.ok(mixed.summary.by_rule['OST-LNK-001'] > 0 && mixed.summary.by_rule['OST-LNK-001'] < 20);
    assert.ok(newRules(mixed).includes('CRL-008'));
  }
});

// A listing without some of the objects, such as one from before they were written.
const hiding = (store, hidden) => {
  const old = { files: () => store.files().filter((path) => !hidden.test(path)), read: (path) => store.read(path) };
  const [now, before] = [server(store, { pageSize: 1000 }), server(old, { pageSize: 1000 })];
  return { seen: now.seen, fetcher: (href, options) => (new URL(href).searchParams.has('list-type') ? before : now).fetcher(href, options) };
};
const check = (store, hidden, options) => validate(BASE, { limits, fetcher: hiding(store, hidden).fetcher, ...options });

test('the data file of a File Item that the listing does not have is checked like any other', async (t) => {
  const good = new Copy(t);
  const broken = new Copy(t);
  broken.write(`${FILE}.parquet`, 'broken');
  const alone = new Copy(t);
  alone.remove(`${FILE}.parquet`);
  for (const maxMonths of [undefined, 3]) {
    for (const mode of ['json', 'header', 'deep']) {
      const full = await validate(BASE, { mode, maxMonths, limits, fetcher: server(good).fetcher });
      const late = await check(good, /data_0315/, { mode, maxMonths });
      assert.deepEqual([late.result, late.complete, late.counts, late.summary.by_rule], [full.result, true, full.counts, full.summary.by_rule], `${mode} ${maxMonths}`);
      if (mode !== 'json') assert.deepEqual([(await check(broken, /data_0315/, { mode, maxMonths }))].map((x) => [x.result, newRules(x)]), [['fail', ['PQT-001']]]);
      const missing = await check(alone, /data_0315/, { mode, maxMonths });
      assert.deepEqual([missing.result, newRules(missing)], ['fail', ['PAR-001']], mode);
      assert.equal(missing.findings.find((f) => f.rule === 'OST-PAR-001').path, `${FILE}.json`);
    }
  }
});

test('a newest month that the listing does not have is never a pass', async () => {
  const store = new Months(monthsBack('2026-12', 3));
  const [newest] = store.months;
  store.set(`${newest}/day=23/data_0000.json`, '{');
  store.set(`${newest}/day=23/data_0000.parquet`, 'broken');
  const report = await validate(`${BASE}${EPAPER}/`, { mode: 'json', maxMonths: 3, limits, fetcher: hiding(store, /month=12/).fetcher });
  assert.deepEqual([report.result, report.complete, newRules(report)], ['incomplete', false, ['CRL-008']]);
  assert.equal(report.findings.find((f) => f.rule === 'OST-CRL-008').path, `${newest}/catalog.json`);
  // A broken Catalog is there too.
  store.set(`${newest}/catalog.json`, '{');
  const worse = await validate(`${BASE}${EPAPER}/`, { mode: 'json', maxMonths: 3, limits, fetcher: hiding(store, /month=12/).fetcher });
  assert.deepEqual([worse.complete, newRules(worse)], [false, ['CRL-008', 'DOC-001']]);
});

test('a year that the Collection links during the run is never skipped in silence', async () => {
  const store = make();
  const next = new Months(['year=2027/month=01', ...store.months]);
  for (const [nth, maxMonths] of [[0, 1], [1, 2]]) {
    const now = make();
    const special = (url) => {
      if (url.searchParams.get('prefix')?.endsWith(`${now.months[nth]}/`)) for (const path of next.files()) now.set(path.slice(EPAPER.length + 1), next.read(path));
      return undefined;
    };
    const { report } = await run(now, { mode: 'json', maxMonths, special });
    assert.deepEqual([report.result, report.findings.find((f) => f.rule === 'OST-CRL-008')?.path], ['incomplete', 'year=2027/catalog.json'], String(nth));
  }
});

test('a File Item that comes after its data file was listed is found', async (t) => {
  const store = new Copy(t);
  for (const linked of [true, false]) {
    if (!linked) store.json(`${MONTH}/catalog.json`, (d) => { d.links = d.links.filter((l) => !l.href.includes('data_0315')); });
    for (const maxMonths of [undefined, 1]) {
      for (const mode of ['header', 'deep']) {
        const report = await check(store, /data_0315\.json/, { mode, maxMonths });
        assert.deepEqual([report.result, newRules(report), report.counts.items, report.counts.data_files], [linked ? 'pass' : 'fail', linked ? [] : ['LNK-002'], 4, 4], `${linked} ${maxMonths} ${mode}`);
      }
    }
  }
  store.json(`${MONTH}/catalog.json`, (d) => { d.links.push(link('item', './day=23/data_0315.json')); });
  const json = await check(store, /data_0315\.json/, { mode: 'json', maxMonths: 1 });
  assert.deepEqual([json.result, json.counts.items], ['pass', 4]);
  // A fault of such an Item is seen, and a failed read of it says nothing about the store.
  store.json(`${FILE}.json`, (d) => { d.assets.data['file:size'] += 1; });
  for (const maxMonths of [undefined, 1]) {
    assert.deepEqual(newRules(await check(store, /data_0315\.json/, { maxMonths })), ['ITM-003']);
    const { fetcher } = hiding(store, /data_0315\.json/);
    const busy = await validate(BASE, { maxMonths, limits, fetcher: (href, options) => (href.endsWith('data_0315.json') ? new Response('', { status: 503 }) : fetcher(href, options)) });
    assert.deepEqual([newRules(busy), busy.result], [['CRL-001'], 'incomplete']);
  }
});

test('an Item that comes when its file was read as one with no Item makes the run incomplete', async (t) => {
  const store = new Copy(t);
  await store.rows(FILE, (rows) => { for (const name of ['h3_cell_id', 'location_source', 'geometry']) rows[name].fill(null); }, { item: false });
  store.key(FILE, 'geo', (d) => { delete d.columns.geometry.bbox; });
  const report = await check(store, /data_0315\.json/, { maxMonths: 1 });
  assert.equal(report.complete, false);
  assert.ok(newRules(report).includes('CRL-008'));
});

test('maxFiles holds for the files that the listing does not have', async (t) => {
  const store = new Copy(t);
  for (const maxMonths of [undefined, 1]) {
    // The newest one is checked, and an older one is left out and counted.
    const newest = await check(store, /data_0315/, { mode: 'json', maxFiles: 1, maxMonths });
    assert.equal(newest.counts.items, 3);
    const older = await check(store, /data_0300\./, { mode: 'json', maxFiles: 2, maxMonths });
    assert.deepEqual([older.counts.items, older.partial, older.result], [3, true, 'pass']);
    assert.match(older.findings.find((f) => f.rule === 'OST-CRL-003').message, /newest 2 of 3 files/);
  }
});

test('the reads of missing documents come after the data files', async () => {
  for (const maxMonths of [undefined, 1]) {
    const store = new Months(monthsBack('2026-12', 1), 30);
    store.json('year=2026/month=12/catalog.json', (d) => { for (let i = 2; i < 32; i += 1) d.links.push(link('item', `./day=22/data_0000_${String(i).padStart(2, '0')}.json`)); });
    const { fetcher } = server(store, { pageSize: 1000 });
    const slow = async (href, options) => {
      if (href.includes('day=22')) await new Promise((done) => { setTimeout(done, 1600); });
      return fetcher(href, options);
    };
    const report = await validate(`${BASE}${EPAPER}/`, { mode: 'json', maxMonths, maxFiles: 5, limits: { ...limits, totalMs: 1500 }, fetcher: slow });
    assert.equal(report.counts.items, 5);
    assert.equal(report.result === 'pass', false);
  }
});

test('every name of a page counts for the limit of names', async () => {
  const names = Array.from({ length: 50 }, (_, i) => `<Contents><Key>other/${i}</Key></Contents>`).join('');
  const store = { budget: { limits: { ...LIMITS, listNames: 40 } }, request: async () => ({ bytes: new TextEncoder().encode(`<ListBucketResult><IsTruncated>false</IsTruncated>${names}</ListBucketResult>`) }) };
  await assert.rejects(listThing(store, { bucketUrl: 'https://example.org/b', folder: 'a/' }), /more than 40 names/);
});

test('a late File Item that cannot be used and has no data file makes the run incomplete', async (t) => {
  const alone = new Copy(t);
  alone.remove(`${FILE}.parquet`);
  for (const maxMonths of [undefined, 1]) {
    for (const mode of ['json', 'header']) {
      const { fetcher } = hiding(alone, /data_0315/);
      const busy = await validate(BASE, { mode, maxMonths, limits: { ...limits, tries: 1 }, fetcher: (href, options) => (href.endsWith('data_0315.json') ? new Response('', { status: 503 }) : fetcher(href, options)) });
      // Nobody knows whether there is such an Item, so the missing file is no fault.
      assert.deepEqual([newRules(busy), busy.result], [['CRL-001', 'CRL-008'], 'incomplete'], `${mode} ${maxMonths}`);
    }
  }
  // One that is broken is a fault, and its data file was not found.
  alone.write(`${FILE}.json`, '{');
  const whole = new Copy(t);
  whole.write(`${FILE}.json`, '{');
  for (const maxMonths of [undefined, 1]) {
    for (const mode of ['json', 'header', 'deep']) {
      const broken = await check(alone, /data_0315/, { mode, maxMonths });
      assert.deepEqual([newRules(broken), broken.result, broken.complete], [['CRL-008', 'DOC-001'], 'fail', false], `${mode} ${maxMonths}`);
      assert.equal(broken.findings.find((f) => f.rule === 'OST-CRL-008').path, `${FILE}.parquet`);
      // With its data file there is nothing that was not found.
      const found = await check(whole, /data_0315/, { mode, maxMonths });
      assert.deepEqual([newRules(found), found.result, found.complete], [['DOC-001'], 'fail', true], `${mode} ${maxMonths}`);
    }
  }
});

test('the files are compared again with a late one, and with the Collection of that time', async (t) => {
  const store = new Copy(t);
  const path = `${DAY.split('/')[0]}/collection.json`;
  const newest = store.read(path);
  for (const maxMonths of [undefined, 1]) {
    // The board writes its Collection just after the first reads of it, so an older one does not cover the late file.
    const { fetcher } = hiding(store, /data_0315/);
    let late = false;
    const old = JSON.parse(newest);
    old.updated = JSON.parse(store.read(`${DAY}/data_0300_02.json`)).properties.end_datetime;
    const report = await validate(BASE, { mode: 'json', maxMonths, limits, fetcher: (href, options) => {
      if (href.endsWith('data_0315.json')) late = true;
      return href.endsWith(path) && !late ? new Response(JSON.stringify(old)) : fetcher(href, options);
    } });
    assert.deepEqual([newRules(report), report.result], [[], 'pass'], String(maxMonths));
    // One that stays behind is a fault.
    const behind = await validate(BASE, { mode: 'json', maxMonths, limits, fetcher: (href, options) => (href.endsWith(path) ? new Response(JSON.stringify(old)) : fetcher(href, options)) });
    assert.deepEqual(newRules(behind), ['COL-003'], String(maxMonths));
  }
});

test('the links of a File Item that comes after its data file was listed are checked', async (t) => {
  // The host writes the link after the Catalog was read for the first time.
  const store = new Copy(t);
  const before = JSON.parse(store.read(`${MONTH}/catalog.json`));
  before.links = before.links.filter((l) => !l.href.includes('data_0315'));
  const { fetcher } = hiding(store, /data_0315\.json/);
  let late = false;
  const report = await validate(BASE, { limits, fetcher: (href, options) => {
    if (href.endsWith('data_0315.json')) late = true;
    return href.endsWith(`${MONTH}/catalog.json`) && !late ? new Response(JSON.stringify(before)) : fetcher(href, options);
  } });
  assert.deepEqual([newRules(report), report.result], [[], 'pass']);
  // The Catalog goes away between its two reads.
  let reads = 0;
  const away = await validate(BASE, { limits, fetcher: (href, options) => {
    if (!href.endsWith(`${MONTH}/catalog.json`)) return fetcher(href, options);
    reads += 1;
    return reads > 1 ? new Response('', { status: 404 }) : new Response(JSON.stringify(before));
  } });
  assert.deepEqual([newRules(away), away.result], [['CRL-001'], 'incomplete']);
  // A month that no Catalog links and that had no File Item in the listing.
  const alone = new Copy(t);
  const year = MONTH.split('/').slice(0, 2).join('/');
  alone.json(`${year}/catalog.json`, (d) => { d.links = d.links.filter((l) => l.rel !== 'child'); });
  for (const maxMonths of [undefined, 1]) {
    const unlinked = await check(alone, new RegExp(`${DAY}/.*json`), { maxMonths });
    assert.notEqual(unlinked.result, 'pass', String(maxMonths));
    assert.deepEqual(newRules(unlinked), [maxMonths ? 'LNK-003' : 'CRL-008'], String(maxMonths));
  }
});

test('a File Item that was read with its data file needs no read of its own later', async () => {
  const store = new Months(monthsBack('2026-12', 1), 24);
  for (const maxMonths of [undefined, 1]) {
    const { fetcher } = hiding(store, /day=\d\d\/.*json/);
    const full = await validate(`${BASE}${EPAPER}/`, { maxMonths, limits, fetcher: server(store, { pageSize: 1000 }).fetcher });
    const report = await validate(`${BASE}${EPAPER}/`, { maxMonths, limits, fetcher });
    assert.deepEqual([report.counts, report.summary.by_rule], [full.counts, full.summary.by_rule], String(maxMonths));
  }
});

test('one File Item that came late shows that the listing is behind', async (t) => {
  // The data file of 0315 is listed. 30 other links are not, and the first 20 of them are gone.
  const store = new Copy(t);
  store.json(`${MONTH}/catalog.json`, (d) => { for (let i = 2; i < 32; i += 1) d.links.push(link('item', `./day=22/data_0000_${String(i).padStart(2, '0')}.json`)); });
  for (const maxMonths of [undefined, 1]) {
    const report = await check(store, /data_0315\.json/, { maxMonths });
    assert.equal(report.summary.by_rule['OST-LNK-001'], 20);
    assert.match(report.findings.find((f) => f.rule === 'OST-CRL-008').message, /first of 10 linked/);
  }
});

test('a Collection that is newer than the late File Item is the one for its extent and its years', async (t) => {
  const store = new Copy(t);
  const path = `${DAY.split('/')[0]}/collection.json`;
  const now = JSON.parse(store.read(path));
  const old = { ...now, updated: JSON.parse(store.read(`${DAY}/data_0300_02.json`)).properties.end_datetime };
  // A year has a link when the Collection reaches into it.
  const next = { ...now, updated: '2027-01-01T00:14:59Z', links: now.links.flatMap((l) => (l.rel === 'child' ? [l, JSON.parse(JSON.stringify(l).replaceAll('2026', '2027'))] : [l])) };
  for (const [hidden, mode] of [[/data_0315\.json/, 'header'], [/data_0315/, 'json']]) {
    for (const maxMonths of [undefined, 1]) {
      for (const [doc, rules] of [[now, []], [next, ['CRL-008']]]) {
        const { fetcher } = hiding(store, hidden);
        let late = false;
        const report = await validate(BASE, { mode, maxMonths, limits, fetcher: (href, options) => {
          if (href.endsWith('data_0315.json')) late = true;
          return href.endsWith(path) ? new Response(JSON.stringify(late ? doc : old)) : fetcher(href, options);
        } });
        assert.deepEqual([newRules(report), report.result], [rules, rules.length === 0 ? 'pass' : 'incomplete'], `${mode} ${maxMonths} ${rules}`);
      }
    }
  }
});

test('the template of a late file is compared with both Collections that were read', async (t) => {
  const store = new Copy(t);
  const path = `${DAY.split('/')[0]}/collection.json`;
  const link008 = (digest) => {
    const doc = JSON.parse(store.read(path));
    doc.links.find((l) => l.title === 'Board template')['file:checksum'] = `1220${digest}`;
    return JSON.stringify(doc);
  };
  const [old, now, other] = [store.read(path).toString(), link008('b'.repeat(64)), link008('c'.repeat(64))];
  store.key(FILE, 'opensensor', (d) => { d.template.sha256 = 'b'.repeat(64); });
  for (const hidden of [/data_0315/, /data_0315\.json/]) {
    for (const maxMonths of [undefined, 1]) {
      // before is the Collection until the late Item was read, and after is the one from then on.
      const rules = async (before, after) => {
        const { fetcher } = hiding(store, hidden);
        let late = false;
        const report = await validate(BASE, { maxMonths, limits, fetcher: (href, options) => {
          if (href.endsWith('data_0315.json')) late = true;
          return href.endsWith(path) ? new Response(late ? after : before) : fetcher(href, options);
        } });
        return [report.result, newRules(report).includes('COL-008'), report.findings.find((f) => f.rule === 'OST-COL-008')?.actual];
      };
      const name = `${hidden} ${maxMonths}`;
      // The board changed its template during the run.
      assert.deepEqual(await rules(old, now), ['pass', false, undefined], name);
      // The Collection is ahead of the files that were seen.
      assert.deepEqual(await rules(now, other), ['pass', false, undefined], name);
      // Neither one has the template of the newest file.
      assert.deepEqual(await rules(old, old), ['fail', true, JSON.parse(old).links.find((l) => l.title === 'Board template')['file:checksum'].slice(4)], name);
      assert.deepEqual(await rules(old, other), ['fail', true, 'c'.repeat(64)], name);
    }
  }
});

test('the text about a part of the files says which ones when some came late', async () => {
  const store = new Months(monthsBack('2026-12', 1), 60);
  const stems = store.files().filter((path) => /data_.*json$/.test(path)).sort();
  // 20 of the files are not in the listing, and 15 files between these and the oldest listed ones are left out.
  const hidden = new RegExp(stems.slice(40).map((path) => path.slice(path.indexOf('/day=') + 1, -5).replace('.', '\\.')).join('|'));
  for (const maxMonths of [undefined, 1]) {
    const report = await validate(`${BASE}${EPAPER}/`, { mode: 'json', maxFiles: 5, maxMonths, limits, fetcher: hiding(store, hidden).fetcher });
    assert.deepEqual([report.counts.items, report.partial, report.complete], [10, true, true]);
    assert.match(report.findings.find((f) => f.rule === 'OST-CRL-003').message, /^10 of 60 files.*, the newest 5 of the listing and 5 that it did not have$/);
  }
});

test('a new read of the Collection that fails leaves its template and its extent open', async (t) => {
  const store = new Copy(t);
  const path = `${DAY.split('/')[0]}/collection.json`;
  const old = JSON.parse(store.read(path));
  old.updated = JSON.parse(store.read(`${DAY}/data_0300_02.json`)).properties.end_datetime;
  const now = JSON.parse(store.read(path));
  now.links.find((l) => l.title === 'Board template')['file:checksum'] = `1220${'b'.repeat(64)}`;
  store.key(FILE, 'opensensor', (d) => { d.template.sha256 = 'b'.repeat(64); });
  const text = (doc) => () => new Response(JSON.stringify(doc));
  const busy = () => new Response('', { status: 503 });
  // after answers for the Collection from the read of the late Item on, and before for all reads until then.
  const check2 = async (hidden, options, after, before = text(old)) => {
    const { fetcher } = hiding(store, hidden);
    let late = false;
    const report = await validate(BASE, { limits, ...options, fetcher: (href, given) => {
      if (href.endsWith('data_0315.json')) late = true;
      return href.endsWith(path) ? (late ? after : before)() : fetcher(href, given);
    } });
    return { report, rules: newRules(report).filter((rule) => rule !== 'PQT-015') };
  };
  for (const hidden of [/data_0315/, /data_0315\.json/]) {
    for (const maxMonths of [undefined, 1]) {
      const name = `${hidden} ${maxMonths}`;
      for (const [after, rule] of [[busy, 'CRL-001'], [() => new Response('', { status: 404 }), 'CRL-001'], [() => new Response('{'), 'DOC-001']]) {
        const { report, rules } = await check2(hidden, { maxMonths }, after);
        assert.deepEqual([rules, report.complete], [[rule, 'CRL-008'].sort(), false], name);
        assert.equal(report.result, rule === 'DOC-001' ? 'fail' : 'incomplete', name);
        const { path: at, message } = report.findings.find((f) => f.rule === 'OST-CRL-008');
        assert.equal(at, path);
        assert.match(message, /its extent and its template were not judged/);
      }
      // With both reads the good one passes and the wrong one fails.
      assert.deepEqual((await check2(hidden, { maxMonths }, text(now))).rules, [], name);
      const wrong = await check2(hidden, { maxMonths }, text(old));
      assert.deepEqual([wrong.rules, wrong.report.result], [['COL-003', 'COL-008'], 'fail'], name);
      // Without a fault nothing is said about the two.
      const fits = await check2(hidden, { maxMonths }, busy, text(now));
      assert.deepEqual([fits.rules, fits.report.result], [['CRL-001'], 'incomplete'], name);
    }
  }
  // Json mode reads no template.
  const json = await check2(/data_0315/, { mode: 'json' }, busy);
  assert.match(json.report.findings.find((f) => f.rule === 'OST-CRL-008').message, /its extent was not judged/);
});

test('the read of the Collection after the listing can fail, and then a file can be newer than it', async (t) => {
  const store = new Copy(t);
  const path = `${DAY.split('/')[0]}/collection.json`;
  store.key(FILE, 'opensensor', (d) => { d.template.sha256 = 'b'.repeat(64); });
  for (const maxMonths of [undefined, 1]) {
    for (const status of [503, 404]) {
      let reads = 0;
      const { fetcher } = server(store);
      const report = await validate(BASE, { maxMonths, limits: { ...limits, tries: 1 }, fetcher: (href, options) => {
        if (href.endsWith(path)) reads += 1;
        return href.endsWith(path) && reads > 1 ? new Response('', { status }) : fetcher(href, options);
      } });
      assert.deepEqual([newRules(report).filter((rule) => rule !== 'PQT-015'), report.result], [['CRL-001', 'CRL-008'], 'incomplete'], `${maxMonths} ${status}`);
    }
    // Without a listing there is one read, and it is enough.
    const one = await validate(BASE, { maxMonths, list: false, limits, fetcher: server(store).fetcher });
    assert.deepEqual([newRules(one).includes('COL-008'), one.result], [true, 'fail']);
  }
});

test('the time can end in the new read of the Collection, and then nothing is said against it', async (t) => {
  const store = new Copy(t);
  const path = `${DAY.split('/')[0]}/collection.json`;
  store.key(FILE, 'opensensor', (d) => { d.template.sha256 = 'b'.repeat(64); });
  for (const maxMonths of [undefined, 1]) {
    const { fetcher } = hiding(store, /data_0315\.json/);
    let late = false;
    let reads = 0;
    // The clock jumps past the end of the run in that read, so a slow machine cannot end it sooner.
    const { now } = Date;
    const clock = t.mock.method(Date, 'now', () => now() + (reads > 0 ? LIMITS.totalMs : 0));
    const report = await validate(BASE, { maxMonths, limits: { ...limits, totalMs: LIMITS.totalMs }, fetcher: (href, options) => {
      if (href.endsWith('data_0315.json')) late = true;
      if (late && href.endsWith(path)) {
        reads += 1;
        return new Response('', { status: 503 });
      }
      return fetcher(href, options);
    } });
    clock.mock.restore();
    assert.equal(reads, 1);
    assert.match(report.findings.find((f) => f.rule === 'OST-CRL-002').message, /seconds/);
    assert.equal(report.result, 'incomplete', JSON.stringify(report.summary.by_rule));
    assert.ok(!newRules(report).includes('COL-008'));
  }
});

test('each rule on the extent is left open when the last read of the Collection fails', async (t) => {
  const store = new Copy(t);
  const path = `${DAY.split('/')[0]}/collection.json`;
  const late = JSON.parse(store.read(`${FILE}.json`)).properties;
  const faults = {
    'COL-003': (d) => { d.updated = JSON.parse(store.read(`${DAY}/data_0300_02.json`)).properties.end_datetime; },
    'COL-004': (d) => { d.extent.temporal.interval[0][0] = late.start_datetime; },
    'COL-005': (d) => { d.extent.spatial.bbox[0] = [10, 10, 11, 11]; },
  };
  for (const [rule, edit] of Object.entries(faults)) {
    const doc = JSON.parse(store.read(path));
    edit(doc);
    for (const maxMonths of [undefined, 1]) {
      const read = async (last) => {
        const { fetcher } = hiding(store, /data_0315/);
        let isLate = false;
        const report = await validate(BASE, { mode: 'json', maxMonths, limits, fetcher: (href, options) => {
          if (href.endsWith('data_0315.json')) isLate = true;
          if (!href.endsWith(path)) return fetcher(href, options);
          return isLate ? last() : new Response(JSON.stringify(doc));
        } });
        return [newRules(report), report.result, report.findings.find((f) => f.rule === 'OST-CRL-008')?.message];
      };
      const name = `${rule} ${maxMonths}`;
      const [rules, result, message] = await read(() => new Response('', { status: 503 }));
      assert.deepEqual([rules, result], [['CRL-001', 'CRL-008'], 'incomplete'], name);
      assert.match(message, /its extent was not judged/, name);
      assert.deepEqual((await read(() => new Response(JSON.stringify(doc)))).slice(0, 2), [[rule], 'fail'], name);
      // Over a limit the Collection has a finding of the same rule, and that one names the limit.
      const large = await read(() => new Response(JSON.stringify({ ...doc, title: 'x'.repeat(10_001) })));
      assert.deepEqual(large.slice(0, 2), [['CRL-008'], 'incomplete'], name);
      assert.match(large[2], /a text of more than 10000 characters/, name);
    }
  }
});

// The glob holds an S3 key as it is, and an address holds the same key with escapes.
const PLATFORM = { type: 'custom-s3', platform: 'https://data.example.org', bucket: 'b' };
const placeAt = (key, path, platform = PLATFORM.platform) => listingOf(
  { base: new URL(path, 'https://data.example.org').href },
  { 'partition:glob': `s3://b/${key}/year=*/month=*/day=*/*.parquet`, 'storage:schemes': { b: { ...PLATFORM, platform } } },
  spec,
);

test('a listing is used when the glob names the folder that the address reads', () => {
  for (const [key, path] of [
    ['x/thing=1', '/b/x/thing=1/'],
    ['x/thing=1', '/b/x/thing%3D1/'],
    ['x/thing=1', '/b/x/thing%3d1/'],
    ['x/thing=1', '/b/%78/thing=1/'],
    ['x y', '/b/x y/'],
    ['x y', '/b/x%20y/'],
    ['caf\u00e9', '/b/caf\u00e9/'],
    ['caf\u00e9', '/b/caf%C3%A9/'],
    ['caf\u00e9', '/b/caf%c3%a9/'],
    ['\u{1f321}', '/b/%F0%9F%8C%A1/'],
    ['x+y', '/b/x+y/'],
    ['x+y', '/b/x%2By/'],
    ['x#y', '/b/x%23y/'],
    ['x?y', '/b/x%3Fy/'],
    ['x%23y', '/b/x%2523y/'],
    ['x%2Fy', '/b/x%252Fy/'],
    ['x%y', '/b/x%25y/'],
    ['x//y', '/b/x//y/'],
  ]) assert.deepEqual(placeAt(key, path), { bucketUrl: 'https://data.example.org/b', folder: `${key}/` }, `${key} ${path}`);
  // The platform is an address and not a key, so an escape of it is compared as it is.
  for (const [platform, path] of [['a%23c', 'a%23c'], ['a c', 'a%20c'], ['caf\u00e9', 'caf%c3%a9']]) {
    const bucketUrl = `https://data.example.org/${platform}/b`;
    assert.deepEqual(placeAt('x', `/${path}/b/x/`, bucketUrl.slice(0, -2)), { bucketUrl, folder: 'x/' }, platform);
  }
});

test('a listing is not used when the glob names another folder', () => {
  for (const [key, path, platform] of [
    ['x%23y', '/b/x%23y/'],
    ['x%3Fy', '/b/x%3Fy/'],
    ['x%2By', '/b/x%2By/'],
    ['thing%3D1', '/b/thing%3D1/'],
    ['x%20y', '/b/x%20y/'],
    ['x#y', '/b/x%2523y/'],
    ['x%2Fy', '/b/x%2Fy/'],
    ['x%2fy', '/b/x%2fy/'],
    ['x/y', '/b/x%2Fy/'],
    ['x/y', '/b/x%2fy/'],
    ['x/y', '/b%2Fx/y/'],
    ['x', '/b/x/y/'],
    ['x/y', '/b/y/'],
    ['x/y/z/1/2/3/4', '/b/x/'],
    ['x', '/c/x/'],
    // A listing of this bucket would ask for a%23c and not for a%2523c.
    ['x', '/a%2523c/b/x/', 'https://data.example.org/a%23c'],
  ]) assert.match(placeAt(key, path, platform).reason ?? '', /^the Collection names .* which is not where it was read/, `${key} ${path}`);
  for (const path of ['/b/x%/', '/b/x%zz/', '/b/x%E0%A4/', '/b%ff/x/']) {
    assert.match(placeAt('x', path).reason ?? '', /cannot be read$/, path);
  }
  // The same words when the Collection names another bucket or no S3 store.
  assert.match(placeAt('x', '/c/x%/').reason, /cannot be read$/);
  assert.match(listingOf({ base: 'https://data.example.org/b/x%/' }, {}, spec).reason, /cannot be read$/);
});

// A host with a copy of a store below each of these keys, which the Collections of the copy name in their globs.
const host = (stores, special = () => undefined) => {
  const lists = [];
  const servers = Object.entries(stores).map(([key, store]) => {
    for (const path of store.files().filter((name) => name.endsWith('/collection.json'))) {
      store.json(path, (d) => { d['partition:glob'] = d['partition:glob'].replace(PREFIX, `${key}/`); });
    }
    return [`${key}/`, server(store, { pageSize: 1000 }).fetcher];
  });
  const fetcher = async (href, options) => {
    const url = new URL(href);
    const listed = url.searchParams.get('prefix');
    if (listed !== null) lists.push(listed);
    const name = listed ?? decodeURIComponent(url.pathname).slice('/walkthru-earth/'.length);
    const own = special(name, listed !== null);
    if (own) return own;
    const [key, answer] = servers.find(([start]) => name.startsWith(start));
    if (listed === null) return answer(BASE + name.slice(key.length), options);
    url.searchParams.set('prefix', PREFIX + name.slice(key.length));
    return new Response((await (await answer(url.href, options)).text()).replaceAll(PREFIX, key));
  };
  return { fetcher, lists };
};

test('the copy of a Thing in a folder with another escape is not listed for it', async (t) => {
  const forbidden = `${FILE}.json`;
  const read = async (glob) => {
    const [here, other] = [new Copy(t), new Copy(t)];
    for (const end of ['json', 'parquet']) other.remove(`${FILE}.${end}`);
    const { fetcher, lists } = host({ 'x#y': here, 'x%23y': other }, (name, listed) => (!listed && name === `x#y/${forbidden}` ? new Response('', { status: 403 }) : undefined));
    here.json(`${EPAPER}/collection.json`, (d) => { d['partition:glob'] = d['partition:glob'].replace('x#y', glob); });
    const report = await validate(`${HOST}/walkthru-earth/x%23y/${EPAPER}/`, { fetcher, limits: { ...limits, tries: 1 } });
    const failed = report.findings.filter((f) => f.rule === 'OST-CRL-001');
    assert.deepEqual([failed.length, failed.some((f) => Object.hasOwn(f, 'listed'))], [1, false], glob);
    return [report.listing, newRules(report).includes('CRL-004'), lists];
  };
  assert.deepEqual(await read('x%23y'), [false, true, []]);
  assert.deepEqual(await read('x#y'), [true, false, [`x#y/${EPAPER}/`]]);
});

test('the Things beside a linked one in a folder with another escape are not those of the root', async (t) => {
  const [root, far] = [new Copy(t), new Copy(t)];
  root.json('catalog.json', (d) => {
    d.links = d.links.filter((l) => l.rel !== 'child');
    d.links.push({ rel: 'child', href: `${HOST}/walkthru-earth/x%2523y/${EPAPER}/collection.json`, type: 'application/json', title: 'x' });
  });
  for (const thing of [EPAPER, CORES3]) root.remove(thing);
  const { fetcher, lists } = host({ 'x#y': root, 'x%23y': far });
  const report = await validate(`${HOST}/walkthru-earth/x%23y/`, { fetcher, limits });
  assert.deepEqual([report.counts.things, report.listing, lists], [1, true, [`x%23y/${EPAPER}/`]]);
  assert.ok(!newRules(report).includes('NAM-003'));
});

test('an unlinked Thing is found below a root whose address has escapes', async (t) => {
  for (const key of ['x y', 'x#y', 'x+y', 'x=y', 'x%23y']) {
    const store = new Copy(t);
    store.json('catalog.json', (d) => { d.links = d.links.filter((l) => !l.href.includes(CORES3)); });
    const { fetcher, lists } = host({ [key]: store });
    for (const maxMonths of [undefined, 1]) {
      lists.length = 0;
      const report = await validate(`${HOST}/walkthru-earth/${encodeURIComponent(key)}/`, { fetcher, limits, maxMonths });
      const unlinked = report.findings.filter((f) => f.rule === 'OST-LNK-004').map((f) => f.path);
      const name = `${key} ${maxMonths}`;
      assert.deepEqual([unlinked, report.counts.things, report.listing], [[`${CORES3}/`], 2, true], name);
      assert.ok(!newRules(report).includes('CRL-004'), name);
      assert.equal(lists.filter((prefix) => prefix === `${key}/`).length, 1, name);
    }
  }
});

test('a root below a broken escape is not listed and does not stop the check', async (t) => {
  const store = new Copy(t);
  const { fetcher, lists } = host({ x: store });
  const root = JSON.parse(store.read('catalog.json'));
  root.links = [{ rel: 'child', href: `${HOST}/walkthru-earth/x/${EPAPER}/collection.json`, type: 'application/json', title: 'x' }];
  const base = `${HOST}/walkthru-earth/%E0%A4/root/`;
  const report = await validate(base, {
    limits,
    fetcher: async (href, options) => {
      if (!href.startsWith(base)) return fetcher(href, options);
      return href === `${base}catalog.json` ? new Response(JSON.stringify(root)) : new Response('', { status: 404 });
    },
  });
  assert.deepEqual([report.counts.things, report.listing, lists], [1, true, [`x/${EPAPER}/`]]);
  assert.ok(!newRules(report).includes('CRL-010'));
});

test('the root is listed through a Thing that is directly in its folder', () => {
  const at = (base, ...folders) => placeIn({ base: `https://data.example.org/${base}` }, folders.map((folder) => ({ bucketUrl: 'https://data.example.org/b', folder })))?.folder;
  assert.equal(at('b/x/', 'y/thing=1/', 'x/sub/thing=2/', 'thing=3/', 'xy/thing=4/', 'x/thing=5/', 'x/thing=6/'), 'x/thing=5/');
  assert.equal(at('b/', 'x/thing=1/', 'thing=2/'), 'thing=2/');
  assert.equal(at('b/x%23y/', 'x%23y/thing=1/', 'x#y/thing=2/'), 'x#y/thing=2/');
  assert.equal(at('c/', 'undefined/thing=1/', 'thing=1/'), undefined);
  assert.equal(at('b/x%/', 'x%/thing=1/'), undefined);
  assert.equal(at('b/x/'), undefined);
  // A Thing of another bucket comes first, in a folder with the name of what is not there.
  const good = { bucketUrl: 'https://data.example.org/b', folder: 'x/thing=2/' };
  assert.equal(placeIn({ base: 'https://data.example.org/b/x/' }, [{ bucketUrl: 'https://data.example.org/c', folder: 'undefined/thing=1/' }, good]), good);
});

const FAR = (folder) => ({ rel: 'child', href: `${HOST}/walkthru-earth/${folder}/${EPAPER}/collection.json`, type: 'application/json', title: 'x' });
// A root in the folder x that links a Thing of another folder first, and then these of its own two.
const mixed = (t, folder, own, special) => {
  const [root, far] = [new Copy(t), new Copy(t)];
  far.remove(CORES3);
  root.json('catalog.json', (d) => { d.links = [...d.links.filter((l) => l.rel !== 'child'), FAR(folder), ...d.links.filter((l) => own.some((thing) => l.href.includes(thing)))]; });
  const { fetcher, lists } = host({ [folder]: far, x: root }, special);
  return async (options = {}) => {
    lists.length = 0;
    const report = await validate(`${HOST}/walkthru-earth/x/`, { fetcher, limits, ...options });
    const at = (rule) => report.findings.filter((f) => f.rule === rule).map((f) => f.path);
    assert.deepEqual(at('OST-NAM-003'), []);
    return { report, unlinked: at('OST-LNK-004'), unlisted: at('OST-CRL-004').sort(), roots: lists.filter((prefix) => !prefix.includes('thing=')) };
  };
};

test('a root whose first Thing is in another folder is listed through a later one', async (t) => {
  for (const folder of ['y', 'x/sub']) {
    const read = mixed(t, folder, [EPAPER]);
    for (const maxMonths of [undefined, 1]) {
      const { report, ...found } = await read({ maxMonths });
      assert.deepEqual(found, { unlinked: [`${CORES3}/`], unlisted: [], roots: ['x/'] }, `${folder} ${maxMonths}`);
      assert.deepEqual([report.counts.things, report.listing], [3, true], `${folder} ${maxMonths}`);
    }
  }
});

test('a root that links only Things in other folders is said not to be listed', async (t) => {
  for (const folder of ['y', 'x/sub']) {
    const read = mixed(t, folder, []);
    for (const maxMonths of [undefined, 1]) {
      const { report, ...found } = await read({ maxMonths });
      assert.deepEqual(found, { unlinked: [], unlisted: [''], roots: [] }, `${folder} ${maxMonths}`);
      // It speaks of the Things that were checked, and this one was listed.
      assert.deepEqual([report.counts.things, report.listing], [1, true], `${folder} ${maxMonths}`);
    }
    // Nothing is listed at all, and the root is named too.
    const { report, ...found } = await read({ list: false });
    assert.deepEqual([found.unlisted.length, found.unlisted[0], report.listing], [2, '', false], folder);
  }
});

test('a Thing whose own listing is refused does not keep the root from being listed', async (t) => {
  const no = (...things) => (name, listed) => (listed && things.some((thing) => name === `x/${thing}/`) ? new Response('', { status: 403 }) : undefined);
  for (const thing of [EPAPER, CORES3]) {
    const { report, ...found } = await mixed(t, 'y', [EPAPER, CORES3], no(thing))();
    assert.deepEqual([found, report.listing], [{ unlinked: [], unlisted: [`${thing}/`], roots: ['x/'] }, false], thing);
  }
  const { unlisted, roots } = await mixed(t, 'y', [EPAPER, CORES3], no(EPAPER, CORES3))();
  assert.deepEqual([unlisted, roots], [['', `${CORES3}/`, `${EPAPER}/`], []]);
});

test('a store with all Things in its own folder has no word about its root', async (t) => {
  const store = new Copy(t);
  for (const options of [{ list: false }, {}]) {
    const report = await validate(BASE, { ...options, fetcher: server(store, { list: false }).fetcher, limits });
    assert.deepEqual(report.findings.filter((f) => f.rule === 'OST-CRL-004').map((f) => f.path).sort(), [`${CORES3}/`, `${EPAPER}/`]);
  }
});

test('a root with thousands of links to other folders is counted once when its finding is over the limit', async (t) => {
  const store = new Copy(t);
  store.json('catalog.json', (d) => { d.links = [...d.links.filter((l) => l.rel !== 'child'), ...Array.from({ length: 3000 }, (_, i) => FAR(`far/${i}`))]; });
  const { fetcher } = host({ x: store }, (name) => (name.startsWith('far/') ? new Response('', { status: 404 }) : undefined));
  const report = await validate(`${HOST}/walkthru-earth/x/`, { fetcher, limits });
  // Each of these Things has the hint too, so listing is false and the numbers say what was left out.
  assert.deepEqual([report.counts.things, report.listing, report.summary.by_rule['OST-CRL-004'], report.findings_left_out['OST-CRL-004']], [3000, false, 3001, { board: 1001 }]);
});

test('a root can link a Thing of its own folder by an absolute address', async (t) => {
  const store = new Copy(t);
  const { fetcher } = host({ 'x=y': store, z: new Copy(t) });
  const own = (path, thing) => ({ ...FAR(path), href: `${HOST}/walkthru-earth/${path}/${thing}/collection.json` });
  const set = (...links) => store.json('catalog.json', (d) => { d.links = [...d.links.filter((l) => l.rel !== 'child'), ...links]; });
  const read = async (options) => {
    const report = await validate(`${HOST}/walkthru-earth/x%3Dy/`, { fetcher, limits, ...options });
    const at = (rule) => report.findings.filter((f) => f.rule === rule).map((f) => f.path);
    return [report.counts.things, at('OST-LNK-004'), at('OST-CRL-004').includes('')];
  };
  for (const path of ['x%3Dy', 'x%3dy', 'x=y']) {
    set(own(path, EPAPER), own(path, CORES3));
    assert.deepEqual(await read(), [2, [], false], path);
    // Nothing is listed, and each Thing says so itself.
    assert.deepEqual(await read({ list: false }), [2, [], false], path);
    set(FAR('z'), own(path, EPAPER));
    assert.deepEqual(await read(), [3, [`${CORES3}/`], false], path);
    set(own(path, EPAPER), { ...own(path, EPAPER), href: `./${EPAPER}/collection.json` }, own(path, EPAPER));
    assert.deepEqual(await read(), [2, [`${CORES3}/`], false], path);
  }
  // The same Thing in another folder is no link to the one of the root.
  set(FAR('z'), own('x=y', CORES3));
  assert.deepEqual(await read(), [3, [`${EPAPER}/`], false]);
});

test('two addresses of one folder', () => {
  const same = (a, b) => isSameFolder(`https://data.example.org/${a}`, `https://data.example.org/${b}`);
  for (const [a, b] of [['x/', 'x/'], ['x%3Dy/', 'x=y/'], ['x%23y/', 'x%23y/'], ['caf%C3%A9/', 'caf%c3%a9/'], ['x%/', 'x%/']]) assert.equal(same(a, b), true, `${a} ${b}`);
  for (const [a, b] of [['x/', 'y/'], ['x/', 'x/y/'], ['x/y/', 'x/'], ['x/', 'x//'], ['x%2Fy/', 'x/y/'], ['x%2523y/', 'x%23y/'], ['x%/', 'x/']]) assert.equal(same(a, b), false, `${a} ${b}`);
  assert.equal(isSameFolder('https://a.example.org/x/', 'https://b.example.org/x/'), false);
});
