// The checks of one data file, from its footer in header mode and from its rows too in deep mode.
import { cellToLatLng, getResolution, isValidCell } from 'h3-js';
import { cellHex, pointOf } from './parquet.mjs';
import { show } from './report.mjs';

const COMMON = ['event_time_utc_us', 'boot_id', 'sequence', 'time_source', 'h3_cell_id', 'location_source', 'geometry'];
export const SLOT_US = 900 * 1e6;
// The board writes a cell centre with 7 decimals, which is about 1 cm.
const CENTRE = 1e-6;
const near = (a, b) => Array.isArray(a) && a.length === b.length && a.every((v, i) => typeof v === 'number' && Math.abs(v - b[i]) <= CENTRE);
export const isBox = (box) => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite);
const number = (v) => (typeof v === 'number' ? v : NaN);
// Columns that the profile wants null unless the status of the sensor is valid.
const GATED = /^(?:sen6x_|sps30_)?(?:pm\d|nc\d|particles_)|^co2_ppm$/;

const isType = (column, type) => {
  const { physical, logical } = column;
  const integer = (bits, signed) => logical?.type === 'INTEGER' && logical.bitWidth === bits && logical.isSigned === signed;
  if (column.nested) return false;
  if (type === 'float') return physical === 'FLOAT' && logical === undefined;
  if (type === 'double') return physical === 'DOUBLE' && logical === undefined;
  if (type === 'int64') return physical === 'INT64' && (logical === undefined || integer(64, true));
  if (type === 'int32') return physical === 'INT32' && (logical === undefined || integer(32, true));
  const small = /^(u?)int(8|16|32)$/.exec(type);
  return small !== null && physical === 'INT32' && integer(Number(small[2]), small[1] === '');
};
const typeText = ({ physical, logical, nested }) => `${nested ? 'nested ' : ''}${physical ?? 'group'}${logical ? ` ${JSON.stringify(logical)}` : ''}`;

export const collectionColumns = (collection) => {
  const columns = collection?.item_assets?.data?.['table:columns'];
  return Array.isArray(columns) ? columns.filter((c) => c && typeof c.name === 'string') : [];
};
export const templateDigestOf = (collection) => (Array.isArray(collection?.links) ? collection.links : [])
  .find((l) => l?.rel === 'describedby' && l.type === 'application/json')?.['file:checksum']?.slice?.(4);

const checkSchema = (add, summary, spec, collection, sameTemplate) => {
  const { columns, byName } = summary;
  const names = columns.map((c) => c.name);
  const wrong = [];
  for (const name of names) if (!Object.hasOwn(spec.columns, name)) wrong.push(`${name} is not in registry/columns.json`);
  for (const name of COMMON) if (!byName.has(name)) wrong.push(`${name} is missing`);
  if (byName.size !== names.length) wrong.push('a column name comes twice');
  const want = collectionColumns(collection).map((c) => c.name);
  // A file of an older firmware can name another template, and then the Collection does not describe its columns.
  if (sameTemplate) {
    for (const name of want) if (!byName.has(name) && !COMMON.includes(name)) wrong.push(`${name} of the Collection is missing`);
    for (const name of names) if (!want.includes(name)) wrong.push(`${name} is not in the Collection`);
  }
  if (wrong.length > 0) add('PQT-002', wrong.join(', '));
  else if (sameTemplate && names.join() !== want.join()) {
    const at = names.findIndex((name, i) => name !== want[i]);
    add('PQT-007', `column ${at + 1} is not the one of the Collection`, { expected: want[at], actual: names[at] });
  }

  const known = columns.filter((c) => Object.hasOwn(spec.columns, c.name));
  const ids = known.filter((c) => c.fieldId !== spec.columns[c.name].field_id);
  if (ids.length > 0) {
    add('PQT-003', ids.map((c) => `${c.name} has field_id ${c.fieldId ?? 'none'}, not ${spec.columns[c.name].field_id}`).join(', '));
  }
  const types = known.filter((c) => c.name !== 'event_time_utc_us' && c.name !== 'geometry' && !isType(c, spec.columns[c.name].type));
  if (types.length > 0) add('PQT-004', types.map((c) => `${c.name} is ${typeText(c)}, not ${spec.columns[c.name].type}`).join(', '));

  const time = byName.get('event_time_utc_us');
  if (time && !(time.physical === 'INT64' && time.logical?.type === 'TIMESTAMP' && time.logical.unit === 'MICROS' && time.logical.isAdjustedToUTC)) {
    add('PQT-005', `it is ${typeText(time)}`);
  }
  const geometry = byName.get('geometry');
  if (geometry && !(geometry.physical === 'BYTE_ARRAY' && geometry.logical?.type === 'GEOMETRY' && geometry.logical.crs === undefined)) {
    add('PQT-006', `it is ${typeText(geometry)}`);
  }
  const blind = columns.filter((c) => !c.known);
  if (blind.length > 0) add('PQT-012', blind.map((c) => c.name).join(', '));
};

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const checkKeys = (add, summary, spec, thing) => {
  const { keys } = summary;
  const footer = keys.has('opensensor') ? parse(keys.get('opensensor')) : undefined;
  let valid = false;
  if (!footer) add('PQT-008', keys.has('opensensor') ? 'the opensensor key is not JSON' : 'there is no opensensor key');
  else {
    const errors = spec.footer(footer, keys.get('opensensor').length);
    valid = errors.length === 0;
    if (footer.thing?.id !== thing) errors.push(`thing.id is ${show(footer.thing?.id)}, the folder is ${thing}`);
    if (errors.length > 0) add('PQT-008', errors.join(', '));
  }
  const geo = keys.has('geo') ? parse(keys.get('geo')) : undefined;
  if (!geo || typeof geo !== 'object') add('PQT-009', keys.has('geo') ? 'the geo key is not a JSON object' : 'there is no geo key');
  else {
    const errors = spec.geoKey(geo);
    if (errors.length > 0) add('PQT-009', errors.join(', '));
  }
  const other = [...keys.keys()].filter((key) => key !== 'opensensor' && key !== 'geo');
  if (other.length > 0) add('PQT-013', other.join(', '));

  if (valid) {
    const { file } = footer;
    const wrong = [];
    if (file.row_groups !== summary.groups.length) wrong.push(`${summary.groups.length} row groups, the key says ${file.row_groups}`);
    if (summary.groups.some((n) => n > file.row_group_rows_max)) wrong.push(`a row group is larger than ${file.row_group_rows_max} rows`);
    const codecs = [...summary.codecs];
    if (codecs.some((codec) => codec !== file.compression)) wrong.push(`codec ${codecs.join(', ')}, the key says ${file.compression}`);
    if (wrong.length > 0) add('PQT-010', wrong.join(', '));
    if (file.purpose !== 'telemetry') add('PQT-014', `purpose is ${file.purpose}`);
  }
  if (summary.groups.length > 1) add('PQT-011', `${summary.groups.length} row groups`);
  return { footer: valid ? footer : undefined, geo };
};

// Checks the footer of one file. Returns the facts that the Item and the other files are compared with.
export const checkFooter = ({ report, spec, thing, collection }, { path, slot }, { metadata, size }, summary) => {
  const add = (name, message, values) => report.add(name, path, message, values);
  const { footer, geo } = checkKeys(add, summary, spec, thing);
  const sameTemplate = footer !== undefined && footer.template.sha256 === templateDigestOf(collection);
  checkSchema(add, summary, spec, collection, sameTemplate);
  if (footer && collection && !sameTemplate) {
    add('PQT-015', 'the column registry was still checked', { expected: templateDigestOf(collection) ?? null, actual: footer.template.sha256 });
  }

  const { rows, byName } = summary;
  const time = byName.get('event_time_utc_us');
  const sequence = byName.get('sequence');
  const boot = byName.get('boot_id');
  const cell = byName.get('h3_cell_id');
  const bounded = (column) => column !== undefined && column.known && column.min !== undefined;
  const facts = {
    path, size, rows, summary, footer, sameTemplate, slot, metadata,
    start: bounded(time) && time.physical === 'INT64' ? Number(time.min) : undefined,
    end: bounded(time) && time.physical === 'INT64' ? Number(time.max) : undefined,
    sequence: bounded(sequence) ? [Number(sequence.min), Number(sequence.max)] : undefined,
    boot: footer?.firmware.boot_id,
    counter: footer?.file.counter,
    located: cell?.known ? rows - cell.nulls : undefined,
    cells: undefined,
  };

  const missing = [];
  if (rows === 0) missing.push('the file has no rows');
  for (const column of [time, sequence, boot]) if (column?.known && column.nulls > 0) missing.push(`${column.name} is null in ${column.nulls} rows`);
  const place = ['h3_cell_id', 'location_source', 'geometry'].map((name) => byName.get(name)).filter((c) => c?.known);
  if (new Set(place.map((c) => c.nulls)).size > 1) missing.push(`null rows differ, ${place.map((c) => `${c.name} ${c.nulls}`).join(', ')}`);
  if (missing.length > 0) add('ROW-002', missing.join(', '));

  if (facts.start !== undefined && (facts.start < slot || facts.end >= slot + SLOT_US)) {
    const iso = (us) => new Date(us / 1000).toISOString();
    const text = (us) => (Number.isFinite(us) && Math.abs(us) < 8.64e18 ? iso(us) : String(us));
    add('ROW-001', 'the rows are not in the window of the name', {
      expected: `${iso(slot)} to ${iso(slot + SLOT_US)}`, actual: `${text(facts.start)} to ${text(facts.end)}`,
    });
  }
  if (bounded(boot) && facts.boot && typeof boot.min === 'bigint') {
    const [low, high] = [boot.min, boot.max].map((v) => BigInt.asUintN(64, v).toString(16).padStart(16, '0'));
    if (low !== facts.boot.slice(0, 16) || high !== low) add('ROW-003', 'boot_id is not one value, that of the footer', { expected: facts.boot.slice(0, 16), actual: `${low} to ${high}` });
  }
  if (bounded(cell) && typeof cell.min === 'bigint') {
    const ends = [...new Set([cellHex(cell.min), cellHex(cell.max)])];
    const bad = ends.filter((c) => !isValidCell(c) || getResolution(c) !== 8);
    if (bad.length > 0) add('ROW-004', `${bad.join(', ')} is not a resolution 8 cell`);
    else if (ends.length > 1 && footer?.thing.mobility === 'fixed') add('ROW-004', `a fixed Thing with cells ${ends.join(' and ')}`);
    else facts.cells = ends;
  }
  checkBox(add, facts, geo, byName.get('geometry')?.box);
  return facts;
};

const checkBox = (add, facts, geo, box) => {
  const stated = geo?.columns?.geometry?.bbox;
  if (facts.located === 0) {
    if (stated !== undefined) add('ROW-005', 'the geo key has a bbox but no row has a location');
    return;
  }
  if (facts.located === undefined) return;
  if (box && !near(stated, box)) add('ROW-005', 'the bbox of the geo key is not that of the geometry statistics', { expected: box, actual: stated ?? null });
  if (facts.cells?.length === 1) {
    const [lat, lng] = cellToLatLng(facts.cells[0]);
    const want = [lng, lat, lng, lat];
    if (!near(box ?? stated, want)) add('ROW-005', 'the box of the points is not the centre of the one cell', { expected: want, actual: box ?? stated ?? null });
  }
};

// Whether the profile wants a File Item for this file. The reason is given when it does not, or when it cannot be known.
export const itemWanted = (facts) => {
  if (facts.located === 0) return { wanted: false, reason: 'no row has a location, so the profile gives it no File Item' };
  if (!facts.footer || facts.rows === 0 || facts.start === undefined || facts.sequence === undefined || !facts.cells) {
    return { wanted: false, reason: 'the file breaks other rules, so the profile gives it no File Item' };
  }
  return { wanted: true };
};

// Compares the File Item with the footer of its file.
export const compareItem = ({ report, spec }, itemPath, item, facts) => {
  const add = (name, message, values) => report.add(name, itemPath, message, values);
  const { microsOf, round2 } = spec.canonical;
  const props = item.properties ?? {};
  const data = item.assets?.data ?? {};
  if (facts.size !== undefined && data['file:size'] !== facts.size) add('ITM-003', 'the size differs', { expected: facts.size, actual: data['file:size'] ?? null });
  if (data['table:row_count'] !== facts.rows) add('ITM-005', 'the row count differs', { expected: facts.rows, actual: data['table:row_count'] ?? null });
  if (facts.start !== undefined) {
    const have = [props.start_datetime, props.end_datetime];
    const micros = have.map((text) => (typeof text === 'string' ? microsOf(text) : NaN));
    if (micros[0] !== facts.start || micros[1] !== facts.end) {
      const text = (us) => (Math.abs(us) < 8.64e18 ? spec.canonical.rfc3339(us) : String(us));
      add('ITM-006', 'the times differ', { expected: `${text(facts.start)} to ${text(facts.end)}`, actual: have.map((v) => show(v)).join(' to ') });
    }
  }
  const range = props['opensensor:sequence_range'];
  if (facts.sequence && !(Array.isArray(range) && range.length === 2 && range.every((v, i) => v === facts.sequence[i]))) {
    add('ITM-007', 'the sequence range differs', { expected: facts.sequence, actual: range ?? null });
  }
  if (facts.footer) {
    const want = {
      'opensensor:boot_id': facts.boot,
      'opensensor:file_counter': facts.counter,
      'opensensor:sample_interval_s': facts.footer.acquisition.sample_interval_ms / 1000,
      'opensensor:mobility': facts.footer.thing.mobility,
      // Left out on both sides when nobody knows it.
      'opensensor:placement': facts.footer.thing.placement,
    };
    const said = (value) => (value === undefined ? 'nothing' : show(value));
    const wrong = Object.keys(want).filter((key) => props[key] !== want[key]).map((key) => `${key} is ${said(props[key])}, the footer says ${said(want[key])}`);
    const version = spec.versionOf(item);
    if (version !== undefined && version !== facts.footer.version) wrong.push(`its version is ${version}, the footer says ${show(facts.footer.version)}`);
    if (wrong.length > 0) add('ITM-008', wrong.join(', '));
  }
  if (facts.located === 0) add('ITM-011', 'no row has a location, so the file may not have a File Item');
  const code = props['grid:code'];
  if (facts.cells?.length === 1 && facts.footer?.thing.mobility === 'fixed' && code !== `H3-${facts.cells[0]}`) {
    add('ITM-009', 'grid:code is not the cell of the rows', { expected: `H3-${facts.cells[0]}`, actual: code ?? null });
  }
  const box = facts.summary.byName.get('geometry')?.box;
  if (box && isBox(item.bbox) && !(item.bbox[0] <= box[0] && item.bbox[1] <= box[1] && item.bbox[2] >= box[2] && item.bbox[3] >= box[3])) {
    add('ITM-009', 'the points of the file are outside the bbox', { expected: box, actual: item.bbox });
  }

  // A counted row also passes the valid_when gate and is finite, so the footer can count more rows than the Item.
  // With the same count the smallest and largest value must be equal. With fewer rows they must lie inside.
  const wrong = [];
  for (const entry of Array.isArray(data['table:columns']) ? data['table:columns'] : []) {
    const column = facts.summary.byName.get(entry?.name);
    const given = entry?.statistics ?? {};
    // Only numbers are compared. Anything else becomes NaN, which fits nothing.
    const stats = Object.fromEntries(['valid_percent', 'minimum', 'maximum', 'mean'].map((key) => [key, given[key] === undefined ? undefined : number(given[key])]));
    if (!column) wrong.push(`${show(entry?.name)} is not in the file`);
    else if (column.known && facts.rows > 0) {
      const percent = round2((100 * (facts.rows - column.nulls)) / facts.rows);
      const [min, max] = [column.min, column.max].map((v) => (typeof v === 'bigint' ? Number(v) : v));
      if (!(stats.valid_percent <= percent)) wrong.push(`${entry.name} valid_percent ${stats.valid_percent}, the file has ${percent}`);
      else if (stats.valid_percent > 0 || stats.minimum !== undefined) {
        const good = stats.valid_percent === percent ? stats.minimum === min && stats.maximum === max : stats.minimum >= min && stats.maximum <= max;
        if (!good) wrong.push(`${entry.name} ${stats.minimum} to ${stats.maximum}, the file has ${min} to ${max}`);
        else if (!(stats.mean >= round2(min) - 0.01 && stats.mean <= round2(max) + 0.01)) wrong.push(`${entry.name} mean ${stats.mean} is not between them`);
      }
    }
  }
  if (wrong.length > 0) add('ITM-010', wrong.join(', '));
};

const hexOf = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

// Which rule a difference to the canonical File Item belongs to, by its JSON path.
const RULE_OF = [
  [/^\.assets\.data\.file:size/, 'ITM-003'], [/^\.assets\.data\.file:checksum/, 'ITM-004'],
  [/^\.assets\.data\.table:row_count/, 'ITM-005'], [/^\.properties\.(start|end)_datetime/, 'ITM-006'],
  [/^\.properties\.opensensor:sequence_range/, 'ITM-007'],
  [/^\.properties\.opensensor:(boot_id|file_counter|sample_interval_s|mobility|placement)/, 'ITM-008'],
  [/^\.stac_extensions\[\d+\] "[^"]*\/stac-opensensor\/v/, 'ITM-008'],
  [/^\.(geometry|bbox)|^\.properties\.grid:code/, 'ITM-009'], [/^\.assets\.data\.table:columns/, 'ITM-010'],
  [/^\.(id|collection)\b/, 'ITM-002'],
];

// The rows of one file against its footer, its name and the rules of the profile.
export const checkRows = ({ report, collection }, { raw, rows }, facts) => {
  const add = (name, message, values) => report.add(name, facts.path, message, values);
  const { summary } = facts;
  const { sequence, h3_cell_id: cells, event_time_utc_us: times } = rows;

  if (sequence) {
    const at = sequence.findIndex((v, i) => i > 0 && !(v > sequence[i - 1]));
    if (new Set(sequence).size !== sequence.length) add('ROW-006', 'a sequence number comes twice');
    else if (at > 0 && summary.sorted) add('ROW-006', `row ${at + 1} has sequence ${sequence[at]} after ${sequence[at - 1]}`);
  }
  // From the rows themselves, since the footer statistics can be wrong or missing.
  if (times) {
    const [from, to] = [BigInt(facts.slot), BigInt(facts.slot + SLOT_US)];
    const out = raw.event_time_utc_us.findIndex((v) => typeof v === 'bigint' && (v < from || v >= to));
    if (out >= 0) add('ROW-001', `row ${out + 1} is not in the window of the name`, { actual: String(raw.event_time_utc_us[out]) });
    const empty = ['event_time_utc_us', 'sequence', 'boot_id'].find((name) => raw[name]?.includes(null));
    if (empty) add('ROW-002', `${empty} is null in row ${raw[empty].indexOf(null) + 1}`);
    const at = times.findIndex((v, i) => i > 0 && !(v > times[i - 1]));
    if (at > 0) add('ROW-007', `row ${at + 1} is not later than the row before it`);
  }

  // Without its logical type it is not a geometry. PQT-006 has said so.
  if (cells && raw.geometry && summary.byName.get('geometry').logical?.type === 'GEOMETRY') {
    const centres = new Map();
    const wrong = cells.findIndex((cell, i) => {
      const point = raw.geometry[i] === null ? null : pointOf(raw.geometry[i]);
      if (cell === null || raw.location_source?.[i] === null || point === null) {
        return !(cell === null && point === null && (raw.location_source?.[i] ?? null) === null);
      }
      if (!isValidCell(cell) || getResolution(cell) !== 8) return true;
      if (!centres.has(cell)) centres.set(cell, cellToLatLng(cell).toReversed());
      return !near(point, centres.get(cell));
    });
    if (wrong >= 0) {
      const partial = [cells[wrong], raw.geometry[wrong], raw.location_source?.[wrong] ?? null].includes(null);
      add(partial ? 'ROW-002' : 'ROW-005', partial ? `row ${wrong + 1} has only a part of its location` : `the point of row ${wrong + 1} is not the centre of its cell`);
    }
    const distinct = [...new Set(cells.filter((c) => c !== null))];
    const invalid = distinct.filter((c) => !isValidCell(c) || getResolution(c) !== 8);
    if (invalid.length > 0) add('ROW-004', `${invalid.slice(0, 3).join(', ')} is not a resolution 8 cell`);
  }

  const wrong = [];
  for (const column of summary.columns) {
    if (!column.known) continue;
    const values = raw[column.name].filter((v) => v !== null);
    if (column.nulls !== facts.rows - values.length) wrong.push(`${column.name} has ${facts.rows - values.length} nulls, the footer says ${column.nulls}`);
    if (column.physical === 'BYTE_ARRAY') continue;
    const real = values.filter((v) => typeof v === 'bigint' || Number.isFinite(v));
    if (real.length === 0) continue;
    const min = real.reduce((a, b) => (b < a ? b : a));
    const max = real.reduce((a, b) => (b > a ? b : a));
    // Not strict, since an int64 is a BigInt on one side and can be a number on the other.
    if (min != column.min || max != column.max) wrong.push(`${column.name} runs from ${min} to ${max}, the footer says ${column.min} to ${column.max}`);
  }
  if (wrong.length > 0) add('ROW-008', wrong.join(', '));

  const loud = collectionColumns(collection).filter((c) => GATED.test(c.name) && Object.hasOwn(rows, c.name)).filter((c) => {
    const gate = c['opensensor:valid_when'];
    return gate && typeof gate === 'object' && typeof gate.column === 'string' && 'equals' in gate && Object.hasOwn(rows, gate.column) && rows[c.name].some((v, i) => v !== null && rows[gate.column][i] !== gate.equals);
  });
  if (loud.length > 0) add('ROW-009', loud.map((c) => `${c.name} without ${c['opensensor:valid_when'].column} ${show(c['opensensor:valid_when'].equals)}`).join(', '));
};

// A File Item of a later patch without what that patch can have added to the one that the pinned profile builds. That is a key
// which the profile never writes in such a place, a link with a new rel and another extension. A key that it writes for
// another column, or an opensensor: key that the pinned schemas know, stays, and so does each entry of any other list.
const withoutNew = (item, built) => {
  // The place of a key is the name of what holds it, so all columns count as one place.
  const written = new Set();
  const learn = (value, name) => {
    if (Array.isArray(value)) for (const one of value) learn(one, name);
    else if (value !== null && typeof value === 'object') {
      for (const [key, one] of Object.entries(value)) {
        written.add(`${name}/${key}`);
        learn(one, key);
      }
    }
  };
  learn(built, '');
  // Only as deep as the built one goes, since the given one can nest without end.
  const keep = (given, want, name) => {
    if (Array.isArray(given) && Array.isArray(want)) {
      const list = name === 'stac_extensions' ? given.filter((url) => want.includes(url))
        : name === 'links' ? given.filter((link) => want.some(({ rel }) => rel === link?.rel)) : given;
      return list.map((one, i) => keep(one, want[i], name));
    }
    if (given === null || want === null || typeof given !== 'object' || typeof want !== 'object' || Array.isArray(given) || Array.isArray(want)) return given;
    return Object.fromEntries(Object.entries(given).filter(([key]) => Object.hasOwn(want, key) || key.startsWith('opensensor:') || written.has(`${name}/${key}`))
      .map(([key, one]) => [key, Object.hasOwn(want, key) ? keep(one, want[key], key) : one]));
  };
  return keep(item, built, '');
};

// The File Item against the bytes, and against the one the profile builds from the rows. rows is undefined when they
// could not be read.
export const compareRows = async ({ report, spec, collection }, bytes, rows, facts, item, itemPath) => {
  const sha256 = hexOf(await crypto.subtle.digest('SHA-256', bytes));
  const stated = item.assets?.data?.['file:checksum'];
  if (stated !== `1220${sha256}`) report.add('ITM-004', itemPath, 'the checksum differs', { expected: `1220${sha256}`, actual: stated ?? null });
  if (!rows || !facts.footer) return;
  // The Collection carries the template columns, so it stands in for the template when both have the same digest.
  // For a file of another template the statistics stay with the comparison of header mode.
  const template = facts.sameTemplate ? collection : { item_assets: { data: { 'table:columns': [] } } };
  const name = facts.path.slice(facts.path.lastIndexOf('/') + 1);
  const built = spec.canonical.buildItem({ file: { name, size: bytes.length, sha256 }, rows, footer: facts.footer, template });
  if (built.none) {
    report.add('ITM-011', itemPath, `the profile gives this file no File Item, ${built.none}`);
    return;
  }
  const groups = new Map();
  const given = spec.isLater(spec.versionOf(item)) ? withoutNew(item, built.item) : item;
  for (const text of spec.canonical.differences(given, built.item)) {
    if (!facts.sameTemplate && text.startsWith('.assets.data.table:columns')) continue;
    const rule = RULE_OF.find(([pattern]) => pattern.test(text))?.[1] ?? 'ITM-011';
    if (!groups.has(rule)) groups.set(rule, []);
    groups.get(rule).push(text);
  }
  for (const [rule, texts] of groups) report.add(rule, itemPath, `File Item against the rows, ${texts.slice(0, 5).join(', ')}`);
};
