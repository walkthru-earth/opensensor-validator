// Looks at a Parquet file before hyparquet decodes it. The sizes and counts in a file are claims of a stranger, and the
// decoder allocates and loops by them. So every claim is compared with the bytes that are there and with a limit.
import { parquetHeader } from 'hyparquet/src/column.js';
import { TooLarge } from './http.mjs';

export const MAGIC = 0x31524150; // PAR1, little endian
const MAX_DEPTH = 16;
const MAX_PAGES = 20_000;
export const MAX_COLUMNS = 1000;
// A page header holds a few numbers and at most the smallest and the largest value of the page.
const MAX_HEAD = 64 * 1024;
const MAX_GROUPS = 1000;
const broken = (text) => { throw new Error(text); };
const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

// Walks one Thrift compact struct and gives the offset after it. A number has at most 10 bytes and structs nest little,
// since a longer number takes the decoder a time that grows with the square of its length.
export const skimStruct = (view, start) => {
  let at = start;
  const byte = () => (at < view.byteLength ? view.getUint8(at++) : broken('the Thrift data ends too early'));
  const varint = () => {
    let value = 0;
    for (let i = 0; i < 10; i += 1) {
      const b = byte();
      value += (b & 0x7f) * 2 ** (7 * i);
      if (b < 0x80) return value;
    }
    return broken('a Thrift number is too long');
  };
  const skip = (count) => { at = at + count <= view.byteLength ? at + count : broken('the Thrift data ends too early'); };
  const element = (type, depth) => {
    if (type === 1 || type === 2) return;
    if (type === 3) skip(1);
    else if (type >= 4 && type <= 6) varint();
    else if (type === 7) skip(8);
    else if (type === 8) skip(varint());
    else if (type === 9) {
      const head = byte();
      const count = head >> 4 === 15 ? varint() : head >> 4;
      const inner = head & 15;
      // Each entry takes at least one byte, so a count above the rest of the data ends the walk by itself.
      for (let i = 0; i < count; i += 1) if (inner <= 2) skip(1); else element(inner, depth + 1);
    } else if (type === 12) struct(depth + 1);
    else broken(`Thrift type ${type} has no use in Parquet`);
  };
  const struct = (depth) => {
    if (depth > MAX_DEPTH) broken('the Thrift data nests too deep');
    for (;;) {
      const head = byte();
      if ((head & 15) === 0) return;
      if (head >> 4 === 0) varint();
      element(head & 15, depth);
    }
  };
  struct(0);
  return at;
};

// LZ4 in one block, as Parquet writes it. It never writes past the size that the caller allocated.
export const unpackLz4 = (input, size) => {
  const out = new Uint8Array(size);
  let from = 0;
  let to = 0;
  const next = () => (from < input.length ? input[from++] : broken('an LZ4 block ends too early'));
  const length = (nibble) => {
    let total = nibble;
    if (nibble === 15) for (let more = 255; more === 255;) total += more = next();
    return total;
  };
  while (from < input.length) {
    const token = next();
    const literals = length(token >> 4);
    if (from + literals > input.length || to + literals > size) broken('an LZ4 block is longer than it says');
    out.set(input.subarray(from, from + literals), to);
    from += literals;
    to += literals;
    if (from === input.length) break;
    const back = next() | next() << 8;
    const match = length(token & 15) + 4;
    if (back === 0 || back > to || to + match > size) broken('an LZ4 block is longer than it says');
    for (const end = to + match; to < end; to += 1) out[to] = out[to - back];
  }
  if (to !== size) broken('an LZ4 block is shorter than it says');
  return out;
};

// The codecs the tool reads. The boards write LZ4_RAW.
const UNPACK = { LZ4_RAW: unpackLz4 };
export const compressors = UNPACK;

// The values that the last packed run of a list may hold beyond those of the page. The format sets no limit to them and
// says that a reader ignores them. DuckDB fills a run up to 256 values.
const MAX_PADDING = 2048;

// The runs of a level or index list. They may not hold more values than the page has, except for the padding of a packed
// run, whose bytes have to be in the page like those of any other. see gets each value and how many
// times it comes. A width is at most 24, so that a value fits in four bytes from any bit.
const walkRuns = (view, start, width, count, see) => {
  let at = start;
  const byte = () => (at < view.byteLength ? view.getUint8(at++) : broken('a page ends too early'));
  for (let seen = 0; seen < count;) {
    let head = 0;
    for (let i = 0; ; i += 1) {
      const b = byte();
      head += (b & 0x7f) * 2 ** (7 * i);
      if (b < 0x80) break;
      if (i === 4) broken('a run length is too long');
    }
    const run = Math.floor(head / 2);
    const packed = head % 2 === 1;
    // A packed run counts groups of 8, so the last one can be padded. With a width of 0 no byte stands for its values.
    const values = packed ? run * 8 : run;
    const over = values - (count - seen);
    const spare = !packed ? 0 : width === 0 ? 7 : Infinity;
    if (values === 0 || over > spare) broken('a run holds more values than its page');
    const size = packed ? run * width : Math.ceil(width / 8);
    if (at + size > view.byteLength) broken('a page ends too early');
    if (over > MAX_PADDING) throw new TooLarge(`it has a run with ${over} values of padding, the limit is ${MAX_PADDING}`);
    const valueAt = (bit) => {
      let value = 0;
      for (let i = 0; i < 4 && (bit >> 3) + i < size; i += 1) value |= view.getUint8(at + (bit >> 3) + i) << (8 * i);
      return value >>> (bit & 7);
    };
    if (!packed) see(valueAt(0), values);
    else for (let i = 0; i < values && seen + i < count; i += 1) see(valueAt(i * width) & (2 ** width - 1), 1);
    at += size;
    seen += values;
  }
};
// How many values are there, from the levels of a flat column. 1 is a value and 0 is a null.
const presentOf = (view, start, count) => {
  let present = 0;
  walkRuns(view, start, 1, count, (level, times) => {
    if (level > 1) broken('a page has a level that is not 0 or 1');
    present += level * times;
  });
  return present;
};

// The values at the start and the end of a column, in a footer before hyparquet decodes it. A DECIMAL takes it a time
// that grows with the square of its length. A value of another Thrift type comes back from it as it is and gives no error.
// The same holds for most numbers with too few or too many bytes. Only text and bytes can be empty, and a column of nulls
// leaves the value out. raw is the Thrift struct of the footer, with its fields by number. The type is the one that the column
// chunk names, so that nothing here depends on the schema.
const MAX_STATISTIC = 1024;
const BYTE_ARRAY = 6;
// The bytes of a value of the types 0 to 5, from BOOLEAN to DOUBLE.
const VALUE_BYTES = [1, 4, 8, 12, 4, 8];
export const checkStatistics = (raw) => {
  const list = (value) => (Array.isArray(value) ? value : []);
  for (const column of list(raw.field_4).flatMap((group) => list(group?.field_1))) {
    const { field_1: type, field_12: stats } = column?.field_3 ?? {};
    for (const value of [stats?.field_1, stats?.field_2, stats?.field_5, stats?.field_6]) {
      if (value === undefined) continue;
      if (!(value instanceof Uint8Array)) broken('a statistic of a column is not bytes');
      if (value.length > MAX_STATISTIC) throw new TooLarge(`it has a statistic of ${value.length} bytes, the limit is ${MAX_STATISTIC}`);
      if (type !== BYTE_ARRAY && (value.length === 0 || value.length !== (VALUE_BYTES[type] ?? value.length))) broken(`a statistic of a number has ${value.length || 'no'} bytes`);
    }
  }
};

// The shape of a footer, before anything loops over it.
export const checkShape = (metadata) => {
  const leaves = metadata.schema.length - 1;
  if (leaves > MAX_COLUMNS) throw new TooLarge(`it has more than ${MAX_COLUMNS} columns`);
  if (metadata.row_groups.length > MAX_GROUPS) throw new TooLarge(`it has more than ${MAX_GROUPS} row groups`);
  const count = (v) => (typeof v === 'bigint' && v >= 0n && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : broken('a row count is not valid'));
  const rows = metadata.row_groups.reduce((sum, group) => sum + count(group.num_rows), 0);
  if (rows !== count(metadata.num_rows)) broken(`the row groups hold ${rows} rows, the footer says ${metadata.num_rows}`);
  // hyparquet matches the columns to the schema in its own way, and a strange schema can give a column the type of another
  // one. It gives text back as text, so an empty list of bytes is a number or a time that has none.
  for (const { meta_data: chunk } of metadata.row_groups.flatMap((group) => group.columns)) {
    const { min, max, min_value: low, max_value: high } = chunk?.statistics ?? {};
    if ([min, max, low, high].some((value) => value instanceof Uint8Array && value.length === 0)) broken('a statistic of a number has no bytes');
  }
};

// The header that hyparquet reads for each type of page.
const HEADERS = { DATA_PAGE: 'data_page_header', DATA_PAGE_V2: 'data_page_header_v2', DICTIONARY_PAGE: 'dictionary_page_header' };
const ALL_HEADERS = [...Object.values(HEADERS), 'index_page_header'];
// The bytes of one PLAIN value. The decoder does not see where a page ends, so it would read on in the next one.
const WIDTHS = { INT32: 4, FLOAT: 4, INT64: 8, DOUBLE: 8, INT96: 12, BOOLEAN: 1 / 8 };

// Where the pages of a column are. The check and the decoder have to look at the same bytes.
export const rangeOf = (chunk) => {
  const start = Number(chunk.dictionary_page_offset || chunk.data_page_offset);
  return [start, start + Number(chunk.total_compressed_size)];
};

// The columns of a file, before anything is decoded by them.
const checkLeaves = (metadata, limits) => {
  const [root, ...leaves] = metadata.schema;
  const names = new Set();
  for (const { name, num_children: children, repetition_type: repetition, converted_type: converted } of leaves) {
    if (children !== undefined || repetition === 'REPEATED') throw new TooLarge(`column ${name} is nested, which the tool does not read`);
    // It takes a time that grows with the square of the length of a value.
    if (converted === 'DECIMAL') throw new TooLarge(`column ${name} is a DECIMAL, which the tool does not read`);
    if (names.has(name)) broken(`two columns have the name ${name}`);
    names.add(name);
  }
  if (root?.num_children !== leaves.length) broken(`the schema says it has ${root?.num_children} columns, it lists ${leaves.length}`);
  if (Number(metadata.num_rows) * leaves.length > limits.cells) throw new TooLarge(`it has more than ${limits.cells} cells, its rows times its columns`);
  return leaves;
};

// The CRC-32 of a page as the format has it, over the bytes in the file and so before they are unpacked. A page header holds
// it as a signed number.
const CRC = Int32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let i = 0; i < 8; i += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  return c;
});
const crcOf = (bytes) => {
  let crc = -1;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return ~crc;
};

// Every page of a file. It unpacks each one within the limit and throws when a page is not what its header says.
// tick throws when the time of the run is over, since nothing else can stop work that does not wait.
export const checkPages = (bytes, metadata, limits, tick = () => {}) => {
  if (viewOf(bytes).getUint32(0, true) !== MAGIC) broken('the file does not start with PAR1');
  if (Number(metadata.num_rows) > limits.rows) throw new TooLarge(`it has more than ${limits.rows} rows`);
  const leaves = checkLeaves(metadata, limits);
  let pages = 0;
  let unpacked = 0;
  // Input counts too, since many columns can point at the same bytes.
  const spend = (size) => {
    unpacked += size;
    if (unpacked > limits.unpackedBytes) throw new TooLarge(`its pages unpack to more than ${limits.unpackedBytes} bytes`);
  };
  for (const group of metadata.row_groups) {
    if (group.columns.length !== leaves.length) broken('a row group does not have every column');
    group.columns.forEach(({ meta_data: chunk }, i) => {
      const leaf = leaves[i];
      if (chunk?.path_in_schema.length !== 1 || chunk.path_in_schema[0] !== leaf.name || chunk.type !== leaf.type) broken(`the data of column ${leaf.name} is of another column`);
      if (chunk.codec !== 'UNCOMPRESSED' && !Object.hasOwn(UNPACK, chunk.codec)) throw new TooLarge(`the tool does not read the codec ${chunk.codec}`);
      const [start, end] = rangeOf(chunk);
      if (!(start >= 4 && end >= start && end <= bytes.length)) broken(`column ${leaf.name} is not inside the file`);
      let at = start;
      let values = 0;
      // The number of values in the dictionary, once there is one.
      let entries;
      while (at < end) {
        tick();
        pages += 1;
        if (pages > MAX_PAGES) throw new TooLarge(`it has more than ${MAX_PAGES} pages`);
        const view = viewOf(bytes.subarray(at, end));
        const head = skimStruct(view, 0);
        if (head > MAX_HEAD) throw new TooLarge(`it has a page header of ${head} bytes, the limit is ${MAX_HEAD}`);
        const page = parquetHeader({ view, offset: 0 });
        const { compressed_page_size: packedSize, uncompressed_page_size: size } = page;
        if (!(Number.isInteger(packedSize) && Number.isInteger(size) && packedSize >= 0 && size >= 0 && at + head + packedSize <= end)) broken(`a page of column ${leaf.name} is not inside its column`);
        const packed = bytes.subarray(at + head, at + head + packedSize);
        const first = at === start;
        at += head + packedSize;
        spend(head + size + packedSize);
        if (size > limits.pageBytes) throw new TooLarge(`it has a page of ${size} bytes, the limit is ${limits.pageBytes}`);
        // Most writers set none. pyarrow sets it when it is asked to, and then it is right.
        if (page.crc !== undefined && page.crc !== crcOf(packed)) broken(`a page of column ${leaf.name} does not have its CRC`);
        if (!Object.hasOwn(HEADERS, page.type)) broken(`a page of column ${leaf.name} has an unknown type`);
        if (ALL_HEADERS.some((name) => (page[name] !== undefined) !== (name === HEADERS[page.type]))) broken(`a page of column ${leaf.name} does not have the one header of its type`);
        const facts = page[HEADERS[page.type]];
        const count = facts.num_values;
        if (!(Number.isInteger(count) && count >= 0 && count <= Number(group.num_rows))) broken(`a page of column ${leaf.name} holds ${count} values`);
        const v2 = page.type === 'DATA_PAGE_V2' ? page.data_page_header_v2 : undefined;
        const optional = leaf.repetition_type !== 'REQUIRED';
        const levels = v2 ? v2.definition_levels_byte_length + v2.repetition_levels_byte_length : 0;
        if (v2 && !(v2.repetition_levels_byte_length === 0 && Number.isInteger(levels) && levels >= 0 && (optional || levels === 0) && levels <= packedSize && levels <= size
          && v2.num_rows === count && v2.num_nulls >= 0 && v2.num_nulls <= count)) broken(`a page of column ${leaf.name} has levels that do not fit`);
        const plain = (from, wanted) => (chunk.codec === 'UNCOMPRESSED' || v2?.is_compressed === false ? from : UNPACK[chunk.codec](from, wanted));
        const body = plain(packed.subarray(levels), size - levels);
        if (body.length !== size - levels) broken(`a page of column ${leaf.name} is not as long as it says`);
        const inside = viewOf(body);
        const fits = (from, wanted) => {
          let to = from;
          // Each value has its length in front of it.
          if (leaf.type === 'BYTE_ARRAY') for (let left = wanted; left > 0 && to <= body.length; left -= 1) to += 4 + (to + 4 <= body.length ? inside.getUint32(to, true) : 0);
          else to += wanted * (leaf.type === 'FIXED_LEN_BYTE_ARRAY' ? leaf.type_length : WIDTHS[leaf.type]);
          if (to > body.length) broken(`a page of column ${leaf.name} does not have the bytes of its values`);
        };
        if (page.type === 'DICTIONARY_PAGE') {
          if (!first) broken(`column ${leaf.name} has a dictionary page that is not the first page`);
          if (!['PLAIN', 'PLAIN_DICTIONARY'].includes(facts.encoding)) throw new TooLarge(`the tool does not read a dictionary in the encoding ${facts.encoding}`);
          fits(0, count);
          entries = count;
          continue;
        }
        values += count;
        let offset = 0;
        let wanted = count;
        if (v2 && optional) wanted = presentOf(viewOf(packed.subarray(0, levels)), 0, count);
        else if (optional && count > 0) {
          if (body.length < 4 || inside.getUint32(0, true) > body.length - 4) broken(`a page of column ${leaf.name} has levels that do not fit`);
          if (facts.definition_level_encoding !== 'RLE') throw new TooLarge(`the tool does not read levels in the encoding ${facts.definition_level_encoding}`);
          offset = 4 + inside.getUint32(0, true);
          wanted = presentOf(viewOf(body.subarray(0, offset)), 4, count);
        }
        if (v2 && v2.num_nulls !== count - wanted) broken(`a page of column ${leaf.name} says it has ${v2.num_nulls} nulls, its levels have ${count - wanted}`);
        if (['PLAIN_DICTIONARY', 'RLE_DICTIONARY'].includes(facts.encoding)) {
          // The decoder reads the indexes of a BOOLEAN in another place.
          if (leaf.type === 'BOOLEAN') throw new TooLarge('the tool does not read a dictionary of BOOLEAN');
          if (wanted === 0) continue;
          const width = offset < body.length ? body[offset] : broken('a page ends too early');
          if (width > 24) throw new TooLarge(`the tool does not read indexes of ${width} bits`);
          if (entries === undefined) broken(`a page of column ${leaf.name} has indexes and no dictionary`);
          const within = (index) => { if (index >= entries) broken(`a page of column ${leaf.name} has an index past its dictionary`); };
          // The decoder takes a width of 0 in version 1 as all zeros and reads no runs.
          if (width === 0 && !v2) within(0);
          else walkRuns(inside, offset + 1, width, wanted, within);
        } else if (facts.encoding === 'PLAIN') fits(offset, wanted);
        else throw new TooLarge(`the tool does not read the encoding ${facts.encoding}`);
      }
      if (values !== Number(group.num_rows)) broken(`column ${leaf.name} holds ${values} values in a row group of ${group.num_rows} rows`);
      // The list of encodings is not compared, since DuckDB and fastparquet leave out that of the levels, and DuckDB
      // that of the dictionary page too.
      if (Number(chunk.num_values) !== values) broken(`the footer says that column ${leaf.name} holds ${chunk.num_values} values, its pages hold ${values}`);
    });
  }
};
