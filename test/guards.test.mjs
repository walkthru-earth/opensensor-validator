// What a hostile or a broken store can do to the tool. No case may crash it, hang it, hide the fault of another
// document, or give a pass for something that was not checked.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { parquetMetadata } from 'hyparquet';
import { ByteWriter } from 'hyparquet-writer';
import { writeMetadata } from 'hyparquet-writer/src/metadata.js';
import { LIMITS, Stopped, TooLarge, isPublicHttps } from '../src/core/http.mjs';
import { parsePage } from '../src/core/listing.mjs';
import { checkPages, checkShape, checkStatistics, rangeOf, skimStruct, unpackLz4 } from '../src/core/pages.mjs';
import { readRows } from '../src/core/parquet.mjs';
import { EntryError, exitCodeOf, textOf, validate } from '../src/index.mjs';
import { loadSpec } from '../src/node/spec.mjs';
import { Report } from '../src/core/report.mjs';
import { CORES3, Copy, DAY, EPAPER, FILE, FIXTURE, MONTH } from './store.mjs';
import { BASE, PREFIX, limits, newRules, server } from './web.mjs';

const parquet = `${FILE}.parquet`;
const item = `${FILE}.json`;
const collection = `${EPAPER}/collection.json`;
const quick = (most, work) => {
  const start = performance.now();
  const result = work();
  assert.ok(performance.now() - start < most, `it took ${Math.round(performance.now() - start)} ms`);
  return result;
};
const web = (store, options = {}, serve = {}) => validate(BASE, { fetcher: server(store, serve).fetcher, limits, ...options });
const incomplete = (report, rules, text) => {
  assert.deepEqual(newRules(report), rules.toSorted(), text);
  assert.equal(report.result, 'incomplete', text);
  assert.equal(report.complete, false, text);
  assert.equal(exitCodeOf(report), 2, text);
};

// Hostile values

const deep = (() => {
  let value = 1;
  for (let i = 0; i < 3000; i += 1) value = [value];
  return value;
})();
const SHAPES = [{ toString: 1, valueOf: 1 }, null, [{ toString: 1 }], '\u0000%', -1e308, deep];
// Every path of a document. One entry of a list stands for the others.
const pathsOf = (value, path = []) => (value === null || typeof value !== 'object' ? [path]
  : [path, ...(Array.isArray(value) ? [[0, value[0]]].filter(([, v]) => v !== undefined) : Object.entries(value)).flatMap(([k, v]) => pathsOf(v, [...path, k]))]);
const put = (doc, path, value) => {
  if (path.length === 0) return value;
  const copy = structuredClone(doc);
  let at = copy;
  for (const key of path.slice(0, -1)) at = at[key];
  at[path.at(-1)] = value;
  return copy;
};
// Two faults that every run has to report, whatever this document holds. One is in the same Thing, one in another.
const OTHERS = [`${DAY}/data_0300.json`, `${CORES3}/year=2026/month=12/day=23/data_1830.json`];
const plant = (store) => { for (const path of OTHERS) store.json(path, (d) => { d.assets.data['file:size'] += 1; }); };
const planted = (report) => OTHERS.every((path) => report.findings.some((f) => f.rule === 'OST-ITM-003' && f.path === path));

for (const path of ['catalog.json', collection, `${EPAPER}/year=2026/catalog.json`, `${MONTH}/catalog.json`, item]) {
  test(`hostile values in every field of ${path.split('/').slice(-2).join('/')}`, async (t) => {
    const store = new Copy(t);
    plant(store);
    const doc = JSON.parse(store.read(path));
    for (const at of pathsOf(doc)) {
      for (const [i, shape] of SHAPES.entries()) {
        store.write(path, JSON.stringify(put(doc, at, shape)));
        const report = await validate(store.root, { mode: 'deep' });
        assert.ok(planted(report), `${at.join('.')} shape ${i} hides another fault`);
      }
    }
  });
}

test('hostile values in every field of the footer keys', async (t) => {
  for (const name of ['opensensor', 'geo']) {
    const store = new Copy(t);
    plant(store);
    const before = store.read(parquet);
    let doc;
    store.key(FILE, name, (d) => { doc = d; });
    for (const at of pathsOf(doc)) {
      for (const [i, shape] of SHAPES.entries()) {
        store.write(parquet, before);
        store.key(FILE, name, (d) => put(d, at, shape));
        const report = await validate(store.root, { mode: 'deep' });
        assert.ok(planted(report), `${name} ${at.join('.')} shape ${i} hides another fault`);
      }
    }
  }
});

test('hostile values that name the listing', async (t) => {
  const store = new Copy(t);
  const doc = JSON.parse(store.read(collection));
  for (const at of pathsOf(doc).filter(([key]) => ['partition:glob', 'storage:schemes'].includes(key))) {
    for (const shape of SHAPES) {
      store.write(collection, JSON.stringify(put(doc, at, shape)));
      const report = await web(store);
      assert.equal(report.counts.data_files, 4, at.join('.'));
    }
  }
});

test('a check that stops is a finding on its document and the run is incomplete', async (t) => {
  const store = new Copy(t);
  store.json(collection, (d) => { d['partition:glob'] = { toString: 1 }; });
  const report = await validate(store.root);
  assert.ok(newRules(report).includes('CRL-010'));
  assert.equal(report.complete, false);
  assert.equal(report.counts.data_files, 4);
});

test('values that are not numbers are compared without a stop', async (t) => {
  const store = new Copy(t);
  const bad = { toString: 1 };
  store.json(item, (d) => {
    d.bbox = [bad, bad, bad, bad];
    d.assets.data['table:columns'][0].statistics = { minimum: bad, maximum: bad, mean: bad, valid_percent: bad };
  });
  store.json(`${DAY}/data_0300.json`, (d) => { d.id = bad; });
  store.json(collection, (d) => { d.extent.spatial.bbox[0] = [bad, bad, bad, bad]; });
  const report = await validate(store.root);
  assert.ok(!newRules(report).includes('CRL-010'), JSON.stringify(report.findings.filter((f) => f.rule === 'OST-CRL-010')));
  assert.ok(newRules(report).includes('ITM-010'));
});

// Listings

const LIST = '<ListBucketResult>';
const END = '</ListBucketResult>';
const answers = (text, status = 200) => ({ special: (url) => (url.searchParams.has('list-type') ? new Response(text, { status }) : undefined) });

test('a listing that fails makes the run incomplete', async (t) => {
  const store = new Copy(t);
  store.json(`${MONTH}/catalog.json`, (d) => { d.links.pop(); });
  // Both Collections are in it, so only the way it ends is wrong.
  const some = [EPAPER, CORES3].map((thing) => `<Contents><Key>${PREFIX}${thing}/collection.json</Key></Contents>`).join('');
  for (const [name, serve] of [
    ['HTTP 500', answers('', 500)],
    ['HTTP 429', answers('', 429)],
    ['a web page', answers('<html></html>')],
    ['cut with no next page', answers(`${LIST}<IsTruncated>true</IsTruncated>${some}${END}`)],
    ['cut with an empty next page', answers(`${LIST}<IsTruncated>true</IsTruncated><NextContinuationToken></NextContinuationToken>${some}${END}`)],
    ['no word on whether it is complete', answers(LIST + some + END)],
    ['cut inside an entry', answers(`${LIST}<IsTruncated>false</IsTruncated>${some}<Contents><Key>x</Key>`)],
    ['cut between two entries', answers(`${LIST}<IsTruncated>false</IsTruncated>${some}`)],
    ['an entry with no Key', answers(`${LIST}<IsTruncated>false</IsTruncated>${some}<Contents><Size>1</Size></Contents>${END}`)],
    ['an entry with an attribute', answers(`${LIST}<IsTruncated>false</IsTruncated>${some}<Contents a="b"><Key>x</Key></Contents>${END}`)],
    ['an entry with a prefix', answers(`${LIST}<IsTruncated>false</IsTruncated>${some}<s3:Contents><Key>x</Key></s3:Contents>${END}`)],
    ['an end inside a comment', answers(`${LIST}<IsTruncated>false</IsTruncated>${some}<!-- ${END}`)],
    ['a comment', answers(`${LIST}<IsTruncated>false</IsTruncated>${some}<!-- x -->${END}`)],
    ['a name longer than S3 allows', answers(`${LIST}<IsTruncated>false</IsTruncated>${some}<Contents><Key>${'x'.repeat(1025)}</Key></Contents>${END}`)],
    ['a folder with no name', answers(`${LIST}<IsTruncated>false</IsTruncated>${some}<CommonPrefixes></CommonPrefixes>${END}`)],
    ['no Collection in it', answers(`${LIST}<IsTruncated>false</IsTruncated>${END}`)],
    ['the second page fails', { special: (url) => (url.searchParams.has('continuation-token') ? new Response('', { status: 403 }) : undefined) }],
  ]) {
    const report = await web(store, {}, serve);
    incomplete(report, ['CRL-001', 'LNK-005'], name);
    assert.equal(report.listing, false, name);
  }
});

test('a store that says it gives no listing is not at fault', async (t) => {
  const store = new Copy(t);
  for (const status of [401, 403, 404, 405, 501]) {
    const report = await web(store, {}, answers('', status));
    assert.ok(newRules(report).includes('CRL-004'), String(status));
    assert.equal(report.result, 'pass', String(status));
  }
});

test('a hostile listing takes no time', async (t) => {
  const page = (tag) => `${LIST}<IsTruncated>false</IsTruncated>${`<${tag}>`.repeat(Math.floor(1_900_000 / (tag.length + 2)))}${END}`;
  for (const tag of ['Contents', 'CommonPrefixes', 'Key', 'IsTruncated']) {
    quick(500, () => { try { parsePage(page(tag)); } catch (e) { assert.match(e.message, /cut/); } });
  }
  quick(1000, () => parsePage(`${LIST}<IsTruncated>false</IsTruncated>${'<Contents><Key></Key></Contents>'.repeat(60_000)}${END}`));
  quick(1000, () => parsePage(`${LIST}<IsTruncated>false</IsTruncated>${'<Contents><Key>&#</Key></Contents>'.repeat(50_000)}${END}`));
  incomplete(await web(new Copy(t), {}, answers('x'.repeat(2 * 1024 * 1024 + 1))), ['CRL-008', 'LNK-005']);
});

test('a listing with more names than the limit is not read on, and the run is incomplete', async (t) => {
  incomplete(await web(new Copy(t), { limits: { ...limits, listNames: 10 } }), ['CRL-008', 'LNK-005']);
});

test('a rule with very many findings keeps a part of them and the count of all', async (t) => {
  const store = new Copy(t);
  const unknown = (name) => Array.from({ length: 1100 }, (_, i) => `<Contents><Key>${PREFIX}${EPAPER}/${name(i)}</Key></Contents>`).join('');
  const all = store.files().filter((path) => path.startsWith(EPAPER)).map((path) => `<Contents><Key>${PREFIX}${path}</Key></Contents>`).join('');
  for (const [name, rule, result] of [[(i) => `x${i}`, 'OST-NAM-003', 'pass'], [(i) => `year=2026/month=12/day=23/x${i}.json`, 'OST-NAM-001', 'fail']]) {
    const special = (url) => (url.searchParams.get('prefix')?.includes(EPAPER) ? new Response(`${LIST}<IsTruncated>false</IsTruncated>${all}${unknown(name)}${END}`) : undefined);
    const report = await web(store, {}, { special });
    assert.equal(report.findings.filter((f) => f.rule === rule).length, 1000);
    assert.equal(report.summary.by_rule[rule], 1100);
    assert.deepEqual(report.findings_left_out, { [rule]: { board: 100 } });
    assert.equal(report.result, result);
    assert.match(textOf(report, { all: true }), /and 100 more, which the report leaves out/);
  }
});

test('findings that are left out still decide the result', () => {
  for (const [rule, result, complete] of [['ITM-003', 'fail', true], ['CRL-001', 'incomplete', false], ['NAM-003', 'pass', true]]) {
    const report = new Report();
    for (let i = 0; i < 2500; i += 1) for (let twice = 0; twice < 2; twice += 1) report.add(rule, `file ${i}`, 'x');
    const { findings, summary, ...rest } = report.finish({});
    assert.deepEqual([findings.length, rest.result, rest.complete, rest.findings_left_out], [1000, result, complete, { [`OST-${rule}`]: { board: 1500 } }]);
    assert.equal(summary.by_rule[`OST-${rule}`], 2500);
    assert.equal(summary.error + summary.info, 2500);
  }
});

// Things of a store, on its own host or on another one.
const thingAt = (i, base = '') => `${base}thing=c89980f8-6bf1-4f99-b7ac-${String(i).padStart(12, '0')}/`;
const heldIn = (report, rule, thing) => report.findings.filter((f) => f.rule === `OST-${rule}` && f.path.startsWith(thing)).length;

test('a Thing with very many findings hides no other Thing', () => {
  for (const base of ['', 'https://example.org/x/', 'boards/']) {
    const report = new Report();
    const [first, second, third] = [1, 2, 3].map((i) => thingAt(i, base));
    // Warnings and infos come first, so the order of the list is not that of the calls.
    for (const rule of ['NAM-003', 'NAM-004', 'ITM-003']) for (let i = 0; i < 1500; i += 1) report.add(rule, `${first}x${i}`, 'x');
    for (let i = 0; i < 5; i += 1) for (const rule of ['NAM-004', 'ITM-003']) report.add(rule, `${second}x${i}`, 'x');
    report.add('ITM-003', `${third}x`, 'x');
    // Each kind of document has its own first one.
    for (let i = 0; i < 1001; i += 1) report.add('DOC-001', `${first}year=${1000 + i}/catalog.json`, 'x');
    for (const path of ['year=2025/catalog.json', 'year=2026/catalog.json', 'x.json']) report.add('DOC-001', second + path, 'x');
    const done = report.finish({});
    const { findings, findings_left_out: left, summary, result } = done;
    assert.deepEqual(['ITM-003', 'NAM-004', 'NAM-003'].map((rule) => [first, second, third].map((thing) => heldIn(done, rule, thing))), [[1000, 1, 1], [1000, 1, 0], [1000, 0, 0]]);
    assert.deepEqual(findings.filter((f) => f.rule === 'OST-DOC-001' && f.path.startsWith(second)).map((f) => f.path), [`${second}x.json`, `${second}year=2025/catalog.json`]);
    assert.deepEqual(left, { 'OST-DOC-001': { host: 2 }, 'OST-ITM-003': { board: 504 }, 'OST-NAM-004': { board: 504 }, 'OST-NAM-003': { board: 500 } });
    assert.deepEqual(summary, { error: 2510, warning: 1505, info: 1500, by_rule: { 'OST-DOC-001': 1004, 'OST-ITM-003': 1506, 'OST-NAM-004': 1505, 'OST-NAM-003': 1500 } });
    assert.equal(result, 'fail');
    const order = findings.map((f) => `${['error', 'warning', 'info'].indexOf(f.severity)} ${f.rule} ${f.path}`);
    assert.deepEqual(order, order.toSorted());
  }
});

test('the first findings of Things have a limit too', () => {
  const report = new Report();
  for (let i = 0; i < 1200; i += 1) report.add('ITM-003', `${thingAt(0)}x${i}`, 'x');
  for (let thing = 1; thing <= 5000; thing += 1) for (const name of ['a', 'b']) report.add('ITM-003', thingAt(thing) + name, 'x');
  const done = report.finish({});
  assert.deepEqual([done.findings.length, done.findings_left_out, done.summary.error], [2000, { 'OST-ITM-003': { board: 9200 } }, 11_200]);
  assert.deepEqual([1, 1000, 1001].map((thing) => heldIn(done, 'ITM-003', thingAt(thing))), [1, 1, 0]);
});

test('paths of no Thing count as one Thing', () => {
  const report = new Report();
  for (let i = 0; i < 1200; i += 1) report.add('NAM-003', `${thingAt(0)}x${i}`, 'x');
  // The second one is a folder of the root with a wrong name.
  for (const path of ['', 'thing=x/', 'thing=y/']) report.add('NAM-003', path, 'x');
  const { findings, findings_left_out: left } = report.finish({});
  assert.deepEqual([findings.length, findings[0].path, left], [1001, '', { 'OST-NAM-003': { board: 202 } }]);
});

test('a second Thing keeps its finding in a folder and on the web', async (t) => {
  const store = new Copy(t);
  // CORES3 is linked first or last, so each of the two is the one with very many findings once.
  for (const [many, few] of [[EPAPER, CORES3], [CORES3, EPAPER]]) {
    store.json('catalog.json', (d) => {
      const links = [many, few].map((thing) => d.links.find((l) => l.href === `./${thing}/collection.json`));
      d.links = [...d.links.filter((l) => l.rel !== 'child'), ...links];
    });
    for (let i = 0; i < 1100; i += 1) store.write(`${many}/x${i}`, '');
    for (let i = 0; i < 2; i += 1) store.write(`${few}/x${i}`, '');
    for (const [where, report] of [['folder', await validate(store.root, { mode: 'json' })], ['web', await web(store, { mode: 'json' }, { pageSize: 1000 })]]) {
      assert.deepEqual([heldIn(report, 'NAM-003', `${many}/`), heldIn(report, 'NAM-003', `${few}/`), report.findings_left_out, report.summary.by_rule['OST-NAM-003']], [1000, 1, { 'OST-NAM-003': { board: 101 } }, 1102], where);
      assert.match(textOf(report, { all: true }), /and 101 more, which the report leaves out/);
    }
    // One Thing alone has only its own limit.
    const alone = await validate(store.at(many), { mode: 'json' });
    assert.deepEqual([heldIn(alone, 'NAM-003', ''), alone.findings_left_out], [1000, { 'OST-NAM-003': { board: 100 } }]);
    for (const thing of [many, few]) for (const path of store.files().filter((p) => /\/x\d+$/.test(p) && p.startsWith(thing))) store.remove(path);
  }
});

test('a second Thing keeps its finding in a folder below the root', async (t) => {
  const store = new Copy(t);
  mkdirSync(store.at('boards'));
  for (const thing of [EPAPER, CORES3]) {
    renameSync(store.at(thing), store.at(`boards/${thing}`));
    // Where the Collection says that it is listed.
    store.write(`boards/${thing}/collection.json`, String(store.read(`boards/${thing}/collection.json`)).replaceAll(`${PREFIX}thing=`, `${PREFIX}boards/thing=`));
  }
  store.json('catalog.json', (d) => { for (const l of d.links) if (l.rel === 'child') l.href = l.href.replace('./', './boards/'); });
  const { links } = JSON.parse(store.read('catalog.json'));
  const [many, few] = links.filter((l) => l.rel === 'child').map((l) => l.href.slice(2, -'collection.json'.length));
  for (let i = 0; i < 1100; i += 1) store.write(`${many}x${i}`, '');
  for (let i = 0; i < 2; i += 1) store.write(`${few}x${i}`, '');
  const report = await web(store, { mode: 'json' }, { pageSize: 1000 });
  assert.deepEqual([heldIn(report, 'NAM-003', many), heldIn(report, 'NAM-003', few), report.findings_left_out], [1000, 1, { 'OST-NAM-003': { board: 101 } }]);
});

test('names inside a Thing are no other Things', () => {
  const report = new Report();
  // The owner of the first Thing can give its files any name. These must not use the places of the other Things.
  for (let i = 0; i < 3000; i += 1) report.add('NAM-003', `${thingAt(0)}${thingAt(i)}x`, 'x');
  report.add('NAM-003', `${thingAt(1)}x`, 'x');
  const done = report.finish({});
  assert.deepEqual([done.findings.length, heldIn(done, 'NAM-003', thingAt(1)), done.findings_left_out], [1001, 1, { 'OST-NAM-003': { board: 2000 } }]);
});

test('the Thing of a very long path is found in no time', () => {
  for (const part of ['/', 'a/', 'a', 'thing=', `thing=${'a'.repeat(35)}x/`]) quick(1000, () => new Report().add('NAM-003', part.repeat(1e6 / part.length), 'x'));
});

// Nothing to check

test('a store with nothing in it is not a pass', async (t) => {
  const store = new Copy(t);
  for (const thing of [EPAPER, CORES3]) {
    store.remove(`${thing}/year=2026/month=12/day=23`);
    store.json(`${thing}/year=2026/month=12/catalog.json`, (d) => { d.links = d.links.filter((l) => l.rel !== 'item'); });
  }
  for (const mode of ['json', 'header', 'deep']) incomplete(await validate(store.root, { mode }), ['CRL-009'], `local ${mode}`);
  incomplete(await web(store), ['CRL-009'], 'web with a listing');
  incomplete(await web(store, { list: false }), ['CRL-004', 'CRL-009'], 'web without a listing');
  incomplete(await web(store, { list: false }, {}), ['CRL-004', 'CRL-009']);
  store.json('catalog.json', (d) => { d.links = d.links.filter((l) => l.rel !== 'child'); });
  store.remove(EPAPER);
  store.remove(CORES3);
  incomplete(await validate(store.root), ['CRL-009'], 'no Thing');
});

test('one Thing with no file is named beside a full one', async (t) => {
  const store = new Copy(t);
  store.remove(`${DAY}`);
  store.json(`${MONTH}/catalog.json`, (d) => { d.links = d.links.filter((l) => l.rel !== 'item'); });
  const report = await validate(store.root);
  incomplete(report, ['CRL-009']);
  assert.equal(report.findings.find((f) => f.rule === 'OST-CRL-009').path, `${EPAPER}/`);
});

test('no rule of an incomplete run can be lowered', async () => {
  for (const n of ['001', '002', '008', '009', '010', '011']) {
    await assert.rejects(validate(FIXTURE, { severity: { [`OST-CRL-${n}`]: 'info' } }), EntryError, n);
  }
});

// Links of the file system

test('a symbolic link is never followed, and nothing of its target is shown', async (t) => {
  const outside = `${new Copy(t).root}/secret.json`;
  writeFileSync(outside, 'SECRET token');
  for (const path of ['catalog.json', collection, item, parquet, `${EPAPER}/README.md`, `${EPAPER}/thumbnail.png`]) {
    for (const mode of ['json', 'deep']) {
      const store = new Copy(t);
      store.remove(path);
      symlinkSync(outside, store.at(path));
      const report = await validate(store.root, { mode });
      assert.ok(report.findings.some((f) => f.rule === 'OST-CRL-011' && f.path === path), `${path} in ${mode} mode`);
      assert.notEqual(report.result, 'pass', path);
      assert.doesNotMatch(JSON.stringify(report), /SECRET/, path);
    }
  }
});

test('a link to a good copy is refused too, as a file, a folder, or a Thing', async (t) => {
  for (const path of [item, DAY, MONTH, EPAPER]) {
    const store = new Copy(t);
    const away = `${new Copy(t).root}/away`;
    // A document behind the link says where it was read from.
    for (const name of ['catalog.json', 'collection.json']) if (store.files().includes(`${path}/${name}`)) store.json(`${path}/${name}`, () => ({ type: 'SECRET' }));
    renameSync(store.at(path), away);
    symlinkSync(away, store.at(path));
    const report = await validate(store.root, { mode: 'deep' });
    assert.ok(newRules(report).includes('CRL-011'), path);
    assert.doesNotMatch(JSON.stringify(report), /SECRET/, path);
    assert.notEqual(report.result, 'pass', path);
  }
});

test('a link with the name of a file the tool leaves out is still reported', async (t) => {
  const store = new Copy(t);
  writeFileSync(store.at(`${EPAPER}/.DS_Store`), 'x');
  assert.deepEqual(newRules(await validate(store.root)), []);
  store.remove(`${EPAPER}/.DS_Store`);
  symlinkSync(store.at(parquet), store.at(`${EPAPER}/.DS_Store`));
  incomplete(await validate(store.root), ['CRL-011']);
});

test('a Thing folder that is a link and that no Catalog names is still reported', async (t) => {
  const store = new Copy(t);
  symlinkSync(store.at(EPAPER), store.at('thing=00000000-0000-4000-8000-000000000000'));
  incomplete(await validate(store.root), ['CRL-011']);
});

test('a link at the root is reported as one in a Thing folder is', async (t) => {
  for (const [name, target] of [['notes.txt', 'catalog.json'], ['maps', EPAPER], ['.DS_Store', 'catalog.json'], ['gone', 'nothing']]) {
    const store = new Copy(t);
    symlinkSync(store.at(target), store.at(name));
    const report = await validate(store.root);
    incomplete(report, ['CRL-011'], name);
    assert.deepEqual(report.findings.filter((f) => f.rule === 'OST-CRL-011').map((f) => f.path), [name]);
  }
  // A real file that nothing names is no link.
  const store = new Copy(t);
  writeFileSync(store.at('.DS_Store'), 'x');
  writeFileSync(store.at('notes.txt'), 'x');
  // A folder with another name is no Thing.
  mkdirSync(store.at('maps'));
  assert.deepEqual(newRules(await validate(store.root)), []);
});

test('a pipe does not hang the tool', async (t) => {
  const store = new Copy(t);
  for (const path of [item, 'catalog.json']) {
    store.remove(path);
    execFileSync('mkfifo', [store.at(path)]);
    const report = await validate(store.root);
    assert.ok(report.findings.some((f) => f.rule === 'OST-CRL-011' && f.path === path), path);
  }
});

test('the store itself can be behind a link', async (t) => {
  const store = new Copy(t);
  const link = `${store.root}-link`;
  symlinkSync(store.root, link);
  t.after(() => rmSync(link));
  assert.equal((await validate(link, { mode: 'deep' })).result, 'pass');
});

test('a parse error does not quote the document', async (t) => {
  const store = new Copy(t);
  for (const text of ['SECRET', '{"a": SECRET}', `{"a":1}${' '.repeat(100)}SECRET`, '{"SECRET', Buffer.from([0x53, 0xff])]) {
    store.write(item, text);
    const report = await validate(store.root);
    assert.match(report.findings.find((f) => f.rule === 'OST-DOC-001').message, /^it is not (JSON|UTF-8 text)/);
    assert.doesNotMatch(JSON.stringify(report), /SECRET/);
  }
});

// Hosts

test('only a public name is read', () => {
  for (const host of [
    'localhost', 'localhost.', 'LOCALHOST', 'a.localhost', 'a.local', 'a.local.', 'x.internal.', 'x.lan', 'x.lan.', 'x.home.arpa', 'x.home.arpa.',
    'router', 'router.', 'a..', '10.0.0.1', '10.0.0.1.', '127.1', '127.0.0.1', '169.254.169.254', '192.168.1.1', '172.16.0.1', '100.64.0.1', '0', '8.8.8.8',
    '2130706433', '0x7f000001', '0x7f.1', '017700000001', '[::1]', '[::]', '[fe80::1]', '[fd00::1]', '[::ffff:10.0.0.1]', '[::ffff:a00:1]', '[64:ff9b::7f00:1]',
    '１２７.0.0.1',
  ]) assert.equal(isPublicHttps(`https://${host}/x`), false, host);
  for (const host of ['data.source.coop', 'example.org', 'example.org.', 'example.org:8443', 'local.example.org', 'lan.example.org', '10.example.org']) {
    assert.equal(isPublicHttps(`https://${host}/x`), true, host);
  }
});

test('a long host name is refused at once', () => {
  for (const host of [`${'a'.repeat(300)}.org`, `${'a.'.repeat(200)}org`, `a${'.'.repeat(200_000)}b`, `a.b${'.'.repeat(200_000)}`]) {
    quick(1000, () => assert.equal(isPublicHttps(`https://${host}/x`), false));
  }
  for (const host of ['x.lan..', 'example.org..']) assert.equal(isPublicHttps(`https://${host}/x`), false, host);
});

// Answers of a web store

test('a range answer that does not state its range still gives the size', async (t) => {
  // The file of the CoreS3 is larger than the first range, so the bytes of the answer are not the whole file.
  const path = OTHERS[1].replace('.json', '.parquet');
  const store = new Copy(t);
  const bytes = store.read(path);
  assert.ok(bytes.length > 8192);
  for (const header of [undefined, 'bytes 0-99/*', `bytes 0-99/${bytes.length}`, `bytes 0-${bytes.length - 1}/${bytes.length + 5}`, 'bytes=1']) {
    const special = (url, headers) => {
      if (!decodeURIComponent(url.pathname).endsWith(path) || !headers.range) return undefined;
      const count = Number(headers.range.slice('bytes=-'.length));
      return new Response(bytes.subarray(-count), { status: 206, headers: header ? { 'content-range': header } : {} });
    };
    assert.deepEqual(newRules(await web(store, {}, { special })), ['CRL-005'], header);
    const wrong = new Copy(t);
    wrong.json(OTHERS[1], (d) => { d.assets.data['file:size'] += 1; });
    assert.deepEqual(newRules(await web(wrong, {}, { special })), ['CRL-005', 'ITM-003'], header);
  }
});

test('403 and 429 are reads that failed, not missing objects', async (t) => {
  const store = new Copy(t);
  for (const status of [403, 429]) {
    for (const path of [item, parquet, `${EPAPER}/README.md`, `${MONTH}/catalog.json`]) {
      const special = (url) => (decodeURIComponent(url.pathname).endsWith(path) ? new Response('', { status }) : undefined);
      incomplete(await web(store, {}, { special }), ['CRL-001'], `${status} ${path}`);
    }
  }
  const nothing = { special: () => new Response('', { status: 403 }) };
  await assert.rejects(validate(`${BASE}${EPAPER}/`, { limits, fetcher: server(store, nothing).fetcher }), EntryError);
});

test('a file that goes away or changes between two reads of its footer is a read that failed', async (t) => {
  const store = new Copy(t);
  // A long key makes the footer larger than the first range, so that every read of it needs a second one.
  store.key(FILE, 'geo', (d) => { d.padding = 'x'.repeat(9000); });
  const bytes = store.read(parquet);
  const other = new Copy(t);
  other.key(FILE, 'geo', (d) => { d.padding = 'x'.repeat(9001); });
  const same = await web(store);
  for (const [name, second] of [
    ['gone', () => new Response('', { status: 404 })],
    ['another file', (range) => [other.read(parquet), range]],
    ['not Parquet any more', (range) => [Buffer.alloc(bytes.length), range]],
    ['shorter', (range) => [bytes.subarray(100), range]],
  ]) {
    let reads = 0;
    const special = (url, headers) => {
      if (!decodeURIComponent(url.pathname).endsWith(parquet)) return undefined;
      reads += 1;
      if (reads === 1) return undefined;
      const answer = second(Number(headers.range?.slice('bytes=-'.length)));
      if (answer instanceof Response) return answer;
      const [file, count] = answer;
      return new Response(file.subarray(-count), { status: 206, headers: { 'content-range': `bytes ${file.length - count}-${file.length - 1}/${file.length}` } });
    };
    // One file at a time, so that no other footer widens the first range.
    const report = await web(store, { maxFiles: 1, limits: { ...limits, concurrency: 1 } }, { special });
    assert.ok(reads >= 2, name);
    assert.ok(report.findings.some((f) => f.rule === 'OST-CRL-001' && f.path === parquet), `${name}, ${newRules(report)}`);
    assert.ok(!newRules(report).includes('PQT-001'), name);
    assert.equal(report.complete, false, name);
  }
  assert.equal(same.complete, true);
});

test('an unread newest file says nothing about the template of the Collection', async (t) => {
  const store = new Copy(t);
  // The older files name an older template, which is right as long as the newest file has that of the Collection.
  const old = [`${DAY}/data_0300`, `${DAY}/data_0300_02`];
  for (const stem of old) store.key(stem, 'opensensor', (d) => { d.template.sha256 = 'a'.repeat(64); });
  const clean = newRules(await web(store));
  assert.ok(!clean.includes('COL-008'), clean.join());
  for (const path of [parquet, item]) {
    const special = (url) => (decodeURIComponent(url.pathname).endsWith(path) ? new Response('', { status: 500 }) : undefined);
    const report = await web(store, {}, { special });
    assert.deepEqual(newRules(report), [...clean, 'CRL-001'].toSorted(), path);
    assert.equal(report.result, 'incomplete', path);
  }
  // An older file that is not read changes nothing. The newest one still counts.
  store.key(FILE, 'opensensor', (d) => { d.template.sha256 = 'b'.repeat(64); });
  const special = (url) => (decodeURIComponent(url.pathname).endsWith(`${old[0]}.parquet`) ? new Response('', { status: 500 }) : undefined);
  assert.ok(newRules(await web(store, {}, { special })).includes('COL-008'));
});

test('an empty data file is a fault on the web as in a folder', async (t) => {
  const store = new Copy(t);
  store.write(parquet, '');
  for (const mode of ['header', 'deep']) {
    for (const report of [await web(store, { mode }), await validate(store.root, { mode })]) {
      assert.ok(newRules(report).includes('PQT-001'), mode);
      assert.equal(report.result, 'fail', mode);
      assert.equal(report.complete, true, mode);
    }
  }
});

test('an answer that is a part of a document nobody asked a part of is not read as the whole', async (t) => {
  const special = (url) => (url.pathname.endsWith('data_0315.json') ? new Response('{}', { status: 206 }) : undefined);
  incomplete(await web(new Copy(t), {}, { special }), ['CRL-001']);
});

// Limits of the tool

test('a limit of the tool is not a fault of the store', async (t) => {
  const store = new Copy(t);
  for (const [name, value, mode] of [
    ['footerBytes', 5000, 'header'], ['dataBytes', 6000, 'deep'], ['rows', 80, 'deep'], ['unpackedBytes', 9000, 'deep'], ['cells', 900, 'deep'], ['jsonBytes', 20_000, 'json'],
  ]) {
    const report = await validate(store.root, { mode, limits: { [name]: value } });
    assert.ok(newRules(report).includes('CRL-008'), name);
    assert.equal(report.summary.error, 0, name);
    assert.equal(report.result, 'incomplete', name);
  }
});

test('a document that names one extension many times is checked in a moment', async (t) => {
  const store = new Copy(t);
  store.json(collection, (d) => { d.stac_extensions = Array(200).fill(d.stac_extensions).flat(); });
  const { stac } = loadSpec();
  const doc = JSON.parse(store.read(collection));
  // One name for each schema, whatever the document says.
  const { errors } = stac({ ...doc, 'storage:schemes': 1 });
  assert.equal(errors.length, new Set(errors).size);
  assert.ok(newRules(await validate(store.root)).includes('DOC-002'));
});

test('a README or a Collection beyond a limit is not searched', async (t) => {
  const long = new Copy(t);
  long.write(`${EPAPER}/README.md`, `${long.read(`${EPAPER}/README.md`)}${' '.repeat(LIMITS.markdownBytes)}`);
  incomplete(await validate(long.root), ['CRL-008'], 'README.md');
  for (const columns of [Array.from({ length: 1001 }, (_, i) => ({ name: `c${i}`, type: 'float' })), Array(1001).fill({}), 'x'.repeat(1001)]) {
    const wide = new Copy(t);
    wide.json(collection, (d) => { d.item_assets.data['table:columns'] = columns; });
    const report = await validate(wide.root);
    assert.match(report.findings.find((f) => f.rule === 'OST-CRL-008' && f.path === collection).message, /more than 1000 columns/);
    assert.equal(report.summary.error, 0);
    assert.equal(report.result, 'incomplete');
  }
});

test('a document with a very long list is not checked entry by entry', async (t) => {
  for (const [path, edit] of [
    [collection, (d) => { d.extent.spatial.bbox = Array.from({ length: 10_001 }, (_, i) => [0, 0, 1, i]); }],
    [`${MONTH}/catalog.json`, (d) => { d.links = Array.from({ length: 10_001 }, () => d.links[0]); }],
  ]) {
    const store = new Copy(t);
    store.json(path, edit);
    const report = await validate(store.root);
    assert.match(report.findings.find((f) => f.rule === 'OST-CRL-008' && f.path === path).message, /list of more than 10000/);
    assert.equal(report.result, 'incomplete');
  }
});

test('a document with an object of very many keys is not checked', async (t) => {
  for (const [path, edit] of [
    [item, (d) => { for (let i = 0; i < 80_000; i += 1) d.properties[`p${i}`] = i; }],
    [item, (d) => { for (let i = 0; i < 80_000; i += 1) d.assets[`p${i}`] = {}; }],
    [collection, (d) => { for (let i = 0; i < 80_000; i += 1) d['opensensor:scales'][`p${i}`] = {}; }],
  ]) {
    const store = new Copy(t);
    store.json(path, edit);
    const report = await validate(store.root, { mode: 'deep' });
    assert.match(report.findings.find((f) => f.rule === 'OST-CRL-008' && f.path === path).message, /object of more than 10000 keys/);
    assert.equal(report.result, 'incomplete');
  }
});

// Below the limit of the keys of one object. Each entry has more than one fault.
// A fault inside an if or a oneOf gives one or two lines more, that this part of the schema does not match.
const FAULTS = Object.fromEntries(Array.from({ length: 9000 }, (_, i) => [`p${i}`, { title: 1 }]));
const faultsIn = (report, rule, path) => {
  const { message } = report.findings.find((f) => f.rule === rule && f.path === path);
  return message.match(/must (be|have|match|contain|NOT)/g).length;
};

test('a document with very many faults is checked up to the first one of each schema', async (t) => {
  for (const [path, edit, rules] of [
    [item, (d) => { Object.assign(d.assets, FAULTS); d.assets.data.title = ''; delete d.assets.data['file:size']; }, { 'OST-DOC-002': 1, 'OST-ITM-001': 2 }],
    [collection, (d) => { d['opensensor:scales'] = FAULTS; }, { 'OST-COL-001': 3 }],
    [collection, (d) => { d.links = Array.from({ length: 9000 }, () => ({ rel: 'item', href: '/x' })); }, { 'OST-COL-001': 2 }],
  ]) {
    const store = new Copy(t);
    store.json(path, edit);
    const report = await validate(store.root, { mode: 'json' });
    assert.deepEqual(Object.fromEntries(Object.keys(rules).map((rule) => [rule, faultsIn(report, rule, path)])), rules, JSON.stringify(rules));
    assert.equal(report.result, 'fail');
  }
});

test('a large document goes to the code of the spec only when its schemas find nothing', () => {
  const doc = JSON.parse(readFileSync(`${FIXTURE}${collection}`));
  const { profile } = loadSpec();
  assert.deepEqual(profile(collection, doc, true), []);
  // No schema sees this one.
  assert.match(profile(collection, { ...doc, 'opensensor:primary': 'nothing' }, true).join(), /primary nothing is not a column/);
  const bad = { ...doc, title: 1, keywords: [], license: 'x' };
  assert.equal(profile(collection, bad, true).length, 1);
  assert.match(profile(collection, bad, true)[0], /^data\/keywords must [^,]+, data must match "then" schema$/);
  assert.ok(profile(collection, bad)[0].split(',').length >= 3);
});

test('a footer key with very many faults is checked up to the first one', async (t) => {
  const store = new Copy(t);
  store.key(FILE, 'opensensor', (d) => { d.sensors = Array(9000).fill({ a: 1 }); });
  assert.equal(faultsIn(await validate(store.root), 'OST-PQT-008', parquet), 1);
  store.key(FILE, 'opensensor', (d) => { d.sensors = Array(10_001).fill({}); });
  const report = await validate(store.root);
  assert.deepEqual(newRules(report), ['CRL-008']);
  assert.match(report.findings.find((f) => f.rule === 'OST-CRL-008').message, /list of more than 10000/);
});

test('a text of many characters is not compared with a pattern', async (t) => {
  const store = new Copy(t);
  store.json(collection, (d) => { d.providers.at(-1).email = `a@${'.'.repeat(60_000)}@`; });
  const report = await validate(store.root);
  assert.deepEqual(newRules(report), ['CRL-008']);
  assert.match(report.findings.find((f) => f.rule === 'OST-CRL-008').message, /text of more than 10000 characters/);
  // Below that limit there can still be many of them, so a long document is a large one.
  store.json(collection, (d) => { d.providers = Array.from({ length: 30 }, () => ({ name: 'x', roles: ['host'], email: `a@${'.'.repeat(9000)}@` })); });
  assert.equal(faultsIn(await validate(store.root), 'OST-COL-001', collection), 2);
});

test('a long description is read, wherever it is, and takes no time', async (t) => {
  const long = 'A sensor on a roof. '.repeat(600);
  const store = new Copy(t);
  store.json(collection, (d) => {
    d.description = long;
    d.providers[0].description = long;
    const [column] = d.item_assets.data['table:columns'];
    Object.assign(column, { description: long, 'opensensor:description_i18n': { ar: long } });
  });
  for (const path of ['catalog.json', `${MONTH}/catalog.json`]) store.json(path, (d) => { d.description = long; });
  assert.deepEqual(newRules(await validate(store.root)), []);
  // The texts that a pattern looks at from every character are hostile ones here, near the limit of a document.
  for (const text of [' '.repeat(1_900_000), `a@${'.'.repeat(1_900_000)}@`, '\u0001'.repeat(300_000)]) {
    for (const [path, edit] of [
      [collection, (d) => { d.description = text; }],
      [collection, (d) => { d.providers[0].description = text; }],
      [collection, (d) => { Object.assign(d.item_assets.data['table:columns'][0], { description: text }); }],
      [collection, (d) => { Object.assign(d.item_assets.data['table:columns'][0], { 'opensensor:description_i18n': { ar: text } }); }],
      [collection, (d) => { Object.values(d['storage:schemes'])[0].description = text; }],
      ['catalog.json', (d) => { d.description = text; }],
      [item, (d) => { d.properties.description = text; }],
      [item, (d) => { d.assets.data.description = text; }],
    ]) {
      const other = new Copy(t);
      other.json(path, edit);
      const start = performance.now();
      const report = await validate(other.root, { mode: 'deep' });
      assert.ok(performance.now() - start < 3000, `it took ${Math.round(performance.now() - start)} ms`);
      assert.ok(!newRules(report).includes('CRL-008'), `${path} ${edit}`);
    }
  }
});

test('only the text of a description has no limit of its own', async (t) => {
  const long = 'x'.repeat(10_001);
  for (const edit of [
    (d) => { d.title = long; },
    (d) => { d.description = { en: long }; },
    (d) => { d.description = [long]; },
    (d) => { d['opensensor:description_i18n'] = { ar: { x: long } }; },
    (d) => { d['opensensor:title_i18n'] = { ar: long }; },
  ]) {
    const store = new Copy(t);
    store.json(collection, edit);
    const report = await validate(store.root, { mode: 'json' });
    assert.match(report.findings.find((f) => f.rule === 'OST-CRL-008')?.message ?? '', /text of more than 10000 characters/, String(edit));
  }
});

test('an extent that starts millions of years ago does not end the process', (t) => {
  // The spec makes one link for each year. A short text can stand for any number of them.
  const store = new Copy(t);
  plant(store);
  store.json(collection, (d) => { d.extent.temporal.interval[0][0] = '-9e8'; });
  const report = command(store.root, 'json');
  assert.match(report.findings.find((f) => f.rule === 'OST-CRL-008' && f.path === collection).message, /more than 9999 years/);
  assert.ok(newRules(report).includes('DOC-002'));
});

// Rows

test('a row out of the window is found in the rows when the footer hides it', async (t) => {
  const store = new Copy(t);
  await store.rows(FILE, (rows) => { rows.event_time_utc_us[40] += 3_600_000_000n; }, { item: false });
  const time = (m) => m.row_groups[0].columns.find((c) => c.meta_data.path_in_schema[0] === 'event_time_utc_us').meta_data;
  store.footer(FILE, (m) => { time(m).statistics.max_value -= 3_600_000_000n; });
  assert.ok(!newRules(await validate(store.root)).includes('ROW-001'));
  assert.ok(newRules(await validate(store.root, { mode: 'deep' })).includes('ROW-001'));
  store.footer(FILE, (m) => { delete time(m).statistics; });
  assert.ok(newRules(await validate(store.root, { mode: 'deep' })).includes('ROW-001'));
});

// Parquet pages whose sizes are not true

const varint = (value) => {
  let left = BigInt(value);
  const out = [];
  do {
    out.push(Number(left & 127n) | (left > 127n ? 128 : 0));
    left >>= 7n;
  } while (left > 0n);
  return out;
};
const number = (value) => varint(value < 0 ? BigInt(value) * -2n - 1n : BigInt(value) * 2n);
const i32 = (value) => [0x15, ...number(value)];
const pageOf = (body, { size = body.length, count = 90, encoding = 0 } = {}) => [
  ...i32(0), ...i32(size), ...i32(body.length), 0x2c, ...i32(count), ...i32(encoding), ...i32(3), ...i32(3), 0, 0, ...body,
];
// Points the co2_ppm column at another page, which is put behind the pages of the board.
const withPage = (store, page, edit = () => {}) => {
  const bytes = store.read(parquet);
  const footer = bytes.readUInt32LE(bytes.length - 8) + 8;
  const at = bytes.length - footer;
  store.write(parquet, Buffer.concat([bytes.subarray(0, at), Buffer.from(page), bytes.subarray(at)]));
  store.footer(FILE, (m) => {
    const chunk = m.row_groups[0].columns.find((c) => c.meta_data.path_in_schema[0] === 'co2_ppm').meta_data;
    Object.assign(chunk, { codec: 'UNCOMPRESSED', data_page_offset: BigInt(at), total_compressed_size: BigInt(page.length) });
    edit(chunk);
  });
};
const levels = [3, 0, 0, 0, 0xb4, 0x01, 1]; // 90 times the level 1
const values = Array.from({ length: 360 }, () => 0);

test('a page of our own is read, so the next cases show their own fault', async (t) => {
  const store = new Copy(t);
  withPage(store, pageOf([...levels, ...values]));
  const got = newRules(await validate(store.root, { mode: 'deep' }));
  assert.ok(!got.includes('PQT-001') && !got.includes('CRL-008'), got.join());
  assert.ok(got.includes('ROW-008'));
});

for (const [name, page, edit, rule, says] of [
  ['a page that unpacks to 2 GB', pageOf([0x10, 0], { size: 2 ** 31 - 1 }), (c) => { c.codec = 'LZ4_RAW'; }, 'CRL-008', 'unpack to more than'],
  ['a page of 2 thousand million values', pageOf([...levels, ...values], { count: 2 ** 31 - 1 }), undefined, 'PQT-001', 'holds 2147483647 values'],
  ['a level run of 200 million values', pageOf([6, 0, 0, 0, 0x80, 0x84, 0xaf, 0xbf, 1, 1, ...values]), undefined, 'PQT-001', 'more values than its page'],
  ['an LZ4 match longer than the page', pageOf([0x1f, 0, 1, 0, ...Array(2000).fill(255), 0], { size: 367 }), (c) => { c.codec = 'LZ4_RAW'; }, 'PQT-001', 'longer than it says'],
  ['an LZ4 block shorter than it says', pageOf([0x10, 0], { size: 367 }), (c) => { c.codec = 'LZ4_RAW'; }, 'PQT-001', 'shorter than it says'],
  ['a page outside its column', pageOf([...levels, ...values]), (c) => { c.total_compressed_size = 40n; }, 'PQT-001', 'not inside its column'],
  ['a column outside the file', pageOf([...levels, ...values]), (c) => { c.total_compressed_size = 2n ** 40n; }, 'PQT-001', 'not inside the file'],
  ['fewer values than rows', pageOf([3, 0, 0, 0, 20, 1, 1, ...values], { count: 10 }), undefined, 'PQT-001', 'holds 10 values in a row group of 90'],
  ['a codec the tool does not read', pageOf([...levels, ...values]), (c) => { c.codec = 'ZSTD'; }, 'CRL-008', 'the codec ZSTD'],
  ['an encoding the tool does not read', pageOf([...levels, ...values], { encoding: 5 }), undefined, 'CRL-008', 'the encoding DELTA_BINARY_PACKED'],
]) {
  test(`${name} costs neither time nor memory`, async (t) => {
    const store = new Copy(t);
    withPage(store, page, edit);
    const before = process.memoryUsage().arrayBuffers;
    const start = performance.now();
    const report = await validate(store.root, { mode: 'deep' });
    assert.ok(performance.now() - start < 2000, `it took ${Math.round(performance.now() - start)} ms`);
    assert.ok(process.memoryUsage().arrayBuffers - before < 100e6);
    // The words show that the guard found it, and not the decoder behind the guard.
    const { message } = report.findings.find((f) => f.rule === `OST-${rule}` && f.path === parquet) ?? {};
    assert.ok(message?.includes(says), `${message}, ${newRules(report).join()}`);
    assert.notEqual(report.result, 'pass');
  });
}

// Whole files of our own. The command runs in a process with a small heap, so a guard that is gone fails here in a
// second and does not take the test runner with it.

const [PLAIN, RLE, RLE_DICTIONARY] = [0, 3, 8];
const v1 = (count, encoding) => [...i32(count), ...i32(encoding), ...i32(3), ...i32(3), 0];
const v2 = (count, encoding, { nulls = 0, rows = count, levels: bytes = 0, plain = false } = {}) => [...[count, nulls, rows, encoding].flatMap(i32), ...(Array.isArray(bytes) ? bytes : i32(bytes)), ...i32(0), ...(plain ? [0x12] : []), 0];
const dictionary = (count) => [...i32(count), ...i32(PLAIN), 0];
// type is 0 for a data page, 2 for a dictionary page and 3 for a data page of version 2. headers are [field, bytes].
const rawPage = (type, headers, body, { packed = i32(body.length), crc } = {}) => {
  let last = crc === undefined ? 3 : 4;
  const structs = headers.flatMap(([field, bytes]) => {
    const head = ((field - last) << 4) | 12;
    last = field;
    return [head, ...bytes];
  });
  return [...i32(type), ...i32(body.length), ...packed, ...(crc === undefined ? [] : i32(crc)), ...structs, 0, ...body];
};
const HUGE = [0x80, 0x84, 0xaf, 0xbf, 1]; // the head of a run of 200 million values
const cell = (name, page, more = {}) => ({ name, page, type: 'INT32', repetition_type: 'REQUIRED', ...more });

// columns is a list of cell. Columns with the same page object share its bytes in the file.
const fileOf = (columns, rows, edit = () => {}) => {
  const at = new Map();
  const parts = [Buffer.from('PAR1')];
  let length = 4;
  for (const { page } of columns) {
    if (at.has(page)) continue;
    at.set(page, length);
    parts.push(Buffer.from(page));
    length += page.length;
  }
  const metadata = {
    version: 2,
    num_rows: BigInt(rows),
    schema: [{ name: 'telemetry', num_children: columns.length }, ...columns.map(({ page, start, ...element }) => element)],
    row_groups: [{
      num_rows: BigInt(rows),
      total_byte_size: BigInt(length),
      columns: columns.map(({ name, type, page, start = 0 }) => ({
        meta_data: {
          type, encodings: ['PLAIN'], path_in_schema: [name], codec: 'UNCOMPRESSED', num_values: BigInt(rows),
          total_uncompressed_size: BigInt(page.length), total_compressed_size: BigInt(page.length), data_page_offset: BigInt(at.get(page) + start),
        },
      })),
    }],
  };
  edit(metadata);
  const writer = new ByteWriter();
  writeMetadata(writer, metadata);
  return Buffer.concat([...parts, Buffer.from(writer.getBuffer()), Buffer.from('PAR1')]);
};
const guard = (file, most = LIMITS) => {
  const bytes = new Uint8Array(file);
  checkPages(bytes, parquetMetadata(bytes, { geoparquet: false }), most);
};
const command = (root, mode) => {
  const run = spawnSync(process.execPath, ['--max-old-space-size=256', fileURLToPath(new URL('../bin/cli.mjs', import.meta.url)), '--json', '--mode', mode, root], { encoding: 'utf8', timeout: 60_000 });
  assert.ok(run.stdout.startsWith('{'), `no report, exit ${run.status}, ${run.stderr.slice(0, 300)}`);
  return JSON.parse(run.stdout);
};
// Deep mode gives a report with one rule more than header mode, on this file, and with the words of the guard.
const refused = (t, file, rule, says) => {
  const store = new Copy(t);
  plant(store);
  store.write(parquet, file);
  store.seal(FILE);
  const [header, full] = [command(store.root, 'header'), command(store.root, 'deep')];
  assert.deepEqual(newRules(full), [...newRules(header), rule].toSorted());
  const { message } = full.findings.find((f) => f.rule === `OST-${rule}` && f.path === parquet) ?? {};
  assert.match(message, says);
  assert.ok(planted(full), 'it hides a fault of another file');
  assert.equal(full.result, 'fail');
};

const two = rawPage(0, [[5, v1(2, PLAIN)]], [1, 0, 0, 0, 2, 0, 0, 0]);
const text = { type: 'BYTE_ARRAY' };
// The indexes of 2 rows, as [width, head of the run, its bytes].
const indexes = (...body) => rawPage(0, [[5, v1(2, RLE_DICTIONARY)]], body);
const pair = rawPage(2, [[7, dictionary(2)]], [1, 0, 0, 0, 2, 0, 0, 0]);
// The first value says that it has 2 thousand million bytes. Only the decoder looks at the length of a value.
const tooLong = rawPage(0, [[5, v1(2, PLAIN)]], [0xff, 0xff, 0xff, 0x7f, 0, 0, 0, 0]);
for (const [name, file, rule, says] of [
  ['two columns of one name', fileOf([cell('x', rawPage(0, [[5, v1(2, PLAIN)]], [2, 0, 0, 0, 4, 1]), { repetition_type: 'OPTIONAL' }), cell('x', two)], 2),
    'PQT-001', /two columns have the name x/],
  ['a page of version 2 with the header of version 1 too', fileOf([cell('x', rawPage(3, [[5, v1(1, PLAIN)], [8, v2(1e9, RLE_DICTIONARY, { rows: 1 })]], [1, ...HUGE, 1]))], 1),
    'PQT-001', /does not have the one header of its type/],
  ['a dictionary page with the header of a data page too', fileOf([cell('x', [...rawPage(2, [[5, v1(1, PLAIN)], [7, dictionary(1e9)]], []), ...rawPage(0, [[5, v1(1, PLAIN)]], [1, 0, 0, 0])], { type: 'BOOLEAN' })], 1),
    'PQT-001', /does not have the one header of its type/],
  ['a page with the header of another type', fileOf([cell('x', rawPage(3, [[5, v1(2, PLAIN)]], [1, 0, 0, 0, 2, 0, 0, 0]))], 2),
    'PQT-001', /does not have the one header of its type/],
  ['a page size that is not a whole number', fileOf([cell('x', rawPage(0, [[5, v1(2, PLAIN)]], [1, 0, 0, 0, 2, 0, 0, 0], { packed: [0x17, 0, 0, 0, 0, 0, 0, 0x1e, 0x40] }))], 2),
    'PQT-001', /is not inside its column/],
  ['two dictionary pages', fileOf([cell('x', [...rawPage(2, [[7, dictionary(1)]], [1, 0, 0, 0]), ...rawPage(2, [[7, dictionary(1)]], [1, 0, 0, 0]), ...two])], 2),
    'PQT-001', /a dictionary page that is not the first page/],
  // The decoder ignores these levels, so it would read a run that no check has seen.
  ['levels in a column that has none', fileOf([cell('x', rawPage(3, [[8, v2(2, RLE_DICTIONARY, { levels: 7, plain: true })]], [1, ...HUGE, 1, 1, 4, 1]))], 2),
    'PQT-001', /levels that do not fit/],
  ['a length of levels that is not a whole number', fileOf([cell('x', rawPage(3, [[8, v2(2, PLAIN, { nulls: 1, levels: [0x17, 0, 0, 0, 0, 0, 0, 4, 0x40] })]], [3, 2, 5, 0, 0, 0]), { repetition_type: 'OPTIONAL' })], 2),
    'PQT-001', /levels that do not fit/],
  // The decoder reads these indexes in another place than those of a number.
  ['a dictionary of true and false', fileOf([cell('x', rawPage(0, [[5, v1(2, RLE_DICTIONARY)]], [1, 4, 1, 0, ...HUGE, 1]), { type: 'BOOLEAN' })], 2),
    'CRL-008', /a dictionary of BOOLEAN/],
  ['a page with fewer bytes than its values need', fileOf([cell('x', [...rawPage(0, [[5, v1(1, PLAIN)]], [1, 0]), ...rawPage(0, [[5, v1(1, PLAIN)]], [1, 0, 0, 0])])], 2),
    'PQT-001', /does not have the bytes of its values/],
  ['a decimal, which takes a time that grows with the square of its length', fileOf([cell('x', two, { ...text, converted_type: 'DECIMAL' })], 2),
    'CRL-008', /a DECIMAL/],
  ['a schema that counts its columns wrong', fileOf([cell('a', tooLong, text), cell('b', two)], 2, (m) => { m.schema[0].num_children = 1; }),
    'PQT-001', /the schema says it has 1 columns, it lists 2/],
  ['nulls in a column that has none', fileOf([cell('x', rawPage(3, [[8, v2(2, PLAIN, { nulls: 1 })]], [1, 0, 0, 0]))], 2), 'PQT-001', /says it has 1 nulls, its levels have 0/],
  ['runs of true and false', fileOf([cell('x', rawPage(0, [[5, v1(2, RLE)]], [6, 0, 0, 0, ...HUGE, 1]), { type: 'BOOLEAN' })], 2),
    'CRL-008', /the encoding RLE/],
  ['a page header of 70 kB', fileOf([cell('x', rawPage(0, [[5, v1(2, PLAIN)], [6, [0x18, 0xf0, 0xa2, 4, ...Array(70_000).fill(0), 0]]], [1, 0, 0, 0, 2, 0, 0, 0]))], 2),
    'CRL-008', /a page header of \d+ bytes/],
  ['a value that does not end in its page', fileOf([cell('a', tooLong, text)], 2), 'PQT-001', /does not have the bytes of its values/],
  ['a last value that runs on into the next page', fileOf([cell('a', [...rawPage(0, [[5, v1(1, PLAIN)]], [2, 0, 0, 0, 65]), ...rawPage(0, [[5, v1(1, PLAIN)]], [1, 0, 0, 0, 65])], text)], 2),
    'PQT-001', /does not have the bytes of its values/],
  ['a dictionary with a value that does not end in its page', fileOf([cell('a', [...rawPage(2, [[7, dictionary(1)]], [9, 0, 0, 0, 65]), ...indexes(1, 4, 0)], text)], 2),
    'PQT-001', /does not have the bytes of its values/],
  ['indexes with no dictionary', fileOf([cell('x', indexes(1, 4, 1))], 2), 'PQT-001', /indexes and no dictionary/],
  ['an index of one run past the dictionary', fileOf([cell('x', [...pair, ...indexes(2, 4, 2)])], 2), 'PQT-001', /an index past its dictionary/],
  ['a packed index past the dictionary', fileOf([cell('x', [...pair, ...indexes(2, 3, 0b1000, 0)])], 2), 'PQT-001', /an index past its dictionary/],
  ['an index run of 200 million values', fileOf([cell('x', [...pair, ...indexes(1, ...HUGE, 1)])], 2), 'PQT-001', /more values than its page/],
  ['packed indexes that run past the page', fileOf([cell('x', [...pair, ...indexes(2, 3, 0)])], 2), 'PQT-001', /a page ends too early/],
  ['an index into an empty dictionary', fileOf([cell('x', [...rawPage(2, [[7, dictionary(0)]], []), ...indexes(0)])], 2), 'PQT-001', /an index past its dictionary/],
  ['a dictionary in an encoding of indexes', fileOf([cell('x', [...rawPage(2, [[7, [...i32(2), ...i32(RLE_DICTIONARY), 0]]], [1, 0, 0, 0, 2, 0, 0, 0]), ...indexes(1, 4, 1)])], 2),
    'CRL-008', /a dictionary in the encoding RLE_DICTIONARY/],
  ['nulls that the levels do not have', fileOf([cell('x', rawPage(3, [[8, v2(2, PLAIN, { nulls: 2, levels: 2 })]], [4, 1]), { repetition_type: 'OPTIONAL' })], 2),
    'PQT-001', /says it has 2 nulls, its levels have 0/],
  ['nulls that only the levels have', fileOf([cell('x', rawPage(3, [[8, v2(2, PLAIN, { levels: 2 })]], [4, 0, ...Array(8).fill(1)]), { repetition_type: 'OPTIONAL' })], 2),
    'PQT-001', /says it has 0 nulls, its levels have 2/],
  ['a level that is not 0 or 1', fileOf([cell('x', rawPage(3, [[8, v2(2, PLAIN, { levels: 2 })]], [4, 3, ...Array(8).fill(1)]), { repetition_type: 'OPTIONAL' })], 2),
    'PQT-001', /a level that is not 0 or 1/],
  ['levels in the old packed encoding', fileOf([cell('x', rawPage(0, [[5, [...i32(2), ...i32(PLAIN), ...i32(4), ...i32(3), 0]]], [2, 0, 0, 0, 4, 1, ...Array(8).fill(1)]), { repetition_type: 'OPTIONAL' })], 2),
    'CRL-008', /levels in the encoding BIT_PACKED/],
  ['a chunk that says it has fewer values than its pages', fileOf([cell('x', two)], 2, (m) => { m.row_groups[0].columns[0].meta_data.num_values = 1n; }),
    'PQT-001', /the footer says that column x holds 1 values, its pages hold 2/],
  ['a chunk that says it has more values than its pages', fileOf([cell('x', two)], 2, (m) => { m.row_groups[0].columns[0].meta_data.num_values = 3n; }),
    'PQT-001', /the footer says that column x holds 3 values, its pages hold 2/],
  ['a page that does not have its checksum', fileOf([cell('x', rawPage(0, [[5, v1(2, PLAIN)]], [1, 0, 0, 0, 2, 0, 0, 0], { crc: 1 }))], 2),
    'PQT-001', /a page of column x does not have its CRC/],
  ['a dictionary that does not have its checksum', fileOf([cell('x', [...rawPage(2, [[7, dictionary(2)]], [1, 0, 0, 0, 2, 0, 0, 0], { crc: 0 }), ...indexes(1, 4, 1)])], 2),
    'PQT-001', /a page of column x does not have its CRC/],
  ['a file that does not start with PAR1', Buffer.concat([Buffer.from('XXXX'), fileOf([cell('x', two)], 2).subarray(4)]), 'PQT-001', /does not start with PAR1/],
  ['a page of 9 MB', fileOf([cell('x', rawPage(0, [[5, v1(2, PLAIN)]], Buffer.alloc(9e6)))], 2), 'CRL-008', /a page of 9000000 bytes/],
  // Nothing before the decoder sees this one, so its own error has to become a finding.
  ['a value the decoder stops at', fileOf([cell('a', two, { type: 'FIXED_LEN_BYTE_ARRAY' }), cell('b', two, { type: 'FIXED_LEN_BYTE_ARRAY' })], 2), 'PQT-001', /missing fixed length/],
]) {
  test(`${name} is a finding and not the end of the process`, (t) => {
    // This allocates nothing, so a guard that is gone is seen before the decoder runs.
    if (!name.includes('the decoder stops')) assert.throws(() => guard(file), says);
    refused(t, file, rule, says);
  });
}

test('many columns with the same small pages are a limit before they are rows', (t) => {
  const page = rawPage(0, [[5, v1(100_000, RLE_DICTIONARY)]], [1, ...number(100_000), 1]);
  const shared = [...rawPage(2, [[7, dictionary(2)]], [1, 0, 0, 0, 2, 0, 0, 0]), ...page];
  const file = fileOf(Array.from({ length: 1000 }, (_, i) => cell(`c${i}`, shared)), 100_000);
  assert.ok(file.length < 100_000);
  assert.throws(() => guard(file), /more than 1000000 cells/);
  refused(t, file, 'CRL-008', /more than 1000000 cells/);
});

test('page headers count for the limit of the bytes', () => {
  // 60 bytes of header for no value. All columns point at the same bytes.
  const padded = (count, body) => rawPage(0, [[5, [...v1(count, PLAIN).slice(0, -1), 0x1c, 0x18, 40, ...Array(40).fill(0), 0, 0]]], body);
  const page = [...Array.from({ length: 50 }, () => padded(0, [])).flat(), ...two];
  const file = fileOf(Array.from({ length: 20 }, (_, i) => cell(`c${i}`, page)), 2);
  assert.doesNotThrow(() => guard(file, { ...LIMITS, unpackedBytes: 80_000 }));
  assert.throws(() => guard(file, { ...LIMITS, unpackedBytes: 40_000 }), /unpack to more than/);
});

test('a nested column is a limit of the tool, not a wrong count of columns', () => {
  const file = fileOf([cell('x', two)], 2, (m) => { m.schema = [{ name: 'telemetry', num_children: 1 }, { name: 'g', num_children: 1, repetition_type: 'REQUIRED' }, m.schema[1]]; m.row_groups[0].columns[0].meta_data.path_in_schema = ['g', 'x']; });
  assert.throws(() => guard(file), (e) => e instanceof TooLarge && /nested/.test(e.message));
});

test('pages of our own are read as they are', async () => {
  const dict = rawPage(2, [[7, dictionary(2)]], [7, 0, 0, 0, 9, 0, 0, 0]);
  const file = fileOf([
    cell('plain', two),
    cell('v2', rawPage(3, [[8, v2(2, PLAIN)]], [1, 0, 0, 0, 2, 0, 0, 0])),
    cell('gap', rawPage(3, [[8, v2(2, PLAIN, { nulls: 1, levels: 2 })]], [3, 2, 5, 0, 0, 0]), { repetition_type: 'OPTIONAL' }),
    cell('index', [...dict, ...rawPage(0, [[5, v1(1, RLE_DICTIONARY)]], [1, 2, 1]), ...rawPage(0, [[5, v1(1, RLE_DICTIONARY)]], [1, 2, 0])]),
    cell('__proto__', two),
  ], 2);
  const bytes = new Uint8Array(file);
  const { raw, rows } = await readRows(bytes, parquetMetadata(bytes, { geoparquet: false }));
  for (const got of [raw, rows]) {
    assert.deepEqual(Object.entries(got), [['plain', [1, 2]], ['v2', [1, 2]], ['gap', [null, 5]], ['index', [9, 7]], ['__proto__', [1, 2]]]);
  }
});

test('a last packed run with more padding than it needs is read', async () => {
  // DuckDB fills the last run of indexes up to 256 values. This file is one of its own.
  const duck = new Uint8Array(readFileSync(new URL('fixtures/duckdb-padded.parquet', import.meta.url)));
  assert.deepEqual((await readRows(duck, parquetMetadata(duck, { geoparquet: false }))).raw.x, Array.from({ length: 90 }, (_, i) => i % 9));
  const padded = (groups, bytes) => fileOf([cell('x', [...pair, ...indexes(1, ...varint(BigInt(groups * 2 + 1)), 0b10, ...Array(bytes - 1).fill(0xff))])], 2);
  const full = new Uint8Array(padded(256, 256));
  assert.deepEqual((await readRows(full, parquetMetadata(full, { geoparquet: false }))).raw.x, [1, 2]);
  // The bytes of the padding have to be there, and there is a limit to it.
  assert.throws(() => guard(padded(256, 255)), /a page ends too early/);
  assert.throws(() => guard(padded(257, 257)), (e) => e instanceof TooLarge && /padding/.test(e.message));
  // A run of one value has no padding, and neither has one of indexes with no bits.
  assert.throws(() => guard(fileOf([cell('x', [...pair, ...indexes(1, 6, 1)])], 2)), /more values than its page/);
  assert.throws(() => guard(fileOf([cell('x', [...rawPage(2, [[7, dictionary(1)]], [1, 0, 0, 0]), ...rawPage(3, [[8, v2(2, RLE_DICTIONARY)]], [0, 5])])], 2)), /more values than its page/);
});

test('a page with its checksum is read, and so is one with none', async () => {
  // The sum of node:zlib, so that ours is not compared with itself. One is above 2 ** 31 and so negative in the file.
  const signs = new Set();
  for (const first of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const body = [first, 0, 0, 0, 2, 0, 0, 0];
    const crc = crc32(Uint8Array.from(body)) | 0;
    signs.add(Math.sign(crc));
    assert.doesNotThrow(() => guard(fileOf([cell('x', rawPage(0, [[5, v1(2, PLAIN)]], body, { crc }))], 2)));
    assert.throws(() => guard(fileOf([cell('x', rawPage(0, [[5, v1(2, PLAIN)]], body, { crc: crc ^ 1 }))], 2)), /does not have its CRC/);
  }
  assert.equal(signs.size, 2);
  // A file of pyarrow with a dictionary, LZ4_RAW, nulls and pages of version 2. The sum is over the levels too.
  const arrow = new Uint8Array(readFileSync(new URL('fixtures/pyarrow-crc.parquet', import.meta.url)));
  const metadata = parquetMetadata(arrow, { geoparquet: false });
  assert.deepEqual((await readRows(arrow, metadata)).raw.x, Array.from({ length: 90 }, (_, i) => (i % 7 === 0 ? null : i % 9)));
  const [start, end] = rangeOf(metadata.row_groups[0].columns[0].meta_data);
  arrow[end - 1] ^= 1;
  assert.ok(end > start);
  assert.throws(() => checkPages(arrow, metadata, LIMITS), /does not have its CRC/);
});

test('no value of a column goes through a parser of the decoder', async () => {
  const words = rawPage(0, [[5, v1(2, PLAIN)]], [1, 0, 0, 0, 123, 2, 0, 0, 0, 0xff, 0xfe]);
  const kinds = [
    ...['UTF8', 'JSON', 'BSON', 'ENUM'].map((converted_type) => ({ converted_type })),
    ...['STRING', 'JSON', 'BSON', 'UUID', 'GEOMETRY', 'GEOGRAPHY', 'FLOAT16', 'ENUM', 'VARIANT'].map((type) => ({ logical_type: { type } })), {},
  ];
  for (const kind of kinds) {
    const file = new Uint8Array(fileOf([cell('x', words, { ...text, ...kind })], 2));
    const { raw } = await readRows(file, parquetMetadata(file, { geoparquet: false }));
    assert.deepEqual(raw.x.map((v) => [...v]), [[123], [0xff, 0xfe]], JSON.stringify(kind));
  }
});

test('a page of indexes with no dictionary does not pass in a good file', async (t) => {
  const store = new Copy(t);
  const bytes = new Uint8Array(store.read(parquet));
  const { raw } = await readRows(bytes, parquetMetadata(bytes, { geoparquet: false }));
  const packed = (width) => {
    const out = Array(12 * width).fill(0);
    raw.co2_ppm.forEach((v, i) => { for (let b = 0; b < width; b += 1) if (v >> b & 1) out[(i * width + b) >> 3] |= 1 << ((i * width + b) & 7); });
    return [width, 25, ...out];
  };
  // One LZ4 run of literals, so that the codec is still that of the opensensor key.
  const body = [...levels, ...packed(12)];
  const block = [0xf0, ...(body.length - 15 < 255 ? [body.length - 15] : [255, body.length - 270]), ...body];
  withPage(store, pageOf(block, { size: body.length, encoding: RLE_DICTIONARY }), (c) => { c.codec = 'LZ4_RAW'; });
  const report = await validate(store.root, { mode: 'deep' });
  assert.deepEqual(newRules(report), ['PQT-001']);
  assert.equal(report.result, 'fail');
});

test('the time limit of a run stops the check of a file between two pages', () => {
  const file = new Uint8Array(fileOf([cell('x', [...pair, ...indexes(1, 4, 1)])], 2));
  let calls = 0;
  const tick = () => { calls += 1; if (calls === 2) throw new Stopped('enough'); };
  assert.throws(() => checkPages(file, parquetMetadata(file, { geoparquet: false }), LIMITS, tick), Stopped);
});

// A file with one DECIMAL statistic of this many bytes. The writer has no way to make one.
const withStatistic = (size, field) => {
  const file = fileOf([cell('x', two, { type: 'FIXED_LEN_BYTE_ARRAY', type_length: 4, converted_type: 'DECIMAL', precision: 9, scale: 1 })], 2);
  const from = file.length - 8 - file.readUInt32LE(file.length - 8);
  // The end of the facts of the column, its offset of 4 as field 9. The statistics are field 12.
  const at = file.indexOf(Buffer.from([0x26, 8, 0]), from) + 2;
  const stats = Buffer.concat([Buffer.from([0x3c, field << 4 | 8, ...varint(size)]), Buffer.alloc(size, 0x7f), Buffer.from([0])]);
  const footer = Buffer.concat([file.subarray(from, at), stats, file.subarray(at, -8)]);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(footer.length);
  return Buffer.concat([file.subarray(0, from), footer, length, Buffer.from('PAR1')]);
};
test('a long statistic is a limit and takes no time', async (t) => {
  const store = new Copy(t);
  for (const [size, field] of [[1025, 1], [1025, 2], [1025, 5], [1025, 6], [1_000_000, 1]]) {
    store.write(parquet, withStatistic(size, field));
    const start = performance.now();
    const report = await validate(store.root);
    assert.match(report.findings.find((f) => f.rule === 'OST-CRL-008' && f.path === parquet)?.message, /a statistic of \d+ bytes/, `field ${field}`);
    assert.ok(performance.now() - start < 3000);
  }
  store.write(parquet, withStatistic(4, 1));
  assert.ok(!newRules(await validate(store.root)).includes('CRL-008'));
});

// The footer with the smallest or largest value of a column as another Thrift type. The writer has no way to make one.
const withThrift = (file, column, end, type, content) => {
  const from = file.length - 8 - file.readUInt32LE(file.length - 8);
  const { columns } = parquetMetadata(new Uint8Array(file), { parsers: { timestampFromMicroseconds: (us) => us }, geoparquet: false }).row_groups[0];
  const { statistics, type: physical } = columns.find((c) => c.meta_data.path_in_schema[0] === column).meta_data;
  const find = (value, start) => {
    const bytes = Buffer.alloc(physical === 'INT64' ? 8 : 4);
    if (physical === 'INT64') bytes.writeBigInt64LE(value);
    else if (physical === 'FLOAT') bytes.writeFloatLE(value);
    else bytes.writeInt32LE(value);
    const at = file.indexOf(Buffer.concat([Buffer.from([bytes.length]), bytes]), start);
    assert.ok(at > start, `${column} ${end}`);
    return [at, at + 1 + bytes.length];
  };
  // The path of the column comes before its statistics, and there the largest value before the smallest. It is a list of one
  // text, which the name in the schema is not.
  const path = file.indexOf(Buffer.from([0x19, 0x18, column.length, ...Buffer.from(column)]), from);
  assert.ok(path > from, column);
  let [at, after] = find(statistics.max_value, path);
  if (end === 'min_value') [at, after] = find(statistics.min_value, after);
  const footer = Buffer.concat([file.subarray(from, at - 1), Buffer.from([(file[at - 1] & 0xf0) | type, ...content]), file.subarray(after, -8)]);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(footer.length);
  return Buffer.concat([file.subarray(0, from), footer, length, Buffer.from('PAR1')]);
};
test('a statistic that is not bytes, or not as many as its type has, is a broken footer, also in a file that needs no Item', async (t) => {
  const store = new Copy(t);
  await store.rows(FILE, (rows) => {
    for (const name of ['h3_cell_id', 'location_source', 'geometry']) rows[name].fill(null);
  }, { item: false });
  store.key(FILE, 'geo', (d) => { delete d.columns.geometry.bbox; });
  store.remove(item);
  store.json(`${MONTH}/catalog.json`, (d) => { d.links.pop(); });
  assert.deepEqual(newRules(await validate(store.root)), ['PAR-003']);
  const before = store.read(parquet);
  const start = 1_797_995_700_000_000;
  for (const column of ['event_time_utc_us', 'sequence', 'time_source', 'pm1_ug_m3']) {
    for (const end of ['min_value', 'max_value']) {
      for (const [type, content, says] of [
        [1, [], /not bytes/], [6, number(start), /not bytes/], [7, Array(8).fill(1), /not bytes/], [9, [0x13, 1], /not bytes/], [12, [0], /not bytes/], [8, [0], /no bytes/],
        [8, [3, 1, 1, 1], /has 3 bytes/], [8, [9, ...Array(9).fill(1)], /has 9 bytes/],
      ]) {
        store.write(parquet, withThrift(before, column, end, type, content));
        for (const mode of ['header', 'deep']) {
          const report = await validate(store.root, { mode });
          assert.deepEqual([newRules(report), report.result], [['PQT-001'], 'fail'], `${column} ${end} type ${type} ${mode}`);
          assert.match(report.findings.find((f) => f.rule === 'OST-PQT-001').message, says);
        }
      }
    }
  }
});

test('only text and bytes can have a statistic of any length', () => {
  const raw = (type) => ({ field_4: [{ field_1: [{ field_3: { field_1: type, field_12: { field_6: new Uint8Array(0) } } }] }] });
  for (const type of [0, 1, 2, 3, 4, 5, 7, undefined]) assert.throws(() => checkStatistics(raw(type)), /no bytes/);
  checkStatistics(raw(6));
  const long = (type, size) => ({ field_4: [{ field_1: [{ field_3: { field_1: type, field_12: { field_5: new Uint8Array(size) } } }] }] });
  for (const [type, size] of [1, 4, 8, 12, 4, 8].entries()) {
    checkStatistics(long(type, size));
    for (const other of [size - 1, size + 1]) assert.throws(() => checkStatistics(long(type, other)), /has (no|\d+) bytes/);
  }
  for (const size of [1, 21]) for (const type of [6, 7]) checkStatistics(long(type, size));
  const decoded = (statistics) => ({ schema: [{}, {}], num_rows: 0n, row_groups: [{ num_rows: 0n, columns: [{ meta_data: { statistics } }] }] });
  for (const end of ['min', 'max', 'min_value', 'max_value']) assert.throws(() => checkShape(decoded({ [end]: new Uint8Array(0) })), /no bytes/);
  checkShape(decoded({ min_value: '', max_value: new Uint8Array(4) }));
});

// geometry, which is bytes, right after the time. That order alone is a warning.
const geometrySecond = (store, edit = () => {}) => store.footer(FILE, ({ schema, row_groups: [{ columns }] }) => {
  schema.splice(2, 0, ...schema.splice(schema.findIndex((e) => e.name === 'geometry'), 1));
  columns.splice(1, 0, ...columns.splice(columns.findIndex((c) => c.meta_data.path_in_schema[0] === 'geometry'), 1));
  edit(columns[1].meta_data);
});
test('a time with children does not hide its empty statistic', async (t) => {
  const store = new Copy(t);
  // A list that leaves out an element with children takes the time for geometry.
  geometrySecond(store);
  const swapped = store.read(parquet);
  // num_children is field 5 and comes after the name. It takes one from the step to the next field.
  const withChildren = (file) => {
    const from = file.length - 8 - file.readUInt32LE(file.length - 8);
    const name = Buffer.from('event_time_utc_us');
    const at = file.indexOf(Buffer.concat([Buffer.from([name.length]), name]), from) + 1 + name.length;
    const footer = Buffer.concat([file.subarray(from, at), Buffer.from([...i32(1), file[at] - 0x10]), file.subarray(at + 1, -8)]);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(footer.length);
    return Buffer.concat([file.subarray(0, from), footer, length, Buffer.from('PAR1')]);
  };
  store.write(parquet, withChildren(swapped));
  store.seal(FILE);
  const whole = await validate(store.root);
  assert.deepEqual([newRules(whole), whole.result], [['PQT-007'], 'pass']);
  for (const end of ['min_value', 'max_value']) {
    store.write(parquet, withChildren(withThrift(swapped, 'event_time_utc_us', end, 8, [0])));
    store.seal(FILE);
    for (const mode of ['header', 'deep']) {
      const report = await validate(store.root, { mode });
      assert.deepEqual([newRules(report), report.result], [['PQT-001'], 'fail'], `${end} ${mode}`);
    }
  }
});

// The footer with a type on the root of the schema. The name is field 4 and the first field of the root, the type is field 1.
const withRootType = (file, type) => {
  const from = file.length - 8 - file.readUInt32LE(file.length - 8);
  const [{ name }] = parquetMetadata(new Uint8Array(file), { geoparquet: false }).schema;
  const root = file.indexOf(Buffer.from([0x48, name.length, ...Buffer.from(name)]), from);
  assert.ok(root > from && root < from + 10);
  const footer = Buffer.concat([file.subarray(from, root), Buffer.from([...i32(type), 0x38]), file.subarray(root + 1, -8)]);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(footer.length);
  return Buffer.concat([file.subarray(0, from), footer, length, Buffer.from('PAR1')]);
};
test('a type on the root of the schema does not hide an empty statistic', async (t) => {
  const store = new Copy(t);
  // sensor_status comes after geometry, which is bytes, so a list that is one off takes it for bytes.
  const { schema } = parquetMetadata(new Uint8Array(store.read(parquet)), { geoparquet: false });
  assert.deepEqual([schema[7].name, schema[8].name], ['geometry', 'sensor_status']);
  const before = withThrift(store.read(parquet), 'sensor_status', 'max_value', 8, [0]);
  for (const type of [2, 6, 20, 99]) {
    store.write(parquet, withRootType(before, type));
    store.seal(FILE);
    const report = await validate(store.root);
    assert.deepEqual([newRules(report), report.result], [['PQT-001'], 'fail'], `root type ${type}`);
    assert.match(report.findings.find((f) => f.rule === 'OST-PQT-001').message, /no bytes/);
  }
});

test('an empty text that the root makes a time is a broken footer, and an empty text alone is not', async (t) => {
  const store = new Copy(t);
  geometrySecond(store, (geometry) => { geometry.statistics = { ...geometry.statistics, min_value: '', max_value: '' }; });
  const plain = await validate(store.root);
  assert.deepEqual([newRules(plain), plain.result], [['PQT-007'], 'pass']);
  store.write(parquet, withRootType(store.read(parquet), 2));
  store.seal(FILE);
  const report = await validate(store.root);
  assert.deepEqual([newRules(report), report.result], [['PQT-001'], 'fail']);
});

test('a byte order mark in front of a footer key or a column name is seen', async (t) => {
  const store = new Copy(t);
  store.footer(FILE, (m) => { const key = m.key_value_metadata.find((k) => k.key === 'opensensor'); key.value = `\ufeff${key.value}`; });
  assert.ok(newRules(await validate(store.root)).includes('PQT-008'));
  const other = new Copy(t);
  other.footer(FILE, (m) => {
    const name = `\ufeff${m.schema[1].name}`;
    m.schema[1].name = name;
    m.row_groups[0].columns[0].meta_data.path_in_schema = [name];
  });
  assert.ok(newRules(await validate(other.root)).includes('PQT-002'));
});

test('a footer with a number of a million bytes or a million levels takes no time', () => {
  const view = (bytes) => new DataView(Uint8Array.from(bytes).buffer);
  quick(1500, () => assert.throws(() => skimStruct(view([0x16, ...Array(1_000_000).fill(0xff), 0]), 0), /too long/));
  quick(1500, () => assert.throws(() => skimStruct(view(Array(1_000_000).fill(0x1c)), 0), /too deep/));
  quick(1500, () => assert.throws(() => skimStruct(view([0x19, 0xf5, 0xff, 0xff, 0xff, 0xff, 0x0f, 0]), 0), /ends too early/));
});

test('a footer with such a number is refused before it is decoded', async (t) => {
  const store = new Copy(t);
  const footer = Buffer.from([0x16, ...Array(400_000).fill(0xff), 0]);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(footer.length);
  store.write(parquet, Buffer.concat([Buffer.from('PAR1'), footer, length, Buffer.from('PAR1')]));
  const start = performance.now();
  assert.ok(newRules(await validate(store.root)).includes('PQT-001'));
  assert.ok(performance.now() - start < 1000);
});

test('an LZ4 block gives its bytes', () => {
  const text = (input, size) => Buffer.from(unpackLz4(Uint8Array.from(input), size)).toString();
  assert.equal(text([0x30, 97, 98, 99], 3), 'abc');
  assert.equal(text([0x32, 97, 98, 99, 3, 0, 0x10, 33], 10), 'abcabcabc!');
  assert.throws(() => text([0x32, 97, 98, 99, 4, 0], 9));
  assert.throws(() => text([0x32, 97, 98, 99, 3, 0], 8));
});

test('row groups that do not add up to the rows are a fault', async (t) => {
  const store = new Copy(t);
  store.footer(FILE, (m) => { m.num_rows = 91n; });
  assert.ok(newRules(await validate(store.root)).includes('PQT-001'));
});

// Options of the call

test('a part of the files is marked as a part', async (t) => {
  const store = new Copy(t);
  const part = await validate(store.root, { maxFiles: 1 });
  assert.equal(part.partial, true);
  assert.equal((await validate(store.root, { maxFiles: 10 })).partial, false);
  assert.equal((await validate(store.root)).partial, false);
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/cli.mjs', import.meta.url)), '--max-files', '1', store.root], { encoding: 'utf8' });
  assert.match(cli.stdout, /PARTIAL, only the newest files/);
  assert.match(cli.stdout, /PASS of a part/);
});

test('a wrong option is refused and not ignored', async () => {
  for (const options of [{ maxfiles: 1 }, { Mode: 'deep' }, { severities: {} }, { list: 'no' }, { fetcher: 1 }, { signal: 1 }, { allowHosts: 'example.org' }, { limits: { rowz: 1 } }]) {
    await assert.rejects(validate(FIXTURE, options), EntryError, JSON.stringify(options));
  }
});

test('an AbortSignal stops the run', async (t) => {
  const store = new Copy(t);
  await assert.rejects(validate(store.root, { signal: AbortSignal.abort(new Error('enough')) }), /enough/);
  const control = new AbortController();
  let reads = 0;
  const special = () => {
    reads += 1;
    if (reads === 5) control.abort(new Error('enough'));
    return undefined;
  };
  await assert.rejects(web(store, { signal: control.signal }, { special }), /enough/);
  assert.ok(reads < 15, `${reads} reads`);
});

test('a report that cannot be written gives a plain message and the result', (t) => {
  const store = new Copy(t);
  mkdirSync(store.at('out'));
  for (const output of [store.at('out'), store.at('none/report.json')]) {
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/cli.mjs', import.meta.url)), '--output', output, FIXTURE], { encoding: 'utf8' });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /^the report could not be written to .*, E[A-Z]+\n$/);
    assert.match(run.stdout, /PASS/);
  }
});

test('a target that is a file or does not exist is an error of the call', async (t) => {
  const store = new Copy(t);
  for (const target of [store.at(parquet), store.at('nothing')]) await assert.rejects(validate(target), EntryError);
});
