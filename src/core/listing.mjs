// The anonymous S3 listing of a store. The Collection itself declares where it is, in partition:glob and storage:schemes.
import { Stopped, Unread } from './http.mjs';

const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (text) => text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (all, dec, hex, name) => {
  if (name) return ENTITY[name.toLowerCase()];
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
const field = (xml, name) => {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return match ? unescape(match[1]) : undefined;
};

export const parsePage = (xml) => {
  if (!xml.includes('<ListBucketResult')) throw new Unread('the answer is not an S3 listing');
  const objects = [...xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)]
    .map(([, entry]) => ({ key: field(entry, 'Key'), size: Number(field(entry, 'Size')) }))
    .filter(({ key }) => key !== undefined);
  const folders = [...xml.matchAll(/<CommonPrefixes>(.*?)<\/CommonPrefixes>/gs)].map(([, entry]) => field(entry, 'Prefix'))
    .filter((name) => name !== undefined);
  return { objects, folders, next: field(xml, 'IsTruncated') === 'true' ? field(xml, 'NextContinuationToken') : undefined };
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
    const answer = await store.request(`${bucketUrl}?${query}`, { limit: 8 * 1024 * 1024 });
    if (answer === null) throw new Unread('the store refuses an anonymous listing');
    const found = parsePage(new TextDecoder().decode(answer.bytes));
    objects.push(...found.objects);
    folders.push(...found.folders);
    if (found.next === undefined) return { objects, folders };
    if (found.next === token) throw new Unread('the listing does not advance');
    token = found.next;
  }
};

// Where the Thing folder of this store is listed, or a reason why it cannot be.
export const listingOf = (store, collection, spec) => {
  const access = spec.accessOf(collection);
  if (!access || access.scheme !== 's3') return { reason: 'the Collection names no S3 store' };
  if (access.https !== decodeURI(store.base)) {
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
