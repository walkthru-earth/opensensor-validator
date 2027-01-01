// A store in a local folder, with the same calls as HttpStore. A symbolic link inside the folder is never followed, since
// it can point at any file of the machine and the report would show a part of it. Only regular files are opened.
import { constants, realpathSync, statSync } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { NotAFile, TooLarge, Unread } from '../core/http.mjs';

const MISSING = new Set(['ENOENT', 'ENOTDIR']);

export class LocalStore {
  // The time of a file here is that of its copy, so no upload time is known.
  uploads = new Map();

  // The folder the caller names can be a link itself. root is where it really is, and links count from there.
  constructor(folder, { budget, prefix = '', root = realpathSync(resolve(folder)) }) {
    Object.assign(this, { folder: prefix === '' ? root : folder, root, budget, prefix, local: true, ignoresRange: false, links: [] });
    if (prefix === '' && !statSync(root).isDirectory()) throw new Error('it is not a folder');
  }

  child(folder) { return new LocalStore(this.#at(folder), { budget: this.budget, prefix: this.prefix + folder, root: this.root }); }

  label(path) { return this.prefix + path; }

  #at(path) {
    const at = resolve(this.folder, path);
    if (at !== this.root && !at.startsWith(this.root + sep)) throw new NotAFile('the path leaves the store');
    return at;
  }

  // The facts of a file, or null when it is missing. Every folder on the way is looked at, not only the last name.
  async #facts(at) {
    let here = this.root;
    let facts;
    for (const part of at.slice(this.root.length).split(sep).filter(Boolean)) {
      here = join(here, part);
      facts = await lstat(here);
      if (facts.isSymbolicLink()) throw new NotAFile('it is behind a symbolic link, which is not followed');
    }
    return facts;
  }

  async #read(path, limit, count) {
    this.budget.check();
    const at = this.#at(path);
    let file;
    try {
      const facts = await this.#facts(at);
      if (!facts || facts.isDirectory()) return null;
      if (!facts.isFile()) throw new NotAFile('it is not a regular file');
      file = await open(at, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      const { size } = await file.stat();
      const length = Math.min(size, count ?? size);
      if (length > limit) throw new TooLarge(`it is larger than ${limit} bytes`);
      const bytes = new Uint8Array(length);
      let done = 0;
      while (done < length) {
        const { bytesRead } = await file.read(bytes, done, length - done, size - length + done);
        if (bytesRead === 0) break;
        done += bytesRead;
      }
      this.budget.requests += 1;
      this.budget.bytes += done;
      return { bytes: bytes.subarray(0, done), size, whole: length === size };
    } catch (e) {
      if (MISSING.has(e.code)) return null;
      throw e.code ? new Unread(e.code) : e;
    } finally {
      await file?.close();
    }
  }

  async get(path, limit = this.budget.limits.jsonBytes) { return (await this.#read(path, limit))?.bytes ?? null; }

  async tail(path, count) { return this.#read(path, this.budget.limits.dataBytes, count); }

  async #entries(folder) {
    try {
      return await readdir(folder, { withFileTypes: true });
    } catch (e) {
      throw new Unread(e.code ?? e.name);
    }
  }

  // Every file below this folder, as path to size. links gets what is a symbolic link or a special file.
  async list() {
    const found = new Map();
    const walk = async (folder, prefix) => {
      this.budget.check();
      for (const entry of await this.#entries(folder)) {
        const path = prefix + entry.name;
        if (entry.name === '.DS_Store' && entry.isFile()) continue;
        if (entry.isDirectory()) await walk(join(folder, entry.name), `${path}/`);
        else {
          if (!entry.isFile()) this.links.push(path);
          // A linked file still counts as present, so that it is not reported as missing too.
          if (entry.isFile() || /\.[a-z]+$/.test(path)) found.set(path, undefined);
        }
      }
    };
    // A child folder can be a link itself. Its Collection read has said so.
    if (this.folder === this.root || await this.#facts(this.folder)) await walk(this.folder, '');
    return found;
  }

  async things() {
    const entries = await this.#entries(this.folder);
    // Each link of this folder, also one that is no Thing, as list does below it.
    for (const entry of entries) if (entry.isSymbolicLink()) this.links.push(entry.name);
    return entries.filter((e) => e.name.startsWith('thing=') && e.isDirectory()).map((e) => e.name);
  }
}
