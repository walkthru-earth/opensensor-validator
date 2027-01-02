// One broken store per case. The test compares the exact set of new rules, so a rule that fires too much fails too.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdirSync } from 'node:fs';
import { MODES, RULES, exitCodeOf, validate } from '../src/index.mjs';
import { CORES3, Copy, DAY, EPAPER, FILE, FIXTURE, MONTH, setVersion } from './store.mjs';

// The fixture keeps the real Collections and only four of their files, so their extent is wider than the store.
const BASE = ['COL-006', 'PQT-011'];
const seen = new Set(BASE);
const rulesOf = (report) => Object.keys(report.summary.by_rule).map((id) => id.replace(/^OST-/, '')).sort();
const newRules = (report) => rulesOf(report).filter((rule) => !BASE.includes(rule));

const parquet = `${FILE}.parquet`;
const item = `${FILE}.json`;
const collection = `${EPAPER}/collection.json`;
const column = (m, name) => m.row_groups.flatMap((g) => g.columns).find((c) => c.meta_data.path_in_schema[0] === name).meta_data;
const element = (m, name) => m.schema.find((s) => s.name === name);
const swap = (list, a, b) => { [list[a], list[b]] = [list[b], list[a]]; };
const HOUR = 3_600_000_000n;

// name, edit, the exact new rules by the cheapest mode that finds them. A higher mode finds them too.
const cases = [
  // One changed byte, a dropped file, a renamed file, swapped columns, a changed id and a shifted time
  ['one byte of a data page is changed', (s) => {
    const bytes = s.read(parquet);
    bytes[200] ^= 1;
    s.write(parquet, bytes);
  }, { header: [], deep: ['ITM-004'] }],
  ['one byte of the footer end is changed', (s) => {
    const bytes = s.read(parquet);
    bytes[bytes.length - 1] ^= 1;
    s.write(parquet, bytes);
  }, { header: ['PQT-001'] }],
  ['a sidecar is dropped', (s) => s.remove(item), { json: ['LNK-001', 'PAR-003'], header: ['LNK-001', 'PAR-002'] }],
  ['a file has a name out of the rule', (s) => {
    s.write(`${DAY}/data_0316.parquet`, s.read(parquet));
    s.remove(parquet);
  }, { json: ['NAM-001', 'PAR-001'] }],
  ['two columns are swapped', (s) => s.footer(FILE, (m) => {
    swap(m.schema, 9, 10);
    for (const group of m.row_groups) swap(group.columns, 8, 9);
  }), { header: ['PQT-007'] }],
  ['the names of two columns are swapped', (s) => s.footer(FILE, (m) => {
    [m.schema[9].name, m.schema[10].name] = [m.schema[10].name, m.schema[9].name];
    for (const { columns } of m.row_groups) [columns[8].meta_data.path_in_schema, columns[9].meta_data.path_in_schema] = [columns[9].meta_data.path_in_schema, columns[8].meta_data.path_in_schema];
  }), { header: ['ITM-010', 'PQT-003', 'PQT-007'] }],
  ['a field id is changed', (s) => s.footer(FILE, (m) => { element(m, 'co2_ppm').field_id = 17; }), { header: ['PQT-003'] }],
  ['one time is shifted out of its window', (s) => s.rows(FILE, (rows) => { rows.event_time_utc_us[89] += HOUR; }, { item: false }).then(() => s.seal(FILE)),
    { header: ['ITM-006', 'ROW-001'] }],

  // Links, Catalogs and Collections
  ['the root Catalog is not JSON', (s) => s.write('catalog.json', '{'), { json: ['DOC-001'] }],
  ['the root Catalog is missing', (s) => s.remove('catalog.json'), { json: ['LNK-001'] }],
  ['a Catalog breaks the STAC schema', (s) => s.json(`${MONTH}/catalog.json`, (d) => { delete d.description; }), { json: ['CAT-001', 'DOC-002'] }],
  ['a document names an unknown extension', (s) => s.json(`${MONTH}/catalog.json`, (d) => { d.stac_extensions.push('https://example.org/x/v1.0.0/schema.json'); }), { json: ['DOC-003'] }],
  ['a month Catalog has the id of another month', (s) => s.json(`${MONTH}/catalog.json`, (d) => { d.id = d.id.replace(/12$/, '11'); }), { json: ['CAT-002'] }],
  ['the root is older than a Collection', (s) => s.json('catalog.json', (d) => { d.updated = '2026-12-23T00:00:00Z'; }), { json: ['CAT-003'] }],
  ['the root links another dataset', (s) => s.json('catalog.json', (d) => { d.links.push({ rel: 'child', href: './maps/collection.json', type: 'application/json', title: 'Maps' }); }), { json: ['CRL-007'] }],
  ['the root links an http address', (s) => s.json('catalog.json', (d) => { d.links.push({ rel: 'child', href: `http://example.org/${EPAPER}/collection.json`, type: 'application/json', title: 'X' }); }), { json: ['CAT-001', 'CRL-006'] }],
  ['the root does not link a Thing', (s) => s.json('catalog.json', (d) => { d.links = d.links.filter((l) => !l.href.includes(EPAPER)); }), { json: ['LNK-004'] }],
  ['a month Catalog does not link an Item', (s) => s.json(`${MONTH}/catalog.json`, (d) => { d.links.pop(); }), { json: ['LNK-002'] }],
  ['the month Catalog is missing', (s) => s.remove(`${MONTH}/catalog.json`), { json: ['LNK-001'] }],
  ['the year Catalog does not link the month', (s) => s.json(`${EPAPER}/year=2026/catalog.json`, (d) => { d.links = d.links.filter((l) => l.rel !== 'child'); }), { json: ['LNK-003'] }],
  ['the Collection breaks the profile', (s) => s.json(collection, (d) => { d['opensensor:primary'] = 'nothing'; }), { json: ['COL-001'] }],
  ['a field id of the Collection is changed', (s) => s.json(collection, (d) => { d.item_assets.data['table:columns'].at(-1)['opensensor:field_id'] = 99; }), { json: ['COL-001'] }],
  ['the Collection has another id', (s) => s.json(collection, (d) => { d.id = d.id.replace(/^c8/, 'c7'); }), { json: ['COL-002'] }],
  ['updated is too early', (s) => s.json(collection, (d) => { d.updated = '2026-12-23T03:20:00Z'; }), { json: ['COL-003'] }],
  ['the extent starts too late', (s) => s.json(collection, (d) => { d.extent.temporal.interval[0][0] = '2026-12-23T03:10:00Z'; }), { json: ['COL-004'] }],
  ['the extent box is elsewhere', (s) => s.json(collection, (d) => { d.extent.spatial.bbox[0] = [10, 10, 11, 11]; }), { json: ['COL-005'] }],
  ['the glob names another Thing', (s) => s.json(collection, (d) => { d['partition:glob'] = d['partition:glob'].replace('thing=c8', 'thing=c7'); }), { json: ['COL-007', 'FIL-003'] }],
  ['the template link is old', (s) => s.json(collection, (d) => { d.links.find((l) => l.title === 'Board template')['file:checksum'] = `1220${'0'.repeat(64)}`; }), { header: ['COL-008', 'PQT-015'] }],
  ['the Collection names another mobility than the newest file', (s) => s.json(collection, (d) => { d['opensensor:mobility'] = 'moving'; }), { json: ['COL-009'] }],
  ['the Collection says indoors and its newest file says nothing', (s) => {
    setVersion(s, '0.2.1', [collection]);
    s.json(collection, (d) => { d['opensensor:placement'] = 'indoor'; });
  }, { json: ['COL-011', 'COL-013'] }],
  ['the newest file is of another patch than the Collection', (s) => setVersion(s, '0.2.1', [item, parquet]), { json: ['COL-013'] }],
  ['an older file is of a patch that this tool does not know', (s) => setVersion(s, '0.2.99', ['json', 'parquet'].map((end) => `${DAY}/data_0300.${end}`)), { json: ['DOC-004'] }],
  ['a fixed Thing of v0.2.1 says neither indoors nor outdoors', (s) => setVersion(s, '0.2.1', [collection, item, parquet]), { json: ['COL-012'] }],
  ['the address of the store has a path', (s) => s.json(collection, (d) => { d['storage:schemes'].upload.platform += '/x'; }), { json: ['COL-001'] }],
  ['the address of the store has a query', (s) => s.json(collection, (d) => { d['storage:schemes'].upload.platform += '?x'; }), { json: ['COL-001'] }],
  ['the region of the store has capital letters', (s) => s.json(collection, (d) => { d['storage:schemes'].upload.region = 'US-West-2'; }), { json: ['COL-001'] }],
  ['the region of the store has 33 characters', (s) => s.json(collection, (d) => { d['storage:schemes'].upload.region = 'a'.repeat(33); }), { json: ['COL-001'] }],
  ['the thumbnail is missing', (s) => s.remove(`${EPAPER}/thumbnail.png`), { json: ['FIL-001'] }],
  ['a README.md is missing', (s) => s.remove(`${MONTH}/README.md`), { json: ['FIL-002'] }],
  ['an AGENTS.md lacks a section', (s) => s.write(`${EPAPER}/AGENTS.md`, s.read(`${EPAPER}/AGENTS.md`).toString().replace('## Quality', '## Other')), { json: ['FIL-003'] }],

  // Names and pairs
  ['a day folder is no date', (s) => {
    mkdirSync(s.at(`${MONTH}/day=32`));
    s.write(`${MONTH}/day=32/data_0000.parquet`, s.read(parquet));
  }, { json: ['NAM-002'] }],
  ['an unknown object is in the Thing folder', (s) => s.write(`${EPAPER}/notes.txt`, 'x'), { json: ['NAM-003'] }],
  ['a data file is dropped', (s) => s.remove(parquet), { json: ['PAR-001'] }],

  // File Items
  ['an Item breaks the profile', (s) => s.json(item, (d) => { d.properties['anon:size'] = 1; }), { json: ['ITM-001'], deep: ['ITM-001', 'ITM-011'] }],
  ['an Item names another Collection', (s) => s.json(item, (d) => { d.collection = CORES3.slice(6); }), { json: ['ITM-002'] }],
  ['the size is wrong', (s) => s.json(item, (d) => { d.assets.data['file:size'] += 1; }), { header: ['ITM-003'] }],
  ['the checksum is wrong', (s) => s.json(item, (d) => { d.assets.data['file:checksum'] = `1220${'a'.repeat(64)}`; }), { header: [], deep: ['ITM-004'] }],
  ['the row count is wrong', (s) => s.json(item, (d) => { d.assets.data['table:row_count'] -= 1; }), { header: ['ITM-005'] }],
  ['the end is one microsecond late', (s) => s.json(item, (d) => { d.properties.end_datetime = nextMicrosecond(d.properties.end_datetime); }), { header: ['ITM-006'] }],
  ['the sequence range is wrong', (s) => s.json(item, (d) => { d.properties['opensensor:sequence_range'][0] -= 1; }), { header: ['ITM-007'] }],
  ['the file counter is wrong', (s) => s.json(item, (d) => { d.properties['opensensor:file_counter'] += 5; }), { header: ['ITM-008'] }],
  ['an Item names another mobility than its footer', (s) => s.json(item, (d) => { d.properties['opensensor:mobility'] = 'moving'; }), { json: ['COL-009', 'ITM-001'], header: ['ITM-001', 'ITM-008'] }],
  ['the Item is of the next cell', (s) => s.json(item, (d) => {
    const other = JSON.parse(s.read(`${CORES3}/year=2026/month=12/day=23/data_1830.json`));
    Object.assign(d, { geometry: other.geometry, bbox: other.bbox });
    d.properties['grid:code'] = other.properties['grid:code'];
  }), { json: ['COL-005'], header: ['COL-005', 'ITM-009'] }],
  ['a maximum is wrong', (s) => s.json(item, (d) => { d.assets.data['table:columns'][0].statistics.maximum += 1; }), { header: ['ITM-010'] }],
  ['a mean is wrong by little', (s) => s.json(item, (d) => { d.assets.data['table:columns'][0].statistics.mean += 0.01; }), { header: [], deep: ['ITM-010'] }],
  ['the asset title is another one', (s) => s.json(item, (d) => { d.assets.data.title = 'Data'; }), { header: [], deep: ['ITM-011'] }],

  // Parquet footer
  ['a column is not in the registry', (s) => s.footer(FILE, (m) => {
    element(m, 'co2_ppm').name = 'co2';
    column(m, 'co2_ppm').path_in_schema = ['co2'];
  }), { header: ['ITM-010', 'PQT-002'] }],
  ['a type is wrong', (s) => s.footer(FILE, (m) => { Object.assign(element(m, 'time_source'), { logical_type: undefined, converted_type: undefined }); }), { header: ['PQT-004'] }],
  ['the time is not UTC', (s) => s.footer(FILE, (m) => { element(m, 'event_time_utc_us').logical_type.isAdjustedToUTC = false; }), { header: ['PQT-005'] }],
  ['the geometry has no logical type but a geo key', (s) => s.footer(FILE, (m) => { element(m, 'geometry').logical_type = undefined; }), { header: ['PQT-006'] }],
  ['the opensensor key is missing', (s) => s.footer(FILE, (m) => { m.key_value_metadata = m.key_value_metadata.filter((k) => k.key !== 'opensensor'); }), { header: ['PQT-008'] }],
  ['the footer is of another Thing', (s) => s.key(FILE, 'opensensor', (d) => { d.thing.id = CORES3.slice(6); }), { header: ['PQT-008'], deep: ['ITM-002', 'PQT-008'] }],
  ['the geo key names no version', (s) => s.key(FILE, 'geo', (d) => { delete d.version; }), { header: ['PQT-009'] }],
  ['the key states two row groups', (s) => s.key(FILE, 'opensensor', (d) => { d.file.row_groups = 2; }), { header: ['PQT-010'] }],
  ['a column has no statistics', (s) => s.footer(FILE, (m) => { delete column(m, 'co2_ppm').statistics; }), { header: ['PQT-012'] }],
  ['the footer has another key', (s) => s.footer(FILE, (m) => { m.key_value_metadata.push({ key: 'pandas', value: '{}' }); }), { header: ['PQT-013'] }],
  ['the file is a benchmark copy', (s) => s.key(FILE, 'opensensor', (d) => { d.file.purpose = 'codec-comparison-duplicate-rows'; }), { header: ['PQT-014'] }],
  ['the footer statistics are not those of the rows', (s) => s.footer(FILE, (m) => { column(m, 'time_source').statistics.max_value = 9; }), { header: [], deep: ['ROW-008'] }],

  // Rows
  ['a row has a part of its location', (s) => s.rows(FILE, (rows) => { rows.location_source[3] = null; }), { header: ['ROW-002'] }],
  ['the boot id is another one', (s) => s.rows(FILE, (rows) => { rows.boot_id = rows.boot_id.map((v) => v + 1n); }), { header: ['ROW-003'] }],
  ['the cell is not one', (s) => s.rows(FILE, (rows) => { rows.h3_cell_id = rows.h3_cell_id.map(() => 5n); }, { item: false }).then(() => s.seal(FILE)), { header: ['ROW-004'], deep: ['ITM-011', 'ROW-004', 'ROW-005'] }],
  ['the points are not the cell centre', (s) => s.rows(FILE, (rows) => {
    rows.geometry = rows.geometry.map((wkb) => {
      const out = new Uint8Array(wkb);
      const view = new DataView(out.buffer);
      view.setFloat64(5, view.getFloat64(5, true) + 0.001, true);
      return out;
    });
  }), { header: ['ROW-005'] }],
  ['a sequence number comes twice', (s) => s.rows(FILE, (rows) => { rows.sequence[10] = rows.sequence[9]; }), { header: [], deep: ['ROW-006'] }],
  ['two rows are in the wrong order', (s) => s.rows(FILE, (rows) => swap(rows.sequence, 10, 11)), { header: [], deep: ['ROW-006'] }],
  ['the time steps back', (s) => s.rows(FILE, (rows) => swap(rows.event_time_utc_us, 10, 11)), { header: [], deep: ['ROW-007'] }],
  ['a PM value is set while the sensor warms up', (s) => s.rows(FILE, (rows) => { rows.sensor_status[10] = 1; }), { header: [], deep: ['ROW-009'] }],
  ['no row has a location, with an Item', (s) => s.rows(FILE, (rows) => {
    for (const name of ['h3_cell_id', 'location_source', 'geometry']) rows[name].fill(null);
  }, { item: false }).then(() => s.key(FILE, 'geo', (d) => { delete d.columns.geometry.bbox; })), { header: ['ITM-011'] }],

  // Files against each other
  ['a file is there twice', (s) => {
    for (const end of ['json', 'parquet']) s.write(`${FILE}_02.${end}`, s.read(`${FILE}.${end}`));
    s.json(`${FILE}_02.json`, (d) => {
      d.id += '_02';
      d.assets.data.href = './data_0315_02.parquet';
    });
    s.json(`${MONTH}/catalog.json`, (d) => { d.links.push({ ...d.links.at(-1), href: './day=23/data_0315_02.json' }); });
  }, { json: [], header: ['SER-001', 'SER-002', 'SER-003'] }],
  ['a counter is missing', (s) => s.key(FILE, 'opensensor', (d) => { d.file.counter = 4; }) ?? s.json(item, (d) => { d.properties['opensensor:file_counter'] = 4; }), { header: ['SER-004'] }],
];
// The next microsecond of a time with six digits or fewer.
function nextMicrosecond(text) {
  const [head, digits] = text.slice(0, -1).split('.');
  return `${head}.${String(Number(digits.padEnd(6, '0')) + 1).padStart(6, '0')}Z`;
}

test('the fixture store passes in every mode', async () => {
  for (const mode of MODES) {
    const report = await validate(FIXTURE, { mode });
    assert.deepEqual(rulesOf(report), mode === 'json' ? ['COL-006'] : BASE, mode);
    assert.equal(report.result, 'pass');
    assert.equal(exitCodeOf(report), 0);
  }
});

test('a file whose rows are written again passes, so the row cases show their own fault', async (t) => {
  const store = new Copy(t);
  await store.rows(FILE, () => {});
  assert.deepEqual(newRules(await validate(store.root, { mode: 'deep' })), []);
});

for (const [name, edit, wanted] of cases) {
  test(name, async (t) => {
    const store = new Copy(t);
    await edit(store);
    let want = [];
    for (const mode of MODES) {
      want = wanted[mode] ?? want;
      const got = newRules(await validate(store.root, { mode }));
      assert.deepEqual(got, want.toSorted(), `${mode} mode`);
      for (const rule of got) seen.add(rule);
    }
  });
}

test('a file with no located row needs no Item', async (t) => {
  const store = new Copy(t);
  await store.rows(FILE, (rows) => {
    for (const name of ['h3_cell_id', 'location_source', 'geometry']) rows[name].fill(null);
  }, { item: false });
  store.key(FILE, 'geo', (d) => { delete d.columns.geometry.bbox; });
  store.remove(item);
  store.json(`${MONTH}/catalog.json`, (d) => { d.links.pop(); });
  const report = await validate(store.root, { mode: 'deep' });
  assert.deepEqual(newRules(report), ['PAR-003']);
  assert.equal(report.result, 'pass');
});

test('--max-files checks the newest files and says so', async (t) => {
  const report = await validate(new Copy(t).root, { maxFiles: 1 });
  assert.deepEqual(newRules(report), ['CRL-003']);
  assert.equal(report.counts.data_files, 2);
  seen.add('CRL-003');
});

test('a file that starts after the time of the run is named', async () => {
  const report = await validate(FIXTURE, { mode: 'json', now: '2026-12-01T00:00:00Z' });
  assert.deepEqual([newRules(report), report.result], [['NAM-004'], 'pass']);
  seen.add('NAM-004');
});

test('--max-months checks the newest months and says so', async (t) => {
  const store = new Copy(t);
  const old = `${EPAPER}/year=2026/month=11/day=23`;
  mkdirSync(store.at(old), { recursive: true });
  store.write(`${old}/data_0000.parquet`, 'x');
  const report = await validate(store.root, { maxMonths: 1 });
  assert.deepEqual(newRules(report), ['CRL-012']);
  assert.deepEqual([report.counts.data_files, report.result, report.partial], [4, 'pass', true]);
  seen.add('CRL-012');
});

test('--thing says that a Collection is not there yet', async (t) => {
  const store = new Copy(t);
  store.remove(collection);
  const report = await validate(store.at(EPAPER), { thing: true });
  assert.deepEqual([newRules(report), report.result], [['COL-010'], 'pass']);
  seen.add('COL-010');
});

test('a data file that ended just before the run can still get its File Item', async (t) => {
  const store = new Copy(t);
  store.remove(item);
  store.json(`${MONTH}/catalog.json`, (d) => { d.links = d.links.filter(({ href }) => !href.endsWith('/data_0315.json')); });
  const report = await validate(store.root, { now: '2026-12-23T03:30:00Z' });
  assert.deepEqual([newRules(report), report.result], [['CRL-013'], 'incomplete']);
  seen.add('CRL-013');
});

test('a limit gives an incomplete result and exit code 2', async () => {
  const report = await validate(FIXTURE, { limits: { totalBytes: 50_000 } });
  assert.equal(report.result, 'incomplete');
  assert.equal(exitCodeOf(report), 2);
  assert.ok(newRules(report).includes('CRL-002'));
  seen.add('CRL-002');
});

after(() => {
  // The rules left over need a web store or a hostile one. test/http.test.mjs and test/guards.test.mjs have them.
  const http = ['CRL-001', 'CRL-004', 'CRL-005', 'CRL-008', 'CRL-009', 'CRL-010', 'CRL-011', 'LNK-005'];
  const missing = [...RULES.keys()].map((id) => id.replace(/^OST-/, '')).filter((id) => !seen.has(id) && !http.includes(id));
  assert.deepEqual(missing, [], 'rules with no test case');
});
