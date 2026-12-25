// The checks of one Thing folder, thing=<uuid>/.
import { NoListing, NotAFile, Stopped, TooLarge, Unread } from './http.mjs';
import { checkFooter, checkRows, compareItem, compareRows, isBox, itemWanted, templateDigestOf } from './file.mjs';
import { listThing, listingOf } from './listing.mjs';
import { MAX_COLUMNS } from './pages.mjs';
import { readFooter, readRows, summaryOf } from './parquet.mjs';
import { show } from './report.mjs';

const TYPES = { catalog: 'Catalog', collection: 'Collection', item: 'Feature' };
const PROFILE_RULE = { catalog: 'CAT-001', collection: 'COL-001', item: 'ITM-001' };
const DAY = /^year=(\d{4})\/month=(\d{2})\/day=(\d{2})\/([^/]+)$/;
const TOP = new Set(['collection.json', 'README.md', 'AGENTS.md', 'thumbnail.png', 'items.parquet']);
const HOST_FILE = /^year=\d{4}\/(month=\d{2}\/)?(catalog\.json|README\.md|AGENTS\.md)$/;

export const pool = async (items, size, work) => {
  let next = 0;
  let stopped = false;
  const run = async () => {
    while (next < items.length && !stopped) {
      const item = items[next];
      next += 1;
      try {
        await work(item);
      } catch (e) {
        stopped = true;
        throw e;
      }
    }
  };
  // allSettled, so no read goes on after this returns.
  const done = await Promise.allSettled(Array.from({ length: Math.min(size, items.length) }, run));
  const failed = done.find((d) => d.status === 'rejected');
  if (failed) throw failed.reason;
};

// Runs one piece of work on one object, and gives undefined when it did not end. Whatever goes wrong becomes a finding
// on that object, so the other objects are still checked. rule is given where a throw means that the object is broken,
// as for a Parquet file. Elsewhere a throw is a gap of the tool, and CRL-010 makes the run incomplete.
export const attempt = async ({ report, options }, label, rule, work) => {
  try {
    return await work();
  } catch (e) {
    if (e instanceof Stopped || options.signal?.aborted) throw e;
    if (e instanceof Unread) report.add('CRL-001', label, e.message);
    else if (e instanceof TooLarge) report.add('CRL-008', label, e.message);
    else if (e instanceof NotAFile) report.add('CRL-011', label, e.message);
    else if (e instanceof NoListing) report.add('CRL-004', label, e.message);
    else if (rule) report.add(rule, label, show(e?.message, 200));
    else report.add('CRL-010', label, `${show(e?.name)}, ${show(e?.message)}`);
    return undefined;
  }
};

// Never the text of the parser, since it quotes the document.
const parseError = (e) => {
  if (!(e instanceof SyntaxError)) return 'it is not UTF-8 text';
  const [, position] = / position (\d+)/.exec(e.message) ?? [];
  if (position) return `it is not JSON, near character ${position}`;
  return /end of JSON/.test(e.message) ? 'it is not JSON, it ends too early' : 'it is not JSON';
};

// A month Catalog links at most a few thousand files. The checks of a list can take a time that grows with the square of
// its length, and the limit on the time of a run cannot stop them.
const MAX_LIST = 10_000;
// The values of a document that is checked for every fault of a schema and not only for the first one.
const MANY_VALUES = 40_000;
const checkLists = (doc) => {
  // No recursion, since a document can nest deeper than the stack.
  const left = [doc];
  let values = 0;
  while (left.length > 0) {
    const value = left.pop();
    values += 1;
    if (Array.isArray(value) && value.length > MAX_LIST) throw new TooLarge(`it has a list of more than ${MAX_LIST} entries`);
    if (value !== null && typeof value === 'object') for (const inner of Object.values(value)) left.push(inner);
  }
  return values;
};

// Reads one STAC document and runs the checks that need only itself. null means missing, undefined means not usable.
export const readDocument = async (run, store, path, kind) => {
  const label = store.label(path);
  const { report, spec } = run;
  let large = false;
  const doc = await attempt(run, label, undefined, async () => {
    const bytes = await store.get(path);
    if (bytes === null) return null;
    let parsed;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch (e) {
      report.add('DOC-001', label, parseError(e));
      return undefined;
    }
    if (parsed?.type !== TYPES[kind]) {
      report.add('DOC-001', label, `its type is not ${TYPES[kind]}`, { expected: TYPES[kind], actual: parsed?.type ?? null });
      return undefined;
    }
    large = checkLists(parsed) > MANY_VALUES;
    // The checks compare the columns with each other and search the README for each one. Any entry counts, with a name or
    // not, and a text has a length too.
    const columns = [parsed.item_assets?.data, parsed.assets?.data].map((data) => data?.['table:columns']);
    if (columns.some((list) => list?.length > MAX_COLUMNS)) throw new TooLarge(`it has more than ${MAX_COLUMNS} columns`);
    return parsed;
  });
  if (!doc) return doc;
  await attempt(run, label, undefined, () => {
    const { errors, unknown } = spec.stac(doc, large);
    if (errors.length > 0) report.add('DOC-002', label, errors.join(', '));
    if (unknown.length > 0) report.add('DOC-003', label, unknown.join(', '));
    const profile = spec.profile(path, doc);
    if (kind === 'collection') profile.push(...spec.columnErrors(doc));
    if (profile.length > 0) report.add(PROFILE_RULE[kind], label, profile.join(', '));
  });
  return doc;
};

// README.md and AGENTS.md beside a Catalog or a Collection.
export const checkMarkdown = async (run, store, folder, doc) => {
  const kind = doc.type === 'Collection' ? 'collection' : 'catalog';
  for (const [name, section] of [['README.md', 'Readme'], ['AGENTS.md', 'Agents']]) {
    const label = store.label(folder + name);
    await attempt(run, label, undefined, async () => {
      const bytes = await store.get(folder + name, run.options.limits.markdownBytes);
      if (bytes === null) {
        run.report.add('FIL-002', label, 'it is not in the store');
        return;
      }
      const errors = run.spec.markdownErrors(`${kind}${section}`, new TextDecoder().decode(bytes), doc);
      if (errors.length > 0) run.report.add('FIL-003', label, errors.join(', '));
    });
  }
};

const links = (doc, rel) => (Array.isArray(doc?.links) ? doc.links : []).filter((l) => l?.rel === rel && typeof l.href === 'string').map((l) => l.href);

// The objects of the Thing folder as path to size, or undefined when the store gives no listing.
const listFiles = async (run, store, collection) => {
  const { report } = run;
  if (store.local) {
    const files = await attempt(run, store.label(''), undefined, () => store.list());
    for (const path of store.links) report.add('CRL-011', store.label(path), 'it is a symbolic link or not a regular file');
    return files;
  }
  const label = store.label('');
  if (!run.options.list) {
    report.add('CRL-004', label, 'the listing is switched off');
    return undefined;
  }
  const place = collection ? listingOf(store, collection, run.spec) : { reason: 'there is no Collection that names the store' };
  if (place.reason) {
    report.add('CRL-004', label, place.reason);
    return undefined;
  }
  return attempt(run, label, undefined, async () => {
    const files = await listThing(store, place);
    // The Collection was read from this folder a moment ago, so a listing without it is not a true one.
    if (!files.has('collection.json')) throw new Unread('the listing does not have the Collection that was just read');
    run.places.push(place);
    return files;
  });
};

const isDate = (y, m, d) => {
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d);
};

// Sorts the listed objects into Items and data files, and reports names that are not part of the layout.
const sortFiles = ({ report, names }, store, files) => {
  const items = new Set();
  const data = new Set();
  for (const path of files.keys()) {
    const label = store.label(path);
    const day = DAY.exec(path);
    if (day) {
      const name = names.exec(day[4]);
      if (!isDate(day[1], day[2], day[3])) report.add('NAM-002', label, 'the folder is not a date');
      else if (!name) report.add('NAM-001', label, 'readers of the partition glob still read it when it ends in .parquet');
      else (day[4].endsWith('.json') ? items : data).add(path.slice(0, path.lastIndexOf('.')));
    } else if (/^year=/.test(path) && /\.(parquet|json)$/.test(path) && !path.endsWith('/catalog.json')) {
      report.add('NAM-002', label, 'it is not in a year=YYYY/month=MM/day=DD folder');
    } else if (!TOP.has(path) && !HOST_FILE.test(path)) {
      report.add('NAM-003', label, 'nothing in the profile names it');
    }
  }
  return { items, data };
};

// Walks the year and month Catalogs. Returns the stems the month Catalogs link.
const walkCatalogs = async (run, store, collection, listed) => {
  const { report, thing } = run;
  const linked = new Set();
  // Sorted into folders once, since a listing can have very many folders with very many files.
  const byMonth = Map.groupBy(listed?.items ?? [], (stem) => stem.split('/', 2).join('/'));
  const byYear = Map.groupBy(byMonth.keys(), (folder) => folder.split('/', 1)[0]);
  // isLinked is undefined when the parent could not be read, and then nothing is said about its link.
  const open = async (folder, isLinked, id) => {
    const path = `${folder}/catalog.json`;
    const doc = await readDocument(run, store, path, 'catalog');
    if (doc === null) {
      if (isLinked) report.add('LNK-001', store.label(path), 'its parent links it and it is not in the store');
      else report.add('LNK-003', store.label(path), 'the folder has File Items and no Catalog');
      return undefined;
    }
    if (isLinked === false) report.add('LNK-003', store.label(path), 'its parent does not link it');
    if (!doc) return undefined;
    report.counts.catalogs += 1;
    if (doc.id !== id) report.add('CAT-002', store.label(path), 'the id does not fit the folder', { expected: id, actual: doc.id ?? null });
    await checkMarkdown(run, store, `${folder}/`, doc);
    return doc;
  };
  const inside = (doc, rel, pattern) => new Set(links(doc, rel).filter((href) => pattern.test(href)).map((href) => href.slice(2)));

  const years = new Set([...inside(collection, 'child', /^\.\/year=\d{4}\/catalog\.json$/)].map((path) => path.split('/')[0]));
  for (const year of [...new Set([...years, ...byYear.keys()])].sort()) {
    const yearDoc = await open(year, collection ? years.has(year) : undefined, `${thing}-${year.slice(5)}`);
    const months = new Set([...inside(yearDoc, 'child', /^\.\/month=\d{2}\/catalog\.json$/)].map((path) => `${year}/${path.split('/')[0]}`));
    for (const month of [...new Set([...months, ...(byYear.get(year) ?? [])])].sort()) {
      const monthDoc = await open(month, yearDoc ? months.has(month) : undefined, `${thing}-${year.slice(5)}-${month.slice(-2)}`);
      if (!monthDoc) continue;
      const mine = new Set();
      for (const href of links(monthDoc, 'item')) {
        const [, day, name] = /^\.\/(day=\d{2})\/([^/]+)$/.exec(href) ?? [];
        if (day && run.names.test(name) && name.endsWith('.json')) mine.add(`${month}/${day}/${name.slice(0, -5)}`);
      }
      for (const stem of mine) {
        linked.add(stem);
        if (listed && !listed.items.has(stem)) report.add('LNK-001', store.label(`${stem}.json`), `${month}/catalog.json links it and it is not in the store`);
      }
      const unlinked = (byMonth.get(month) ?? []).filter((stem) => !mine.has(stem));
      for (const stem of unlinked) report.add('LNK-002', store.label(`${stem}.json`), `${month}/catalog.json does not link it`);
    }
  }
  return linked;
};

const checkItem = ({ report, thing, collection }, store, stem, item) => {
  const label = store.label(`${stem}.json`);
  const [, year, month, day, name] = DAY.exec(stem);
  const wrong = [];
  if (item.id !== `${year}-${month}-${day}_${name}`) wrong.push(`id is ${show(item.id)}, its path gives ${year}-${month}-${day}_${name}`);
  if (item.collection !== thing) wrong.push(`collection is ${show(item.collection)}, the folder is ${thing}`);
  if (collection && item.properties?.['opensensor:mobility'] !== collection['opensensor:mobility']) wrong.push('the mobility is not that of the Collection');
  if (wrong.length > 0) report.add('ITM-002', label, wrong.join(', '));
};

const slotOf = (stem) => {
  const [, year, month, day, name] = DAY.exec(stem);
  return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(name.slice(5, 7)), Number(name.slice(7, 9))) * 1000;
};

// One Item and its data file.
const checkPair = async (run, store, stem, { listed, linked, hint }) => {
  const { report, options } = run;
  const itemPath = `${stem}.json`;
  const dataPath = `${stem}.parquet`;
  const itemLabel = store.label(itemPath);
  const dataLabel = store.label(dataPath);
  const hasItem = listed ? listed.items.has(stem) : linked.has(stem);
  const hasData = listed ? listed.data.has(stem) : undefined;
  const pair = { stem, hasItem, item: undefined, facts: undefined };
  if (hasItem) {
    const item = await readDocument(run, store, itemPath, 'item');
    if (item === null) {
      report.add('LNK-001', itemLabel, 'a month Catalog links it and it is not in the store');
      return pair;
    }
    if (item) {
      report.counts.items += 1;
      pair.item = item;
      await attempt(run, itemLabel, undefined, () => checkItem(run, store, stem, item));
    }
    if (hasData === false) report.add('PAR-001', itemLabel, `${dataPath} is not in the store`);
  }
  if (hasData === false) return pair;
  if (options.mode === 'json') {
    if (!hasItem) report.add('PAR-003', dataLabel, 'json mode does not read the file, so it cannot tell whether the profile allows it');
    return pair;
  }

  const deep = options.mode === 'deep';
  const read = await attempt(run, dataLabel, 'PQT-001', async () => {
    const footer = await readFooter(store, dataPath, hint, deep);
    return footer && { ...footer, summary: summaryOf(footer.metadata) };
  });
  if (store.ignoresRange) report.add('CRL-005', store.label(''), 'it does not answer a range request with that range');
  if (read === null) report.add('PAR-001', hasItem ? itemLabel : dataLabel, `${dataPath} is not in the store`);
  if (!read) return pair;
  const { summary } = read;
  report.counts.data_files += 1;
  report.counts.rows += summary.rows;
  await attempt(run, dataLabel, undefined, () => {
    pair.facts = checkFooter(run, { path: dataLabel, slot: slotOf(stem) }, read, summary);
    if (!hasItem) {
      const { wanted, reason } = itemWanted(pair.facts);
      report.add(wanted ? 'PAR-002' : 'PAR-003', dataLabel, wanted ? `${itemPath} is not in the store` : reason);
    }
  });
  if (!pair.facts) return pair;
  if (pair.item) await attempt(run, itemLabel, undefined, () => compareItem(run, itemLabel, pair.item, pair.facts));
  if (!deep) return pair;
  const content = await attempt(run, dataLabel, 'PQT-001', () => readRows(read.bytes, read.metadata, store.budget.limits, () => store.budget.check()));
  if (content) await attempt(run, dataLabel, undefined, () => checkRows(run, content, pair.facts));
  if (pair.item) await attempt(run, itemLabel, undefined, () => compareRows(run, read.bytes, content?.rows, pair.facts, pair.item, itemLabel));
  return pair;
};

// The Collection against all File Items that were read.
const checkExtent = ({ report, spec, collection, options }, store, pairs, listed) => {
  const { microsOf } = spec.canonical;
  const label = store.label('collection.json');
  const micros = (text) => (typeof text === 'string' ? microsOf(text) : NaN);
  const seen = pairs.filter((p) => p.item).map(({ stem, item }) => ({
    stem, bbox: item.bbox, start: micros(item.properties?.start_datetime), end: micros(item.properties?.end_datetime),
  })).filter((s) => !Number.isNaN(s.start) && !Number.isNaN(s.end));
  if (seen.length === 0) return;
  const first = seen.reduce((a, b) => (b.start < a.start ? b : a));
  const last = seen.reduce((a, b) => (b.end > a.end ? b : a));
  const text = spec.canonical.rfc3339;
  const { updated } = collection;
  const start = collection.extent?.temporal?.interval?.[0]?.[0];
  const box = collection.extent?.spatial?.bbox?.[0];
  if (micros(updated) < last.end) report.add('COL-003', label, `${last.stem}.json ends later`, { expected: text(last.end), actual: updated });
  if (micros(start) > first.start) report.add('COL-004', label, `${first.stem}.json starts earlier`, { expected: text(first.start), actual: start });
  if (isBox(box)) {
    const out = seen.find(({ bbox }) => isBox(bbox) && !(box[0] <= bbox[0] + 1e-9 && box[1] <= bbox[1] + 1e-9 && box[2] >= bbox[2] - 1e-9 && box[3] >= bbox[3] - 1e-9));
    if (out) report.add('COL-005', label, `${out.stem}.json is outside`, { expected: out.bbox, actual: box });
  }
  if (!listed && micros(updated) > last.end) {
    report.add('LNK-005', label, `${last.stem}.json is the newest one a month Catalog links`, { expected: updated, actual: text(last.end) });
  }
  if (!listed || options.maxFiles !== undefined) return;
  const wide = [];
  if (micros(start) < first.start) wide.push(`it starts at ${show(start)}, the first File Item at ${text(first.start)}`);
  if (micros(updated) > last.end) wide.push(`updated is ${show(updated)}, the last File Item ends at ${text(last.end)}`);
  if (wide.length > 0) report.add('COL-006', label, `${wide.join(', ')}. Files were removed or are not uploaded yet`);
};

// The files of a Thing against each other.
const checkSeries = ({ report, spec, collection }, store, pairs) => {
  const files = pairs.filter((p) => p.facts?.start !== undefined).map((p) => p.facts).sort((a, b) => a.start - b.start || a.end - b.end);
  let latest;
  for (const file of files) {
    if (latest && file.start <= latest.end) report.add('SER-001', file.path, `it starts before ${latest.path} ends`);
    if (!latest || file.end > latest.end) latest = file;
  }
  for (const mine of Map.groupBy(files.filter((f) => f.boot && f.sequence), (f) => f.boot).values()) {
    mine.sort((a, b) => a.sequence[0] - b.sequence[0]);
    mine.forEach((file, i) => {
      const before = mine[i - 1];
      if (before && file.sequence[0] <= before.sequence[1]) report.add('SER-002', file.path, `${before.path} holds the same numbers`, { expected: `more than ${before.sequence[1]}`, actual: file.sequence[0] });
    });
    mine.sort((a, b) => a.counter - b.counter);
    mine.forEach((file, i) => {
      const before = mine[i - 1];
      if (!before) return;
      if (file.counter === before.counter) report.add('SER-003', file.path, `${before.path} has the counter ${file.counter} too`);
      else if (file.counter > before.counter + 1) report.add('SER-004', file.path, `the file before it, ${before.path}, has counter ${before.counter}, this one has ${file.counter}`);
    });
  }
  const ready = pairs.filter((p) => p.item && p.facts?.footer && p.facts.end !== undefined);
  const digest = templateDigestOf(collection);
  if (ready.length === 0 || digest === undefined) return;
  const newest = spec.canonical.latestFile(ready.map((p) => ({ name: p.stem.slice(p.stem.lastIndexOf('/') + 1), window: p.facts.slot, end: p.facts.end, facts: p.facts })));
  // A newer file can name a newer template, so without it nothing is known about the link.
  const unread = (p) => !p.facts?.footer || p.facts.end === undefined || (p.hasItem && !p.item);
  if (pairs.some((p) => slotOf(p.stem) >= newest.facts.slot && unread(p))) return;
  const want = newest.facts.footer.template.sha256;
  if (want !== digest) report.add('COL-008', store.label('collection.json'), `the newest file is ${newest.facts.path}`, { expected: want, actual: digest });
};

// store is rooted at the Thing folder. Returns the Collection, or null when it is missing.
export const checkThing = async (parent, store, thing) => {
  const { report, options } = parent;
  report.counts.things += 1;
  const label = store.label('collection.json');
  let collection = await readDocument(parent, store, 'collection.json', 'collection');
  if (collection === null) report.add('LNK-001', label, 'the Thing has no Collection');
  const files = await listFiles(parent, store, collection);
  // A board can upload while this runs. A Collection read after the listing covers every listed file.
  if (files && !store.local && collection) collection = await readDocument(parent, store, 'collection.json', 'collection') ?? collection;
  const id = thing ?? collection?.id;
  const run = { ...parent, thing: id, collection: collection ?? undefined };
  if (collection) {
    if (collection.id !== id) report.add('COL-002', label, 'the id does not fit the folder', { expected: id, actual: collection.id ?? null });
    const glob = collection['partition:glob'];
    if (typeof glob !== 'string' || !glob.includes(`/thing=${show(id)}/`)) report.add('COL-007', label, show(glob, 300), { expected: `thing=${show(id)}` });
    await checkMarkdown(run, store, '', collection);
    const picture = collection.assets?.thumbnail?.href;
    const name = typeof picture === 'string' && /^\.\/[A-Za-z0-9._-]+$/.test(picture) ? picture.slice(2) : undefined;
    if (name) {
      const found = files ? files.has(name) : await attempt(run, store.label(name), undefined, async () => (await store.tail(name, 16)) !== null);
      if (found === false) report.add('FIL-001', store.label(name), 'the Collection names it and it is not in the store');
    }
  }

  const listed = files && sortFiles(run, store, files);
  const linked = await walkCatalogs(run, store, collection, listed);
  const stems = [...(listed ? new Set([...listed.items, ...listed.data]) : linked)].sort();
  if (stems.length === 0) report.add('CRL-009', store.label(''), listed ? 'the folder has no data file and no File Item' : 'no month Catalog links a File Item, and there is no listing');
  const chosen = options.maxFiles === undefined ? stems : stems.slice(-options.maxFiles);
  if (chosen.length < stems.length) report.add('CRL-003', store.label(''), `the newest ${chosen.length} of ${stems.length} files`);
  const hint = { bytes: 8192, seen: false };
  const pairs = [];
  await pool(chosen, options.concurrency, async (stem) => { pairs.push(await checkPair(run, store, stem, { listed, linked, hint })); });
  pairs.sort((a, b) => (a.stem < b.stem ? -1 : 1));
  if (collection) await attempt(run, label, undefined, () => checkExtent(run, store, pairs, listed));
  await attempt(run, store.label(''), undefined, () => checkSeries(run, store, pairs));
  return collection;
};
