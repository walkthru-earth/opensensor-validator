// The library for Node. validate takes a local path or an https URL and gives the report.
//   import { validate, exitCodeOf } from '<this package>';
//   const report = await validate('https://example.org/store/', { mode: 'header' });
import { statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { EntryError, validateFolder, validateUrl } from './core/validate.mjs';
import { LocalStore } from './node/local.mjs';
import { loadSpec } from './node/spec.mjs';

export { EntryError, LIMITS, MODES, RULES, TOOL, exitCodeOf, textOf } from './core/validate.mjs';
export { loadSpec } from './node/spec.mjs';

let spec;
export const validate = async (target, options = {}) => {
  spec ??= loadSpec();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return validateUrl(target, spec, options);
  const path = resolve(target);
  if (!statSync(path, { throwIfNoEntry: false })) throw new EntryError(`${target} does not exist`);
  return validateFolder(path.split(sep).join('/'), spec, (folder, budget) => {
    try {
      return new LocalStore(folder, { budget });
    } catch {
      throw new EntryError(`${target} is not in a folder that can be read`);
    }
  }, options);
};
