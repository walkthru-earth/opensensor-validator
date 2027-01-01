// The entry point of the checks. It imports nothing of Node, so the same code can run in a browser.
import pkg from '../../package.json' with { type: 'json' };
import { Budget, HttpStore, LIMITS, NoListing, NotAFile, Stopped, TooLarge, Unread, isPublicHttps } from './http.mjs';
import { isSameFolder, listThings, placeAt, placeIn } from './listing.mjs';
import { Places } from './places.mjs';
import { Report, severitiesOf, show } from './report.mjs';
import { MODES } from './rules.mjs';
import { attempt, checkMarkdown, checkThing, futureOf, readDocument } from './thing.mjs';

export { exitCodeOf, textOf } from './report.mjs';
export { MODES, RULES } from './rules.mjs';
export { LIMITS } from './http.mjs';
export const TOOL = { name: pkg.name, version: pkg.version };

// The target cannot be read at all, or an option is wrong. There is no report then.
export class EntryError extends Error {}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const THING_URL = new RegExp(`/thing=(${UUID})/collection\\.json$`);
const THING_FOLDER = new RegExp(`^thing=(${UUID})$`);

// The text of an address without its escapes, or undefined when they are not UTF-8.
const decoded = (text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
};

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

// A UTC time as in the report, or undefined when the text is none. A day such as 30 February becomes another one.
const timeOf = (text) => {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(text)) return undefined;
  const time = Date.parse(text);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(text.slice(0, 19)) ? time : undefined;
};

const checkOptions = (options) => {
  if (!isObject(options)) throw new EntryError('options is an object');
  const { mode = 'header', list = true, maxFiles, maxMonths, now, thing = false, bucket, allowHosts = [], limits = {}, severity, signal, fetcher, ...others } = options;
  // A typing error in an option must not turn a check off without a word.
  const unknown = Object.keys(others);
  if (unknown.length > 0) throw new EntryError(`${unknown.map((name) => show(name)).join(', ')} is not an option`);
  if (typeof list !== 'boolean') throw new EntryError('list is true or false');
  if (typeof thing !== 'boolean') throw new EntryError('thing is true or false');
  if (bucket !== undefined && !thing) throw new EntryError('bucket is only for a run with thing');
  if (bucket !== undefined && !(typeof bucket === 'string' && isPublicHttps(bucket) && !/[?#]/.test(bucket))) throw new EntryError('bucket is a public https URL with no query and no fragment');
  if (!Array.isArray(allowHosts)) throw new EntryError('allowHosts is a list of host names');
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new EntryError('signal is an AbortSignal');
  if (fetcher !== undefined && typeof fetcher !== 'function') throw new EntryError('fetcher is a function with the shape of fetch');
  if (!MODES.includes(mode)) throw new EntryError(`mode is one of ${MODES.join(', ')}`);
  if (maxFiles !== undefined && !(Number.isInteger(maxFiles) && maxFiles > 0)) throw new EntryError('max files is a whole number above 0');
  if (maxMonths !== undefined && !(Number.isInteger(maxMonths) && maxMonths > 0)) throw new EntryError('max months is a whole number above 0');
  if (now !== undefined && timeOf(now) === undefined) throw new EntryError('now is a UTC time such as 2026-12-26T12:00:00Z');
  if (!isObject(limits)) throw new EntryError('limits is an object of numbers');
  for (const [name, value] of Object.entries(limits)) {
    if (!Object.hasOwn(LIMITS, name)) throw new EntryError(`${name} is not a limit`);
    if (!(Number.isInteger(value) && value > 0)) throw new EntryError(`${name} is a whole number above 0`);
  }
  for (const host of allowHosts) if (!isPublicHttps(`https://${host}/`) || new URL(`https://${host}/`).host !== host) throw new EntryError(`${host} is not a public host name`);
  const all = { ...LIMITS, ...limits };
  let severities;
  try {
    severities = severitiesOf(severity);
  } catch (e) {
    throw new EntryError(e.message);
  }
  return { mode, list, maxFiles, maxMonths, now: timeOf(now), thing, bucket, allowHosts, severities, signal, limits: all, concurrency: all.concurrency };
};

const checkRoot = async (run, store) => {
  const { report } = run;
  const root = await readDocument(run, store, 'catalog.json', 'catalog');
  const local = store.local ? await attempt(run, store.label(''), undefined, () => store.things()) ?? [] : [];
  // With no root and no Thing this is a Thing folder, whose own checks look at its links.
  if (root === null && local.length === 0) return false;
  for (const path of store.links ?? []) report.add('CRL-011', store.label(path), 'it is a symbolic link');
  if (root === null) {
    report.add('LNK-001', store.label('catalog.json'), 'the store has Things and no root Catalog');
  }
  const linked = new Set();
  const things = [];
  // Whether the root links a Thing in another folder than its own.
  let linksAway = false;
  if (root) {
    report.counts.catalogs += 1;
    await checkMarkdown(run, store, '', root);
    for (const link of (Array.isArray(root.links) ? root.links : []).filter((l) => l?.rel === 'child' && typeof l.href === 'string')) {
      const near = new RegExp(`^\\./(thing=${UUID})/collection\\.json$`).exec(link.href);
      const href = store.local || !URL.canParse(link.href, store.base) ? undefined : new URL(link.href, store.base).href;
      const far = href && THING_URL.exec(href);
      if (near && !linked.has(near[1])) {
        linked.add(near[1]);
        things.push([store.child(`${near[1]}/`), near[1].slice(6)]);
      } else if (!near && far && isPublicHttps(href)) {
        // The only way a run reaches another host by itself. A child link of the root names it.
        run.origins.add(new URL(href).origin);
        const base = href.slice(0, -'collection.json'.length);
        const name = `thing=${far[1]}`;
        const isOwn = isSameFolder(base, `${store.base}${name}/`);
        if (isOwn && linked.has(name)) continue;
        if (isOwn) linked.add(name);
        else linksAway = true;
        things.push([store.child('', base), far[1]]);
      } else if (!near && /^http:/i.test(link.href)) {
        report.add('CRL-006', store.label('catalog.json'), `child link ${show(link.href, 300)}`);
      } else if (!near) {
        report.add('CRL-007', store.label('catalog.json'), `child link ${show(link.href, 300)}`);
      }
    }
  }
  let newest;
  const visit = async (child, id) => {
    // The last guard. A Thing that stops the checks must not hide the Things after it.
    const collection = await attempt(run, child.label('collection.json'), undefined, () => checkThing(run, child, id));
    const time = typeof collection?.updated === 'string' ? run.spec.canonical.microsOf(collection.updated) : NaN;
    if (time > (newest?.time ?? 0)) newest = { time, id, updated: collection.updated };
  };
  for (const [child, id] of things) await visit(child, id);

  // Things of the store that the root does not link.
  let present = local;
  const place = store.local ? undefined : placeIn(store, run.places);
  if (place) {
    present = await attempt(run, store.label(''), undefined, () => listThings(store, place)) ?? [];
  } else if (linksAway) {
    // When all Things are in the folder of the root, each one already says that it was not listed.
    report.add('CRL-004', store.label(''), 'no Thing in the folder of the root was listed, so the root was not listed and a Thing that it does not link stays unseen');
  }
  for (const folder of present.filter((name) => !linked.has(name)).sort()) {
    const id = THING_FOLDER.exec(folder)?.[1];
    const child = store.child(`${folder}/`);
    const label = store.label(`${folder}/`);
    const has = await attempt(run, label, undefined, async () => (await child.tail('collection.json', 16)) !== null);
    if (!id) report.add('NAM-003', label, 'the folder is not thing= and a UUID in lower case');
    else if (has === undefined) continue;
    else if (!has) report.add('NAM-003', label, 'the Thing has no Collection yet, so no Catalog links it');
    else {
      if (root) report.add('LNK-004', label, 'the root Catalog has no child link to it');
      await visit(child, id);
    }
  }
  if (root && newest && typeof root.updated === 'string' && run.spec.canonical.microsOf(root.updated) < newest.time) {
    report.add('CAT-003', store.label('catalog.json'), `the Collection of ${newest.id} is newer`, { expected: newest.updated, actual: root.updated });
  }
  return true;
};

// Checks what a store holds. entry is catalog.json or collection.json, or undefined to try both.
// place is where the caller says that the Thing is listed, for a Thing whose Collection does not say it yet.
const checkStore = async (store, spec, given, { target, entry, folder, origins, budget, place }) => {
  const named = THING_FOLDER.exec(folder)?.[1];
  if (given.thing && (entry === 'catalog.json' || !named)) throw new EntryError('with thing the target is a folder whose name is thing= and a UUID in lower case, or its collection.json');
  const report = new Report(given.severities);
  const started = Date.now();
  // The present for the whole run, from the caller or from the clock.
  const now = given.now ?? started;
  // places is where the Things are listed, and listed has the Things whose listing was read to the end. stays has the cells
  // of the File Items, for the member places of the report.
  // files is for the member thing of the report. It has the state of the Collection and the files that were checked to the end.
  const run = { report, spec, options: given, origins, place, files: {}, now, future: futureOf(now), places: [], stays: new Places(spec.canonical), listed: new Set(), names: new RegExp(`^${spec.canonical.FILE_NAME}\\.(?:parquet|json)$`) };
  try {
    const isThing = entry === 'collection.json' || (entry === undefined && named !== undefined);
    const found = isThing ? false : await checkRoot(run, store);
    if (given.thing) await checkThing(run, store, named);
    else if (!found) {
      if (entry === 'catalog.json') throw new EntryError(`${target} has no catalog.json`);
      if (await store.tail('collection.json', 16) === null) throw new EntryError(`${target} has no ${entry ?? 'catalog.json or collection.json'}`);
      await checkThing(run, store, named);
    }
  } catch (e) {
    if ([Unread, NotAFile, TooLarge, NoListing].some((kind) => e instanceof kind)) throw new EntryError(`${target} could not be read, ${e.message}`);
    if (!(e instanceof Stopped)) throw e;
    report.add('CRL-002', target, e.message);
  }
  if (report.counts.things === 0) report.add('CRL-009', target, 'no Thing was found');
  return report.finish({
    tool: TOOL,
    spec: spec.pin,
    target,
    mode: given.mode,
    listing: store.local || (report.counts.things > 0 && run.listed.size === report.counts.things),
    now: new Date(now).toISOString(),
    started: new Date(started).toISOString(),
    duration_ms: Date.now() - started,
    transfer: { requests: budget.requests, bytes: budget.bytes },
    ...run.stays.finish(),
    ...(given.thing ? { thing: report.thingOf(store, run.files, store.local || run.listed.has(store)) } : {}),
  });
};

const split = (path) => {
  const at = path.lastIndexOf('/');
  const name = path.slice(at + 1);
  return ['catalog.json', 'collection.json'].includes(name) ? [path.slice(0, at + 1), name] : [path.endsWith('/') ? path : `${path}/`, undefined];
};

// Checks a public store by its https URL, the root Catalog, a Thing Collection or the folder of one.
export const validateUrl = async (target, spec, options = {}) => {
  const given = checkOptions(options);
  if (!isPublicHttps(target)) throw new EntryError(`${target} is not a public https URL`);
  const url = new URL(target);
  if (url.search || url.hash) throw new EntryError('the URL has a query or a fragment');
  const [base, entry] = split(url.href);
  // The folders above it are never decoded, so any escape in them is fine.
  const folder = decoded(base.split('/').at(-2));
  if (folder === undefined) throw new EntryError(`the last folder of ${target} has a percent escape that is not UTF-8 text`);
  const place = given.bucket === undefined ? undefined : placeAt(base, new URL(given.bucket).href);
  if (given.bucket !== undefined && !place) throw new EntryError(`${given.bucket} is not the address of a bucket that holds ${target}`);
  const budget = new Budget(given.limits, given.signal);
  const origins = new Set([url.origin, ...given.allowHosts.map((host) => `https://${host}`)]);
  const store = new HttpStore(base, { budget, origins, ...(options.fetcher ? { fetcher: options.fetcher } : {}) });
  return checkStore(store, spec, given, { target, entry, origins, budget, folder, place });
};

// Checks a store that the caller opened, such as a local folder. open takes the budget and returns the store.
export const validateFolder = async (target, spec, open, options = {}) => {
  const given = checkOptions(options);
  if (given.bucket !== undefined) throw new EntryError('bucket is for a target on the web');
  const [base, entry] = split(target);
  const budget = new Budget(given.limits, given.signal);
  const store = open(base, budget);
  return checkStore(store, spec, given, { target, entry, origins: new Set(), budget, folder: base.split('/').at(-2) });
};
