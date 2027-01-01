// A public store of one bucket, with a stand-in for fetch, so no test needs a network.
import assert from 'node:assert/strict';

export const HOST = 'https://data.source.coop';
export const PREFIX = 'opensensor-space/dev/';
export const BASE = `${HOST}/walkthru-earth/${PREFIX}`;
export const limits = { waitMs: 1, tries: 2 };
export const newRules = (report) => Object.keys(report.summary.by_rule).map((id) => id.slice(4)).filter((r) => !['COL-006', 'PQT-011'].includes(r)).sort();

// Serves the copy as a store of one bucket. special answers a path in its own way. uploaded gives the upload time of a path
// in milliseconds for the listing, and answered that for the answer of the object. Without them the store does not say it.
export const server = (store, { list = true, range = true, pageSize = 7, special = () => undefined, uploaded = () => undefined, answered = uploaded } = {}) => {
  const seen = [];
  const modified = (path) => {
    const time = uploaded(path);
    return time === undefined ? '' : `<LastModified>${typeof time === 'number' ? new Date(time).toISOString() : time}</LastModified>`;
  };
  const fetcher = async (href, { headers, redirect, credentials }) => {
    assert.equal(redirect, 'manual');
    assert.equal(credentials, 'omit');
    const url = new URL(href);
    seen.push({ href, range: headers.range });
    const own = special(url, headers);
    if (own) return own;
    if (url.origin !== HOST) throw new Error(`the test store was asked for ${href}`);
    if (url.searchParams.has('list-type')) {
      if (!list) return new Response('no', { status: 403 });
      assert.equal(url.pathname, '/walkthru-earth');
      const prefix = url.searchParams.get('prefix');
      const keys = store.files().map((path) => PREFIX + path).filter((key) => key.startsWith(prefix));
      if (url.searchParams.has('delimiter')) {
        const names = keys.map((key) => key.slice(prefix.length));
        const folders = [...new Set(names.filter((key) => key.includes('/')).map((key) => key.split('/')[0]))];
        const files = names.filter((key) => !key.includes('/'));
        return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${files.map((f) => `<Contents><Key>${prefix}${f}</Key>${modified((prefix + f).slice(PREFIX.length))}<Size>1</Size></Contents>`).join('')}${folders.map((f) => `<CommonPrefixes><Prefix>${prefix}${f}/</Prefix></CommonPrefixes>`).join('')}</ListBucketResult>`);
      }
      const from = Number(url.searchParams.get('continuation-token') ?? 0);
      const page = keys.slice(from, from + pageSize).map((key) => `<Contents><Key>${key}</Key>${modified(key.slice(PREFIX.length))}<Size>${store.read(key.slice(PREFIX.length)).length}</Size></Contents>`);
      const more = from + pageSize < keys.length;
      return new Response(`<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${from + pageSize}</NextContinuationToken>` : ''}${page.join('')}</ListBucketResult>`);
    }
    const path = decodeURIComponent(url.pathname).slice(`/walkthru-earth/${PREFIX}`.length);
    if (!store.files().includes(path)) return new Response('', { status: 404 });
    const bytes = store.read(path);
    const time = answered(path);
    const dated = time === undefined ? {} : { 'last-modified': typeof time === 'number' ? new Date(time).toUTCString() : time };
    const wanted = range && /^bytes=-(\d+)$/.exec(headers.range ?? '');
    if (!wanted) return new Response(bytes, { headers: dated });
    if (bytes.length === 0) return new Response('', { status: 416, headers: { 'content-range': 'bytes */0' } });
    const start = Math.max(0, bytes.length - Number(wanted[1]));
    return new Response(bytes.subarray(start), { status: 206, headers: { ...dated, 'content-range': `bytes ${start}-${bytes.length - 1}/${bytes.length}` } });
  };
  return { fetcher, seen };
};

// A listing without some of the objects, such as one from before they were written.
export const hiding = (store, hidden) => {
  const old = { files: () => store.files().filter((path) => !hidden.test(path)), read: (path) => store.read(path) };
  const [now, before] = [server(store, { pageSize: 1000 }), server(old, { pageSize: 1000 })];
  return { seen: now.seen, fetcher: (href, options) => (new URL(href).searchParams.has('list-type') ? before : now).fetcher(href, options) };
};
