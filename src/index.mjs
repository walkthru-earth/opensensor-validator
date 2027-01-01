// The library for Node. validate takes a local path or an https URL and gives the report.
//   import { validate, exitCodeOf } from '<this package>';
//   const report = await validate('https://example.org/store/', { mode: 'header' });
import { statSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { EntryError, validateFolder, validateUrl } from './core/validate.mjs';
import { LocalStore } from './node/local.mjs';
import { loadSpec } from './node/spec.mjs';

export { EntryError, LIMITS, MODES, RULES, TOOL, exitCodeOf, textOf } from './core/validate.mjs';

let spec;
export const validate = async (target, options = {}) => {
  // An empty text would mean the current folder, such as from a variable that is not set.
  if (typeof target !== 'string' || target === '') throw new EntryError('the target is a folder or an https URL, as text');
  spec ??= loadSpec();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return validateUrl(target, spec, options);
  let path = resolve(target);
  let facts;
  try {
    facts = statSync(path, { throwIfNoEntry: false });
    // With the option thing the Collection can be missing, and its path still names the folder.
    if (!facts && options?.thing === true && basename(path) === 'collection.json') {
      path = dirname(path);
      facts = statSync(path, { throwIfNoEntry: false });
    }
  } catch (e) {
    throw new EntryError(`the target could not be read, ${e.code}`);
  }
  if (!facts) throw new EntryError(`${target} does not exist`);
  return validateFolder(path.split(sep).join('/'), spec, (folder, budget) => {
    try {
      return new LocalStore(folder, { budget });
    } catch {
      throw new EntryError(`${target} is not in a folder that can be read`);
    }
  }, options);
};
