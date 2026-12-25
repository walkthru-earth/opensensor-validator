// Loads the pinned spec from vendor/. scripts/vendor.mjs fills and checks that folder.
import { readFileSync } from 'node:fs';
import * as canonical from '../../vendor/stac-opensensor/scripts/canonical.mjs';
import * as checks from '../../vendor/stac-opensensor/scripts/checks.mjs';
import * as portolan from '../../vendor/stac-opensensor/scripts/portolan.mjs';
import { makeSpec } from '../core/spec.mjs';

const read = (path) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'));

export const loadSpec = () => {
  const pin = read('spec.json');
  const schemas = Object.keys(pin.schemas).map((url) => [url, read(`vendor/schemas/${url.slice('https://'.length)}`)]);
  const profile = ['schema.json', 'profile.json', 'footer.json'].map((name) => [`${pin.published}${name}`, read(`vendor/stac-opensensor/json-schema/${name}`)]);
  return makeSpec({ pin, checks, canonical, portolan, schemas, profile });
};
