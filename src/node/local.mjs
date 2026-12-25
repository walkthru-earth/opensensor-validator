// A store in a local folder, with the same calls as HttpStore. Links of the file system are not followed.
import { open, readdir, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { TooLarge } from '../core/http.mjs';

export class LocalStore {
  constructor(folder, { budget, prefix = '' }) {
    Object.assign(this, { folder: resolve(folder), budget, prefix, local: true, ignoresRange: false });
  }

  child(folder) { return new LocalStore(this.#at(folder), { budget: this.budget, prefix: this.prefix + folder }); }

  label(path) { return this.prefix + path; }

  #at(path) {
    const at = resolve(this.folder, path);
    if (at !== this.folder && !at.startsWith(this.folder + sep)) throw new Error(`${path} leaves the folder`);
    return at;
  }

  async #read(path, limit, count) {
    this.budget.check();
    let file;
    try {
      file = await open(this.#at(path));
    } catch (e) {
      if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(e.code)) return null;
      throw e;
    }
    try {
      const facts = await file.stat();
      if (!facts.isFile()) return null;
      const { size } = facts;
      const length = Math.min(size, count ?? size);
      if (length > limit) throw new TooLarge(`it is larger than ${limit} bytes`);
      const bytes = new Uint8Array(length);
      let at = 0;
      while (at < length) {
        const { bytesRead } = await file.read(bytes, at, length - at, size - length + at);
        if (bytesRead === 0) break;
        at += bytesRead;
      }
      this.budget.requests += 1;
      this.budget.bytes += at;
      return { bytes: bytes.subarray(0, at), size, whole: length === size };
    } finally {
      await file.close();
    }
  }

  async get(path, limit = this.budget.limits.jsonBytes) { return (await this.#read(path, limit))?.bytes ?? null; }

  async tail(path, count) { return this.#read(path, this.budget.limits.dataBytes, count); }

  // Every file below this folder, as path to size.
  async list() {
    const found = new Map();
    for (const entry of await readdir(this.folder, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || entry.name === '.DS_Store') continue;
      const at = join(entry.parentPath, entry.name);
      found.set(relative(this.folder, at).split(sep).join('/'), (await stat(at)).size);
    }
    return found;
  }

  async things() {
    return (await readdir(this.folder, { withFileTypes: true })).filter((e) => e.isDirectory() && e.name.startsWith('thing=')).map((e) => e.name);
  }
}
