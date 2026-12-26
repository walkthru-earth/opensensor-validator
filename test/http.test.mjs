// A public store over https, with a stand-in for fetch, so no test needs a network.
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';
import { Budget, LIMITS } from '../src/core/http.mjs';
import { EntryError, exitCodeOf, validate } from '../src/index.mjs';
import { CORES3, Copy, DAY, EPAPER, FILE, MONTH } from './store.mjs';
import { Months, monthsBack } from './months.mjs';
import { BASE, HOST, limits, newRules, server } from './web.mjs';

test('the web store gives the findings of the local folder', async (t) => {
  const store = new Copy(t);
  const { fetcher, seen } = server(store);
  for (const mode of ['json', 'header', 'deep']) {
    const web = await validate(BASE, { mode, fetcher, limits });
    const local = await validate(store.root, { mode });
    assert.deepEqual(web.findings.map((f) => [f.rule, f.path]), local.findings.map((f) => [f.rule, f.path]), mode);
    assert.equal(web.result, 'pass');
    assert.equal(web.listing, true);
  }
  assert.ok(seen.every(({ href }) => href.startsWith(HOST)));
});

test('header mode asks for the end of each Parquet file only', async (t) => {
  const store = new Copy(t);
  const { fetcher, seen } = server(store);
  await validate(BASE, { fetcher, limits: { ...limits, concurrency: 1 } });
  const reads = seen.filter(({ href }) => href.endsWith('.parquet'));
  assert.ok(reads.every(({ range }) => /^bytes=-\d+$/.test(range)));
  // The Site1 footer is longer than the first guess, so it takes a second request.
  assert.equal(reads.length, 5);
});

test('the catalog, a Thing folder and a Collection are all targets', async (t) => {
  const { fetcher } = server(new Copy(t));
  for (const [target, things] of [['catalog.json', 2], [`${EPAPER}/`, 1], [`${EPAPER}/collection.json`, 1]]) {
    const report = await validate(BASE + target, { fetcher, limits });
    assert.equal(report.counts.things, things, target);
    assert.equal(report.result, 'pass', target);
  }
});

test('an unlinked file is a finding with a listing and a stale Catalog without one', async (t) => {
  const store = new Copy(t);
  store.json(`${MONTH}/catalog.json`, (d) => { d.links.pop(); });
  const listed = await validate(BASE, { fetcher: server(store).fetcher, limits });
  assert.deepEqual(newRules(listed), ['LNK-002']);
  for (const options of [{ list: false, fetcher: server(store).fetcher }, { fetcher: server(store, { list: false }).fetcher }]) {
    const blind = await validate(BASE, { ...options, limits });
    assert.deepEqual(newRules(blind), ['CRL-004', 'LNK-005']);
    assert.equal(blind.listing, false);
  }
});

test('an unlinked Thing is found by the listing', async (t) => {
  const store = new Copy(t);
  store.json('catalog.json', (d) => { d.links = d.links.filter((l) => !l.href.includes(EPAPER)); });
  assert.deepEqual(newRules(await validate(BASE, { fetcher: server(store).fetcher, limits })), ['LNK-004']);
});

test('a linked Item or data file that answers 404 is a finding', async (t) => {
  const store = new Copy(t);
  store.remove(`${FILE}.json`);
  store.remove(`${DAY}/data_0300.parquet`);
  const report = await validate(BASE, { list: false, fetcher: server(store).fetcher, limits });
  assert.deepEqual(newRules(report), ['CRL-004', 'LNK-001', 'LNK-005', 'PAR-001']);
});

test('a host that ignores ranges is named', async (t) => {
  assert.deepEqual(newRules(await validate(BASE, { fetcher: server(new Copy(t), { range: false }).fetcher, limits })), ['CRL-005']);
});

test('a read that fails is incomplete and not a fault of the store', async (t) => {
  const special = (url) => (url.pathname.endsWith('data_0315.parquet') ? new Response('', { status: 503 }) : undefined);
  const { fetcher, seen } = server(new Copy(t), { special });
  const report = await validate(BASE, { fetcher, limits });
  assert.deepEqual(newRules(report), ['CRL-001']);
  assert.equal(report.result, 'incomplete');
  assert.equal(exitCodeOf(report), 2);
  assert.equal(seen.filter(({ href }) => href.endsWith('data_0315.parquet')).length, 2);
});

test('a redirect to another host is refused unless it is allowed', async (t) => {
  const store = new Copy(t);
  const special = (url) => {
    if (url.host === 'cdn.example.org') return new Response(store.read(`${FILE}.json`));
    return url.pathname.endsWith('data_0315.json') ? new Response('', { status: 302, headers: { location: 'https://cdn.example.org/x.json' } }) : undefined;
  };
  const closed = server(store, { special });
  assert.deepEqual(newRules(await validate(BASE, { fetcher: closed.fetcher, limits })), ['CRL-001']);
  assert.ok(closed.seen.every(({ href }) => href.startsWith(HOST)));
  const open = await validate(BASE, { fetcher: server(store, { special }).fetcher, limits, allowHosts: ['cdn.example.org'] });
  assert.deepEqual(newRules(open), []);
});

test('a redirect to http or to the local network is refused', async (t) => {
  for (const location of ['http://data.source.coop/x', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://localhost/x']) {
    const special = (url) => (url.pathname.endsWith('data_0315.json') ? new Response('', { status: 302, headers: { location } }) : undefined);
    const { fetcher, seen } = server(new Copy(t), { special });
    assert.deepEqual(newRules(await validate(BASE, { fetcher, limits, allowHosts: ['example.org'] })), ['CRL-001']);
    assert.ok(seen.every(({ href }) => href.startsWith(HOST)));
  }
});

test('a child link of the root is the only way to another host', async (t) => {
  const store = new Copy(t);
  const root = JSON.stringify({
    ...JSON.parse(store.read('catalog.json')),
    links: [{ rel: 'child', href: `${BASE}${CORES3}/collection.json`, type: 'application/json', title: 'Site1' }],
  });
  const special = (url) => (url.host === 'network.example.org' ? new Response(url.pathname === '/catalog.json' ? root : '', { status: url.pathname === '/catalog.json' ? 200 : 404 }) : undefined);
  const report = await validate('https://network.example.org/', { fetcher: server(store, { special }).fetcher, limits });
  assert.equal(report.counts.things, 1);
  assert.equal(report.counts.data_files, 1);
  assert.ok(report.findings.some((f) => f.path === `${BASE}${CORES3}/collection.json`));
});

test('a document that is too large is not read, and the run is incomplete', async (t) => {
  const special = (url) => (url.pathname.endsWith('data_0315.json') ? new Response(new Uint8Array(3 * 1024 * 1024)) : undefined);
  assert.deepEqual(newRules(await validate(BASE, { fetcher: server(new Copy(t), { special }).fetcher, limits })), ['CRL-008']);
});

test('a target that cannot be read is an error of the call', async (t) => {
  const store = new Copy(t);
  const { fetcher } = server(store);
  for (const target of ['http://data.source.coop/x/', 'https://10.0.0.1/x/', 'https://user:pw' + '@example.org/', `${BASE}catalog.json?x=1`, `${BASE}nothing/`, 's3://bucket/x', '/no/such/folder']) {
    await assert.rejects(validate(target, { fetcher, limits }), EntryError, target);
  }
});

test('an abort ends the wait before the next try', async (t) => {
  const special = () => new Response('', { status: 503 });
  const { fetcher, seen } = server(new Copy(t), { special });
  const control = new AbortController();
  setTimeout(() => control.abort(new Error('enough')), 50);
  const start = performance.now();
  await assert.rejects(validate(BASE, { fetcher, signal: control.signal, limits: { waitMs: 5000 } }), /enough/);
  assert.ok(performance.now() - start < 2000);
  assert.equal(seen.length, 1);
});

test('a wait that ends by itself leaves nothing on the signal', async (t) => {
  let left = 3;
  const special = () => (left-- > 0 ? new Response('', { status: 503 }) : undefined);
  const { signal } = new AbortController();
  const report = await validate(BASE, { fetcher: server(new Copy(t), { special }).fetcher, signal, limits: { waitMs: 1, tries: 4 } });
  assert.equal(report.result, 'pass');
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('a wait that was ended leaves no timer, which would keep the process alive', async () => {
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  const control = new AbortController();
  const before = timers();
  const wait = new Budget(LIMITS, control.signal).wait(5000);
  assert.equal(timers(), before + 1);
  control.abort();
  await wait;
  assert.equal(timers(), before);
  await assert.rejects(new Budget(LIMITS, control.signal).wait(5000), { name: 'AbortError' });
});

test('the time limit of the run ends the wait before the next try', async (t) => {
  const special = (url) => (url.pathname.endsWith('data_0315.json') ? new Response('', { status: 503 }) : undefined);
  const { fetcher, seen } = server(new Copy(t), { special });
  const start = performance.now();
  const report = await validate(BASE, { fetcher, limits: { waitMs: 8000, totalMs: 1000 } });
  assert.ok(performance.now() - start < 4000);
  assert.deepEqual(newRules(report), ['CRL-002']);
  assert.equal(report.result, 'incomplete');
  assert.equal(seen.filter(({ href }) => href.endsWith('data_0315.json')).length, 1);
});

// Serves the copy below a folder whose name is one byte that is not UTF-8.
const ODD = '%FF/';
const below = (fetcher) => (href, init) => fetcher(href.replace(ODD, ''), init);

test('an odd escape in a parent folder does not stop the check', async (t) => {
  const { fetcher } = server(new Copy(t));
  const base = BASE.replace(`${HOST}/`, `${HOST}/${ODD}`);
  for (const [target, things] of [[`${EPAPER}/`, 1], [`${EPAPER}/collection.json`, 1], ['', 2]]) {
    const report = await validate(base + target, { fetcher: below(fetcher), limits });
    assert.equal(report.result, 'pass', target);
    assert.equal(report.counts.things, things, target);
    assert.deepEqual(newRules(report), ['CRL-004', 'LNK-005'], target);
  }
});

test('a root below an odd escape can link a Thing that has a listing', async (t) => {
  const store = new Copy(t);
  const root = JSON.stringify({
    ...JSON.parse(store.read('catalog.json')),
    links: [{ rel: 'child', href: `${BASE}${CORES3}/collection.json`, type: 'application/json', title: 'Site1' }],
  });
  const special = (url) => (url.host === 'network.example.org' ? new Response(url.pathname === '/catalog.json' ? root : '', { status: url.pathname === '/catalog.json' ? 200 : 404 }) : undefined);
  const report = await validate(`https://network.example.org/${ODD}store/`, {
    fetcher: (href, init) => server(store, { special }).fetcher(href.replace(`${ODD}store/`, ''), init), limits,
  });
  assert.equal(report.counts.data_files, 1);
});

test('the newest months are checked with a long description and below an odd escape', async () => {
  const store = new Months(monthsBack('2026-12', 5));
  const collection = JSON.parse(store.read(`${EPAPER}/collection.json`));
  collection.description = 'A sensor on a roof. '.repeat(600);
  store.set('collection.json', collection);
  const { fetcher } = server(store);
  const target = `${BASE}${EPAPER}/`;
  const options = { mode: 'json', maxMonths: 2, limits };
  const listed = await validate(target, { ...options, fetcher });
  assert.deepEqual([listed.result, listed.partial, listed.counts.items, newRules(listed)], ['pass', true, 2, ['CRL-012']]);
  const odd = await validate(target.replace(`${HOST}/`, `${HOST}/${ODD}`), { ...options, fetcher: below(fetcher) });
  assert.deepEqual([odd.result, odd.partial, odd.counts.items, newRules(odd)], ['pass', true, 2, ['CRL-004', 'CRL-012']]);
});

test('an abort and the time limit end a wait in a check of the newest months', async () => {
  const store = new Months(monthsBack('2026-12', 5));
  const special = (url) => (url.searchParams.get('prefix')?.includes('month=12') || url.pathname.endsWith('data_0000.json') ? new Response('', { status: 503 }) : undefined);
  const options = { mode: 'json', maxMonths: 2, fetcher: server(store, { special }).fetcher };
  const start = performance.now();
  await assert.rejects(validate(`${BASE}${EPAPER}/`, { ...options, limits: { waitMs: 8000 }, signal: AbortSignal.timeout(300) }), { name: 'TimeoutError' });
  const report = await validate(`${BASE}${EPAPER}/`, { ...options, limits: { waitMs: 8000, totalMs: 500 } });
  assert.equal(report.result, 'incomplete');
  assert.ok(newRules(report).includes('CRL-002'));
  assert.ok(performance.now() - start < 5000);
});
