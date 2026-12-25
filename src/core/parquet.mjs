// Reads the footer of a Parquet file, and its rows for deep mode.
import { parquetMetadata, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { TooLarge } from './http.mjs';

// Times stay int64 microseconds, since a Date keeps only milliseconds.
const parsers = { timestampFromMicroseconds: (us) => us };
const MAGIC = 0x31524150; // PAR1, little endian
// A file holds 15 minutes. This is far above one row per 10 seconds, and it bounds the memory of a hostile file.
export const MAX_ROWS = 100_000;
const MAX_UNPACKED = 256 * 1024 * 1024;

const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const lengthOf = (bytes) => {
  if (bytes.length < 8 || viewOf(bytes).getUint32(bytes.length - 4, true) !== MAGIC) {
    throw new Error('the file does not end with PAR1, so it is cut or is not Parquet');
  }
  return viewOf(bytes).getUint32(bytes.length - 8, true) + 8;
};

// Asks for the end of the file only. hint.bytes is the largest footer seen in this Thing, so that most files take one
// request of the right size. whole asks for the complete file, for deep mode.
export const readFooter = async (store, path, hint, whole = false) => {
  const { limits } = store.budget;
  let part;
  if (whole) {
    const bytes = await store.get(path, limits.dataBytes);
    part = bytes && { bytes, size: bytes.length, whole: true };
  } else {
    part = await store.tail(path, hint.bytes);
  }
  if (part === null) return null;
  const need = lengthOf(part.bytes);
  if (need > limits.footerBytes) throw new TooLarge(`the footer of ${need} bytes is larger than ${limits.footerBytes}`);
  if (part.size !== undefined && need > part.size) throw new Error('the footer length is larger than the file');
  if (need > part.bytes.length) {
    if (part.whole) throw new Error('the footer length is larger than the file');
    part = await store.tail(path, need);
    if (part === null || part.bytes.length < need) throw new Error('the footer could not be read in full');
  }
  hint.bytes = Math.max(hint.seen ? hint.bytes : 0, need + 256);
  hint.seen = true;
  // geoparquet false keeps the type the schema has. Otherwise a geo key alone would make a column a GEOMETRY.
  const metadata = parquetMetadata(part.bytes, { parsers, geoparquet: false });
  return { ...part, metadata };
};

const widen = (v) => (typeof v === 'bigint' ? Number(v) : v);
const lesser = (a, b) => (a === undefined || b < a ? b : a);
const greater = (a, b) => (a === undefined || b > a ? b : a);

// An integer type can be written in the older form, which means the same.
const logicalOf = ({ logical_type: logical, converted_type: converted }) => {
  const old = /^(U?)INT_(8|16|32|64)$/.exec(converted ?? '');
  return logical ?? (old ? { type: 'INTEGER', bitWidth: Number(old[2]), isSigned: old[1] === '' } : undefined);
};

// The facts of a footer. One entry per column with the statistics of all row groups joined.
// known says whether every row group gives a null count, and bounds when a value is there.
export const summaryOf = (metadata) => {
  const rows = Number(metadata.num_rows);
  const groups = metadata.row_groups;
  const leaves = metadata.schema.slice(1);
  const columns = leaves.map((element, i) => {
    const column = {
      name: element.name,
      fieldId: element.field_id,
      physical: element.type,
      logical: logicalOf(element),
      nested: element.num_children !== undefined || element.repetition_type === 'REPEATED',
      nulls: 0,
      min: undefined,
      max: undefined,
      known: true,
      box: undefined,
      codecs: new Set(),
    };
    for (const group of groups) {
      const chunk = group.columns[i]?.meta_data;
      const stats = chunk?.statistics;
      if (chunk) column.codecs.add(chunk.codec);
      if (stats?.null_count === undefined) {
        column.known = false;
        continue;
      }
      const nulls = Number(stats.null_count);
      column.nulls += nulls;
      const box = chunk.geospatial_statistics?.bbox;
      if (box) {
        column.box = column.box
          ? [Math.min(column.box[0], box.xmin), Math.min(column.box[1], box.ymin), Math.max(column.box[2], box.xmax), Math.max(column.box[3], box.ymax)]
          : [box.xmin, box.ymin, box.xmax, box.ymax];
      }
      if (nulls === Number(group.num_rows)) continue;
      if (element.type === 'BYTE_ARRAY') {
        if (!box) column.known = false;
      } else if (stats.min_value === undefined || stats.max_value === undefined) {
        column.known = false;
      } else {
        column.min = lesser(column.min, stats.min_value);
        column.max = greater(column.max, stats.max_value);
      }
    }
    return column;
  });
  const keys = new Map((metadata.key_value_metadata ?? []).map(({ key, value }) => [key, value]));
  return {
    rows,
    columns,
    byName: new Map(columns.map((c) => [c.name, c])),
    keys,
    groups: groups.map((g) => Number(g.num_rows)),
    codecs: new Set(columns.flatMap((c) => [...c.codecs])),
    sorted: groups.length > 0 && groups.every((g) => {
      const [first] = g.sorting_columns ?? [];
      return first && first.descending === false && leaves[first.column_idx]?.name === 'sequence';
    }),
  };
};

export const cellHex = (v) => (v === null || v === undefined ? null : BigInt.asUintN(64, BigInt(v)).toString(16).padStart(15, '0'));

// The rows as { column: values }. raw keeps int64 exact. rows is the form buildItem of the spec takes, as its
// scripts/parquet.mjs makes it, with cells as hex and no geometry.
export const readRows = async (bytes, metadata) => {
  if (Number(metadata.num_rows) > MAX_ROWS) throw new TooLarge(`it has more than ${MAX_ROWS} rows`);
  const unpacked = metadata.row_groups.flatMap((g) => g.columns)
    .reduce((sum, c) => sum + Number(c.meta_data?.total_uncompressed_size ?? 0), 0);
  if (unpacked > MAX_UNPACKED) throw new TooLarge(`its columns unpack to more than ${MAX_UNPACKED} bytes`);
  const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const names = metadata.schema.slice(1).map((s) => s.name);
  // The parser keeps a geometry as its WKB bytes.
  const records = await parquetReadObjects({ file, metadata, compressors, parsers: { ...parsers, geometryFromBytes: (b) => b } });
  if (records.length !== Number(metadata.num_rows)) throw new Error(`it gives ${records.length} rows, its footer says ${metadata.num_rows}`);
  const raw = Object.fromEntries(names.map((name) => [name, records.map((r) => r[name] ?? null)]));
  const rows = {};
  for (const name of names) {
    if (name === 'geometry') continue;
    rows[name] = raw[name].map(name === 'h3_cell_id' ? cellHex : widen);
  }
  return { raw, rows };
};

// A 2D WKB point in either byte order, or undefined.
export const pointOf = (wkb) => {
  if (!(wkb instanceof Uint8Array) || wkb.length !== 21 || wkb[0] > 1) return undefined;
  const little = wkb[0] === 1;
  const view = viewOf(wkb);
  return view.getUint32(1, little) === 1 ? [view.getFloat64(5, little), view.getFloat64(13, little)] : undefined;
};
