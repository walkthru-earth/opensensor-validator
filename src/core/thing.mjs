// The checks of one Thing folder, thing=<uuid>/.
import { NoListing, NotAFile, Stopped, TooLarge, Unread } from './http.mjs';
import { checkFooter, checkRows, compareItem, compareRows, isBox, itemWanted, templateDigestOf } from './file.mjs';
import { listLevel, listMonth, listOther, listThing, listingOf } from './listing.mjs';
import { MAX_COLUMNS } from './pages.mjs';
import { readFooter, readRows, summaryOf } from './parquet.mjs';
import { show } from './report.mjs';
import { isLarge } from './spec.mjs';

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
    large = isLarge(parsed, bytes.length);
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
    const profile = spec.profile(path, doc, large);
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

// The links that lead down from a year folder, a month folder or the Thing, as the paths they name in it.
const inside = (doc, rel, pattern) => new Set(links(doc, rel).filter((href) => pattern.test(href)).map((href) => href.slice(2)));
const linkedYears = (collection) => new Set([...inside(collection, 'child', /^\.\/year=\d{4}\/catalog\.json$/)].map((path) => path.split('/')[0]));
const linkedMonths = (yearDoc, year) => new Set([...inside(yearDoc, 'child', /^\.\/month=\d{2}\/catalog\.json$/)].map((path) => `${year}/${path.split('/')[0]}`));

const reportLinks = ({ report }, store, paths) => {
  for (const path of paths) report.add('CRL-011', store.label(path), 'it is a symbolic link or not a regular file');
};

// Where the Thing is listed on the web, or undefined when nobody can ask for that.
const placeOf = ({ report, options, spec }, store, collection) => {
  const label = store.label('');
  if (!options.list) {
    report.add('CRL-004', label, 'the listing is switched off');
    return undefined;
  }
  const place = collection ? listingOf(store, collection, spec) : { reason: 'there is no Collection that names the store' };
  if (!place.reason) return place;
  report.add('CRL-004', label, place.reason);
  return undefined;
};
// The Collection was read from this folder a moment ago, so a listing without it is not a true one.
const checkListing = (hasCollection) => {
  if (!hasCollection) throw new Unread('the listing does not have the Collection that was just read');
};

// The objects of the Thing folder, with has and keys, or undefined when the store gives no listing.
const listFiles = async (run, store, collection) => {
  if (store.local) {
    const files = await attempt(run, store.label(''), undefined, () => store.list());
    reportLinks(run, store, store.links);
    return files;
  }
  const place = placeOf(run, store, collection);
  if (!place) return undefined;
  return attempt(run, store.label(''), undefined, async () => {
    const files = await listThing(store, place);
    checkListing(files.has('collection.json'));
    run.places.push(place);
    run.listed.add(store);
    return files;
  });
};

const isDate = (y, m, d) => {
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d);
};

// Sorts the listed objects into Items and data files, and reports names that are not part of the layout.
const sortFiles = ({ report, names }, store, paths) => {
  const items = new Set();
  const data = new Set();
  for (const path of paths) {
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

// Reads the Catalog of a year or month folder. isLinked is undefined when the parent could not be read, and then nothing
// is said about its link. hasItems says that the listing has File Items in the folder.
const openCatalog = async (run, store, folder, isLinked, hasItems) => {
  const { report, thing } = run;
  const path = `${folder}/catalog.json`;
  const doc = await readDocument(run, store, path, 'catalog');
  if (doc === null) {
    if (isLinked) report.add('LNK-001', store.label(path), 'its parent links it and it is not in the store');
    else if (hasItems) report.add('LNK-003', store.label(path), 'the folder has File Items and no Catalog');
    return undefined;
  }
  if (isLinked === false) report.add('LNK-003', store.label(path), 'its parent does not link it');
  if (!doc) return undefined;
  report.counts.catalogs += 1;
  const id = `${thing}-${folder.match(/\d+/g).join('-')}`;
  if (doc.id !== id) report.add('CAT-002', store.label(path), 'the id does not fit the folder', { expected: id, actual: doc.id ?? null });
  return doc;
};

// The stems of the File Items that a month Catalog links.
const linkedItems = ({ names }, monthDoc, month) => {
  const mine = new Set();
  for (const href of links(monthDoc, 'item')) {
    const [, day, name] = /^\.\/(day=\d{2})\/([^/]+)$/.exec(href) ?? [];
    if (day && names.test(name) && name.endsWith('.json')) mine.add(`${month}/${day}/${name.slice(0, -5)}`);
  }
  return mine;
};

// How many documents of a Thing that the listing does not have are read before they are reported.
const GONE_READS = 20;

// Reports the linked documents that the listing does not have. gone has each one as { path, kind, message }. A host can
// write a document and its link after the listing, so the first ones are read. When all of these are gone the listing is
// right, and it stands for the others too. If not, it can be behind, and it says nothing about the others.
const reportGone = async (run, store, gone) => {
  const { report } = run;
  const missing = ({ path, message }) => report.add('LNK-001', store.label(path), message);
  const first = gone.slice(0, GONE_READS);
  let away = 0;
  await pool(first, run.options.concurrency, async (one) => {
    if (await readDocument(run, store, one.path, one.kind) !== null) return;
    away += 1;
    missing(one);
  });
  const others = gone.slice(GONE_READS);
  if (others.length === 0) return;
  if (away === first.length) others.forEach(missing);
  else report.add('CRL-008', store.label(others[0].path), `it is the first of ${others.length} linked documents that the listing does not have and that were not read, so nobody knows whether they are missing`);
};

// The links of a month Catalog against the listing. items has at least the Items of this month, and stems are those. gone
// gets the Items that the listing does not have.
const compareLinks = ({ report }, store, month, mine, items, stems, gone) => {
  for (const stem of mine) if (!items.has(stem)) gone.push({ path: `${stem}.json`, kind: 'item', message: `${month}/catalog.json links it and it is not in the store` });
  for (const stem of stems) if (!mine.has(stem)) report.add('LNK-002', store.label(`${stem}.json`), `${month}/catalog.json does not link it`);
};

// Walks the year and month Catalogs. Returns the stems the month Catalogs link.
const walkCatalogs = async (run, store, collection, listed) => {
  const linked = new Set();
  const gone = [];
  // Sorted into folders once, since a listing can have very many folders with very many files.
  const byMonth = Map.groupBy(listed?.items ?? [], (stem) => stem.split('/', 2).join('/'));
  const byYear = Map.groupBy(byMonth.keys(), (folder) => folder.split('/', 1)[0]);
  const open = async (folder, isLinked) => {
    const doc = await openCatalog(run, store, folder, isLinked, true);
    if (doc) await checkMarkdown(run, store, `${folder}/`, doc);
    return doc;
  };

  const years = linkedYears(collection);
  for (const year of [...new Set([...years, ...byYear.keys()])].sort()) {
    const yearDoc = await open(year, collection ? years.has(year) : undefined);
    const months = linkedMonths(yearDoc, year);
    for (const month of [...new Set([...months, ...(byYear.get(year) ?? [])])].sort()) {
      const monthDoc = await open(month, yearDoc ? months.has(month) : undefined);
      if (!monthDoc) continue;
      const mine = linkedItems(run, monthDoc, month);
      for (const stem of mine) linked.add(stem);
      if (listed) compareLinks(run, store, month, mine, listed.items, byMonth.get(month) ?? [], gone);
    }
  }
  await reportGone(run, store, gone);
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
  if (!listed || options.maxFiles !== undefined || options.maxMonths !== undefined) return;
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

// The files that were read against the Collection and against each other.
// latest is the Collection for the extent, which can be a newer one than that of the run.
const checkPairs = async (run, store, pairs, listed, latest = run.collection) => {
  pairs.sort((a, b) => (a.stem < b.stem ? -1 : 1));
  if (run.collection) await attempt(run, store.label('collection.json'), undefined, () => checkExtent({ ...run, collection: latest }, store, pairs, listed));
  await attempt(run, store.label(''), undefined, () => checkSeries(run, store, pairs));
};

// The newest months of a Thing, for maxMonths

const YEAR_FOLDER = /^year=\d{4}$/;
const MONTH_FOLDER = /^year=\d{4}\/month=(?:0[1-9]|1[0-2])$/;
// The profile makes a year link for each year of a Thing, also for one with no file. So some years can give no month. After
// this many the walk stops, since each one costs a read and a Collection can link thousands.
const EMPTY_YEARS = 10;
// How many folders that are no year and no month are looked into, each one with one page of the listing.
const OTHER_FOLDERS = 10;
const newestFirst = (folders, pattern) => [...folders].filter((name) => pattern.test(name)).sort().reverse();
const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

// Shows the listing of a local folder as levels, in the form that listLevel and listMonth give. Sorted into folders once.
const levelsOf = (paths) => {
  const folderOf = (path, depth) => (path.split('/', depth + 1).length > depth ? path.split('/', depth).join('/') : undefined);
  const years = Map.groupBy(paths, (path) => folderOf(path, 1));
  const months = Map.groupBy(paths, (path) => folderOf(path, 2));
  const names = (found) => [...new Set(found)].filter((name) => name !== undefined);
  return {
    level: (path) => (path === '' ? { files: years.get(undefined) ?? [], folders: names(years.keys()) }
      : { files: years.get(path.slice(0, -1)).filter((name) => folderOf(name, 2) === undefined), folders: names(years.get(path.slice(0, -1)).map((name) => folderOf(name, 2))) }),
    month: (path) => months.get(path.slice(0, -1)),
    other: (path) => ({ files: years.get(path.slice(0, -1)) ?? months.get(path.slice(0, -1)), cut: false }),
  };
};

// Reads the Collection again while the board may write. When it is gone, nothing is known about the one there was.
const readAgain = async (run, store) => {
  const doc = await readDocument(run, store, 'collection.json', 'collection');
  if (doc === null) run.report.add('CRL-001', store.label('collection.json'), 'it was read before and is gone now');
  return doc ?? run.collection;
};

// Walks from the newest month back and stops after maxMonths. start finds the newest month and gives the names at the top
// of the Thing, or undefined with no listing. finish reads the data files month by month and after them all that only the
// host writes, so a slow Catalog or guide never takes the time of the newest files. run can change between the two.
const newestMonths = (run, store) => {
  const { report, options } = run;
  const here = store.label('');
  // Each year as { folder, months, names, opened, doc, linked } and each month as { folder, year, listed, opened, doc, mine }.
  // names has all folders of a listed year. listed has the Items and data files of a listed month.
  const years = [];
  const months = [];
  const guides = [];
  const others = [];
  const left = { months: 0, years: 0, links: 0 };
  // The years that the Collection linked before anything was listed. A later link can be newer than the listing.
  const linkedBefore = linkedYears(run.collection);
  let view;
  let top;
  let step;

  // The years that the Collection links, sorted out once for each Collection that was read.
  let known = {};
  const yearLinks = () => {
    if (known.of !== run.collection || !known.years) known = { of: run.collection, years: linkedYears(run.collection) };
    return known.years;
  };
  // Asks the listing for one part. After one failure the Catalogs lead on, and nothing asks it again.
  const ask = async (work) => {
    if (!view) return undefined;
    const found = await attempt(run, here, undefined, () => work(view));
    if (found === undefined) view = undefined;
    return found;
  };
  // Reports the files that are out of place in one level, and keeps the folders that are for later.
  const checkLevel = ({ files, folders }, pattern) => {
    sortFiles(run, store, files);
    for (const name of folders) if (!pattern.test(name)) others.push(name);
  };
  // Looks into the folders that are no year and no month, since a data file can be there. What is not looked at makes the
  // run incomplete.
  const checkOthers = async () => {
    const most = store.local ? others.length : OTHER_FOLDERS;
    for (const folder of others.slice(0, most)) {
      const found = await ask((v) => v.other(`${folder}/`));
      if (!found) return;
      sortFiles(run, store, found.files);
      if (found.cut) report.add('CRL-008', store.label(`${folder}/`), 'the folder is no year and no month and has more than one page of files, so only the first page was looked at');
    }
    if (others.length > most) report.add('CRL-008', store.label(`${others[most]}/`), `it is the first of ${others.length - most} folders that are no year and no month and were not looked into`);
  };
  const open = async (at, isLinked, hasItems) => {
    at.opened = true;
    at.doc = await openCatalog(run, store, at.folder, isLinked, hasItems);
    if (at.doc) guides.push(at);
  };
  const openYear = async (year) => {
    if (year.opened) return;
    await open(year, run.collection ? yearLinks().has(year.folder) : undefined, year.months.some((m) => m.listed?.items.size > 0));
    const linked = [...linkedMonths(year.doc, year.folder)];
    year.linked = new Set(linked.filter((name) => MONTH_FOLDER.test(name)));
    // With a listing the other names are compared with it.
    if (!year.names) left.links += linked.length - year.linked.size;
  };
  const openMonth = async (month) => {
    if (month.opened) return;
    await openYear(month.year);
    const isLinked = month.year.doc ? month.year.linked.has(month.folder) : undefined;
    // Nothing leads to a Catalog that no document links in a folder with no File Item.
    if (month.listed && !isLinked && month.listed.items.size === 0) return;
    await open(month, isLinked, month.listed?.items.size > 0);
    month.mine = linkedItems(run, month.doc, month.folder);
  };

  // The months from the newest on, each with its listing. It reads no more than the next month needs.
  const walk = async function* walk() {
    const found = await ask((v) => v.level(''));
    if (found) {
      checkLevel(found, YEAR_FOLDER);
      top = new Set(found.files);
    }
    const folders = newestFirst(found ? found.folders : yearLinks(), YEAR_FOLDER);
    let empty = 0;
    for (const [i, folder] of folders.entries()) {
      const year = { folder, months: [] };
      years.push(year);
      const level = await ask((v) => v.level(`${folder}/`));
      if (level) {
        checkLevel(level, MONTH_FOLDER);
        year.names = new Set(level.folders);
      } else await openYear(year);
      const inYear = newestFirst(level ? level.folders : year.linked, MONTH_FOLDER);
      if (inYear.length === 0) empty += 1;
      for (const [j, name] of inYear.entries()) {
        const month = { folder: name, year };
        const paths = await ask((v) => v.month(`${name}/`));
        if (paths) month.listed = sortFiles(run, store, paths);
        months.push(month);
        year.months.push(month);
        const last = months.length === options.maxMonths;
        if (last) Object.assign(left, { months: inYear.length - j - 1, years: folders.length - i - 1 });
        yield month;
        if (last) return;
      }
      if (empty === EMPTY_YEARS && i + 1 < folders.length) {
        left.years = folders.length - i - 1;
        left.limit = true;
        report.add('CRL-008', here, `${empty} years have no month, so ${plural(left.years, 'older year')} ${left.years === 1 ? 'was' : 'were'} not looked at`);
        return;
      }
    }
  };
  const steps = walk();

  // Whether a path is older than the last month that was checked. Nothing is said about those.
  const isLeftOut = (path) => {
    if (left.months + left.years === 0) return false;
    const oldest = months.at(-1)?.folder ?? years.at(-1).folder;
    const [name] = /^year=\d{4}(?:\/month=\d{2})?(?=\/|$)/.exec(path) ?? [];
    return name !== undefined && name < oldest.slice(0, name.length);
  };
  // The linked Catalogs of folders that are not in the listing. A local folder that is a symbolic link is not in it
  // either, and nobody knows what is behind it.
  const gone = [];
  const checkGone = (linked, names) => {
    const hidden = new Set(store.links);
    for (const folder of linked) if (!names.has(folder) && !hidden.has(folder) && !isLeftOut(folder)) gone.push({ path: `${folder}/catalog.json`, kind: 'catalog', message: 'its parent links it and it is not in the store' });
  };

  // What only the host writes, the Catalogs first and then the guides.
  const checkHost = async () => {
    if (top) checkGone(linkedBefore, new Set(years.map(({ folder }) => folder)));
    for (const year of years) {
      if (yearLinks().has(year.folder) || year.months.some((m) => m.listed?.items.size > 0)) await openYear(year);
      if (year.names && year.doc) {
        const linked = linkedMonths(year.doc, year.folder);
        checkGone(linked, year.names);
        for (const name of linked) if (year.names.has(name) && !MONTH_FOLDER.test(name)) left.links += 1;
      }
      for (const month of year.months) {
        await openMonth(month);
        if (month.doc && month.listed) compareLinks(run, store, month.folder, month.mine, month.listed.items, month.listed.items, gone);
      }
    }
    await reportGone(run, store, gone);
    for (const { folder, doc } of guides.sort((a, b) => (a.folder < b.folder ? 1 : -1))) await checkMarkdown(run, store, `${folder}/`, doc);
  };

  const start = async () => {
    if (store.local) {
      const files = await attempt(run, here, undefined, () => store.list());
      view = files && levelsOf([...files.keys()]);
    } else {
      const place = placeOf(run, store, run.collection);
      view = place && {
        level: async (path) => {
          const found = await listLevel(store, place, path);
          if (path === '') {
            checkListing(found.files.includes('collection.json'));
            run.places.push(place);
          }
          return found;
        },
        month: (path) => listMonth(store, place, path),
        other: (path) => listOther(store, place, path),
      };
    }
    step = await steps.next();
    return top;
  };

  const finish = async () => {
    const hint = { bytes: 8192, seen: false };
    const pairs = [];
    let chosen = 0;
    let total = 0;
    let compared = false;
    const room = () => (options.maxFiles ?? Infinity) - chosen;
    try {
      const compare = async () => {
        if (compared) return;
        compared = true;
        // The Collection was read after the listing of the first month. A board can upload before the later ones too. Only
        // the extent has to cover their files. For all else a newer Collection does not fit what was listed and read.
        const latest = top && !store.local && run.collection && months.length > 1 ? await readAgain(run, store) : run.collection;
        await checkPairs(run, store, pairs, Boolean(months[0]?.listed), latest);
      };
      for (; !step.done; step = await steps.next()) {
        const month = step.value;
        if (!month.listed) await openMonth(month);
        const { listed, mine = new Set() } = month;
        const stems = [...(listed ? new Set([...listed.items, ...listed.data]) : mine)].sort();
        total += stems.length;
        const newest = stems.slice(Math.max(0, stems.length - room()));
        chosen += newest.length;
        await pool(newest, options.concurrency, async (stem) => { pairs.push(await checkPair(run, store, stem, { listed, linked: mine, hint })); });
        // At once when no more files are read, since the time can end in the next month.
        if (room() === 0) await compare();
      }
      if (total === 0) report.add('CRL-009', here, view ? 'the months that were checked have no data file and no File Item' : 'no Catalog of the months that were checked links a File Item, and there is no listing');
      await compare();
      await checkOthers();
      if (view) run.listed.add(store);
      await checkHost();
    } finally {
      if (store.local) reportLinks(run, store, store.links.filter((path) => !isLeftOut(path)));
      if (chosen < total) report.add('CRL-003', here, `the newest ${chosen} of ${total} files of the months that were checked`);
      if (left.months + (left.limit ? 0 : left.years) + left.links > 0) {
        const covered = months.length === 0 ? 'no month' : `the newest ${plural(months.length, 'month')}, ${months[0].folder} back to ${months.at(-1).folder}`;
        const parts = [
          left.months > 0 && `${plural(left.months, 'older month')} of ${years.at(-1).folder}`,
          left.years > 0 && !left.limit && `${plural(left.years, 'older year')} whose months were not counted`,
          left.links > 0 && `${plural(left.links, 'link')} of a year Catalog to a name that is no month`,
        ].filter(Boolean);
        report.add('CRL-012', here, `${covered}. Left out are ${parts.join(' and ')}`);
      }
    }
  };
  return { start, finish };
};

// The name of the thumbnail beside a Collection.
const pictureOf = (collection) => {
  const picture = collection?.assets?.thumbnail?.href;
  return typeof picture === 'string' && /^\.\/[A-Za-z0-9._-]+$/.test(picture) ? picture.slice(2) : undefined;
};

// store is rooted at the Thing folder. Returns the Collection, or null when it is missing.
export const checkThing = async (parent, store, thing) => {
  const { report, options } = parent;
  report.counts.things += 1;
  const label = store.label('collection.json');
  let collection = await readDocument(parent, store, 'collection.json', 'collection');
  if (collection === null) report.add('LNK-001', label, 'the Thing has no Collection');
  const run = { ...parent, thing: thing ?? collection?.id, collection: collection ?? undefined };
  // Before the listing, which can already have a finding about it.
  if (pictureOf(collection)) report.pictures.add(store.label(pictureOf(collection)));
  const newest = options.maxMonths === undefined ? undefined : newestMonths(run, store);
  const files = newest ? await newest.start() : await listFiles(run, store, collection);
  // A board can upload while this runs. A Collection read after the listing covers every listed file.
  if (files && !store.local && collection) {
    collection = newest ? await readAgain(run, store) : await readDocument(run, store, 'collection.json', 'collection') ?? collection;
    Object.assign(run, { thing: thing ?? collection.id, collection });
  }
  const id = run.thing;
  if (collection) {
    if (collection.id !== id) report.add('COL-002', label, 'the id does not fit the folder', { expected: id, actual: collection.id ?? null });
    const glob = collection['partition:glob'];
    if (typeof glob !== 'string' || !glob.includes(`/thing=${show(id)}/`)) report.add('COL-007', label, show(glob, 300), { expected: `thing=${show(id)}` });
    await checkMarkdown(run, store, '', collection);
    const name = pictureOf(collection);
    if (name) {
      const found = files ? files.has(name) : await attempt(run, store.label(name), undefined, async () => (await store.tail(name, 16)) !== null);
      if (found === false) report.add('FIL-001', store.label(name), 'the Collection names it and it is not in the store');
    }
  }

  if (newest) {
    await newest.finish();
    return collection;
  }
  const listed = files && sortFiles(run, store, files.keys());
  const linked = await walkCatalogs(run, store, collection, listed);
  const stems = [...(listed ? new Set([...listed.items, ...listed.data]) : linked)].sort();
  if (stems.length === 0) report.add('CRL-009', store.label(''), listed ? 'the folder has no data file and no File Item' : 'no month Catalog links a File Item, and there is no listing');
  const chosen = options.maxFiles === undefined ? stems : stems.slice(-options.maxFiles);
  if (chosen.length < stems.length) report.add('CRL-003', store.label(''), `the newest ${chosen.length} of ${stems.length} files`);
  const hint = { bytes: 8192, seen: false };
  const pairs = [];
  await pool(chosen, options.concurrency, async (stem) => { pairs.push(await checkPair(run, store, stem, { listed, linked, hint })); });
  await checkPairs(run, store, pairs, listed);
  return collection;
};
