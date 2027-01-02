// Test helpers. Each test edits its own copy of the fixture store. scripts/fixtures.mjs made it from files of real boards.
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parquetMetadata } from 'hyparquet';
import { ByteWriter, parquetWrite } from 'hyparquet-writer';
import { writeMetadata } from 'hyparquet-writer/src/metadata.js';
import { pointOf, readRows } from '../src/core/parquet.mjs';
import { MADE } from '../scripts/fixtures.mjs';
import { loadSpec } from '../src/node/spec.mjs';

export const FIXTURE = fileURLToPath(new URL('fixtures/store/', import.meta.url));
export const EPAPER = 'thing=c89980f8-6bf1-4f99-b7ac-3ba7d46b85b0';
export const CORES3 = 'thing=6875c9dc-b5ba-4461-9154-ea2770be9879';
export const MONTH = `${EPAPER}/year=2026/month=12`;
export const DAY = `${MONTH}/day=23`;
export const FILE = `${DAY}/data_0315`;
export const spec = loadSpec();

const parsers = { timestampFromMicroseconds: (us) => us };
const PAR1 = Buffer.from('PAR1');

export class Copy {
  constructor(t) {
    this.root = mkdtempSync(join(tmpdir(), 'opensensor-store-'));
    t.after(() => rmSync(this.root, { recursive: true, force: true }));
    cpSync(FIXTURE, this.root, { recursive: true });
  }

  at(path) { return join(this.root, path); }

  read(path) { return readFileSync(this.at(path)); }

  write(path, bytes) { writeFileSync(this.at(path), bytes); }

  json(path, edit) {
    const doc = JSON.parse(this.read(path));
    this.write(path, JSON.stringify(edit(doc) ?? doc));
  }

  remove(path) { rmSync(this.at(path), { recursive: true }); }

  files() {
    return readdirSync(this.root, { recursive: true }).filter((p) => statSync(join(this.root, p)).isFile()).map((p) => relative(this.root, join(this.root, p)).split(sep).join('/')).sort();
  }

  // Sets the size and the checksum of the Item to those of the changed file, so a test shows one fault only.
  seal(stem) {
    const bytes = this.read(`${stem}.parquet`);
    this.json(`${stem}.json`, ({ assets }) => {
      assets.data['file:size'] = bytes.length;
      assets.data['file:checksum'] = `1220${createHash('sha256').update(bytes).digest('hex')}`;
    });
  }

  // Writes the footer of a file again after edit(metadata). The data pages of the board stay as they are.
  footer(stem, edit) {
    const bytes = this.read(`${stem}.parquet`);
    const metadata = parquetMetadata(new Uint8Array(bytes), { parsers, geoparquet: false });
    const pages = bytes.subarray(0, bytes.length - 8 - metadata.metadata_length);
    edit(metadata);
    const writer = new ByteWriter();
    writeMetadata(writer, metadata);
    this.write(`${stem}.parquet`, Buffer.concat([pages, Buffer.from(writer.getBuffer()), PAR1]));
    this.seal(stem);
  }

  // Edits the JSON of a footer key.
  key(stem, name, edit) {
    this.footer(stem, ({ key_value_metadata: keys }) => {
      const entry = keys.find((k) => k.key === name);
      const doc = JSON.parse(entry.value);
      entry.value = JSON.stringify(edit(doc) ?? doc);
    });
  }

  // Writes the rows again after edit(columns), and builds a fitting Item with the code of the spec.
  async rows(stem, edit, { item = true } = {}) {
    const bytes = new Uint8Array(this.read(`${stem}.parquet`));
    const metadata = parquetMetadata(bytes, { parsers, geoparquet: false });
    const { raw } = await readRows(bytes, metadata);
    edit(raw);
    const elements = metadata.schema.slice(1);
    const writer = new ByteWriter();
    const keys = metadata.key_value_metadata.map(({ key, value }) => ({ key, value: key === 'opensensor' ? value.replace('LZ4_RAW', 'UNCOMPRESSED') : value }));
    parquetWrite({
      writer,
      columnData: elements.map(({ name }) => ({
        name, data: name === 'geometry' ? raw[name].map((v) => (v === null ? null : { type: 'Point', coordinates: pointOf(v) ?? v })) : raw[name],
      })),
      schema: [{ name: 'telemetry', num_children: elements.length }, ...elements],
      codec: 'UNCOMPRESSED',
      rowGroupSize: 90,
      kvMetadata: keys,
    });
    this.write(`${stem}.parquet`, new Uint8Array(writer.getBuffer()));
    this.footer(stem, (m) => {
      for (const group of m.row_groups) group.sorting_columns = [{ column_idx: 2, descending: false, nulls_first: false }];
    });
    if (!item) return;
    const done = new Uint8Array(this.read(`${stem}.parquet`));
    const { rows } = await readRows(done, parquetMetadata(done, { parsers, geoparquet: false }));
    const collection = JSON.parse(this.read(`${stem.split('/')[0]}/collection.json`));
    const built = spec.canonical.buildItem({
      file: { name: `${stem.split('/').at(-1)}.parquet`, size: done.length, sha256: createHash('sha256').update(done).digest('hex') },
      rows, footer: JSON.parse(keys.find((k) => k.key === 'opensensor').value), template: collection,
    });
    if (built.none) throw new Error(built.none);
    this.write(`${stem}.json`, JSON.stringify(built.item));
  }
}

// Writes documents and data files of the fixture as those of another version. A File Item and its data file need the same one.
export const setVersion = (store, version, paths = store.files()) => {
  for (const path of paths) {
    if (path.endsWith('.parquet')) store.key(path.slice(0, -'.parquet'.length), 'opensensor', (d) => { d.version = version; });
    else if (/collection\.json$|\/data_\w+\.json$/.test(path)) store.json(path, (d) => { d.stac_extensions = d.stac_extensions.map((url) => url.replace(`/stac-opensensor/v${MADE}/`, `/stac-opensensor/v${version}/`)); });
  }
};
