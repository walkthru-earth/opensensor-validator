#!/usr/bin/env node
// Makes test/fixtures/store/ from test/fixtures/store-v0.1.0/, whose data files real boards wrote. No board has written a
// file of the pinned version yet. So this puts the version and the board template of that version into the older files.
//   npm run fixtures
// Every text gets one of the same length, so each file keeps its size, its rows and all other bytes. A test makes the store
// again and compares, so it fails when the pin has moved and this was not run.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const path = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));
const json = (bytes) => JSON.parse(bytes.toString('utf8'));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const versionOf = (published) => /\/v([^/]+)\/$/.exec(published)[1];
export const OLD_STORE = path('test/fixtures/store-v0.1.0/');
export const STORE = path('test/fixtures/store/');
const OLD = '0.1.0';

// Every file below a folder, by its path in it.
export const filesOf = (root) => new Map(readdirSync(root, { recursive: true }).map((name) => join(root, name)).filter((file) => statSync(file).isFile())
  .map((file) => [relative(root, file).split(sep).join('/'), readFileSync(file)]).sort(([a], [b]) => (a < b ? -1 : 1)));

const swap = (bytes, pairs) => {
  // One character for each byte, so that the data pages stay as they are.
  let text = bytes.toString('latin1');
  for (const [from, to] of pairs) {
    if (from.length !== to.length) throw new Error(`${to} is not as long as ${from}`);
    text = text.replaceAll(from, to);
  }
  return Buffer.from(text, 'latin1');
};

export const madeStore = () => {
  const version = versionOf(json(readFileSync(path('spec.json'))).published);
  const { boards } = json(readFileSync(path('vendor/stac-opensensor/registry/boards.json')));
  const old = filesOf(OLD_STORE);
  const made = new Map(old);
  for (const [name, bytes] of old) {
    if (!name.endsWith('/collection.json')) continue;
    const link = json(bytes).links.find((l) => l.title === 'Board template');
    const { first_template: template } = boards[/\/templates\/([^/]+)\//.exec(link.href)[1]];
    // The name of a template is the digest of its columns.
    if (link.href.split('/').at(-1) !== template.href.split('/').at(-1)) throw new Error(`${template.href} has other columns than ${link.href}`);
    const pairs = [[`/stac-opensensor/v${OLD}/`, `/stac-opensensor/v${version}/`], [link.href, template.href], [link['file:checksum'].slice(4), template.sha256]];
    const folder = dirname(name);
    for (const [file, before] of old) if (file.startsWith(`${folder}/`)) made.set(file, swap(before, file.endsWith('.parquet') ? [[`"version":"${OLD}"`, `"version":"${version}"`], ...pairs] : pairs));
    // Last, since the File Item holds the digest of the finished data file.
    for (const file of old.keys()) {
      if (!file.startsWith(`${folder}/`) || !file.endsWith('.parquet')) continue;
      const item = file.replace(/\.parquet$/, '.json');
      made.set(item, swap(made.get(item), [[sha256(old.get(file)), sha256(made.get(file))]]));
    }
  }
  return made;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const made = madeStore();
  for (const [name, bytes] of made) {
    mkdirSync(dirname(join(STORE, name)), { recursive: true });
    writeFileSync(join(STORE, name), bytes);
  }
  console.log(`${made.size} files in ${relative(process.cwd(), STORE)}`);
}
