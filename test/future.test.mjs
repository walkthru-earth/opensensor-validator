// The rule OST-NAM-004 and the option now. A file that starts more than one day after the time of the run is named, and with
// maxFiles or maxMonths it takes no place of a present one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { EntryError, RULES, textOf, validate } from '../src/index.mjs';
import { Months, monthsBack, run } from './months.mjs';
import { Copy, DAY, EPAPER, FILE, FIXTURE } from './store.mjs';
import { BASE, limits, newRules, server } from './web.mjs';

const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
addFormats(ajv);
const fits = ajv.compile(JSON.parse(readFileSync(new URL('../schema/report.schema.json', import.meta.url), 'utf8')));
const bin = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));
// The newest present file of these stores is of 2026-12-23.
const NOW = '2026-12-24T12:00:00Z';
const LISTS = [true, false];
const PART = [{ maxFiles: 2 }, { maxMonths: 1 }, { maxMonths: 1, maxFiles: 2 }];
const link = (rel, href) => ({ rel, href, type: rel === 'item' ? 'application/geo+json' : 'application/json', title: 'x' });
const of = (report, rule) => report.findings.filter((f) => f.rule === `OST-${rule}`);
const named = (report) => of(report, 'NAM-004').map((f) => f.path);
const check = async (store, options) => {
  const all = await run(store, { mode: 'json', now: NOW, ...options });
  assert.ok(fits(all.report), ajv.errorsText(fits.errors));
  return all;
};
const read = (asked) => [...new Set(asked.filter((path) => /\/data_\d{4}(_\d\d)?\.json$/.test(path)))].sort();
// The files that were read without those that start after the margin, which only a link names when there is no listing.
const readPresent = (asked, report) => read(asked).filter((path) => !named(report).some((name) => path.startsWith(name.replace(/\.parquet$/, '.json'))));
// Puts copies of the first file of the newest month at these places, with their links.
const add = (store, month, places) => {
  const from = `${(store.months.find((name) => name === 'year=2026/month=12') ?? store.months[0])}/day=23/data_0000`;
  for (const place of places) for (const end of ['json', 'parquet']) store.set(`${month}/${place}.${end}`, store.read(`${EPAPER}/${from}.${end}`));
  if (store.files().includes(`${EPAPER}/${month}/catalog.json`)) store.json(`${month}/catalog.json`, (d) => { for (const place of places) d.links.push(link('item', `./${place}.json`)); });
};

test('the rule is a warning that a caller can change', async () => {
  assert.equal(RULES.get('OST-NAM-004').severity, 'warning');
  const store = new Months(['year=2027/month=05', 'year=2026/month=12']);
  const { report } = await check(store, { severity: { 'OST-NAM-004': 'error' } });
  assert.deepEqual([report.result, of(report, 'NAM-004')[0].severity, report.severity_changes['OST-NAM-004']], ['fail', 'error', { default: 'warning', used: 'error' }]);
});

for (const list of LISTS) {
  const kind = list ? 'with a listing' : 'without a listing';

  test(`one file in a future month is named and takes no place, ${kind}`, async () => {
    const store = new Months(['year=2027/month=05', ...monthsBack('2026-12', 2)], 3);
    const present = new Months(monthsBack('2026-12', 2), 3);
    // Without the option the file is checked as before.
    const full = await check(store, { list });
    const later = await check(store, { list, now: '2028-01-01T00:00:00Z' });
    assert.deepEqual(named(full.report), ['year=2027/']);
    assert.match(of(full.report, 'NAM-004')[0].message, /3 files/);
    assert.deepEqual([full.asked, full.report.counts, full.report.partial], [later.asked, later.report.counts, false]);
    assert.deepEqual(full.report.findings.filter((f) => f.rule !== 'OST-NAM-004'), later.report.findings);
    for (const options of PART) {
      const { report, asked } = await check(store, { list, ...options });
      const name = JSON.stringify(options);
      assert.deepEqual(named(report), ['year=2027/'], name);
      assert.deepEqual([report.partial, report.complete, report.result], [true, true, 'pass'], name);
      // Without a listing the linked Catalog is asked for once, after the files.
      // With maxMonths one listing says whether the folder holds a data file.
      const looks = options.maxMonths ? ['list year=2027/'] : [];
      assert.deepEqual(asked.filter((path) => path.includes('year=2027')), list ? looks : ['year=2027/catalog.json'], name);
      assert.equal(/It is known from a link only$/.test(of(report, 'NAM-004')[0].message), !list, name);
      assert.deepEqual(read(asked), read((await check(present, { list, ...options })).asked), name);
      assert.match(of(report, 'NAM-004')[0].message, /not (read|looked into)/);
    }
  });

  test(`many future months and years take no place and no file of them is read, ${kind}`, async () => {
    const future = ['year=2029/month=01', 'year=2028/month=07', 'year=2027/month=11', 'year=2027/month=02'];
    const store = new Months([...future, ...monthsBack('2026-12', 3)], 2);
    const present = new Months(monthsBack('2026-12', 3), 2);
    for (const options of [{ maxMonths: 2 }, { maxFiles: 3 }]) {
      const { report, asked } = await check(store, { list, ...options });
      assert.deepEqual(named(report), ['year=2027/', 'year=2028/', 'year=2029/'], JSON.stringify(options));
      const alone = await check(present, { list, ...options });
      // Each year costs one read, a listing or its linked Catalog.
      assert.equal(asked.length, alone.asked.length + (list && !options.maxMonths ? 0 : 3));
      const rest = (r) => r.findings.filter((f) => f.rule !== 'OST-NAM-004').map((f) => [f.rule, f.path, f.message]);
      assert.deepEqual(rest(report), rest(alone.report));
    }
  });

  test(`future months of this year and future days of this month take no place, ${kind}`, async () => {
    const store = new Months(['year=2026/month=12', 'year=2026/month=11', 'year=2026/month=10', 'year=2026/month=09'], 2);
    const now = '2026-10-23T05:00:00Z';
    add(store, 'year=2026/month=10', ['day=24/data_0445', 'day=24/data_0500', 'day=24/data_0515', 'day=24/data_0515_02', 'day=25/data_0000', 'day=26/data_0000']);
    const want = ['year=2026/month=10/day=24/data_0515.parquet', 'year=2026/month=10/day=24/data_0515_02.parquet', 'year=2026/month=10/day=25/', 'year=2026/month=10/day=26/', 'year=2026/month=11/', 'year=2026/month=12/'];
    assert.deepEqual(named((await check(store, { list, now })).report), want);
    for (const options of [{ maxFiles: 2 }, { maxFiles: 2, maxMonths: 1 }]) {
      const { report, asked } = await check(store, { list, now, ...options });
      assert.deepEqual(named(report), want, JSON.stringify(options));
      // The two on the edge and just before it are the newest present ones.
      assert.deepEqual((list ? read(asked) : readPresent(asked, report)), ['year=2026/month=10/day=24/data_0445.json', 'year=2026/month=10/day=24/data_0500.json']);
      assert.ok(!asked.some((path) => /day=2[56].*parquet|0515.*parquet/.test(path)));
      const looks = options.maxMonths ? ['list year=2026/month=11/', 'list year=2026/month=12/'] : [];
      assert.deepEqual(asked.filter((path) => /month=1[12]/.test(path)), list ? looks : ['year=2026/month=11/catalog.json', 'year=2026/month=12/catalog.json']);
    }
  });

  test(`a month that only has files after the margin takes no place of a month, ${kind}`, async () => {
    // The margin ends on 2027-01-01, so the month itself is not after it.
    const now = '2026-12-31T12:00:00Z';
    const store = new Months(['year=2027/month=01', ...monthsBack('2026-12', 3)], 2);
    for (const maxMonths of [1, 2]) {
      const { report, asked } = await check(store, { list, now, maxMonths });
      assert.deepEqual(named(report), ['year=2027/month=01/day=23/']);
      assert.deepEqual((list ? read(asked) : readPresent(asked, report)), monthsBack('2026-12', maxMonths).flatMap((m) => [`${m}/day=23/data_0000.json`, `${m}/day=23/data_0015.json`]).sort(), String(maxMonths));
      assert.match(of(report, 'CRL-012')[0].message, new RegExp(`^the newest ${maxMonths} months?, year=2026/month=12 back`));
      assert.match(of(report, 'CRL-012')[0].message, new RegExp(`Left out are ${3 - maxMonths} older month`));
    }
    const all = await check(store, { list, now, maxMonths: 3 });
    assert.deepEqual([of(all.report, 'CRL-012'), all.report.partial, all.report.counts.items], [[], true, 6]);
    // A month with no file at all counts as before.
    const empty = new Months(monthsBack('2026-12', 2));
    empty.remove('year=2026/month=12/day=23');
    empty.json('year=2026/month=12/catalog.json', (d) => { d.links = d.links.filter((l) => l.rel !== 'item'); });
    assert.equal((await check(empty, { list, maxMonths: 1 })).report.counts.items, 0);
    // An older year was looked at and has no month, so nothing is left out.
    const old = new Months(['year=2027/month=01']);
    old.set('year=2025/README.md', 'x');
    old.set('year=2025/catalog.json', old.read(`${EPAPER}/year=2027/catalog.json`).toString().replaceAll('2027', '2025'));
    old.json('year=2025/catalog.json', (d) => { d.links = d.links.filter((l) => l.rel !== 'child'); });
    old.json('collection.json', (d) => { d.links.push(link('child', './year=2025/catalog.json')); });
    assert.deepEqual(of((await check(old, { list, now, maxMonths: 1 })).report, 'CRL-012'), []);
  });

  test(`a Thing with only future files is never a pass of a part, ${kind}`, async () => {
    const store = new Months(['year=2027/month=05'], 2);
    for (const options of PART) {
      const { report } = await check(store, { list, ...options });
      assert.deepEqual([report.result, report.complete, report.partial], ['incomplete', false, true]);
      assert.match(of(report, 'CRL-009')[0].message, /after the time of the run/);
      assert.deepEqual(named(report), ['year=2027/']);
    }
    // A Thing with nothing at all says so as before.
    const none = new Months(['year=2026/month=12']);
    none.remove('year=2026/month=12/day=23');
    none.json('year=2026/month=12/catalog.json', (d) => { d.links = d.links.filter((l) => l.rel !== 'item'); });
    for (const options of PART) assert.doesNotMatch(of((await check(none, { list, ...options })).report, 'CRL-009')[0].message, /time of the run/);
  });
}

test('a file on the edge of the margin is within it', async (t) => {
  const store = new Copy(t);
  // data_0315 of 2026-12-23 is the newest one.
  for (const options of [{}, { maxFiles: 1 }, { maxMonths: 1 }]) {
    for (const [now, want] of [['2026-12-22T03:15:00Z', []], ['2026-12-22T03:15:00.001Z', []], ['2026-12-22T03:14:59.999Z', [`${FILE}.parquet`]], ['2026-12-22T03:14:59Z', [`${FILE}.parquet`]], ['2026-12-23T03:00:00Z', []]]) {
      const report = await validate(store.root, { mode: 'json', now, ...options });
      assert.deepEqual(named(report).filter((path) => path.startsWith(EPAPER)), want, `${now} ${JSON.stringify(options)}`);
      assert.equal(report.now, new Date(now).toISOString());
    }
  }
  const { expected, actual } = of(await validate(store.root, { mode: 'json', now: '2026-12-22T03:14:59Z' }), 'NAM-004').find((f) => f.path.startsWith(EPAPER));
  assert.deepEqual([expected, actual], ['2026-12-23T03:14:59.000Z at the latest', '2026-12-23T03:15:00.000Z']);
});

test('a store with only present files gives the same report at any later time, in as many reads', async (t) => {
  const store = new Copy(t);
  const stable = ({ now, started, duration_ms, ...rest }) => rest;
  for (const options of [{}, { maxFiles: 1 }, { maxMonths: 1 }, { maxMonths: 1, maxFiles: 1, mode: 'deep' }]) {
    for (const list of LISTS) {
      const reports = [];
      for (const now of ['2026-12-23T12:00:00Z', '2036-01-01T00:00:00Z']) reports.push(stable(await validate(BASE, { ...options, now, limits: { ...limits, concurrency: 1 }, fetcher: server(store, { list }).fetcher })));
      assert.deepEqual(reports[0], reports[1]);
      assert.ok(!newRules(reports[0]).includes('NAM-004'));
    }
  }
});

test('the time is read once from the clock when no one is given', async (t) => {
  const store = new Copy(t);
  const { now } = Date;
  let calls = 0;
  // Every call is a second later, so a second read gives another time.
  const clock = t.mock.method(Date, 'now', () => { calls += 1; return now() + calls * 1000; });
  const report = await validate(store.root, { mode: 'json', limits: { totalMs: 2 ** 40 } });
  clock.mock.restore();
  assert.equal(report.now, report.started);
});

test('now is a UTC time, and the command has it too', async () => {
  for (const now of [null, '', 1, new Date(), 'now', '2026-12-24', '2026-12-24T12:00:00', '2026-12-24T12:00:00+01:00', '2026-02-30T00:00:00Z', '2026-13-01T00:00:00Z', '2026-12-24T24:00:00Z', '+012026-12-24T12:00:00Z']) {
    await assert.rejects(validate(FIXTURE, { now }), EntryError, String(now));
  }
  for (const now of ['0001-01-01T00:00:00Z', '9999-12-31T23:59:59Z']) assert.equal((await validate(FIXTURE, { mode: 'json', now })).now.slice(0, 19), now.slice(0, 19));
  const cli = (...args) => spawnSync(process.execPath, [bin, ...args, FIXTURE], { encoding: 'utf8' });
  assert.equal(cli('--now', 'tomorrow').status, 2);
  const early = cli('--now', '2026-12-01T00:00:00Z', '--mode', 'json', '--max-files', '5');
  assert.match(early.stdout, /OST-NAM-004/);
  assert.match(early.stdout, /PARTIAL, files that start after the time of the run were not checked/);
  assert.doesNotMatch(cli('--now', '2026-12-24T00:00:00Z', '--mode', 'json').stdout, /NAM-004|PARTIAL/);
});

test('the report can be made again from its own time', async () => {
  const store = new Months(['year=2027/month=05', 'year=2026/month=12']);
  const one = await check(store, { maxFiles: 1 });
  assert.deepEqual((await check(store, { maxFiles: 1, now: one.report.now })).report.findings, one.report.findings);
});

test('a folder gives the same as the web', async (t) => {
  const store = new Months(['year=2028/month=02', 'year=2027/month=05', ...monthsBack('2026-12', 2)], 2);
  add(store, 'year=2026/month=12', ['day=25/data_1200', 'day=25/data_1215', 'day=28/data_0000']);
  const folder = mkdtempSync(join(tmpdir(), 'opensensor-future-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const path of store.files()) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), store.read(path));
  }
  const list = (report) => report.findings.map((f) => [f.rule, f.path, f.message]);
  for (const options of [{}, ...PART]) {
    const local = await validate(join(folder, EPAPER), { mode: 'json', now: NOW, ...options });
    assert.deepEqual(list(local), list((await check(store, options)).report));
    assert.deepEqual(named(local), ['year=2026/month=12/day=25/data_1215.parquet', 'year=2026/month=12/day=28/', 'year=2027/', 'year=2028/']);
  }
});

test('thousands of future names cost a few reads and few findings', async () => {
  const store = new Months(monthsBack('2026-12', 2), 2);
  const present = await check(store, { maxMonths: 1 });
  for (let year = 2027; year < 3527; year += 1) store.set(`year=${year}/month=01/day=01/data_0000.parquet`, 'x');
  for (const options of [{ maxMonths: 1 }, { maxFiles: 2 }]) {
    const { report, asked } = await check(store, options);
    // With maxMonths the first ten are listed.
    assert.ok(asked.length <= present.asked.length + (options.maxMonths ? 10 : 8), `${asked.length} ${present.asked.length}`);
    assert.equal(asked.filter((path) => /^list year=(?!2026)/.test(path)).length, options.maxMonths ? 10 : 0);
    assert.deepEqual([report.counts.items, report.summary.by_rule['OST-NAM-004'], of(report, 'NAM-004').length], [2, 1500, 1000]);
    assert.deepEqual(report.findings_left_out, { 'OST-NAM-004': { board: 500 } });
    assert.equal(report.partial, true);
  }
  // Links with no listing, which can be dead.
  const linked = new Months(monthsBack('2026-12', 2), 2);
  linked.json('collection.json', (d) => { for (let year = 2027; year < 9999; year += 1) d.links.push(link('child', `./year=${year}/catalog.json`)); });
  for (const options of [{ maxMonths: 1 }, { maxFiles: 2 }]) {
    const { report, asked } = await check(linked, { list: false, ...options });
    assert.ok(asked.length < 50, String(asked.length));
    assert.deepEqual([report.counts.items, report.summary.by_rule['OST-NAM-004'], report.partial], [2, 7972, true]);
    // 20 of the links are asked for, after the present files.
    const links = asked.map((path, i) => [path, i]).filter(([path]) => /year=(?!2026)\d+\/catalog/.test(path));
    assert.equal(links.length, 20);
    assert.ok(asked.findLastIndex((path) => /\/data_/.test(path)) < links[0][1]);
    assert.deepEqual([report.result, report.summary.by_rule['OST-LNK-001']], ['fail', 20]);
  }
});

test('dead links to future documents stay a fault and come after the present ones', async () => {
  for (const options of [{ maxMonths: 1 }, { maxFiles: 2 }]) {
    const store = new Months(monthsBack('2026-12', 1), 2);
    store.json('collection.json', (d) => { for (let year = 2027; year < 2067; year += 1) d.links.push(link('child', `./year=${year}/catalog.json`)); });
    store.json('year=2026/month=12/catalog.json', (d) => { d.links.push(link('item', './day=22/data_0000.json'), link('item', './day=30/data_0000.json')); });
    const { report, asked } = await check(store, options);
    assert.equal(report.summary.by_rule['OST-LNK-001'], 42, JSON.stringify(options));
    assert.deepEqual([report.result, named(report)], ['fail', []]);
    const reads = asked.filter((path) => /day=(22|30)|year=20[2-6]\d\/catalog/.test(path) && !path.startsWith('year=2026/catalog'));
    assert.equal(reads.length, 20);
    assert.equal(reads.find((path) => path.includes('day=22')) !== undefined, true);
  }
});

// A listing from before these objects were written.
const hiding = (store, hidden) => {
  const old = { files: () => store.files().filter((path) => !hidden.test(path)), read: (path) => store.read(path) };
  const [now, before] = [server(store, { pageSize: 1000 }), server(old, { pageSize: 1000 })];
  return { seen: now.seen, fetcher: (href, options) => (new URL(href).searchParams.has('list-type') ? before : now).fetcher(href, options) };
};

test('a future File Item that came after the listing is named too', async () => {
  const store = new Months(monthsBack('2026-12', 1), 3);
  add(store, 'year=2026/month=12', ['day=30/data_0000']);
  for (const [options, items] of [[{}, 4], [{ maxFiles: 2 }, 2], [{ maxMonths: 1 }, 3]]) {
    const { fetcher, seen } = hiding(store, /day=30/);
    const report = await validate(`${BASE}${EPAPER}/`, { mode: 'json', now: NOW, limits, fetcher, ...options });
    const name = JSON.stringify(options);
    assert.deepEqual(named(report), ['year=2026/month=12/day=30/'], name);
    assert.deepEqual([report.counts.items, report.partial], [items, items < 4], name);
    assert.equal(seen.some(({ href }) => href.endsWith('day=30/data_0000.parquet')), items === 4, name);
  }
});

test('a present File Item that came after the listing is checked beside a future one', async () => {
  const store = new Months(monthsBack('2026-12', 1), 3);
  add(store, 'year=2026/month=12', ['day=30/data_0000']);
  for (const options of [{ maxFiles: 1 }, { maxFiles: 1, maxMonths: 1 }]) {
    const { fetcher } = hiding(store, /data_0030/);
    const report = await validate(`${BASE}${EPAPER}/`, { mode: 'json', now: NOW, limits, fetcher, ...options });
    assert.equal(report.counts.items, 2, JSON.stringify(options));
    assert.match(of(report, 'CRL-003')[0].message, /^2 of 3 files/);
  }
});

test('a future year that is named and gets its link during the run is not said twice', async () => {
  const store = new Months(['year=2027/month=05', 'year=2026/month=12'], 2);
  const now = store.read(`${EPAPER}/collection.json`);
  const old = JSON.parse(now);
  old.links = old.links.filter((l) => !l.href?.includes('year=2027'));
  const { fetcher } = hiding(store, /month=12\/day=23\/data_0015/);
  let late = false;
  const report = await validate(`${BASE}${EPAPER}/`, { mode: 'json', now: NOW, maxMonths: 1, limits, fetcher: (href, options) => {
    if (href.endsWith('data_0015.json')) late = true;
    return href.endsWith('/collection.json') ? new Response(late ? now : JSON.stringify(old)) : fetcher(href, options);
  } });
  assert.deepEqual([named(report), of(report, 'CRL-008'), report.complete], [['year=2027/'], [], true]);
});

test('a check that needs the files that were left out says nothing false', async (t) => {
  const now = '2026-12-22T03:05:00Z';
  // The newest file is a future one and names the template of the Collection. The present ones have an older one.
  const store = new Copy(t);
  for (const stem of [`${DAY}/data_0300`, `${DAY}/data_0300_02`]) store.key(stem, 'opensensor', (d) => { d.template.sha256 = 'b'.repeat(64); });
  assert.ok(!newRules(await validate(store.root, { now })).includes('COL-008'));
  for (const options of [{ maxFiles: 5 }, { maxMonths: 1 }]) {
    const report = await validate(store.root, { now, ...options });
    assert.ok(!newRules(report).includes('COL-008'), JSON.stringify(options));
    assert.match(of(report, 'CRL-008').find((f) => f.path === `${EPAPER}/collection.json`).message, /its template was not judged/);
    assert.equal(report.result, 'incomplete');
    // Without a future file it is a fault.
    assert.ok(!newRules(await validate(store.root, { now: NOW, ...options })).includes('COL-008'));
  }
  // The counter of a file that was left out is not missing.
  const gap = new Copy(t);
  const boot = 'c'.repeat(32);
  for (const [stem, counter] of [[`${DAY}/data_0300`, 1], [`${DAY}/data_0300_02`, 3]]) {
    gap.key(stem, 'opensensor', (d) => { d.firmware.boot_id = boot; d.file.counter = counter; });
  }
  assert.ok(newRules(await validate(gap.root, { now: NOW, maxFiles: 5 })).includes('SER-004'));
  assert.ok(!newRules(await validate(gap.root, { now, maxFiles: 5 })).includes('SER-004'));
  // The Catalogs are not stale.
  const months = new Months(monthsBack('2026-12', 1), 2);
  add(months, 'year=2026/month=12', ['day=30/data_0000']);
  months.json('collection.json', (d) => { d.updated = '2026-12-30T00:14:59Z'; });
  for (const options of [{ maxFiles: 5 }, { maxMonths: 1 }]) {
    assert.ok(!newRules((await check(months, { list: false, ...options })).report).includes('LNK-005'));
    // None of them explains an updated that is not after the margin.
    const before = new Months(monthsBack('2026-12', 1), 2);
    add(before, 'year=2026/month=12', ['day=30/data_0000']);
    for (const [updated, isStale] of [['2026-12-25T12:00:00Z', true], ['2026-12-25T12:00:00.001Z', false]]) {
      before.json('collection.json', (d) => { d.updated = updated; });
      assert.equal(newRules((await check(before, { list: false, ...options })).report).includes('LNK-005'), isStale, updated);
    }
    assert.ok(newRules((await check(new Months(monthsBack('2026-12', 1)), { list: false, ...options })).report).every((rule) => rule === 'CRL-004'));
  }
});

test('without a listing a dead link to a future document is still a fault', async () => {
  const now = '2026-10-24T12:00:00Z';
  const month = (d) => { d.links.push(link('child', './month=12/catalog.json')); };
  const item = (d) => { d.links.push(link('item', './day=30/data_0000.json')); };
  for (const [path, edit, dead, name] of [['year=2026/catalog.json', month, 'year=2026/month=12/catalog.json', 'year=2026/month=12/'], ['year=2026/month=10/catalog.json', item, 'year=2026/month=10/day=30/data_0000.json', 'year=2026/month=10/day=30/']]) {
    for (const options of PART) {
      const store = new Months(['year=2026/month=10'], 2);
      store.json(path, edit);
      const { report, asked } = await check(store, { list: false, now, ...options });
      assert.deepEqual([report.result, of(report, 'LNK-001').map((f) => f.path), named(report)], ['fail', [dead], [name]], JSON.stringify(options));
      assert.equal(asked.filter((one) => one === dead).length, 1);
      // A store that gives no clear answer leaves it open.
      const special = (url) => (url.pathname.endsWith(dead) ? new Response('', { status: 403 }) : undefined);
      const open = await check(store, { list: false, now, special, ...options });
      assert.deepEqual([open.report.result, of(open.report, 'CRL-001').map((f) => f.path)], ['incomplete', [dead]]);
      // What is there is not checked.
      store.set(dead, '{');
      assert.equal((await check(store, { list: false, now, ...options })).report.result, 'pass');
    }
  }
});

test('the reads of late documents and of future links have one limit', async () => {
  // The top is listed and the year is not. So the years are missing in the listing, and the months are known from links only.
  const store = new Months(['year=2026/month=10'], 2);
  store.json('year=2026/catalog.json', (d) => { for (const month of ['11', '12']) d.links.push(link('child', `./month=${month}/catalog.json`)); });
  for (const [years, want] of [[30, [20, 0]], [19, [19, 1]], [5, [5, 2]]]) {
    store.json('collection.json', (d) => { d.links = d.links.filter((l) => !/year=20(2[7-9]|[345]\d)/.test(l.href)); for (let i = 0; i < years; i += 1) d.links.push(link('child', `./year=${2027 + i}/catalog.json`)); });
    const special = (url) => (url.searchParams.get('prefix')?.endsWith('year=2026/') ? new Response('', { status: 500 }) : undefined);
    const { report, asked } = await check(store, { now: '2026-10-24T12:00:00Z', maxMonths: 1, special });
    assert.deepEqual([/year=20(2[7-9]|[345]\d)\/catalog/, /month=1[12]\/catalog/].map((pattern) => asked.filter((path) => pattern.test(path)).length), want);
    assert.equal(report.result, 'fail');
  }
});

test('the report says how many later links were not asked for', async () => {
  const now = '2026-10-24T12:00:00Z';
  const make = (count, dead) => {
    const store = new Months(['year=2026/month=10'], 2);
    const days = Array.from({ length: count }, (_, i) => `day=${i < 15 ? 29 : 30}/data_${String(Math.floor(i / 4)).padStart(2, '0')}${String((i % 4) * 15).padStart(2, '0')}`);
    add(store, 'year=2026/month=10', days);
    if (dead !== undefined) store.remove(`year=2026/month=10/${days[dead]}.json`);
    return store;
  };
  const texts = (report) => of(report, 'NAM-004').map((f) => f.message.split('time of the run, ')[1]);
  const known = 'so it was not looked into. It is known from a link only';
  for (const options of PART) {
    const at = JSON.stringify(options);
    const twenty = await check(make(20), { list: false, now, ...options });
    assert.deepEqual([texts(twenty.report), twenty.report.result], [[known, known], 'pass'], at);
    // The dead one is number 21, so nobody asked for it, and the report says so. The result is that of a part.
    const more = await check(make(40, 20), { list: false, now, ...options });
    assert.deepEqual(texts(more.report), [known, `${known}. 20 of its linked documents were not asked for, 20 in the whole Thing`], at);
    assert.deepEqual([more.report.result, more.report.complete, more.report.partial, of(more.report, 'LNK-001')], ['pass', true, true, []], at);
    const one = await check(make(21), { list: false, now, ...options });
    assert.equal(texts(one.report)[1], `${known}. 1 of its linked documents was not asked for, 1 in the whole Thing`, at);
    // With a listing no link is needed.
    assert.deepEqual(texts((await check(make(40), { now, ...options })).report), ['so it was not looked into', 'so it was not looked into'], at);
  }
  // One finding for each year, and the number of the whole Thing in each one that was not asked for.
  const years = new Months(['year=2026/month=10']);
  years.json('collection.json', (d) => { for (let year = 2027; year < 5027; year += 1) d.links.push({ rel: 'child', href: `./year=${year}/catalog.json`, type: 'application/json', title: 'x' }); });
  for (const options of PART) {
    const { report } = await check(years, { list: false, now, ...options });
    assert.ok(texts(report).some((text) => text === `${known}. 1 of its linked documents was not asked for, 2980 in the whole Thing`));
  }
});

test('a run that stops before the later links says that none was asked for', async (t) => {
  const store = new Months(['year=2026/month=10'], 2);
  add(store, 'year=2026/month=10', ['day=29/data_0000', 'day=30/data_0000']);
  for (const options of PART) {
    const { now } = Date;
    let isOver = false;
    const clock = t.mock.method(Date, 'now', () => now() + (isOver ? 3_600_000 : 0));
    const { report } = await check(store, { list: false, now: '2026-10-24T12:00:00Z', ...options, special: (url) => { if (url.pathname.endsWith('/day=23/data_0000.json')) isOver = true; return undefined; } });
    clock.mock.restore();
    assert.ok(newRules(report).includes('CRL-002'));
    assert.deepEqual(of(report, 'NAM-004').map((f) => /1 of its linked documents was not asked for, 2 in the whole Thing$/.test(f.message)), [true, true]);
  }
});

test('the guides of the present folders are read before the later links', async () => {
  const store = new Months(['year=2026/month=10'], 2);
  add(store, 'year=2026/month=10', ['day=30/data_0000']);
  for (const options of PART) {
    const { asked } = await check(store, { list: false, now: '2026-10-24T12:00:00Z', ...options });
    const at = asked.indexOf('year=2026/month=10/day=30/data_0000.json');
    assert.ok(at > 0 && at === asked.length - 1, JSON.stringify(options));
    for (const name of ['README.md', 'AGENTS.md']) assert.ok(asked.lastIndexOf(`year=2026/month=10/${name}`) >= 0);
  }
});

test('a link to a day that is no date is not a future one', async () => {
  const store = new Months(monthsBack('2026-12', 1), 1);
  store.json('year=2026/month=12/catalog.json', (d) => { d.links.push(link('item', './day=99/data_0000.json')); });
  for (const list of LISTS) for (const options of [{}, { maxFiles: 5 }, { maxMonths: 1 }]) assert.deepEqual([named((await check(store, { list, ...options })).report)], [[]]);
});

test('a later link whose read did not end was not asked for', async (t) => {
  const store = new Months(['year=2026/month=10'], 2);
  add(store, 'year=2026/month=10', ['day=30/data_0000']);
  for (const options of PART) {
    const { now } = Date;
    let isOver = false;
    const clock = t.mock.method(Date, 'now', () => now() + (isOver ? 3_600_000 : 0));
    // The time of the run ends in the wait for the next try.
    const { report } = await check(store, { list: false, now: '2026-10-24T12:00:00Z', ...options, special: (url) => {
      if (!url.pathname.endsWith('/day=30/data_0000.json')) return undefined;
      isOver = true;
      return new Response('', { status: 500 });
    } });
    clock.mock.restore();
    assert.ok(newRules(report).includes('CRL-002'));
    assert.match(of(report, 'NAM-004')[0].message, /1 of its linked documents was not asked for, 1 in the whole Thing$/, JSON.stringify(options));
  }
});

test('a later month that was not asked for is counted under the month', async (t) => {
  const store = new Months(['year=2026/month=12', 'year=2026/month=11', 'year=2026/month=10'], 2);
  for (const options of PART) {
    const { now } = Date;
    let isOver = false;
    const clock = t.mock.method(Date, 'now', () => now() + (isOver ? 3_600_000 : 0));
    const { report } = await check(store, { list: false, now: '2026-10-24T12:00:00Z', ...options, special: (url) => { if (url.pathname.endsWith('/day=23/data_0000.json')) isOver = true; return undefined; } });
    clock.mock.restore();
    assert.deepEqual(named(report), ['year=2026/month=11/', 'year=2026/month=12/']);
    for (const { message } of of(report, 'NAM-004')) assert.match(message, /1 of its linked documents was not asked for, 2 in the whole Thing$/, JSON.stringify(options));
  }
});
