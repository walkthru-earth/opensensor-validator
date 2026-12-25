// What a hostile or a broken store can do to the tool. No case may crash it, hang it, hide the fault of another
// document, or give a pass for something that was not checked.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isPublicHttps } from '../src/core/http.mjs';
import { parsePage } from '../src/core/listing.mjs';
import { skimStruct, unpackLz4 } from '../src/core/pages.mjs';
import { EntryError, exitCodeOf, validate } from '../src/index.mjs';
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
  const page = (tag) => `${LIST}<IsTruncated>false</IsTruncated>${`<${tag}>`.repeat(Math.floor(1_900_000 / (tag.length + 2)))}`;
  for (const tag of ['Contents', 'CommonPrefixes', 'Key', 'IsTruncated']) {
    quick(500, () => { try { parsePage(page(tag)); } catch (e) { assert.match(e.message, /cut/); } });
  }
  quick(1000, () => parsePage(`${LIST}<IsTruncated>false</IsTruncated>${'<Contents></Contents>'.repeat(90_000)}`));
  quick(1000, () => parsePage(`${LIST}<IsTruncated>false</IsTruncated>${'<Contents><Key>&#</Key></Contents>'.repeat(50_000)}`));
  incomplete(await web(new Copy(t), {}, answers('x'.repeat(2 * 1024 * 1024 + 1))), ['CRL-008', 'LNK-005']);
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

test('a Thing folder that is a link and that no Catalog names is still reported', async (t) => {
  const store = new Copy(t);
  symlinkSync(store.at(EPAPER), store.at('thing=00000000-0000-4000-8000-000000000000'));
  incomplete(await validate(store.root), ['CRL-011']);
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
    ['footerBytes', 5000, 'header'], ['dataBytes', 6000, 'deep'], ['rows', 80, 'deep'], ['unpackedBytes', 9000, 'deep'], ['jsonBytes', 20_000, 'json'],
  ]) {
    const report = await validate(store.root, { mode, limits: { [name]: value } });
    assert.ok(newRules(report).includes('CRL-008'), name);
    assert.equal(report.summary.error, 0, name);
    assert.equal(report.result, 'incomplete', name);
  }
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

const number = (value) => {
  let left = BigInt(value) * 2n;
  const out = [];
  do {
    out.push(Number(left & 127n) | (left > 127n ? 128 : 0));
    left >>= 7n;
  } while (left > 0n);
  return out;
};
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
  ['an index run of 200 million values', pageOf([...levels, 1, 0x80, 0x84, 0xaf, 0xbf, 1, 1], { encoding: 8 }), undefined, 'PQT-001', 'more values than its page'],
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
