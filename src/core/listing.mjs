// The anonymous S3 listing of a store. The Collection itself declares where it is, in partition:glob and storage:schemes.
import { NoListing, Stopped, TooLarge, Unread } from './http.mjs';

const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (text) => text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (all, dec, hex, name) => {
  if (name) return ENTITY[name.toLowerCase()];
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
// Every element of one name, by indexOf, so the time grows with the length of the page only.
const blocks = (xml, name) => {
  const [open, close] = [`<${name}>`, `</${name}>`];
  const found = [];
  for (let at = xml.indexOf(open); at >= 0; at = xml.indexOf(open, at)) {
    const end = xml.indexOf(close, at);
    if (end < 0) throw new Unread(`the listing is cut inside ${name}`);
    found.push(xml.slice(at + open.length, end));
    at = end + close.length;
  }
  return found;
};
const field = (xml, name) => {
  const [open, close] = [`<${name}>`, `</${name}>`];
  const at = xml.indexOf(open);
  const end = at < 0 ? -1 : xml.indexOf(close, at);
  return end < 0 ? undefined : unescape(xml.slice(at + open.length, end));
};

// The upload time of an object in milliseconds, or NaN. S3 writes it as 2026-12-29T10:00:32.000Z.
const timeOf = (text) => (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(text) ? Date.parse(text) : NaN);

// The longest key that S3 allows, in bytes. A key has at most as many characters.
const MAX_KEY = 1024;

export const parsePage = (xml) => {
  if (!xml.includes('<ListBucketResult')) throw new Unread('the answer is not an S3 listing');
  // IsTruncated comes before the entries, so only the last tag shows that all of them are there.
  if (!xml.trimEnd().endsWith('</ListBucketResult>')) throw new Unread('the listing is cut before its end');
  // S3 writes these two with no attribute, no prefix and no comment. The parser sees no other form, so an answer with one
  // could hide a file.
  if (xml.includes('<!') || /<\/?(?:[\w.-]+:(?:Contents|CommonPrefixes)|(?:Contents|CommonPrefixes)(?!>))/.test(xml)) throw new Unread('the listing has a form that S3 does not write');
  const objects = blocks(xml, 'Contents')
    .map((entry) => ({ key: field(entry, 'Key'), size: Number(field(entry, 'Size')), uploaded: timeOf(field(entry, 'LastModified')) }));
  const folders = blocks(xml, 'CommonPrefixes').map((entry) => field(entry, 'Prefix'));
  if (objects.some(({ key }) => key === undefined) || folders.includes(undefined)) throw new Unread('an entry of the listing has no name');
  if (objects.some(({ key }) => key.length > MAX_KEY) || folders.some((name) => name.length > MAX_KEY)) throw new Unread(`a name of the listing is longer than ${MAX_KEY} characters`);
  // A page that does not say whether it is the last one, or names no next page, is not a complete listing.
  const more = field(xml, 'IsTruncated');
  const next = field(xml, 'NextContinuationToken');
  if (!['true', 'false'].includes(more)) throw new Unread('the listing does not say whether it is complete');
  if (more === 'true' && !next) throw new Unread('the listing is cut and names no next page');
  return { objects, folders, next: more === 'true' ? next : undefined };
};

// A Thing has one folder for each year and a year has 12. So one level of them never needs many pages.
const LEVEL_PAGES = 10;

// The names below prefix, without the part that is root. An engine can keep the whole page for each name that was cut out
// of it, so the names are copied. A page can hold 2 MB and one name.
const namesOf = (found, prefix, root) => JSON.parse(JSON.stringify(found.filter((name) => name.startsWith(prefix)).map((name) => name.slice(root.length))));

// Lists one prefix of a bucket, at most so many pages. The upload times go to the store, which has its own folder as root. keep gives what those hold and says that it is cut. bucketUrl ends
// without a slash, and the names are given from root on.
const list = async (store, bucketUrl, prefix, root, delimiter, most = Infinity, keep = false) => {
  const objects = [];
  const folders = [];
  let names = 0;
  let token;
  for (let page = 0; ; page += 1) {
    if (page >= most && keep) return { objects, folders, cut: true };
    if (page >= most) throw new TooLarge(`one level of the listing has more than ${most} pages`);
    if (page >= store.budget.limits.listPages) throw new Stopped(`the listing has more than ${page} pages`);
    const query = new URLSearchParams({ 'list-type': '2', prefix });
    if (delimiter) query.set('delimiter', '/');
    if (token) query.set('continuation-token', token);
    let answer;
    try {
      answer = await store.request(`${bucketUrl}?${query}`, { limit: store.budget.limits.listBytes });
    } catch (e) {
      // These say no. Everything else is a listing that failed, and then the run is not complete.
      if (page === 0 && [401, 403, 405, 501].includes(e.status)) throw new NoListing(`the store refuses an anonymous listing, HTTP ${e.status}`);
      throw e;
    }
    if (answer === null) {
      if (page === 0) throw new NoListing('the store has no listing');
      throw new Unread('a page of the listing is gone');
    }
    const found = parsePage(new TextDecoder().decode(answer.bytes));
    const mine = found.objects.filter(({ key }) => key.startsWith(prefix));
    const paths = namesOf(mine.map(({ key }) => key), prefix, root);
    paths.forEach((path, i) => { if (!Number.isNaN(mine[i].uploaded)) store.uploads?.set(path, mine[i].uploaded); });
    objects.push(...paths);
    folders.push(...namesOf(found.folders, prefix, root));
    names += found.objects.length + found.folders.length;
    if (names > store.budget.limits.listNames) throw new TooLarge(`the listing has more than ${store.budget.limits.listNames} names`);
    if (found.next === undefined) return { objects, folders };
    if (found.next === token) throw new Unread('the listing does not advance');
    token = found.next;
  }
};

// The key of the folder that an address in this bucket reads, or undefined for another bucket and for a name with a slash
// in it. A glob holds the key as it is, so each name of the address is decoded in full. The part before the key is an
// address on both sides. There %25 stays, so that %2523 does not look like %23. A broken escape throws.
const keyOf = (base, bucketUrl) => {
  const parts = base.split('/');
  const start = bucketUrl.split('/').length;
  if (decodeURI(parts.slice(0, start).join('/').replaceAll('%25', '%2525')) !== bucketUrl) return undefined;
  const names = parts.slice(start).map((name) => decodeURIComponent(name));
  return names.some((name) => name.includes('/')) ? undefined : names.join('/');
};

// Whether two addresses read the same folder. An escape can be written in more than one way, and %2F is no slash.
export const isSameFolder = (a, b) => {
  if (a === b) return true;
  const [mine, other] = [a.split('/'), b.split('/')];
  try {
    return mine.length === other.length && mine.every((name, i) => decodeURIComponent(name) === decodeURIComponent(other[i]));
  } catch {
    return false;
  }
};

// Where the Thing folder of this store is listed, or a reason why it cannot be.
export const listingOf = (store, collection, spec) => {
  let access;
  try {
    access = spec.accessOf(collection);
    // A broken escape throws here.
    decodeURI(store.base);
  } catch {
    return { reason: 'partition:glob or storage:schemes of the Collection cannot be read' };
  }
  if (!access || access.scheme !== 's3') return { reason: 'the Collection names no S3 store' };
  const place = { bucketUrl: access.https.slice(0, -(access.folder.length + 2)), folder: `${access.folder}/` };
  if (keyOf(store.base, place.bucketUrl) !== place.folder) {
    return { reason: `the Collection names ${access.https}, which is not where it was read, so its listing says nothing about this copy` };
  }
  return place;
};

// The same from the address of the bucket that a caller gave, for a Thing with no Collection that names one. Both are
// addresses as URL writes them, and base ends with a slash. Undefined when the bucket does not hold the folder. It has the
// host of the folder then, so it leads to no new one.
export const placeAt = (base, bucket) => {
  const parts = base.split('/');
  const given = bucket.replace(/\/$/, '');
  const count = given.split('/').length;
  const bucketUrl = parts.slice(0, count).join('/');
  if (!isSameFolder(bucketUrl, given)) return undefined;
  try {
    const names = parts.slice(count).map((name) => decodeURIComponent(name));
    return names.length < 2 || names.some((name) => name.includes('/')) ? undefined : { bucketUrl, folder: names.join('/') };
  } catch {
    return undefined;
  }
};

// Every object of the Thing folder.
export const listThing = async (store, { bucketUrl, folder }) => {
  const { objects } = await list(store, bucketUrl, folder, folder, false);
  return new Set(objects.filter((path) => path !== ''));
};

// One folder of a Thing, for a run of the newest months. path is '' or a year or month folder with a slash at its end.
// The Thing was listed before its years and months, so a refusal or an empty answer for one of these is not a true one.
// mayBeEmpty is for a Thing of which no document was read, so that the folder can be empty.
const listPart = async (store, { bucketUrl, folder, mayBeEmpty }, path, oneLevel, ...most) => {
  let found;
  try {
    found = await list(store, bucketUrl, folder + path, folder, oneLevel, ...most);
  } catch (e) {
    if (e instanceof NoListing && path !== '') throw new Unread(`the store lists the Thing and not ${path}, ${e.message}`);
    throw e;
  }
  const folders = [...new Set(found.folders)].filter((name) => name !== path);
  if (found.objects.length + folders.length === 0 && !(mayBeEmpty && path === '')) throw new Unread(`the listing has nothing in ${path || 'the Thing'}`);
  return { files: found.objects.filter((name) => name !== path), folders, cut: found.cut === true };
};

// The files and the folders that are directly in a folder of a Thing. A folder keeps no slash at its end.
export const listLevel = async (store, place, path) => {
  const { files, folders } = await listPart(store, place, path, true, LEVEL_PAGES);
  if ([...files, ...folders.map((name) => name.slice(0, -1))].some((name) => name.slice(path.length).includes('/'))) throw new Unread('the listing does not stop at one level');
  return { files, folders: folders.map((name) => name.slice(0, -1)) };
};

// Every file below a month folder of a Thing.
export const listMonth = async (store, place, path) => (await listPart(store, place, path, false)).files;

// The files on the first page of a folder that is no year and no month. cut says that there are more.
export const listOther = (store, place, path) => listPart(store, place, path, false, 1, true);

// The first of these listed Things that is directly in the folder of the root, so the thing= folders beside it are those
// of the root. Undefined when there is none, and for a root address with a broken escape.
export const placeIn = (root, places) => {
  try {
    return places.find(({ bucketUrl, folder }) => {
      const key = keyOf(root.base, bucketUrl);
      return key !== undefined && folder.startsWith(key) && folder.indexOf('/', key.length) === folder.length - 1;
    });
  } catch {
    return undefined;
  }
};

// The thing= folders beside this Thing.
export const listThings = async (store, { bucketUrl, folder }) => {
  const parent = folder.replace(/[^/]+\/$/, '');
  const { folders } = await list(store, bucketUrl, parent, parent, true);
  return folders.filter((name) => name.startsWith('thing=')).map((name) => name.slice(0, -1));
};
