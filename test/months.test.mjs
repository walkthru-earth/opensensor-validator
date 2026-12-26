// The option maxMonths, the check of the newest months of a Thing. Each case counts what is asked for.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { Report } from '../src/core/report.mjs';
import { EntryError, textOf, validate } from '../src/index.mjs';
import { reportsOf } from './before.mjs';
import { Months, THING, monthsBack, run } from './months.mjs';
import { CORES3, Copy, EPAPER, FIXTURE } from './store.mjs';
import { BASE, PREFIX, limits, newRules, server } from './web.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const NEWEST = '2026-12';
const make = (count, files = 1, newest = NEWEST) => new Months(monthsBack(newest, count), files);
const LISTS = [true, false];
const without = (list, ...rules) => (list ? rules : ['CRL-004', ...rules]).toSorted();
const found = (report, rule) => report.findings.filter((f) => f.rule === `OST-${rule}`);
// The months that a request names.
const monthsIn = (asked) => [...new Set(asked.map((path) => /year=\d{4}\/month=\d{2}/.exec(path)?.[0]).filter(Boolean))].sort().reverse();
const isFile = (path) => /\/data_\d{4}\.(json|parquet)$/.test(path);
const files = (asked) => asked.filter(isFile);

for (const list of LISTS) {
  const kind = list ? 'with a listing' : 'without a listing';

  test(`the cost does not grow with the months of a Thing, ${kind}`, async () => {
    const count = async (months) => (await run(make(months, 24), { list, maxMonths: 3, maxFiles: 24 })).asked;
    const [one, three, many, more] = [await count(1), await count(3), await count(36), await count(60)];
    assert.equal(many.length, three.length);
    assert.equal(more.length, three.length);
    // A Thing of one month has no second and third month to look at. The Catalog, its two guides and the listing of each
    // of these are the whole difference, and never a data file.
    assert.equal(many.length - one.length, 2 * (list ? 4 : 3));
    assert.equal(files(many).length, files(one).length);
    assert.equal(new Set(files(many)).size, 48);
  });

  test(`no request names a fourth month, ${kind}`, async () => {
    const store = make(36, 2);
    const { asked, report } = await run(store, { list, mode: 'json', maxMonths: 3 });
    assert.deepEqual(monthsIn(asked), store.months.slice(0, 3));
    assert.ok(asked.every((path) => path.startsWith('list') ? path !== 'list ' : !/year=202[45]/.test(path)), asked.join(' '));
    assert.deepEqual([report.counts.items, report.counts.catalogs], [6, 4]);
  });

  test(`the change of a year, ${kind}`, async () => {
    const { asked, report, rules } = await run(make(16, 1, '2027-01'), { list, mode: 'json', maxMonths: 2, now: '2027-02-01T00:00:00Z' });
    assert.deepEqual(monthsIn(asked), ['year=2027/month=01', 'year=2026/month=12']);
    assert.deepEqual(asked.filter(isFile), ['year=2027/month=01/day=23/data_0000.json', 'year=2026/month=12/day=23/data_0000.json']);
    assert.deepEqual(rules, without(list, 'CRL-012'));
    assert.match(found(report, 'CRL-012')[0].message, /year=2027\/month=01 back to year=2026\/month=12.* 11 older months .* 1 older year/);
  });

  test(`months that are left out give an info and a part, ${kind}`, async () => {
    const store = make(5);
    // Faults of a month that is left out.
    store.set(`${store.months[4]}/catalog.json`, '{');
    store.set(`${store.months[3]}/day=23/other.parquet`, 'x');
    store.remove(`${store.months[3]}/README.md`);
    const { report, rules } = await run(store, { list, mode: 'json', maxMonths: 3 });
    assert.deepEqual(rules, without(list, 'CRL-012'));
    // The extent also covers the months that are left out, so nobody can say that it is too wide.
    assert.equal(report.summary.by_rule['OST-COL-006'], undefined);
    assert.deepEqual([report.result, report.complete, report.partial], ['pass', true, true]);
    const [{ severity, path, message }] = found(report, 'CRL-012');
    assert.deepEqual([severity, path], ['info', '']);
    assert.match(message, /the newest 3 months, .* 2 older months/);
    assert.match(textOf(report), /PARTIAL, only the newest months were checked/);
    const all = await run(store, { list, mode: 'json', maxMonths: 5 });
    assert.equal(all.report.partial, false);
    assert.equal(all.report.result, 'fail');
    assert.ok(!all.rules.includes('CRL-012'));
  });

  test(`the newest files are read when every older month is slow, ${kind}`, async () => {
    const store = make(4, 30);
    const totalMs = 1500;
    const slow = async (url) => {
      const where = decodeURIComponent(url.href);
      const older = store.months.slice(1).some((month) => where.includes(month));
      // With a listing no Catalog is needed to find a file.
      const host = /year=.*(\.md|\/catalog\.json)$/.test(where) && (list || where.endsWith('.md'));
      if (older || host) await new Promise((done) => { setTimeout(done, totalMs + 100); });
    };
    // The stand-in takes an answer only, so the wait comes before it.
    const { fetcher, seen } = server(store, { list, pageSize: 1000 });
    const waits = async (href, options) => {
      await slow(new URL(href));
      return fetcher(href, options);
    };
    const report = await validate(THING, { fetcher: waits, maxMonths: 3, maxFiles: 24, limits: { ...limits, totalMs } });
    const read = seen.map(({ href }) => href).filter((href) => href.endsWith('.parquet'));
    assert.equal(new Set(read).size, 24);
    assert.ok(read.every((href) => href.includes(store.months[0])));
    assert.deepEqual([report.counts.data_files, report.counts.items], [24, 24]);
    // The checks that need no more reads have run too.
    assert.ok(newRules(report).includes('ROW-001') && newRules(report).includes('SER-002'));
    assert.ok(newRules(report).includes('CRL-002'));
    assert.equal(report.complete, false);
  });

  test(`the newest files can come from more than one month, ${kind}`, async () => {
    const store = make(4, 4);
    const { asked, report } = await run(store, { list, mode: 'json', maxMonths: 3, maxFiles: 6 });
    const wanted = [...[0, 1, 2, 3].map((i) => `${store.months[0]}/day=23/data_00${['00', '15', '30', '45'][i]}.json`), ...['30', '45'].map((m) => `${store.months[1]}/day=23/data_00${m}.json`)];
    assert.deepEqual(files(asked).sort(), wanted.sort());
    assert.match(found(report, 'CRL-003')[0].message, /the newest 6 of 12 files/);
  });

  test(`a Thing with fewer months is checked in full, ${kind}`, async () => {
    const store = make(2, 2);
    const { report, rules } = await run(store, { list, mode: 'json', maxMonths: 3 });
    assert.deepEqual(rules, without(list));
    assert.equal(report.partial, false);
    const old = await run(store, { list, mode: 'json' });
    assert.deepEqual(old.report.counts, report.counts);
  });
}

test('a new month with files and no Catalog is found with a listing', async () => {
  const store = make(3);
  const [newest] = store.months;
  store.remove(`${newest}/catalog.json`);
  store.remove(`${newest}/README.md`);
  store.remove(`${newest}/AGENTS.md`);
  store.json('year=2026/catalog.json', (d) => { d.links = d.links.filter((l) => !l.href.includes('month=12')); });
  const { asked, rules, report } = await run(store, { mode: 'json', maxMonths: 1 });
  assert.deepEqual(rules, ['CRL-012', 'LNK-003']);
  assert.equal(found(report, 'LNK-003')[0].path, `${newest}/catalog.json`);
  assert.ok(asked.includes(`${newest}/day=23/data_0000.json`));
  // The same for a whole year that nobody links yet.
  const year = make(1, 1, '2027-01');
  year.remove('year=2027/catalog.json');
  year.remove('year=2027/month=01/catalog.json');
  assert.deepEqual((await run(year, { mode: 'json', maxMonths: 1, now: '2027-02-01T00:00:00Z' })).rules, ['LNK-001', 'LNK-003']);
});

test('the links of a month are compared with its listing', async () => {
  const store = make(3, 3);
  const [first, second, third] = store.months;
  store.json(`${first}/catalog.json`, (d) => { d.links.pop(); });
  store.remove(`${second}/day=23/data_0015.`);
  store.json(`${third}/catalog.json`, (d) => { d.links.pop(); });
  const { report, rules } = await run(store, { mode: 'json', maxMonths: 2 });
  assert.deepEqual(rules, ['CRL-012', 'LNK-001', 'LNK-002']);
  assert.deepEqual([found(report, 'LNK-001')[0].path, found(report, 'LNK-002')[0].path], [`${second}/day=23/data_0015.json`, `${first}/day=23/data_0030.json`]);
});

test('a link to a month or a year that is not in the listing is reported and takes no place', async () => {
  const store = make(3);
  store.remove(store.months[0]);
  store.json('collection.json', (d) => { d.links.push({ rel: 'child', href: './year=9999/catalog.json', type: 'application/json', title: 'x' }); });
  const { asked, report } = await run(store, { mode: 'json', maxMonths: 1 });
  assert.deepEqual(found(report, 'LNK-001').map((f) => f.path), ['year=2026/month=12/catalog.json', 'year=9999/catalog.json']);
  // The month that is gone is read once, before the report says so.
  assert.deepEqual(monthsIn(asked), store.months.slice(0, 2));
  assert.deepEqual(asked.filter((path) => path.includes(store.months[0])), [`${store.months[0]}/catalog.json`]);
  assert.equal(report.counts.items, 1);
});

test('the Collection is read again after the newest month was listed', async () => {
  const { asked } = await run(make(2), { mode: 'json', maxMonths: 1 });
  const last = asked.lastIndexOf('collection.json');
  assert.ok(last > asked.indexOf(`list ${monthsBack(NEWEST, 1)[0]}/`));
  assert.ok(last < asked.findIndex(isFile));
});

test('a folder and the web give the same findings with maxMonths', async (t) => {
  const store = make(4, 2);
  store.set('notes/x.txt', 'x');
  store.set('year=26/x.parquet', 'x');
  store.set('year=2026/month=13/x.parquet', 'x');
  store.set('year=2026/x.parquet', 'x');
  store.set(`${store.months[1]}/day=23/x.parquet`, 'x');
  store.set(`${store.months[3]}/day=23/x.parquet`, 'x');
  const folder = mkdtempSync(join(tmpdir(), 'opensensor-months-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const path of store.files()) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), store.read(path));
  }
  const list = (report) => report.findings.map((f) => [f.rule, f.path, f.message]);
  const web = await run(store, { mode: 'json', maxMonths: 3 });
  const local = await validate(join(folder, EPAPER), { mode: 'json', maxMonths: 3 });
  assert.deepEqual(list(local), list(web.report));
  assert.deepEqual(web.rules, ['CRL-012', 'NAM-001', 'NAM-002', 'NAM-003']);
  assert.deepEqual(found(local, 'NAM-002').map((f) => f.path), ['year=2026/month=13/x.parquet', 'year=2026/x.parquet', 'year=26/x.parquet']);
  assert.equal(local.counts.items, 6);
  // A link in a month that is left out is one of its files. In a month that is checked it is reported.
  symlinkSync(folder, join(folder, EPAPER, store.months[3], 'day=24'));
  assert.equal((await validate(join(folder, EPAPER), { mode: 'json', maxMonths: 3 })).complete, true);
  symlinkSync(folder, join(folder, EPAPER, store.months[2], 'day=24'));
  assert.equal(found(await validate(join(folder, EPAPER), { mode: 'json', maxMonths: 3 }), 'CRL-011').length, 1);
});

test('a folder that is a symbolic link is not said to be missing', async (t) => {
  const store = make(14);
  for (const target of ['year=2026', store.months[0]]) {
    const folder = mkdtempSync(join(tmpdir(), 'opensensor-months-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    for (const path of store.files().filter((name) => !name.startsWith(`${EPAPER}/${target}/`))) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), store.read(path));
    }
    symlinkSync(tmpdir(), join(folder, EPAPER, target));
    const report = await validate(join(folder, EPAPER), { mode: 'json', maxMonths: 1 });
    assert.deepEqual(newRules(report), ['CRL-011', 'CRL-012'], target);
    assert.equal(report.result, 'incomplete', target);
  }
});

test('a Collection that changes before an older month is listed is read again', async () => {
  const store = make(3);
  const [, second] = store.months;
  const late = store.read(`${EPAPER}/collection.json`);
  store.json('collection.json', (d) => { d.extent.temporal.interval[0][0] = '2026-12-01T00:00:00Z'; });
  // The board writes the older file and its Collection just before the older month is listed.
  const special = (url) => {
    if (url.searchParams.get('prefix')?.endsWith(`${second}/`)) store.set('collection.json', late);
    return undefined;
  };
  assert.deepEqual((await run(store, { mode: 'json', maxMonths: 2, special })).rules, ['CRL-012']);
});

test('the thumbnail has its kind from the first finding on', async (t) => {
  const add = Report.prototype.add;
  const early = [];
  t.after(() => { Report.prototype.add = add; });
  Report.prototype.add = function record(name, path, ...rest) {
    if (path.endsWith('zmap.png')) early.push([name, this.pictures.has(path)]);
    return add.call(this, name, path, ...rest);
  };
  const store = make(1);
  store.set('zmap.png', 'x');
  store.json('collection.json', (d) => { d.assets.thumbnail.href = './zmap.png'; });
  for (const maxMonths of [1, undefined]) await run(store, { mode: 'json', maxMonths });
  assert.deepEqual(early, [['NAM-003', true], ['NAM-003', true]]);
});

// The board writes while the run goes on, just before the second month is listed.
const writing = (store, write) => (url) => {
  if (url.searchParams.get('prefix')?.endsWith(`${store.months[1]}/`)) write();
  return undefined;
};

test('a Collection that is newer than the listing is compared with the extent only', async () => {
  const template = make(3);
  const changed = await run(template, { maxMonths: 2, special: writing(template, () => template.json('collection.json', (d) => {
    d.links.find((l) => l.title === 'Board template')['file:checksum'] = `1220${'0'.repeat(64)}`;
  })) });
  // One read finds the Thing, one is before the listing and two come after the first and the second month.
  assert.equal(changed.asked.filter((path) => path === 'collection.json').length, 4);
  assert.ok(!changed.rules.includes('COL-008'), changed.rules.join(' '));
  const year = make(3);
  const next = new Months(['year=2027/month=01', ...year.months]);
  const { rules } = await run(year, { mode: 'json', maxMonths: 2, special: writing(year, () => {
    for (const path of next.files()) year.set(path.slice(EPAPER.length + 1), next.read(path));
  }) });
  // The new year is not in the listing, so the run is not complete.
  assert.deepEqual(rules, ['CRL-008', 'CRL-012']);
});

test('a year link that comes with the first new read of the Collection is not said to be dead', async () => {
  const store = make(2);
  const next = new Months(['year=2027/month=01', ...store.months]).read(`${EPAPER}/collection.json`);
  const special = (url) => {
    if (url.searchParams.get('prefix')?.endsWith(`${store.months[0]}/`)) store.set('collection.json', next);
    return undefined;
  };
  assert.deepEqual((await run(store, { mode: 'json', maxMonths: 1, special })).rules, ['CRL-008', 'CRL-012']);
});

test('a Collection that goes away during the run is a failed read', async () => {
  for (const nth of [3, 4]) {
    let reads = 0;
    const special = (url) => {
      if (!url.pathname.endsWith('/collection.json')) return undefined;
      reads += 1;
      return reads >= nth ? new Response('', { status: 404 }) : undefined;
    };
    const { report, rules } = await run(make(2), { mode: 'json', maxMonths: 2, special });
    assert.deepEqual([rules, report.result], [['CRL-001'], 'incomplete'], String(nth));
  }
});

test('a folder out of place is looked into, with the result of a run without the option', async (t) => {
  for (const path of ['year=2026/foo/data_0000.parquet', 'year=2026/day=23/data_0000.parquet', 'year=2026/Month=12/day=23/data_0000.parquet', 'year=2026/month=1/day=23/data_0000.parquet',
    'year=26/month=12/day=23/data_0000.parquet', 'Year=2026/data_0000.parquet', 'foo/data_0000.parquet', 'year=2026/foo/notes.txt', 'year=2026/month=13/catalog.json']) {
    const store = make(2);
    store.set(path, 'x');
    const facts = (report) => [report.result, report.complete, report.partial, report.findings.filter((f) => f.rule !== 'OST-COL-006').map((f) => [f.rule, f.path])];
    const without = facts((await run(store, { mode: 'json' })).report);
    assert.deepEqual(facts((await run(store, { mode: 'json', maxMonths: 3 })).report), without, path);
    // Some file systems take these two names for the same one.
    if (/Month|Year/.test(path)) continue;
    const folder = mkdtempSync(join(tmpdir(), 'opensensor-months-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    for (const name of store.files()) {
      mkdirSync(dirname(join(folder, name)), { recursive: true });
      writeFileSync(join(folder, name), store.read(name));
    }
    assert.deepEqual(facts(await validate(join(folder, EPAPER), { mode: 'json', maxMonths: 3 })), without, path);
  }
});

test('folders out of place that are not looked into make the run incomplete', async () => {
  const many = make(2);
  for (let i = 0; i < 50; i += 1) many.set(`year=2026/x${i + 10}/notes.txt`, 'x');
  const few = await run(many, { mode: 'json', maxMonths: 2 });
  assert.deepEqual([few.report.result, few.rules], ['incomplete', ['CRL-008', 'NAM-003']]);
  assert.equal(few.asked.filter((path) => path.startsWith('list year=2026/x')).length, 10);
  assert.match(found(few.report, 'CRL-008')[0].message, /40 folders/);
  // The first page of a long one still shows its fault.
  const long = make(2);
  for (let i = 0; i < 1500; i += 1) long.set(`year=2026/foo/${i}.parquet`, 'x');
  const cut = await run(long, { mode: 'json', maxMonths: 2 });
  assert.deepEqual([cut.report.result, cut.report.complete, cut.rules], ['fail', false, ['CRL-008', 'NAM-002']]);
  assert.equal(cut.asked.filter((path) => path === 'list year=2026/foo/').length, 1);
  // A linked name that is no month is not opened, also when it is in the store.
  const linked = make(1);
  linked.set('year=2026/month=13/catalog.json', '{');
  linked.json('year=2026/catalog.json', (d) => { d.links.push({ rel: 'child', href: './month=13/catalog.json', type: 'application/json', title: 'x' }); });
  const { report } = await run(linked, { mode: 'json', maxMonths: 2 });
  assert.equal(report.partial, true);
});

test('the stop after ten years with no month is a limit and never a pass', async () => {
  const store = new Months(['year=2026/month=12', 'year=2010/month=05']);
  const { report, rules } = await run(store, { list: false, mode: 'json', maxMonths: 3 });
  assert.deepEqual([report.result, report.complete, report.counts.items], ['incomplete', false, 1]);
  assert.deepEqual(rules, ['CRL-004', 'CRL-008']);
  assert.match(found(report, 'CRL-008')[0].message, /so 6 older years were not looked at/);
  const one = await run(new Months(['year=2026/month=12', 'year=2015/month=05']), { list: false, mode: 'json', maxMonths: 3 });
  assert.match(found(one.report, 'CRL-008')[0].message, /so 1 older year was not looked at/);
  // Ten empty years with nothing older leave nothing out.
  const ten = new Months(['year=2026/month=12', 'year=2017/month=05']);
  for (const year of ['2026', '2017']) ten.json(`year=${year}/catalog.json`, (d) => { d.links = d.links.filter((l) => l.rel !== 'child'); });
  assert.deepEqual((await run(ten, { list: false, mode: 'json', maxMonths: 3 })).rules, ['CRL-004', 'CRL-009']);
});

test('every folder out of place is looked into in a local folder', async (t) => {
  const store = make(1);
  for (let i = 10; i < 25; i += 1) store.set(`year=2026/x${i}/notes.txt`, 'x');
  const folder = mkdtempSync(join(tmpdir(), 'opensensor-months-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const name of store.files()) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), store.read(name));
  }
  const report = await validate(join(folder, EPAPER), { mode: 'json', maxMonths: 3 });
  assert.deepEqual([newRules(report), report.summary.by_rule['OST-NAM-003']], [['NAM-003'], 15]);
});

test('a slow or a failed folder out of place hides nothing about the files', async () => {
  const store = make(1, 2);
  // The time is over after the first of the two, so the second one stops the run.
  for (const name of ['foo', 'goo']) store.set(`year=2026/${name}/notes.txt`, 'x');
  const { fetcher } = server(store, { pageSize: 1000 });
  const slow = async (href, options) => {
    if (new URL(href).searchParams.get('prefix')?.endsWith('/foo/')) await new Promise((done) => { setTimeout(done, 1600); });
    return fetcher(href, options);
  };
  const late = await validate(THING, { fetcher: slow, maxMonths: 3, limits: { ...limits, totalMs: 1500 } });
  assert.ok(newRules(late).includes('CRL-002') && newRules(late).includes('SER-002'), newRules(late).join(' '));
  const special = (url) => (url.searchParams.get('prefix')?.endsWith('/foo/') ? new Response('', { status: 500 }) : undefined);
  const { report, rules } = await run(store, { mode: 'json', maxMonths: 3, special });
  assert.deepEqual([report.listing, report.result, rules], [false, 'incomplete', ['CRL-001']]);
});

test('a month with a Catalog and no File Item that no document links is as without the option', async () => {
  const store = make(2);
  const [month] = store.months;
  store.remove(`${month}/day=23`);
  store.json('year=2026/catalog.json', (d) => { d.links = d.links.filter((l) => !l.href.includes('month=12')); });
  const { asked, rules } = await run(store, { mode: 'json', maxMonths: 2 });
  assert.deepEqual(rules, (await run(store, { mode: 'json' })).rules);
  assert.ok(!asked.includes(`${month}/catalog.json`));
});

test('the Catalogs look stale only when the newest month was not listed', async () => {
  for (const [nth, stale] of [[0, true], [1, false]]) {
    const store = make(3);
    store.json('collection.json', (d) => { d.updated = '2026-12-25T00:00:00Z'; });
    const special = (url) => (url.searchParams.get('prefix')?.endsWith(`${store.months[nth]}/`) ? new Response('', { status: 500 }) : undefined);
    assert.equal((await run(store, { mode: 'json', maxMonths: 2, special })).rules.includes('LNK-005'), stale);
  }
});

test('a local Thing with another folder name leaves out an old symbolic link too', async (t) => {
  const store = make(2);
  const folder = mkdtempSync(join(tmpdir(), 'opensensor-months-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const name of store.files()) {
    const path = join(folder, name.slice(EPAPER.length + 1));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, store.read(name));
  }
  symlinkSync(tmpdir(), join(folder, 'year=2020'));
  assert.equal((await validate(folder, { mode: 'json', maxMonths: 1 })).complete, true);
  assert.equal((await validate(folder, { mode: 'json' })).findings.filter((f) => f.rule === 'OST-CRL-011').length, 1);
});

// Hostile stores

test('hostile links of a Collection and a Catalog cost a few reads', async () => {
  const link = (href) => ({ rel: 'child', href, type: 'application/json', title: 'x' });
  const store = make(2);
  store.json('collection.json', (d) => { for (let i = 0; i < 9000; i += 1) d.links.push(link(`./year=${String(9999 - i)}/catalog.json`)); });
  // All of these years are before this time. test/future.test.mjs has them after it.
  const now = '9999-12-31T00:00:00Z';
  const dead = await run(store, { list: false, mode: 'json', maxMonths: 1, now });
  assert.ok(dead.asked.length < 40, `${dead.asked.length} reads`);
  assert.notEqual(dead.report.result, 'pass');
  assert.equal(dead.report.complete, false);
  // With a listing the years that are not there are named after a few reads, and the files are still found.
  const listed = await run(store, { mode: 'json', maxMonths: 1 });
  // 20 of the missing years are read once before they are reported.
  assert.ok(listed.asked.length < 40);
  assert.equal(listed.report.counts.items, 1);
  assert.ok(listed.report.summary.by_rule['OST-LNK-001'] > 7000);
  const names = make(2);
  names.json('year=2026/catalog.json', (d) => {
    for (const href of ['./month=99/catalog.json', './month=00/catalog.json', './month=../catalog.json', '../../x/month=12/catalog.json', 'https://evil.example.org/month=12/catalog.json', './month=12/../../x/catalog.json']) d.links.push(link(href));
  });
  for (const list of LISTS) {
    const { asked, report } = await run(names, { list, mode: 'json', maxMonths: 1 });
    // A linked month=99 that is not in the listing is read once like every missing document.
    assert.deepEqual(monthsIn(asked), [...(list ? ['year=2026/month=99'] : []), names.months[0]]);
    assert.equal(report.partial, true);
  }
  // A name that is no month is not read, and the report does not hide that.
  const { report } = await run((() => { const s = make(1); s.json('year=2026/catalog.json', (d) => { d.links.push(link('./month=13/catalog.json')); }); return s; })(), { list: false, mode: 'json', maxMonths: 1 });
  assert.match(found(report, 'CRL-012')[0].message, /1 link .* no month/);
  assert.equal(report.partial, true);
});

test('newest months with nothing in them never give a pass', async () => {
  const store = make(2);
  for (const month of ['10', '11', '12']) store.set(`year=9998/month=${month}/x.txt`, 'x');
  const { report, rules } = await run(store, { mode: 'json', maxMonths: 3, now: '9999-01-01T00:00:00Z' });
  assert.ok(rules.includes('CRL-009') && rules.includes('CRL-012'));
  assert.equal(report.complete, false);
});

const LIST = (inner) => new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${inner}</ListBucketResult>`);
test('a listing that fails or does not say the truth is a failed read, and the Catalogs lead on', async () => {
  const at = `${PREFIX}${EPAPER}/`;
  const [month] = monthsBack(NEWEST, 1);
  const key = (path) => `<Contents><Key>${at}${path}</Key></Contents>`;
  for (const [name, prefix, answer] of [
    ['HTTP 500 for the Thing', '', () => new Response('', { status: 500 })],
    ['HTTP 500 for the year', 'year=2026/', () => new Response('', { status: 500 })],
    ['HTTP 500 for the month', `${month}/`, () => new Response('', { status: 500 })],
    ['a year that is refused', 'year=2026/', () => new Response('', { status: 403 })],
    ['a month that is refused', `${month}/`, () => new Response('', { status: 403 })],
    ['a Thing with no Collection', '', () => LIST('')],
    ['a Thing with a year and no Collection', '', () => LIST(`<CommonPrefixes><Prefix>${at}year=2026/</Prefix></CommonPrefixes>`)],
    ['a year with nothing in it', 'year=2026/', () => LIST('')],
    ['a month with nothing in it', `${month}/`, () => LIST('')],
    ['names of another folder', `${month}/`, () => LIST(key(`${monthsBack(NEWEST, 2)[1]}/day=23/data_0000.json`))],
    ['no delimiter', '', () => LIST(key('collection.json') + key(`${month}/day=23/data_0000.json`))],
    ['a folder below a folder', '', () => LIST(`${key('collection.json')}<CommonPrefixes><Prefix>${at}${month}/</Prefix></CommonPrefixes>`)],
  ]) {
    const special = (url) => (url.searchParams.get('prefix') === at + prefix ? answer() : undefined);
    const { report, rules } = await run(make(3), { mode: 'json', maxMonths: 2, special });
    assert.deepEqual(rules, ['CRL-001', 'CRL-012'], name);
    assert.equal(found(report, 'CRL-001')[0].path, '', name);
    assert.deepEqual([report.result, report.listing, report.counts.items], ['incomplete', false, 2], name);
  }
});

test('a month whose listing failed and that has no Catalog is not said to have File Items', async () => {
  const store = make(2);
  const [month] = store.months;
  store.remove(`${month}/catalog.json`);
  store.json('year=2026/catalog.json', (d) => { d.links = d.links.filter((l) => !l.href.includes('month=12')); });
  const special = (url) => (url.searchParams.get('prefix')?.endsWith(`${month}/`) ? new Response('', { status: 500 }) : undefined);
  const { report, rules } = await run(store, { mode: 'json', maxMonths: 2, special });
  assert.ok(!rules.includes('LNK-003'));
  assert.deepEqual([report.result, report.counts.items], ['incomplete', 1]);
});

test('a folder with very many names is given up after a few pages', async () => {
  let page = 0;
  const at = `${PREFIX}${EPAPER}/`;
  const special = (url) => {
    if (url.searchParams.get('prefix') !== at) return undefined;
    page += 1;
    return new Response(`<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>${page}</NextContinuationToken><Contents><Key>${at}x${page}</Key></Contents></ListBucketResult>`);
  };
  const { report, rules } = await run(make(3), { mode: 'json', maxMonths: 2, special });
  assert.deepEqual(rules, ['CRL-008', 'CRL-012']);
  assert.ok(page <= 10);
  assert.deepEqual([report.result, report.counts.items], ['incomplete', 2]);
});

test('a Catalog that cannot be read makes the run incomplete and says nothing false', async () => {
  for (const [path, list] of [['year=2026/catalog.json', true], ['year=2026/catalog.json', false], [`${monthsBack(NEWEST, 1)[0]}/catalog.json`, true], [`${monthsBack(NEWEST, 1)[0]}/catalog.json`, false]]) {
    const special = (url) => (url.pathname.endsWith(`${EPAPER}/${path}`) ? new Response('', { status: 503 }) : undefined);
    const { report } = await run(make(14), { list, mode: 'json', maxMonths: 2, special });
    assert.equal(report.result, 'incomplete', `${path} ${list}`);
    assert.deepEqual(report.findings.filter((f) => f.severity === 'error').map((f) => [f.rule, f.path]), [['OST-CRL-001', path]]);
  }
});

// The report

test('findings about Catalogs of the host never hide one of the board', async () => {
  const store = make(1002);
  for (const month of store.months.slice(1)) store.set(`${month}/catalog.json`, '{');
  const item = `${store.months[0]}/day=23/data_0000.json`;
  store.set(item, '{');
  const { report } = await run(store, { list: false, mode: 'json' });
  const broken = found(report, 'DOC-001');
  assert.ok(broken.some((f) => f.path === item));
  assert.equal(broken.length, 1001);
  assert.equal(report.summary.by_rule['OST-DOC-001'], 1002);
  assert.deepEqual(report.findings_left_out, { 'OST-DOC-001': { host: 1 } });
  const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
  addFormats(ajv);
  const check = ajv.compile(JSON.parse(readFileSync(join(root, 'schema/report.schema.json'), 'utf8')));
  assert.ok(check(report), ajv.errorsText(check.errors));
});

test('the kind of a document comes from its place and from the picture of the Collection', () => {
  const things = Array.from({ length: 2001 }, (_, i) => `thing=c89980f8-6bf1-4f99-b7ac-${String(i).padStart(12, '0')}/`);
  for (const [kind, path] of [
    ['host', 'year=2026/README.md'], ['host', 'year=2026/month=12/catalog.json'], ['host', 'items.parquet'], ['thumbnail', 'map.png'],
    ['board', 'README.md'], ['board', 'collection.json'], ['board', 'year=2026/month=12/day=23/catalog.json'], ['board', 'x/catalog.json'], ['board', ''],
  ]) {
    for (const base of ['', `${BASE}`, 'boards/', 'a/b/']) {
      const report = new Report();
      for (const thing of things) {
        report.pictures.add(`${base}${thing}map.png`);
        report.add('CRL-001', `${base}${thing}${path}`, 'x');
      }
      assert.deepEqual(report.finish({}).findings_left_out, { 'OST-CRL-001': { [kind]: 1 } }, base + path);
    }
  }
});

test('a run without the option gives the report of v0.1.0', async (t) => {
  const before = JSON.parse(readFileSync(join(root, 'test/fixtures/report-v0.1.0.json'), 'utf8'));
  // The damaged store links one File Item that is gone. It is now read once before it is reported.
  for (const [name, report] of Object.entries(before)) if (/^damaged .* web true$/.test(name)) report.transfer.requests += 1;
  assert.deepEqual(JSON.parse(JSON.stringify(await reportsOf(t, validate))), before);
});

test('listing is true only when every Thing was listed', async (t) => {
  const store = new Copy(t);
  for (const options of [{}, { maxMonths: 1 }]) {
    for (const thing of [EPAPER, CORES3]) {
      const special = (url) => (url.searchParams.get('prefix')?.includes(thing) ? new Response('', { status: 403 }) : undefined);
      const report = await validate(BASE, { ...options, fetcher: server(store, { special }).fetcher, limits });
      assert.equal(report.listing, false, thing);
      assert.equal(report.result, 'pass');
    }
    assert.equal((await validate(BASE, { ...options, fetcher: server(store).fetcher, limits })).listing, true);
  }
});

test('maxMonths is a whole number above 0, and the command has it too', async () => {
  for (const maxMonths of [0, -1, 1.5, '3', null, NaN, Infinity]) await assert.rejects(validate(FIXTURE, { maxMonths }), EntryError, String(maxMonths));
  const cli = (...args) => spawnSync(process.execPath, [join(root, 'bin/cli.mjs'), ...args, FIXTURE], { encoding: 'utf8' });
  assert.equal(cli('--max-months', '0').status, 2);
  assert.equal(cli('--max-months', '1').status, 0);
});
