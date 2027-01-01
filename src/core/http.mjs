// Reads a public store over https. It works in Node and in a browser, since it needs only fetch.
// Only https is read. A redirect to another host is refused unless the caller allowed that host.
export const LIMITS = {
  jsonBytes: 2 * 1024 * 1024,
  dataBytes: 32 * 1024 * 1024,
  footerBytes: 1024 * 1024,
  // A README.md or AGENTS.md. The one of a Collection is searched once for each column.
  markdownBytes: 256 * 1024,
  totalBytes: 1024 * 1024 * 1024,
  requestMs: 20_000,
  totalMs: 15 * 60_000,
  redirects: 3,
  tries: 3,
  waitMs: 1000,
  concurrency: 8,
  listPages: 1000,
  // A page has at most 1000 keys, which takes about 0.5 MB.
  listBytes: 2 * 1024 * 1024,
  // The names of one listing, which are all kept. A board makes about 70,000 a year.
  listNames: 500_000,
  // A file holds 15 minutes. Both are far above one row per 10 seconds, and they bound the memory of a hostile file.
  rows: 100_000,
  unpackedBytes: 64 * 1024 * 1024,
  // One page. Writers make pages of about 1 MB, and those of a board are far smaller.
  pageBytes: 8 * 1024 * 1024,
  // Rows times columns. A few bytes of a file can stand for any number of cells, and many columns can share them.
  cells: 1_000_000,
};

// The store may be fine, but the tool could not read it.
export class Unread extends Error {}
// A limit of the whole run was met, so nothing more is read.
export class Stopped extends Error {}
// The content is there and is beyond a limit of the tool, so the tool does not know whether it is good.
export class TooLarge extends Error {}
// The store answers that it gives no anonymous listing. That is allowed, unlike a listing that fails.
export class NoListing extends Error {}
// A symbolic link or a special file in a local folder, which is never followed or opened.
export class NotAFile extends Error {}

// Counts what a run reads and holds the limits of the whole run.
export class Budget {
  requests = 0;

  bytes = 0;

  constructor(limits, signal) {
    this.limits = limits;
    this.signal = signal;
    this.end = Date.now() + limits.totalMs;
  }

  check() {
    this.signal?.throwIfAborted();
    if (Date.now() >= this.end) throw new Stopped(`the run reached its limit of ${this.limits.totalMs / 1000} seconds`);
    if (this.bytes >= this.limits.totalBytes) throw new Stopped(`the run reached its limit of ${this.limits.totalBytes} bytes`);
  }

  // Waits before the next try. An abort and the end of the run end the wait at once, and the next try then throws.
  async wait(ms) {
    this.check();
    const { signal } = this;
    await new Promise((done) => {
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        done();
      };
      // One more, since a timer can fire just before its time.
      const timer = setTimeout(finish, Math.min(ms, this.end - Date.now() + 1));
      signal?.addEventListener('abort', finish);
    });
  }
}

// A name of the machine itself or of a local network, or any IP address. A public store has a public name.
// The URL parser has already turned the decimal, octal and hex forms of an address into four numbers with dots, and it
// puts IPv6 in brackets, without a dot. A dot at the end of a name means the same name, and a name of one part is never public.
// No name is longer than 253 characters. A longer one is refused before a pattern sees it.
const isLocal = (name) => {
  const host = (name.endsWith('.') ? name.slice(0, -1) : name).toLowerCase();
  return host.length > 253 || host.endsWith('.') || /^\d+(\.\d+){3}$/.test(host) || !host.includes('.')
    || /\.(localhost|localdomain|local|internal|intranet|lan|home|corp|private|home\.arpa)$/.test(host);
};
export const isPublicHttps = (href) => {
  if (!URL.canParse(href)) return false;
  const url = new URL(href);
  return url.protocol === 'https:' && url.username === '' && url.password === '' && !isLocal(url.hostname);
};

const collect = async (response, limit, budget) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    budget.bytes += chunk.length;
    if (size > limit) throw new TooLarge(`it is larger than ${limit} bytes`);
    chunks.push(chunk);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};

export class HttpStore {
  // When each object was uploaded, in milliseconds, as far as the store said so. A listing sets it. An answer does only for an
  // object that no listing had, since a listing comes from the store itself and an answer can come from a server before it.
  uploads = new Map();

  // base ends with a slash. origins is the set of allowed origins, shared by the stores of one run.
  constructor(base, { budget, origins, fetcher = fetch, prefix = '' }) {
    Object.assign(this, { base, budget, origins, fetcher, prefix, local: false, ignoresRange: false });
  }

  child(folder, base = new URL(folder, this.base).href) {
    const inside = base.startsWith(this.base);
    return new HttpStore(base, { ...this, prefix: inside ? this.prefix + base.slice(this.base.length) : base });
  }

  label(path) { return this.prefix + path; }

  async #once(href, headers) {
    const { limits } = this.budget;
    const timeout = AbortSignal.timeout(limits.requestMs);
    const signal = this.budget.signal ? AbortSignal.any([timeout, this.budget.signal]) : timeout;
    let at = href;
    for (let hop = 0; ; hop += 1) {
      if (!isPublicHttps(at)) throw new Unread(`${at} is not a public https address`);
      if (!this.origins.has(new URL(at).origin)) throw new Unread(`${new URL(at).host} is another host, --allow-host allows it`);
      this.budget.check();
      this.budget.requests += 1;
      const response = await this.fetcher(at, { redirect: 'manual', credentials: 'omit', signal, headers });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location || !URL.canParse(location, at)) throw new Unread('it redirects to no valid address');
      if (hop >= limits.redirects) throw new Unread(`it redirects more than ${limits.redirects} times`);
      at = new URL(location, at).href;
    }
  }

  // Gives { bytes, status, headers }, or null when the store says that it does not have the object.
  // Amazon S3 answers 403 for a missing object to a reader that may not list. The tool cannot tell the two apart, so a
  // 403 is a read that failed.
  async request(href, { headers = {}, limit }) {
    const { limits } = this.budget;
    for (let left = limits.tries - 1; ; left -= 1) {
      try {
        const response = await this.#once(href, headers);
        if (response.status === 404 || response.status === 410) {
          await response.body?.cancel();
          return null;
        }
        if (response.status === 416 && headers.range) {
          await response.body?.cancel();
          return { status: 416 };
        }
        if (response.status !== 200 && !(response.status === 206 && headers.range)) {
          await response.body?.cancel();
          const error = new Unread(`HTTP ${response.status}${response.status === 403 ? ', which some stores also answer for an object they do not have' : ''}`);
          error.status = response.status;
          error.retry = response.status >= 500 || response.status === 429;
          throw error;
        }
        return { bytes: await collect(response, limit, this.budget), status: response.status, headers: response.headers };
      } catch (e) {
        this.budget.signal?.throwIfAborted();
        if (e instanceof Stopped || e instanceof TooLarge) throw e;
        const known = e instanceof Unread;
        if ((known && !e.retry) || left <= 0) throw known ? e : new Unread(`no answer, ${e.cause?.code ?? e.name}`);
        await this.budget.wait(limits.waitMs);
      }
    }
  }

  // A host that makes each answer anew can give the time of the answer. That is no upload time, and it would always be new.
  #keepUpload(path, { headers }) {
    const [uploaded, answered] = ['last-modified', 'date'].map((name) => Date.parse(headers?.get(name) ?? ''));
    if (!this.uploads.has(path) && !Number.isNaN(uploaded) && !(uploaded >= answered)) this.uploads.set(path, uploaded);
  }

  async get(path, limit = this.budget.limits.jsonBytes) {
    const answer = await this.request(new URL(path, this.base).href, { limit });
    if (answer === null) return null;
    this.#keepUpload(path, answer);
    return answer.bytes;
  }

  // The last bytes of an object and its size. whole says that the bytes are the complete object.
  async tail(path, count) {
    const answer = await this.request(new URL(path, this.base).href, {
      headers: { range: `bytes=-${count}` }, limit: this.budget.limits.dataBytes,
    });
    if (answer === null) return null;
    this.#keepUpload(path, answer);
    const all = (bytes) => ({ bytes, size: bytes.length, whole: true });
    const range = answer.status === 206 && /^bytes (\d+)-(\d+)\/(\d+)$/.exec(answer.headers.get('content-range') ?? '');
    if (range) {
      const [first, last, size] = range.slice(1).map(Number);
      if (last === size - 1 && last - first + 1 === answer.bytes.length) return { bytes: answer.bytes, size, whole: first === 0 };
    }
    // 416 is the answer for an empty object. Any other answer here comes from a host that does not do ranges well.
    if (answer.status !== 416) this.ignoresRange = true;
    if (answer.status === 200) return all(answer.bytes);
    // Without a good Content-Range the size is not known, and the whole object gives it.
    const bytes = await this.get(path, this.budget.limits.dataBytes);
    return bytes && all(bytes);
  }
}
