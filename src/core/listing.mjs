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
    .map((entry) => ({ key: field(entry, 'Key'), size: Number(field(entry, 'Size')) }));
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

// Lists one prefix of a bucket. access is what accessOf of the spec gives, bucketUrl ends without a slash.
const list = async (store, bucketUrl, prefix, delimiter) => {
  const objects = [];
  const folders = [];
  let token;
  for (let page = 0; ; page += 1) {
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
    objects.push(...found.objects);
    folders.push(...found.folders);
    if (objects.length + folders.length > store.budget.limits.listNames) throw new TooLarge(`the listing has more than ${store.budget.limits.listNames} names`);
    if (found.next === undefined) return { objects, folders };
    if (found.next === token) throw new Unread('the listing does not advance');
    token = found.next;
  }
};

// Where the Thing folder of this store is listed, or a reason why it cannot be.
export const listingOf = (store, collection, spec) => {
  let access;
  let here;
  try {
    access = spec.accessOf(collection);
    here = decodeURI(store.base);
  } catch {
    return { reason: 'partition:glob or storage:schemes of the Collection cannot be read' };
  }
  if (!access || access.scheme !== 's3') return { reason: 'the Collection names no S3 store' };
  if (access.https !== here) {
    return { reason: `the Collection names ${access.https}, which is not where it was read, so its listing says nothing about this copy` };
  }
  return { bucketUrl: access.https.slice(0, -(access.folder.length + 2)), folder: `${access.folder}/` };
};

// Every object of the Thing folder, as path to size.
export const listThing = async (store, { bucketUrl, folder }) => {
  const { objects } = await list(store, bucketUrl, folder, false);
  return new Map(objects.filter(({ key }) => key.startsWith(folder) && key !== folder).map(({ key, size }) => [key.slice(folder.length), size]));
};

// The thing= folders beside this Thing.
export const listThings = async (store, { bucketUrl, folder }) => {
  const parent = folder.replace(/[^/]+\/$/, '');
  const { folders } = await list(store, bucketUrl, parent, true);
  return folders.filter((name) => name.startsWith(`${parent}thing=`)).map((name) => name.slice(parent.length, -1));
};
