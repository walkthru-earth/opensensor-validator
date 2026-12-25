// Joins the pinned files of stac-opensensor and the pinned STAC schemas to the functions the checks use.
// It takes them as arguments, so a web page can load them in its own way. src/node/spec.mjs loads them from vendor/.
import Ajv from 'ajv';
import addFormats from 'ajv-formats';

const CORE = {
  Catalog: 'https://schemas.stacspec.org/v1.1.0/catalog-spec/json-schema/catalog.json',
  Collection: 'https://schemas.stacspec.org/v1.1.0/collection-spec/json-schema/collection.json',
  Feature: 'https://schemas.stacspec.org/v1.1.0/item-spec/json-schema/item.json',
};

export const makeSpec = ({ pin, checks, canonical, portolan, schemas }) => {
  const ajvOf = (allErrors) => {
    const ajv = new Ajv({ allErrors, strict: false, logger: false });
    addFormats(ajv);
    for (const [url, schema] of schemas) ajv.addSchema(schema, url);
    return ajv;
  };
  const full = ajvOf(true);
  // Ajv copies its list of errors again and again, so a large document with very many faults would take minutes. This one
  // stops at the first fault. It is made only when it is needed.
  let quick;
  const registries = checks.loadRegistries();
  // The two schemas of the profile itself are checked by validateDocument.
  const own = new Set(['schema.json', 'profile.json'].map((name) => `${pin.published}${name}`));

  const run = (url, doc, large) => {
    if (large) quick ??= ajvOf(false);
    const validate = (large ? quick : full).getSchema(url);
    if (validate(doc)) return [];
    const texts = validate.errors.map((e) => `${e.instancePath || '(root)'} ${e.message}`);
    return [`${url} ${[...new Set(texts)].slice(0, 6).join(', ')}`];
  };
  return {
    pin: { repository: pin.repository, commit: pin.commit },
    registries,
    columns: registries.columnRegistry.columns,
    accessOf: portolan.accessOf,
    markdownErrors: portolan.markdownErrors,
    canonical,
    // STAC 1.1.0 core and every pinned extension. unknown lists the extensions no pin covers. large asks for the first
    // fault of each schema only.
    stac: (doc, large = false) => {
      // Each one once, since a document can name the same extension any number of times.
      const named = Array.isArray(doc.stac_extensions) ? [...new Set(doc.stac_extensions)].filter((u) => typeof u === 'string' && !own.has(u)) : [];
      const unknown = named.filter((url) => !Object.hasOwn(pin.schemas, url));
      const errors = [CORE[doc.type], ...named.filter((url) => Object.hasOwn(pin.schemas, url))].flatMap((url) => run(url, doc, large));
      return { errors, unknown };
    },
    // The single document rules of the profile, by the code of stac-opensensor.
    profile: (file, doc) => {
      try {
        return checks.validateDocument(file, doc, registries).errors;
      } catch (e) {
        return [`the profile check stopped on this document, ${e.message}`];
      }
    },
    // The columns of a Collection are those of its template, so the template check holds for them too.
    columnErrors: (doc) => checks.templateColumnErrors(doc, registries.columnRegistry),
    footer: (doc) => checks.footerErrors(doc, registries.columnRegistry),
    geoKey: (doc) => checks.geoKeyErrors(doc),
  };
};
