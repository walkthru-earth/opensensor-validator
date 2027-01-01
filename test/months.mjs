// A Thing with files in many months, in memory. The Catalogs and guides are those that the code of the spec writes.
// The File Items and data files are copies of one of a board. Only the times in the Item are moved, so the rows of a data
// file do not fit its folder. Use json mode for a store with no fault.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as portolan from '../vendor/stac-opensensor/scripts/portolan.mjs';
import { EPAPER, FILE, FIXTURE } from './store.mjs';
import { BASE, limits, newRules, server } from './web.mjs';
import { validate } from '../src/index.mjs';

export const THING = `${BASE}${EPAPER}/`;
const fixture = (path) => readFileSync(join(FIXTURE, path));
const text = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
const pad = (n) => String(n).padStart(2, '0');

// count months back from newest, the newest first, such as 2026-12.
export const monthsBack = (newest, count) => {
  const [year, month] = newest.split('-').map(Number);
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(Date.UTC(year, month - 1 - i, 1));
    return `year=${date.getUTCFullYear()}/month=${pad(date.getUTCMonth() + 1)}`;
  });
};

export class Months {
  #files = new Map();

  #names;

  // months are folders, newest first. Each one gets files data files with their Items, on its day 23.
  constructor(months, files = 1) {
    this.months = months;
    const item = fixture(`${FILE}.json`).toString();
    const data = fixture(`${FILE}.parquet`);
    const items = [];
    for (const month of months) {
      const [year, mm] = month.match(/\d+/g);
      for (let i = 0; i < files; i += 1) {
        const [hour, minute] = [pad(Math.floor(i / 4)), pad((i % 4) * 15)];
        const path = `${month}/day=23/data_${hour}${minute}`;
        const doc = item.replaceAll('2026-12-23', `${year}-${mm}-23`).replaceAll('T03:15:', `T${hour}:${minute}:`).replaceAll('T03:29:', `T${hour}:${pad((i % 4) * 15 + 14)}:`).replaceAll('data_0315', `data_${hour}${minute}`);
        this.set(`${path}.json`, doc);
        this.set(`${path}.parquet`, data);
        items.push({ path: `${path}.json`, item: JSON.parse(doc) });
      }
    }
    const collection = JSON.parse(fixture(`${EPAPER}/collection.json`));
    // The newest month comes first, and in each month the oldest file.
    const [start, end] = [items.at(-files).item.properties.start_datetime, items[files - 1].item.properties.end_datetime];
    collection.extent.temporal.interval[0][0] = start;
    collection.updated = end;
    const [from, to] = [start, end].map((time) => Number(time.slice(0, 4)));
    collection.links = [...collection.links.filter((l) => l.rel !== 'child'), ...Array.from({ length: to - from + 1 }, (_, i) => (
      { rel: 'child', href: `./year=${from + i}/catalog.json`, type: 'application/json', title: `Files of ${from + i}` }))];
    this.set('collection.json', collection);
    this.set('README.md', portolan.renderCollectionReadme(collection));
    this.set('AGENTS.md', portolan.renderCollectionAgents(collection));
    this.set('thumbnail.png', fixture(`${EPAPER}/thumbnail.png`));
    for (const { path, catalog } of portolan.buildThingCatalogs(collection, items)) this.catalog(path.slice(0, -'catalog.json'.length), catalog);
  }

  set(path, value) {
    this.#files.set(`${EPAPER}/${path}`, Buffer.isBuffer(value) ? value : text(value));
    this.#names = undefined;
  }

  catalog(folder, catalog) {
    this.set(`${folder}catalog.json`, catalog);
    this.set(`${folder}README.md`, portolan.renderCatalogReadme(catalog));
    this.set(`${folder}AGENTS.md`, portolan.renderCatalogAgents(catalog));
  }

  json(path, edit) {
    const doc = JSON.parse(this.read(`${EPAPER}/${path}`));
    this.set(path, edit(doc) ?? doc);
  }

  // Removes every object whose path starts with this text.
  remove(start) {
    for (const path of this.#files.keys()) if (path.startsWith(`${EPAPER}/${start}`)) this.#files.delete(path);
    this.#names = undefined;
  }

  // What the stand-in for fetch asks of a store.
  files() { return this.#names ??= [...this.#files.keys()].sort(); }

  read(path) { return this.#files.get(path); }
}

// Runs the check of the Thing, and gives the report with what was asked for, as paths and as the prefixes of a listing.
export const run = async (store, { list = true, special, uploaded, answered, ...options } = {}) => {
  const { fetcher, seen } = server(store, { list, special, uploaded, answered, pageSize: 1000 });
  const report = await validate(THING, { fetcher, ...options, limits: { ...limits, ...options.limits } });
  const asked = seen.map(({ href }) => {
    const url = new URL(href);
    const prefix = url.searchParams.get('prefix');
    return prefix === null ? href.slice(THING.length) : `list ${prefix.split(`${EPAPER}/`)[1]}${url.searchParams.has('delimiter') ? ' one level' : ''}`;
  });
  return { report, asked, rules: newRules(report) };
};
