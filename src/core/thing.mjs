// The checks of one Thing folder, thing=<uuid>/.
import { isCollectionDue, isNextComing } from './coming.mjs';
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
// as for a Parquet file. Elsewhere a throw is a gap of the tool, and CRL-010 makes the run incomplete. isUnlisted is that of
// unlisted, for a file that the listing does not have.
export const attempt = async ({ report, options }, label, rule, work, isUnlisted) => {
  try {
    return await work();
  } catch (e) {
    if (e instanceof Stopped || options.signal?.aborted) throw e;
    if (e instanceof Unread) report.add('CRL-001', label, e.message, { isUnlisted });
    else if (e instanceof TooLarge) report.add('CRL-008', label, e.message);
    else if (e instanceof NotAFile) report.add('CRL-011', label, e.message);
    else if (e instanceof NoListing) report.add('CRL-004', label, e.message);
    else if (rule) report.add(rule, label, show(e?.message, 200));
    else report.add('CRL-010', label, `${show(e?.name)}, ${show(e?.message)}`);
    return undefined;
  }
};

// For a finding about a file that the listing of this Thing does not have. The answer comes at the end of the run, since a
// later part of the listing can still fail. A local folder has no listing that a store gave, and its list leaves out what is
// behind a symbolic link. path is that of a File Item or a data file. A month Catalog that is newer than the listing can
// link it, and the run can see that after the finding. Such a file is not known to be missing, so it has no field.
const unlisted = (run, store, path) => (store.local ? undefined : () => run.listed.has(store) && !run.newer.has(path));
// The same for a year or month Catalog. isListed says that the listing has it. When its folder was not listed, the Thing
// has no full listing. wasLinked says that its parent links it and that the link is not known to be newer than the listing.
// A newer link is not a stale one.
const unlistedCatalog = (run, store, wasLinked, isListed) => (wasLinked && !isListed ? unlisted(run, store) : undefined);

// Never the text of the parser, since it quotes the document.
const parseError = (e) => {
  if (!(e instanceof SyntaxError)) return 'it is not UTF-8 text';
  const [, position] = / position (\d+)/.exec(e.message) ?? [];
  if (position) return `it is not JSON, near character ${position}`;
  return /end of JSON/.test(e.message) ? 'it is not JSON, it ends too early' : 'it is not JSON';
};

// A later patch of the spec only adds to the pinned one, so its files are checked as far as they are known here. This says it
// once for each Thing. The versions are only known when the whole Thing was read, so the text is made at the end.
const MAX_VERSIONS = 5;
export const noteLater = ({ report, spec, laterPatches }, store, version) => {
  if (!laterPatches || !spec.isLater(version)) return;
  laterPatches.add(version);
  report.add('DOC-004', store.label(''), () => {
    const all = [...laterPatches].sort((a, b) => a.split('.')[2] - b.split('.')[2]).map((one) => `v${one}`);
    const more = all.length > MAX_VERSIONS ? ` and ${all.length - MAX_VERSIONS} more` : '';
    return `it has files of stac-opensensor ${all.slice(0, MAX_VERSIONS).join(', ')}${more}, and a field that came after the pinned version is not checked`;
  });
};

// Reads one STAC document and runs the checks that need only itself. null means missing, undefined means not usable.
export const readDocument = async (run, store, path, kind, isUnlisted) => {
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
  }, isUnlisted);
  if (!doc) return doc;
  // What the other checks see of a document of a later patch.
  let known = doc;
  await attempt(run, label, undefined, () => {
    noteLater(run, store, spec.versionOf(doc));
    const { errors, unknown } = spec.stac(doc, large);
    if (errors.length > 0) report.add('DOC-002', label, errors.join(', '));
    if (unknown.length > 0) report.add('DOC-003', label, unknown.join(', '));
    // Stays undefined when a limit stops this, since its new fields would then look like faults.
    known = undefined;
    known = spec.known(doc, large);
    const profile = spec.profile(path, known, large);
    if (kind === 'collection') profile.push(...spec.columnErrors(known));
    if (profile.length > 0) report.add(PROFILE_RULE[kind], label, profile.join(', '));
  });
  return known;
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
const placeOf = ({ report, options, spec, place: given }, store, collection) => {
  const label = store.label('');
  if (!options.list) {
    report.add('CRL-004', label, 'the listing is switched off');
    return undefined;
  }
  const place = collection ? listingOf(store, collection, spec)
    : given ? { ...given, mayBeEmpty: true } : { reason: `there is no Collection that names the store${options.thing ? ', and the option bucket was not given' : ''}` };
  if (!place.reason) return place;
  report.add('CRL-004', label, place.reason);
  return undefined;
};
// When the Collection was read from this folder a moment ago, a listing without it is not a true one.
const checkListing = ({ collection }, hasCollection) => {
  if (collection && !hasCollection) throw new Unread('the listing does not have the Collection that was just read');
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
    checkListing({ collection }, files.has('collection.json'));
    run.places.push(place);
    run.listed.add(store);
    return files;
  });
};

const isDate = (y, m, d) => {
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return date.getUTCFullYear() === Number(y) && date.getUTCMonth() === Number(m) - 1 && date.getUTCDate() === Number(d);
};

// How many documents of a Thing that the listing does not have are read before they are reported.
const GONE_READS = 20;

// Files that start after the time of the run

// How far a file can start after the time of the run, for time zones and small errors of a clock.
const MARGIN_MS = 86_400_000;
const WINDOW_MS = 900_000;
// latest is the last start that is no finding. edge is the path of its window, such as year=2026/month=12/day=27/data_0315.
// Paths of the layout are in the order of time, so a later one is a larger text. A folder is compared with as much of it.
export const futureOf = (now) => {
  const latest = Math.min(now + MARGIN_MS, Date.UTC(9999, 11, 31, 23, 59));
  const [, year, month, day, hour, minute] = /^(\d+)-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(new Date(Math.floor(latest / WINDOW_MS) * WINDOW_MS).toISOString());
  return { latest, edge: `year=${year}/month=${month}/day=${day}/data_${hour}${minute}` };
};
const ALL_FUTURE = 'no file was checked, since all that were found start more than one day after the time of the run';
const isPart = ({ maxFiles, maxMonths }) => maxFiles !== undefined || maxMonths !== undefined;
const isLater = (path, edge) => path.slice(0, edge.length) > edge.slice(0, path.length);
const startOf = (path) => {
  const [, year, month = '01', day = '01', hour = '00', minute = '00'] = /^year=(\d{4})(?:\/month=(\d\d)(?:\/day=(\d\d)(?:\/data_(\d\d)(\d\d))?)?)?/.exec(path);
  return isDate(year, month, day) ? Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)) : undefined;
};
// The path of a file without its end, or its largest folder, when all of that starts after the margin. Else undefined, also
// for a folder that is no date.
const futureAt = ({ future: { edge } }, path) => {
  if (!isLater(path, edge)) return undefined;
  const parts = path.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/')).find((name) => isLater(name, edge) && startOf(name) !== undefined);
};
// How many of the links that lead to at, and to all that starts after the margin, were not asked for.
const notAsked = ({ laterLinks }, at) => {
  const open = laterLinks.filter((one) => !one.isAsked);
  const mine = open.filter((one) => one.at === at).length;
  return mine === 0 ? '' : `. ${mine} of its linked documents ${mine === 1 ? 'was' : 'were'} not asked for, ${open.length} in the whole Thing`;
};
// What a run can find out about a linked document that no listing has, a File Item with its data file or a Catalog. Each one is
// [state, subject, verb, isGone], and the first one that fits is said. A document that is there and is not usable is in none.
const itemOf = (items) => items;
const dataOf = (items, number) => `the data ${number === 1 ? 'file' : 'files'} of ${items}`;
const unreadOf = () => 'could not be read';
const goneOf = (number) => `${number === 1 ? 'is' : 'are'} not in the store`;
const AWAY = [
  ['item unread', itemOf, unreadOf, false],
  ['data unread', dataOf, unreadOf, false],
  ['item gone', itemOf, goneOf, true],
  ['data gone', dataOf, goneOf, true],
];
const stateOf = ({ report, noData }, store, path) => {
  const stem = path.slice(0, -'.json'.length);
  if (report.has('CRL-001', store.label(path))) return 'item unread';
  if (report.has('LNK-001', store.label(path))) return 'item gone';
  if (report.has('CRL-001', store.label(`${stem}.parquet`))) return 'data unread';
  return noData.has(stem) ? 'data gone' : 'there';
};
// count is the number of files that are known, or undefined for a folder that is only known by its name. isLinked says that
// there is no listing of it, so that only a link names it. With maxFiles or maxMonths no file of it is checked. paths are
// those of the linked documents that no listing has. Some are read after this, so the text is made at the end of the run. When
// one of them or its data file is gone or could not be read, the text names no such file as one that is there. With no such
// path the text is made at once, since the function keeps the Thing with its Collection in memory.
const reportFuture = (run, store, at, { count, paths = [], isLinked }) => {
  const { report, options, future } = run;
  const isFile = at.split('/').length === 4;
  const text = (ms) => new Date(ms).toISOString();
  const message = () => {
    const states = Map.groupBy(paths, (path) => stateOf(run, store, path));
    const there = count - AWAY.reduce((sum, [state]) => sum + (states.get(state)?.length ?? 0), 0);
    // A folder with a file that is there is only said to have no file that is gone. A failed read is always said.
    const [state, subject, verb] = AWAY.find(([name, , , isGone]) => states.has(name) && !(isGone && there > 0)) ?? [];
    const number = states.get(state)?.length;
    const items = isFile ? 'the linked File Item' : count === undefined ? 'the linked Catalog of the folder' : `${number} linked ${number === 1 ? 'File Item' : 'File Items'} of the folder`;
    const what = state ? `${subject(items, number)} ${verb(number)}, and it starts`
      : isFile ? 'the file starts' : count === undefined ? 'the folder starts' : `the folder has ${there} ${there === 1 ? 'file' : 'files'} and starts`;
    return `${what} more than one day after the time of the run${isPart(options) && !state ? ', so it was not looked into' : ''}${isLinked ? `. It is known from a link only${notAsked(run, at)}` : ''}`;
  };
  report.add('NAM-004', store.label(isFile ? `${at}.parquet` : `${at}/`), paths.length === 0 ? message() : message, { expected: `${text(future.latest)} at the latest`, actual: text(startOf(at)) });
  if (!isPart(options)) return;
  run.hasFuture = true;
  report.leftFuture = true;
};
// Reports the files that start after the margin, and gives those that are checked. With maxFiles or maxMonths these are the
// present ones only, so that no file of the future takes the place of one. isLinked says that there is no listing of them, and
// isLate that there is one and that it does not have their File Items.
const takePresent = (run, store, stems, { isLinked = false, isLate = false } = {}) => {
  const byPlace = Map.groupBy(stems, (stem) => futureAt(run, stem));
  const present = byPlace.get(undefined) ?? [];
  byPlace.delete(undefined);
  for (const [at, mine] of byPlace) {
    const paths = isLinked || isLate ? mine.map((stem) => `${stem}.json`) : [];
    if (isLinked && isPart(run.options)) for (const path of paths) run.laterLinks.push({ at, path, message: 'a month Catalog links it and it is not in the store' });
    reportFuture(run, store, at, { count: mine.length, paths, isLinked });
  }
  return isPart(run.options) ? present : stems;
};
// The same for a year or month folder that is only known by its name. Only for maxFiles and maxMonths.
const leaveFolder = (run, store, folder, isLinked) => {
  const path = `${folder}/catalog.json`;
  reportFuture(run, store, folder, { paths: isLinked ? [path] : [], isLinked });
  if (isLinked) run.laterLinks.push({ at: folder, path, message: 'its parent links it and it is not in the store' });
};
// Without a listing a link to what starts after the margin can be dead, which is a fault as for any other link. So the
// store is asked whether the first ones are there, the oldest first. These reads and those of checkGone have one limit.
const checkLaterLinks = async (run, store) => {
  const asked = run.laterLinks.sort((a, b) => (a.path < b.path ? -1 : 1)).slice(0, GONE_READS - run.goneReads);
  await pool(asked, run.options.concurrency, async (one) => {
    const label = store.label(one.path);
    const isGone = await attempt(run, label, undefined, async () => (await store.tail(one.path, 16)) === null);
    one.isAsked = true;
    if (isGone) run.report.add('LNK-001', label, one.message);
  });
};

// Sorts the listed objects into Items and data files, and reports names that are not part of the layout. A Catalog can link
// a File Item in a folder that is no date, so undated keeps what the listing has there.
const sortFiles = ({ report, names }, store, paths) => {
  const items = new Set();
  const data = new Set();
  const undated = new Set();
  for (const path of paths) {
    const label = store.label(path);
    const day = DAY.exec(path);
    if (day) {
      const name = names.exec(day[4]);
      if (!isDate(day[1], day[2], day[3])) {
        report.add('NAM-002', label, 'the folder is not a date');
        undated.add(path);
      } else if (!name) report.add('NAM-001', label, 'readers of the partition glob still read it when it ends in .parquet');
      else (day[4].endsWith('.json') ? items : data).add(path.slice(0, path.lastIndexOf('.')));
    } else if (/^year=/.test(path) && /\.(parquet|json)$/.test(path) && !path.endsWith('/catalog.json')) {
      report.add('NAM-002', label, 'it is not in a year=YYYY/month=MM/day=DD folder');
    } else if (!TOP.has(path) && !HOST_FILE.test(path)) {
      report.add('NAM-003', label, 'nothing in the profile names it');
    }
  }
  return { items, data, undated };
};

// A folder of the future that holds only what the host writes, such as the Catalog that is left after an owner removed the
// files with a wrong date. It is no part that a run leaves out, so its Catalogs are checked like those of a plain run. At
// most so many of each Thing are, and at most so many folders are asked for when a listing of levels gives only their names.
// All others are reported as folders of the future.
const LEFTOVER_CATALOGS = 20;
const LEFTOVER_LISTS = 10;
// Whether paths, which are all that a full listing has in one folder of the future, are such a leftover. A file with a wrong
// name is no data file here, and the caller reports it with sortFiles as for any other folder.
const takeLeftover = (run, store, paths) => {
  const { items, data } = sortFiles({ report: { add: () => {} }, names: run.names }, store, paths);
  if (items.size + data.size > 0) return false;
  const catalogs = paths.filter((path) => HOST_FILE.test(path) && path.endsWith('/catalog.json')).length;
  if (!store.local && run.leftovers + catalogs > LEFTOVER_CATALOGS) return false;
  run.leftovers += catalogs;
  return true;
};

// Reads the Catalog of a year or month folder. isLinked is undefined when the parent could not be read, and then nothing
// is said about its link. hasItems says that the listing has File Items in the folder. isUnlisted is that of unlistedCatalog.
// waiting of the run is set while the Thing has no Collection yet, and gets the folders that have no Catalog.
const openCatalog = async (run, store, folder, isLinked, hasItems, isUnlisted) => {
  const { report, thing, waiting } = run;
  const path = `${folder}/catalog.json`;
  const doc = await readDocument(run, store, path, 'catalog', isUnlisted);
  if (doc === null) {
    if (isLinked) report.add('LNK-001', store.label(path), 'its parent links it and it is not in the store');
    // The host makes the Catalogs of a Thing from its Collection on. Once there is one of the year, it has begun.
    else if (hasItems && waiting && (!folder.includes('/') || waiting.has(folder.split('/', 1)[0]))) waiting.add(folder);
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

// The links of a month Catalog against the listing. items has at least the Items of this month, and stems are those. gone
// gets the Items that are not there. undated is that of the listing, so these can be in it after all. isListed says whether
// the listing has the Catalog. If not, its links are newer than the listing.
const compareLinks = ({ report, newer }, store, month, mine, { items, undated }, stems, gone, isListed = true) => {
  if (!isListed) for (const stem of mine) newer.add(`${stem}.json`).add(`${stem}.parquet`);
  for (const stem of mine) if (!items.has(stem)) gone.push({ path: `${stem}.json`, kind: 'item', undated, message: `${month}/catalog.json links it and it is not in the store` });
  for (const stem of stems) if (!mine.has(stem)) report.add('LNK-002', store.label(`${stem}.json`), `${month}/catalog.json does not link it`);
};

// Walks the year and month Catalogs. Returns the stems the month Catalogs link, and in gone what the listing does not have.
// With maxFiles a folder of the future is not opened, unless it is a leftover. files has every name of the listing, and
// linkedBefore the years that the Collection linked before it.
const walkCatalogs = async (run, store, collection, listed, files, linkedBefore) => {
  const linked = new Set();
  const gone = [];
  // Whether each month that was looked at has a Catalog that can be used.
  const opened = new Map();
  // Sorted into folders once, since a listing can have very many folders with very many files.
  const byMonth = Map.groupBy(listed?.items ?? [], (stem) => stem.split('/', 2).join('/'));
  const byYear = Map.groupBy(byMonth.keys(), (folder) => folder.split('/', 1)[0]);
  const open = async (folder, isLinked, wasLinked = isLinked) => {
    const doc = await openCatalog(run, store, folder, isLinked, true, unlistedCatalog(run, store, wasLinked, files?.has(`${folder}/catalog.json`)));
    if (doc) await checkMarkdown(run, store, `${folder}/`, doc);
    return doc;
  };

  // The listed paths of each folder of the future, sorted once.
  let ahead;
  const isSkipped = (folder) => {
    const top = isPart(run.options) ? futureAt(run, folder) : undefined;
    if (top === undefined) return false;
    ahead ??= files && Map.groupBy([...files.keys()].filter((path) => /^year=\d{4}\//.test(path)), (path) => futureAt(run, path));
    // A month below a year of the future is only seen when that year is a leftover.
    if (!ahead || (folder === top && ahead.has(top) && !takeLeftover(run, store, ahead.get(top)))) leaveFolder(run, store, folder, !ahead);
    else if (files.has(`${folder}/catalog.json`)) return false;
    else {
      const [year, month] = folder.split('/');
      const isLater = month === undefined ? !linkedBefore.has(year) : !files.has(`${year}/catalog.json`);
      gone.push({ path: `${folder}/catalog.json`, kind: 'catalog', message: 'its parent links it and it is not in the store', isLater });
    }
    return true;
  };

  const years = linkedYears(collection);
  for (const year of [...new Set([...years, ...byYear.keys()])].sort()) {
    if (isSkipped(year)) continue;
    const yearDoc = await open(year, collection ? years.has(year) : undefined, years.has(year) && linkedBefore.has(year));
    const months = linkedMonths(yearDoc, year);
    for (const month of [...new Set([...months, ...(byYear.get(year) ?? [])])].sort()) {
      if (isSkipped(month)) continue;
      const monthDoc = await open(month, yearDoc ? months.has(month) : undefined, months.has(month) && files?.has(`${year}/catalog.json`) === true);
      opened.set(month, Boolean(monthDoc));
      if (!monthDoc) continue;
      const mine = linkedItems(run, monthDoc, month);
      for (const stem of mine) linked.add(stem);
      if (listed) compareLinks(run, store, month, mine, listed, byMonth.get(month) ?? [], gone, files.has(`${month}/catalog.json`));
    }
  }
  return { linked, gone, opened };
};

// The mobility of an Item is that of its own file, which compareItem looks at. The Collection has only the newest one.
const checkItem = ({ report, thing }, store, stem, item) => {
  const label = store.label(`${stem}.json`);
  const [, year, month, day, name] = DAY.exec(stem);
  const wrong = [];
  if (item.id !== `${year}-${month}-${day}_${name}`) wrong.push(`id is ${show(item.id)}, its path gives ${year}-${month}-${day}_${name}`);
  if (item.collection !== thing) wrong.push(`collection is ${show(item.collection)}, the folder is ${thing}`);
  if (wrong.length > 0) report.add('ITM-002', label, wrong.join(', '));
};

const slotOf = (stem) => {
  const [, year, month, day, name] = DAY.exec(stem);
  return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(name.slice(5, 7)), Number(name.slice(7, 9))) * 1000;
};

// For some time the Collection does not know a new File Item, and that is no fault. This gives a function that says whether it
// can still get the file of a stem with this end, in microseconds. updated is that of the Collection. The files that it lacks
// are judged together when their upload time is known. With maxFiles the oldest ones are not read, and the listing has them.
const comingOf = (run, store, pairs, updated) => {
  const { now, names, options, spec: { canonical } } = run;
  const uploadedAt = (stem) => store.uploads.get(`${stem}.json`);
  // By the end in the File Item or in the footer, since each check uses one of the two.
  const isNewer = ({ item, facts }) => facts?.end > updated || (typeof item?.properties?.end_datetime === 'string' && canonical.microsOf(item.properties.end_datetime) > updated);
  const isListed = (stem) => {
    const [, year, month, day, name] = DAY.exec(stem) ?? [];
    // A file that starts after the margin was left out and has its own finding.
    return name !== undefined && names.test(`${name}.json`) && isDate(year, month, day) && !(isPart(options) && futureAt(run, stem) !== undefined);
  };
  // The second file of a window can be newer although its window is not.
  const lacking = pairs.filter(isNewer).map(({ stem }) => stem);
  for (const path of store.uploads.keys()) {
    const stem = path.slice(0, -'.json'.length);
    if (path.endsWith('.json') && isListed(stem) && slotOf(stem) > updated) lacking.push(stem);
  }
  const isDue = isCollectionDue(now, lacking.filter((stem) => uploadedAt(stem) !== undefined)
    .map((stem) => ({ uploaded: uploadedAt(stem), windowEnd: slotOf(stem) / 1000 + WINDOW_MS })));
  return (stem, end) => updated < end && (uploadedAt(stem) === undefined ? isNextComing(now, { end: end / 1000 }) : !isDue);
};

const addItem = async (run, store, pair, item) => {
  run.report.counts.items += 1;
  Object.assign(pair, { hasItem: true, item });
  if (run.collection?.['opensensor:mobility'] === 'fixed') run.stays.add(store.label('collection.json'), pair.stem, item);
  await attempt(run, store.label(`${pair.stem}.json`), undefined, () => checkItem(run, store, pair.stem, item));
};

// One Item and its data file. late has the Item as { doc, isUnlisted } when it was read before and the listing has neither of
// the two. isUnlisted is then for the data file.
const checkPair = async (run, store, stem, { listed, linked, hint, late }) => {
  const { report, options } = run;
  const itemPath = `${stem}.json`;
  const dataPath = `${stem}.parquet`;
  const itemLabel = store.label(itemPath);
  const dataLabel = store.label(dataPath);
  const hasItem = Boolean(late) || (listed ? listed.items.has(stem) : linked.has(stem));
  const hasData = listed ? listed.data.has(stem) : undefined;
  // isLate says that the Item was read although only its data file was listed, and noItem that it was asked for and is gone.
  // isCompared says that the Item was compared with all that the mode reads of its data file, and isDeadLink that only a Catalog
  // names the Item and that it is gone.
  const pair = { stem, hasItem, isLate: false, noItem: false, item: undefined, facts: undefined, isCompared: false, isDeadLink: false };
  // A late Item that could not be used proves nothing about its data file, so a missing one is then a gap and no fault.
  const noData = () => {
    run.noData.add(stem);
    if (late && !late.doc) report.add('CRL-008', dataLabel, 'its File Item could not be used and the listing has neither of the two, so nobody knows whether this file is missing');
    else report.add('PAR-001', hasItem ? itemLabel : dataLabel, `${dataPath} is not in the store`);
  };
  if (hasItem) {
    const item = late ? late.doc : await readDocument(run, store, itemPath, 'item');
    if (item === null) {
      pair.isDeadLink = !listed;
      report.add('LNK-001', itemLabel, 'a month Catalog links it and it is not in the store');
      return pair;
    }
    if (item) await addItem(run, store, pair, item);
    if (hasData === false) noData();
  }
  if (hasData === false) return pair;
  if (options.mode === 'json') {
    // The listing says nothing about the data file of a late Item.
    if (late && await attempt(run, dataLabel, undefined, async () => (await store.tail(dataPath, 16)) === null, late.isUnlisted)) noData();
    if (!hasItem) report.add('PAR-003', dataLabel, 'json mode does not read the file, so it cannot tell whether the profile allows it');
    return pair;
  }

  const deep = options.mode === 'deep';
  const read = await attempt(run, dataLabel, 'PQT-001', async () => {
    const footer = await readFooter(store, dataPath, hint, deep);
    return footer && { ...footer, summary: summaryOf(footer.metadata) };
  }, late?.isUnlisted);
  if (store.ignoresRange) report.add('CRL-005', store.label(''), 'it does not answer a range request with that range');
  if (read === null) noData();
  if (!read) return pair;
  const { summary } = read;
  report.counts.data_files += 1;
  report.counts.rows += summary.rows;
  await attempt(run, dataLabel, undefined, async () => {
    pair.facts = checkFooter(run, { path: dataLabel, slot: slotOf(stem) }, read, summary);
    noteLater(run, store, pair.facts.footer?.version);
    if (hasItem) return;
    const { wanted, reason } = itemWanted(pair.facts);
    if (!wanted) {
      report.add('PAR-003', dataLabel, reason);
      return;
    }
    // A host writes the Item after the data file, so it can be newer than the listing.
    const item = await readDocument(run, store, itemPath, 'item', unlisted(run, store, itemPath));
    pair.noItem = item === null;
    pair.hasItem = !pair.noItem;
    pair.isLate = item !== null && item !== undefined;
    // From here on it counts as listed, so its links are checked too.
    if (pair.isLate) listed?.items.add(stem);
    const uploaded = store.uploads.get(dataPath);
    if (pair.noItem && isNextComing(run.now, { uploaded, end: pair.facts.end / 1000 })) {
      report.add('CRL-013', dataLabel, `${itemPath} is not in the store. This file ${uploaded === undefined ? `ends at ${run.spec.canonical.rfc3339(pair.facts.end)}` : `was uploaded at ${new Date(uploaded).toISOString()}`}, so the board can still be about to send it`);
    } else if (pair.noItem) report.add('PAR-002', dataLabel, `${itemPath} is not in the store`);
    else if (item) await addItem(run, store, pair, item);
  });
  if (!pair.facts) return pair;
  if (pair.item) await attempt(run, itemLabel, undefined, () => compareItem(run, itemLabel, pair.item, pair.facts));
  pair.isCompared = pair.item !== undefined && pair.facts.footer !== undefined && !deep;
  if (!deep) return pair;
  const content = await attempt(run, dataLabel, 'PQT-001', () => readRows(read.bytes, read.metadata, store.budget.limits, () => store.budget.check()));
  if (content) await attempt(run, dataLabel, undefined, () => checkRows(run, content, pair.facts));
  if (pair.item) await attempt(run, itemLabel, undefined, () => compareRows(run, read.bytes, content?.rows, pair.facts, pair.item, itemLabel));
  pair.isCompared = pair.item !== undefined && pair.facts.footer !== undefined && content !== undefined;
  return pair;
};

// The Collection against all File Items that were read. One that it can still get is compared by its start only, and the run
// says so.
const checkExtent = (run, store, pairs, listed) => {
  const { report, spec, collection, options, future, hasFuture, isComing } = run;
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
  const [known, coming] = [false, true].map((is) => seen.filter(({ stem, end }) => isComing(stem, end) === is));
  if (coming.length > 0) report.add('CRL-008', label, `${coming.at(-1).stem}.json is newer, and the board can still be about to write the Collection, so the two were not compared in full`);
  const late = known.filter(({ end }) => micros(updated) < end).reduce((a, b) => (a && a.end >= b.end ? a : b), undefined);
  if (late) report.add('COL-003', label, `${late.stem}.json ends later`, { expected: text(late.end), actual: updated });
  if (micros(start) > first.start) report.add('COL-004', label, `${first.stem}.json starts earlier`, { expected: text(first.start), actual: start });
  if (isBox(box)) {
    const out = known.find(({ bbox }) => isBox(bbox) && !(box[0] <= bbox[0] + 1e-9 && box[1] <= bbox[1] + 1e-9 && box[2] >= bbox[2] - 1e-9 && box[3] >= bbox[3] - 1e-9));
    if (out) report.add('COL-005', label, `${out.stem}.json is outside`, { expected: out.bbox, actual: box });
  }
  // A file that was left out ends after the margin, so it can explain an updated after it and none before it.
  if (!listed && micros(updated) > last.end && !(hasFuture && micros(updated) > future.latest * 1000)) {
    report.add('LNK-005', label, `${last.stem}.json is the newest one a month Catalog links`, { expected: updated, actual: text(last.end) });
  }
  if (!listed || options.maxFiles !== undefined || options.maxMonths !== undefined) return;
  const wide = [];
  if (micros(start) < first.start) wide.push(`it starts at ${show(start)}, the first File Item at ${text(first.start)}`);
  if (micros(updated) > last.end) wide.push(`updated is ${show(updated)}, the last File Item ends at ${text(last.end)}`);
  if (wide.length > 0) report.add('COL-006', label, `${wide.join(', ')}. Files were removed or are not uploaded yet`);
};

// The files of a Thing against each other. again is the Collection when it was read again, or the same one.
const checkSeries = (run, store, pairs, again) => {
  const { report, spec, collection, hasFuture, isComing } = run;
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
      // One that was left out can have the counter.
      else if (!hasFuture && file.counter > before.counter + 1) report.add('SER-004', file.path, `the file before it, ${before.path}, has counter ${before.counter}, this one has ${file.counter}`);
    });
  }
  const ready = pairs.filter((p) => p.item && p.facts?.footer && p.facts.end !== undefined);
  const digest = templateDigestOf(collection);
  if (ready.length === 0 || digest === undefined) return;
  const newestOf = (some) => spec.canonical.latestFile(some.map((p) => ({ name: p.stem.slice(p.stem.lastIndexOf('/') + 1), window: p.facts.slot, end: p.facts.end, facts: p.facts })));
  // A board can change its template between the two reads, so one that fits is enough.
  const now = templateDigestOf(again) ?? digest;
  const fits = ({ facts }) => [digest, now].includes(facts.footer.template.sha256);
  if (fits(newestOf(ready))) return;
  // The Collection can still get the link of a file that is on its way.
  const known = ready.filter((p) => !isComing(p.stem, p.facts.end));
  // checkExtent has said it already, but not of an Item whose end cannot be used.
  if (known.length < ready.length) report.add('CRL-008', store.label('collection.json'), 'its template was not compared with that of a newer file, since the board can still be about to write the Collection');
  if (known.length === 0) return;
  const newest = newestOf(known);
  // A newer file can name a newer template, so without it nothing is known about the link.
  const unread = (p) => !p.facts?.footer || p.facts.end === undefined || (p.hasItem && !p.item);
  if (pairs.some((p) => slotOf(p.stem) >= newest.facts.slot && unread(p))) return;
  if (fits(newest)) return;
  const want = newest.facts.footer.template.sha256;
  // A file that was left out is newer, and the link can be right for that one.
  if (hasFuture) report.add('CRL-008', store.label('collection.json'), 'its template was not judged, since it is not that of the newest file that was checked and files after the time of the run were left out');
  else report.add('COL-008', store.label('collection.json'), `the newest file is ${newest.facts.path}`, { expected: want, actual: now });
};

// The mobility, the placement and the version of the Collection against the newest file with a File Item, the latest file of PROFILE.md. All
// can change, and the finished files stay as they are, so only that one counts. A file with no located row has no Item and
// never counts, also when a Thing that moves and has no fix yet writes only such files. These are warnings, since a board
// writes the file first and the Collection after it. So what cannot be judged here is left out and does not make the run
// incomplete. again is as above.
const mobilityOf = (value) => (['fixed', 'moving'].includes(value) ? value : undefined);
const sayOf = (doc) => (doc?.type === 'Feature' ? doc.properties : doc);
// null is a document that says nothing, which is no fault. undefined is a word that cannot be used and has its own finding.
const placementOf = (value) => (value === undefined ? null : ['indoor', 'outdoor'].includes(value) ? value : undefined);
// Each one from a footer, or from a Collection or the properties of a File Item. undefined is nothing that can be used.
const WORDS = [
  { rule: 'COL-009', key: 'mobility', of: (spec, doc, footer) => mobilityOf(footer ? footer.thing.mobility : sayOf(doc)?.['opensensor:mobility']) },
  { rule: 'COL-011', key: 'placement', of: (spec, doc, footer) => placementOf(footer ? footer.thing.placement : sayOf(doc)?.['opensensor:placement']) },
  { rule: 'COL-013', key: 'version', of: (spec, doc, footer) => (footer ? footer.version : spec.versionOf(doc)) },
];
const checkWords = (run, store, pairs, again) => {
  const { report, spec, collection, hasFuture, isComing } = run;
  const { microsOf, latestFile } = spec.canonical;
  const label = store.label('collection.json');
  const files = pairs.filter(({ hasItem }) => hasItem).map(({ stem, item, facts }) => {
    const props = item?.properties;
    // The footer says it, and the File Item when there is no footer to use.
    const words = Object.fromEntries(WORDS.map(({ key, of }) => [key, of(spec, item, facts?.footer)]));
    const end = facts?.end ?? (typeof props?.end_datetime === 'string' ? microsOf(props.end_datetime) : NaN);
    return { name: stem.slice(stem.lastIndexOf('/') + 1), window: slotOf(stem), end, stem, ...words, isKnown: item !== undefined && words.mobility !== undefined && !Number.isNaN(end) };
  });
  // The board can still be about to write the Collection, or has written it with the word of a file that comes next.
  if (files.some(({ stem, end }) => isComing(stem, end))) return;
  const known = files.filter((file) => file.isKnown);
  const last = known.length > 0 ? latestFile(known) : undefined;
  // Without a newer file nothing is known about the Collection. It can also be right for one that was left out.
  const newest = last === undefined || hasFuture || files.some((file) => !file.isKnown && file.window >= last.window) ? undefined : last;
  for (const { rule, key, of } of WORDS) {
    const [before, now] = [collection, again].map((doc) => of(spec, doc));
    if (newest?.[key] === undefined || before === undefined || now === undefined || [before, now].includes(newest[key])) continue;
    report.add(rule, label, `the newest file with a File Item is ${store.label(`${newest.stem}.parquet`)}`, { expected: newest[key], actual: now });
  }
  // No answer is no fault, since only the owner knows it. When the newest file has one, the warning above says so.
  const isSilent = mobilityOf(again['opensensor:mobility']) === 'fixed' && placementOf(again['opensensor:placement']) === null;
  if (isSilent && !newest?.placement && spec.canHavePlacement(again)) report.add('COL-012', label, 'it says neither indoor nor outdoor, and only the owner knows it');
};

// The files that were read against the Collection and against each other.
// latest is the Collection for the extent and the template, which can be a newer one than that of the run.
const checkPairs = async (given, store, pairs, listed, latest = given.collection) => {
  pairs.sort((a, b) => (a.stem < b.stem ? -1 : 1));
  const updated = typeof latest?.updated === 'string' ? given.spec.canonical.microsOf(latest.updated) : NaN;
  const run = { ...given, isComing: comingOf(given, store, pairs, updated) };
  if (run.collection) await attempt(run, store.label('collection.json'), undefined, () => checkExtent({ ...run, collection: latest }, store, pairs, listed));
  await attempt(run, store.label(''), undefined, () => checkSeries(run, store, pairs, latest));
  if (run.collection && latest) await attempt(run, store.label('collection.json'), undefined, () => checkWords(run, store, pairs, latest));
};

// Checks the linked documents that the listing does not have. gone has each one as { path, kind, message, isNew, isLater,
// undated }. isLater says that the link is newer than the listing. A host can write a document and its link after the
// listing, so the newest ones are read. When all of these are gone the listing is right, and it stands for the others too.
// If not, it can be behind, and it says nothing about the others.
// A late Item is checked with its data file like any other. What belongs to a late Catalog is not looked for, so that is
// said and the run is not complete. stemsOf gives the files that are known without the late ones. Returns how many files
// came to these and how many of them were checked, or undefined when no Item was late.
const checkGone = async (run, store, gone, { pairs, stemsOf, hint }) => {
  if (gone.length === 0) return undefined;
  const { report, options } = run;
  const missing = ({ path, message, isNew }) => (isNew
    ? report.add('CRL-008', store.label(path), 'the Collection got the link during the run and the document is not in the store yet, so nothing that belongs to it was checked')
    : report.add('LNK-001', store.label(path), message));
  const known = new Map(pairs.map((pair) => [`${pair.stem}.json`, pair]));
  // The check of a data file has read some of the Items already.
  const open = gone.filter(({ path }) => !known.get(path)?.hasItem)
    .map((one) => ({ ...one, isLast: isPart(options) && futureAt(run, one.path) !== undefined }))
    // What starts after the margin comes last, so it takes the read of no present one.
    .sort((a, b) => a.isLast - b.isLast || (a.path < b.path ? 1 : -1));
  const isBehind = pairs.some(({ isLate }) => isLate);
  const first = open.slice(0, GONE_READS);
  run.goneReads = first.length;
  const late = [];
  // A newer link is not a stale one.
  const unlistedAt = (path, { undated, isLater }) => (isLater || undated?.has(path) ? undefined : unlisted(run, store, path));
  let away = 0;
  await pool(first, options.concurrency, async (one) => {
    const pair = known.get(one.path);
    const doc = pair?.noItem ? null : await readDocument(run, store, one.path, one.kind, unlistedAt(one.path, one));
    if (doc === null) {
      away += 1;
      missing(one);
    } else if (one.kind === 'catalog') {
      // It is there when it was read, also when it cannot be used.
      const isUnread = report.has('CRL-001', store.label(one.path));
      report.add('CRL-008', store.label(one.path), 'the listing does not have it, so nothing that belongs to it was checked', { isUnlisted: isUnread ? unlistedAt(one.path, one) : undefined });
    } else late.push({ stem: one.path.slice(0, -'.json'.length), doc, pair, undated: one.undated });
  });
  const others = open.slice(GONE_READS);
  if (others.length > 0 && !isBehind && away === first.length) others.forEach(missing);
  else if (others.length > 0) report.add('CRL-008', store.label(others[0].path), `it is the first of ${others.length} linked documents that the listing does not have and that were not read, so nobody knows whether they are missing`, { isUnlisted: unlistedAt(others[0].path, others[0]) });
  if (late.length === 0) return undefined;

  const stems = new Set(stemsOf());
  const before = stems.size;
  for (const stem of takePresent(run, store, late.map((one) => one.stem), { isLate: true })) stems.add(stem);
  const newest = options.maxFiles === undefined ? stems : new Set([...stems].sort().slice(-options.maxFiles));
  const fresh = late.filter(({ stem, pair }) => !pair && newest.has(stem));
  // The run can stop before these are compared with the others, and then nobody knows about any of them.
  if (fresh.length > 0) run.files.pairs = undefined;
  await pool(fresh, options.concurrency, async ({ stem, doc, undated }) => { pairs.push(await checkPair(run, store, stem, { hint, late: { doc, isUnlisted: unlistedAt(`${stem}.parquet`, { undated }) } })); });
  for (const { stem, doc, pair } of late.filter((one) => one.pair)) {
    if (doc) await addItem(run, store, pair, doc);
    if (options.mode !== 'json') report.add('CRL-008', store.label(`${stem}.json`), 'it came after its data file was read, so the two were not compared');
  }
  return { total: stems.size - before, chosen: fresh.length };
};

// What maxFiles left out. more is how many of the checked files the listing did not have.
const partText = (chosen, total, more, where = '') => (more === 0 ? `the newest ${chosen} of ${total} files${where}`
  : `${chosen} of ${total} files${where}, the newest ${chosen - more} of the listing and ${more} that it did not have`);

// Reports the years that a later Collection links and that nobody looked at.
const reportNewYears = ({ report }, store, collection, isKnown) => {
  for (const year of linkedYears(collection)) if (!isKnown(year)) report.add('CRL-008', store.label(`${year}/catalog.json`), 'the Collection got the link during the run, so nothing that belongs to it was checked');
};

// The links of Items that came after the month Catalogs were read, for a run without maxMonths. opened is that of
// walkCatalogs, and files has every name of the listing. A Catalog can have the link by now, so it is read again.
const checkLateLinks = async (run, store, pairs, linked, opened, files) => {
  const { report } = run;
  const late = pairs.filter(({ isLate, stem }) => isLate && !linked.has(stem)).map(({ stem }) => stem);
  for (const [month, stems] of Map.groupBy(late, (stem) => stem.split('/', 2).join('/'))) {
    const path = `${month}/catalog.json`;
    const year = month.split('/', 1)[0];
    // The listing shows that the host has not begun with the Thing. So there is no Catalog to check, as in openCatalog.
    if (!opened.has(month) && run.waiting && files && [year, month].every((folder) => !files.has(`${folder}/catalog.json`))) run.waiting.add(year).add(month);
    else if (!opened.has(month)) report.add('CRL-008', store.label(path), 'a File Item came to the month during the run, so its Catalog was not checked');
    // One that cannot be used has its finding.
    if (!opened.get(month)) continue;
    const doc = await readDocument(run, store, path, 'catalog');
    if (doc === null) report.add('CRL-001', store.label(path), 'it was read before and is gone now');
    if (doc) compareLinks(run, store, month, linkedItems(run, doc, month), { items: new Set() }, stems, [], files?.has(path));
  }
};

// What the rules that a newer Collection can settle speak of.
const OF_COLLECTION = { 'COL-003': 'extent', 'COL-004': 'extent', 'COL-005': 'extent', 'COL-008': 'template', 'COL-009': 'mobility', 'COL-011': 'placement', 'COL-013': 'version' };

// Compares the files as checkPairs does and keeps the findings until tell, since a late Item can change them. When the
// last read of the Collection failed, a fault that it could explain is no fault. It is named and the run is not complete.
const comparison = (run, store, pairs, listed) => {
  let held = [];
  return {
    compare: async (latest) => {
      const found = [];
      await checkPairs({ ...run, report: { add: (...finding) => found.push(finding) } }, store, pairs, listed, latest);
      held = found;
      // Only what came to this point was checked to the end.
      if (run.options.thing) run.files.pairs = [...pairs];
    },
    tell: () => {
      const open = new Set();
      for (const finding of held) {
        if (run.isUnread && Object.hasOwn(OF_COLLECTION, finding[0])) open.add(`its ${OF_COLLECTION[finding[0]]}`);
        else run.report.add(...finding);
      }
      if (open.size > 0) run.report.add('CRL-008', store.label('collection.json'), `${[...open].join(' and ')} ${open.size > 1 ? 'were' : 'was'} not judged, since the last read of it failed and the one before does not fit the files`);
    },
  };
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
// isUnread says that the last such read failed. It is set before the read, since the time of the run can end in it.
const readAgain = async (run, store) => {
  run.isUnread = true;
  const doc = await readDocument(run, store, 'collection.json', 'collection');
  if (doc === null) run.report.add('CRL-001', store.label('collection.json'), 'it was read before and is gone now');
  run.isUnread = !doc;
  return doc ?? run.collection;
};

// Walks from the newest month back and stops after maxMonths. start finds the newest month and gives the names at the top
// of the Thing, or undefined with no listing. finish reads the data files month by month and after them all that only the
// host writes, so a slow Catalog or guide never takes the time of the newest files. run can change between the two.
const newestMonths = (run, store) => {
  const { report, options } = run;
  const here = store.label('');
  // Each year as { folder, months, names, hasCatalog, opened, doc, linked } and each month as { folder, year, listed,
  // hasCatalog, opened, doc, mine }. names has all folders of a listed year. listed has the Items and data files of a listed
  // month. hasCatalog says whether the listing of the folder has its Catalog.
  const years = [];
  const months = [];
  const guides = [];
  const others = [];
  const left = { months: 0, years: 0, links: 0 };
  // The years that the Collection linked before anything was listed. A later link can be newer than its Catalog.
  const linkedBefore = linkedYears(run.collection);
  // The listed years that start after the margin. No data file is looked for in them.
  const later = new Set();
  // Those of them that are leftovers, in the form of years. They take no place of a year or a month.
  const leftovers = [];
  let lists = 0;
  // The newest Collection that was read. Only the extent, the template, the mobility and the links to years are taken from it.
  let latest;
  let view;
  let top;
  let step;

  // The years that the Collection links, sorted out once for each Collection that was read.
  let known = {};
  const yearLinks = () => {
    if (known.of !== run.collection || !known.years) known = { of: run.collection, years: linkedYears(run.collection) };
    return known.years;
  };
  // Keeps a leftover with the names that the listing has in it, for checkHost. year is that of a month, and undefined for a
  // folder that is a year itself.
  const keepLeftover = (folder, paths, year) => {
    // This reports the names that are out of place. No Item and no data file is among them.
    const listed = sortFiles(run, store, paths);
    const has = (name) => paths.includes(`${name}/catalog.json`);
    const monthOf = (name, of) => ({ folder: name, year: of, listed, hasCatalog: has(name), isLeftover: true });
    if (year) {
      year.months.push(monthOf(folder, year));
      return;
    }
    const names = new Set(paths.filter((path) => path.split('/').length > 2).map((path) => path.split('/', 2).join('/')));
    const own = { folder, names, hasCatalog: has(folder) };
    own.months = newestFirst(names, MONTH_FOLDER).map((name) => monthOf(name, own));
    leftovers.push(own);
  };
  // Reports the folders that start after the margin and gives the others. A listing of one level has only the names of
  // folders, so the first ones are listed to find the leftovers. A folder whose listing fails or is cut is reported, since
  // nobody knows what it holds. After a failure no other one is asked for, and the present folders are still listed.
  const presentOf = async (folders, isLinked, year) => {
    const isFuture = (folder) => futureAt(run, folder) !== undefined;
    const open = new Set(folders.filter(isFuture));
    try {
      for (const folder of isLinked ? [] : [...open].reverse()) {
        if (!store.local && lists >= LEFTOVER_LISTS) break;
        lists += 1;
        const { files, cut } = await view.other(`${folder}/`);
        if (cut || !takeLeftover(run, store, files)) continue;
        open.delete(folder);
        keepLeftover(folder, files, year);
      }
    } catch (e) {
      if (e instanceof Stopped || options.signal?.aborted) throw e;
      lists = LEFTOVER_LISTS;
    } finally {
      for (const folder of open) leaveFolder(run, store, folder, isLinked);
    }
    return folders.filter((folder) => !isFuture(folder));
  };
  // A month that has only files of the future does not count as one. Only the month in which the margin ends can be that.
  const counted = () => months.filter(({ isFuture }) => !isFuture);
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
  const open = async (at, isLinked, hasItems, wasLinked = isLinked) => {
    at.opened = true;
    at.doc = await openCatalog(run, store, at.folder, isLinked, hasItems, unlistedCatalog(run, store, wasLinked, at.hasCatalog));
    if (at.doc) guides.push(at);
  };
  const openYear = async (year) => {
    if (year.opened) return;
    await open(year, run.collection ? yearLinks().has(year.folder) : undefined, year.months.some((m) => m.listed?.items.size > 0), yearLinks().has(year.folder) && linkedBefore.has(year.folder));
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
    await open(month, isLinked, month.listed?.items.size > 0, isLinked && month.year.hasCatalog === true);
    month.mine = linkedItems(run, month.doc, month.folder);
  };

  // The months from the newest on, each with its listing. It reads no more than the next month needs.
  const walk = async function* walk() {
    const found = await ask((v) => v.level(''));
    if (found) {
      checkLevel(found, YEAR_FOLDER);
      top = new Set(found.files);
    }
    const all = newestFirst(found ? found.folders : yearLinks(), YEAR_FOLDER);
    const folders = await presentOf(all, !found);
    for (const folder of all.slice(0, all.length - folders.length)) later.add(folder);
    let empty = 0;
    for (const [i, folder] of folders.entries()) {
      const year = { folder, months: [] };
      years.push(year);
      const level = await ask((v) => v.level(`${folder}/`));
      if (level) {
        checkLevel(level, MONTH_FOLDER);
        year.names = new Set(level.folders);
        year.hasCatalog = level.files.includes(`${folder}/catalog.json`);
      } else await openYear(year);
      const inYear = await presentOf(newestFirst(level ? level.folders : year.linked, MONTH_FOLDER), !level, year);
      if (inYear.length === 0) empty += 1;
      for (const [j, name] of inYear.entries()) {
        const month = { folder: name, year };
        const paths = await ask((v) => v.month(`${name}/`));
        if (paths) Object.assign(month, { listed: sortFiles(run, store, paths), hasCatalog: paths.includes(`${name}/catalog.json`) });
        months.push(month);
        year.months.push(month);
        const last = counted().length === options.maxMonths;
        if (last) Object.assign(left, { months: inYear.length - j - 1, years: folders.length - i - 1 });
        yield month;
        if (last && !month.isFuture) return;
        if (last) Object.assign(left, { months: 0, years: 0 });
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
  const addGone = (linked, names, isLater = (folder) => !linkedBefore.has(folder)) => {
    const hidden = new Set(store.links);
    for (const folder of linked) if (!names.has(folder) && !hidden.has(folder) && !isLeftOut(folder)) gone.push({ path: `${folder}/catalog.json`, kind: 'catalog', message: 'its parent links it and it is not in the store', isNew: !folder.includes('/') && !linkedBefore.has(folder), isLater: isLater(folder) });
  };

  // What only the host writes, the Catalogs first and then the guides. checkLate gets what the listing does not have.
  const checkHost = async (checkLate) => {
    if (top) addGone(new Set([...yearLinks(), ...linkedYears(latest)]), new Set([...later, ...years.map(({ folder }) => folder)]));
    for (const year of [...years, ...leftovers]) {
      if (yearLinks().has(year.folder) || year.months.some((m) => m.listed?.items.size > 0)) await openYear(year);
      if (year.names && year.doc) {
        const linked = linkedMonths(year.doc, year.folder);
        // A year Catalog that the listing does not have came later, and its links with it.
        addGone(linked, year.names, () => !year.hasCatalog);
        for (const name of linked) if (year.names.has(name) && !MONTH_FOLDER.test(name)) left.links += 1;
      }
      for (const month of year.months) {
        // As without maxMonths, only a link leads to a Catalog in a folder with no File Item.
        if (month.isLeftover && !year.doc) continue;
        await openMonth(month);
        if (month.doc && month.listed) compareLinks(run, store, month.folder, month.mine, month.listed, month.listed.items, gone, month.hasCatalog);
      }
    }
    await checkLate();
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
            checkListing(run, found.files.includes('collection.json'));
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
    let more = 0;
    let files;
    const room = () => (options.maxFiles ?? Infinity) - chosen;
    try {
      const compare = async () => {
        if (files) return;
        files = comparison(run, store, pairs, Boolean(months[0]?.listed));
        // The Collection was read after the listing of the first month. A board can upload before the later ones too. Only
        // the extent and the template have to fit their files. For all else a newer Collection does not fit what was listed
        // and read.
        const isOld = months.length > 1 || pairs.some(({ isLate }) => isLate);
        latest = top && !store.local && run.collection && isOld ? await readAgain(run, store) : run.collection;
        await files.compare(latest);
      };
      const checkLate = async () => {
        const stemsOf = () => months.flatMap(({ present = [] }) => present);
        const late = await checkGone(run, store, gone, { pairs, stemsOf, hint });
        if (!late) return;
        chosen += late.chosen;
        more = late.chosen;
        total += late.total;
        const newest = store.local || !run.collection ? latest : await readAgain(run, store);
        const seen = new Set([...yearLinks(), ...linkedYears(latest), ...later, ...years.map(({ folder }) => folder)]);
        reportNewYears(run, store, newest, (year) => seen.has(year) || isLeftOut(year));
        await files.compare(newest);
      };
      for (; !step.done; step = await steps.next()) {
        const month = step.value;
        if (!month.listed) await openMonth(month);
        const { listed, mine = new Set() } = month;
        const all = [...(listed ? new Set([...listed.items, ...listed.data]) : mine)].sort();
        const stems = takePresent(run, store, all, { isLinked: !listed });
        month.present = stems;
        month.isFuture = all.length > 0 && stems.length === 0;
        total += stems.length;
        const newest = stems.slice(Math.max(0, stems.length - room()));
        chosen += newest.length;
        await pool(newest, options.concurrency, async (stem) => { pairs.push(await checkPair(run, store, stem, { listed, linked: mine, hint })); });
        // At once when no more files are read, since the time can end in the next month.
        if (room() === 0) await compare();
      }
      // The months that were listed since then can have an older upload that the Collection lacks.
      await files?.compare(latest);
      if (total === 0) report.add('CRL-009', here, run.hasFuture ? ALL_FUTURE : view ? 'the months that were checked have no data file and no File Item' : 'no Catalog of the months that were checked links a File Item, and there is no listing');
      await compare();
      await checkOthers();
      if (view) run.listed.add(store);
      await checkHost(checkLate);
      await checkLaterLinks(run, store);
    } finally {
      files?.tell();
      if (store.local) reportLinks(run, store, store.links.filter((path) => !isLeftOut(path)));
      if (chosen < total) report.add('CRL-003', here, partText(chosen, total, more, ' of the months that were checked'));
      if (left.months + (left.limit ? 0 : left.years) + left.links > 0) {
        const own = counted();
        const covered = own.length === 0 ? 'no month' : `the newest ${plural(own.length, 'month')}, ${own[0].folder} back to ${own.at(-1).folder}`;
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

// For the option thing, when no Collection could be used before the listing. doc is null when the store had none. names has
// what is at the top of the folder, or is undefined with no listing. A board sends the Collection last, so it can have come
// since. Without it no Catalog of the host has to be there, and that is no fault. Returns the Collection, or undefined.
const awaitCollection = async (run, store, before, names) => {
  const label = store.label('collection.json');
  const isListed = names?.has('collection.json');
  if (before === undefined) {
    // The read failed, so the finding says that. The listing still shows that the host has nothing to begin with.
    if (names && !isListed && run.report.has('CRL-001', label)) run.waiting = new Set();
    return undefined;
  }
  if (isListed) {
    const doc = await readDocument(run, store, 'collection.json', 'collection');
    if (doc === null) run.report.add('CRL-001', label, 'the listing has it and the store does not give it');
    return doc ?? undefined;
  }
  const waiting = new Set();
  run.waiting = waiting;
  run.files.isMissing = true;
  run.report.add('COL-010', label, () => `it is not there yet, so nothing was compared with it${waiting.size > 0 ? `. ${plural(waiting.size, 'year or month folder')} with File Items ${waiting.size === 1 ? 'has' : 'have'} no Catalog yet, which is part of this` : ''}`);
  return undefined;
};

// store is rooted at the Thing folder. Returns the Collection, or null when it is missing.
export const checkThing = async (parent, store, thing) => {
  const { report, options } = parent;
  report.counts.things += 1;
  const label = store.label('collection.json');
  const run = { ...parent, laterLinks: [], goneReads: 0, leftovers: 0, newer: new Set(), noData: new Set(), laterPatches: new Set() };
  // A store that says 403 for a missing object can still have a listing that shows that the Collection is not there.
  let collection = await readDocument(run, store, 'collection.json', 'collection', options.thing ? unlisted(run, store) : undefined);
  if (collection === null && !options.thing) report.add('LNK-001', label, 'the Thing has no Collection');
  const keepPicture = () => pictureOf(collection) && report.pictures.add(store.label(pictureOf(collection)));
  Object.assign(run, { thing: thing ?? collection?.id, collection: collection ?? undefined });
  // Before the listing, which can already have a finding about it.
  keepPicture();
  const newest = options.maxMonths === undefined ? undefined : newestMonths(run, store);
  const linkedBefore = linkedYears(collection);
  const files = newest ? await newest.start() : await listFiles(run, store, collection);
  // A board can upload while this runs. A Collection read after the listing covers every listed file.
  if (files && !store.local && collection) {
    collection = await readAgain(run, store);
    Object.assign(run, { thing: thing ?? collection.id, collection });
  }
  if (!collection && options.thing) {
    collection = await awaitCollection(run, store, collection, files);
    run.collection = collection;
    keepPicture();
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
  const { linked, gone, opened } = await walkCatalogs(run, store, collection, listed, files, linkedBefore);
  const stems = takePresent(run, store, [...(listed ? new Set([...listed.items, ...listed.data]) : linked)].sort(), { isLinked: !listed });
  if (stems.length === 0) report.add('CRL-009', store.label(''), run.hasFuture ? ALL_FUTURE : listed ? 'the folder has no data file and no File Item' : 'no month Catalog links a File Item, and there is no listing');
  const newestStems = options.maxFiles === undefined ? stems : stems.slice(-options.maxFiles);
  let [chosen, total, more] = [newestStems.length, stems.length, 0];
  const hint = { bytes: 8192, seen: false };
  const pairs = [];
  const between = comparison(run, store, pairs, listed);
  // A board can have uploaded since the Collection was read, and a late Item needs one that is as new.
  const compareAgain = async () => {
    if (!collection || store.local) return between.compare();
    const newest = await readAgain(run, store);
    const seen = new Set([...linkedYears(collection), ...[...opened.keys()].map((month) => month.split('/', 1)[0])]);
    reportNewYears(run, store, newest, (year) => seen.has(year));
    return between.compare(newest);
  };
  try {
    await pool(newestStems, options.concurrency, async (stem) => { pairs.push(await checkPair(run, store, stem, { listed, linked, hint })); });
    await between.compare();
    if (pairs.some(({ isLate }) => isLate)) {
      await compareAgain();
      await checkLateLinks(run, store, pairs, linked, opened, files);
    }
    const late = await checkGone(run, store, gone, { pairs, stemsOf: () => stems, hint });
    if (late) {
      chosen += late.chosen;
      more = late.chosen;
      total += late.total;
      await compareAgain();
    }
    await checkLaterLinks(run, store);
  } finally {
    between.tell();
    if (chosen < total) report.add('CRL-003', store.label(''), partText(chosen, total, more));
  }
  return collection;
};
