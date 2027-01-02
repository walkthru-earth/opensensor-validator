// Joins the pinned files of stac-opensensor and the pinned STAC schemas to the functions the checks use.
// It takes them as arguments, so a web page can load them in its own way. src/node/spec.mjs loads them from vendor/.
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { TooLarge } from './http.mjs';

const CORE = {
  Catalog: 'https://schemas.stacspec.org/v1.1.0/catalog-spec/json-schema/catalog.json',
  Collection: 'https://schemas.stacspec.org/v1.1.0/collection-spec/json-schema/collection.json',
  Feature: 'https://schemas.stacspec.org/v1.1.0/item-spec/json-schema/item.json',
};

// A month Catalog links at most a few thousand files. The checks of a list can take a time that grows with the square of
// its length, and so can a pattern on a text. The limit on the time of a run cannot stop them.
const MAX_ENTRIES = 10_000;
// A document above one of these is checked for the first fault of each schema and not for every one. A Catalog has the
// most values, and nothing but its links.
const MANY_VALUES = { Catalog: 40_000, other: 10_000 };
const MANY_BYTES = { Catalog: Infinity, other: 256 * 1024 };

// A description is free text. No pattern of a schema or of the spec takes longer on it than its length, so only the limit of
// the whole document holds for it. The map holds the same text in other languages.
const FREE = 'description';
const FREE_MAP = 'opensensor:description_i18n';

// Throws when one part of a document is beyond a limit. Says whether the document as a whole is a large one.
export const isLarge = (doc, bytes) => {
  // No recursion, since a document can nest deeper than the stack.
  const left = [[doc]];
  let values = 0;
  while (left.length > 0) {
    const [value, name] = left.pop();
    values += 1;
    if (typeof value === 'string' && name !== FREE && value.length > MAX_ENTRIES) throw new TooLarge(`it has a text of more than ${MAX_ENTRIES} characters`);
    if (value === null || typeof value !== 'object') continue;
    const inner = Object.entries(value);
    if (inner.length > MAX_ENTRIES) throw new TooLarge(`it has ${Array.isArray(value) ? `a list of more than ${MAX_ENTRIES} entries` : `an object of more than ${MAX_ENTRIES} keys`}`);
    for (const [key, one] of inner) left.push([one, name === FREE_MAP ? FREE : key]);
  }
  const kind = doc?.type === 'Catalog' ? 'Catalog' : 'other';
  return values > MANY_VALUES[kind] || bytes > MANY_BYTES[kind];
};

const MAX_YEARS = 9999;
const yearOf = (text) => (typeof text === 'string' ? Number(text.slice(0, 4)) : NaN);

// A patch of the spec changes nothing that an older file says, so each patch of the pinned minor version is checked as the
// pinned one. A document of another minor version breaks the schemas once for each extension that it names, which tells a
// reader nothing. So that version is named in one sentence, and the rest is checked as if it was of the pinned version.
const NUMBER = '(?:0|[1-9]\\d{0,4})';
const VERSION = `(?<minor>${NUMBER}\\.${NUMBER})\\.${NUMBER}`;
const makeVersions = (published) => {
  const [, base, version] = /^(.*\/v)([^/]+)\/$/.exec(published);
  const url = new RegExp(`^${base.replaceAll('.', '\\.')}(?<full>${VERSION})/(?<name>schema|profile)\\.json$`);
  const wanted = ['schema.json', 'profile.json'].map((name) => `${published}${name}`);
  const minorOf = (text) => new RegExp(`^${VERSION}$`).exec(text)?.groups.minor;
  const minor = minorOf(version);
  const said = (sentence, doc) => ({
    doc,
    isFit: false,
    errorsWith: (errors) => [`${sentence}${errors.length > 0 ? `. Checked as v${version} it also has these faults, ${errors.join(', ')}` : ''}`],
  });
  const found = (other, doc) => said(`it is written for stac-opensensor v${other} and this tool checks only v${minor}.x. That alone does not mean that it is broken`, doc);
  const same = (doc) => ({ doc, isFit: true, errorsWith: (errors) => errors });
  return {
    wanted,
    // The document as one of the pinned version, and its errors with a sentence when it is none. isFit is false then. One
    // that names both schemas of the pin or no other version stays as it is, and so does a Catalog, since it has no schema in
    // the profile.
    document: (doc) => {
      const named = Array.isArray(doc.stac_extensions) && doc.type !== 'Catalog' ? doc.stac_extensions : [];
      // What each entry names, as { full, minor, name }, or undefined for another extension.
      const parts = named.map((one) => (typeof one === 'string' ? url.exec(one)?.groups : undefined));
      const others = parts.filter((one) => one !== undefined && one.full !== version);
      if (others.length === 0 || wanted.every((one) => named.includes(one))) return same(doc);
      const pinnedOf = (i) => `${published}${parts[i].name}.json`;
      // Each one once, since it can name the same schema of two versions.
      const all = () => ({ ...doc, stac_extensions: [...new Set(named.map((one, i) => (parts[i] ? pinnedOf(i) : one)))] });
      const other = others.find((one) => one.minor !== minor);
      const versionsOf = (name) => new Set(parts.filter((one) => one?.name === name).map(({ full }) => full));
      const [profiles, schemas] = ['profile', 'schema'].map(versionsOf);
      const patch = others.find(({ full, minor: own }) => own === minor && profiles.has(full) && schemas.has(full))?.full;
      if (patch !== undefined) {
        // One that it names twice stays there twice, which is a fault. A single schema of the pin beside them says nothing more.
        const isSpare = (one, i) => parts[i]?.full === version && named.indexOf(one) === named.lastIndexOf(one);
        const left = named.flatMap((one, i) => (parts[i]?.full === patch ? [pinnedOf(i)] : isSpare(one, i) ? [] : [one]));
        return same({ ...doc, stac_extensions: left });
      }
      if (other) return found(other.full, all());
      // One of the two alone is missed by the schemas, as for the pinned version.
      if (profiles.size === 0 || schemas.size === 0) return same(all());
      return said(`it names profile.json of v${[...profiles][0]} and schema.json of v${[...schemas][0]}, and a document has both of one version`, all());
    },
    // The same for the opensensor key of a data file. Its schema takes any patch of the minor.
    footer: (doc) => {
      const own = typeof doc?.version === 'string' ? minorOf(doc.version) : undefined;
      return own === undefined || own === minor ? same(doc) : found(doc.version, { ...doc, version });
    },
  };
};

// profile is the list of the schemas of the profile, each as [url, schema] like those of schemas.
export const makeSpec = ({ pin, checks, canonical, portolan, schemas, profile: profileSchemas }) => {
  const ajvOf = (allErrors) => {
    const ajv = new Ajv({ allErrors, strict: false, logger: false });
    addFormats(ajv);
    for (const [url, schema] of [...schemas, ...profileSchemas]) ajv.addSchema(schema, url);
    return ajv;
  };
  const full = ajvOf(true);
  // Ajv copies its list of errors again and again, so a large document with very many faults would take minutes. This one
  // stops at the first fault. It is made only when it is needed.
  let made;
  const quick = () => (made ??= ajvOf(false));
  // The code of the spec has an Ajv of its own that lists every fault. So a large document first meets the same schemas
  // here, and goes to that code only when they find nothing.
  const firstFault = (names, doc) => {
    for (const name of names) if (!quick().validate(`${pin.published}${name}`, doc)) return [quick().errorsText()];
    return [];
  };
  const registries = checks.loadRegistries();
  // The two schemas of the profile itself are checked by validateDocument.
  const versions = makeVersions(pin.published);
  const own = new Set(versions.wanted);

  const run = (url, doc, large) => {
    const validate = (large ? quick() : full).getSchema(url);
    if (validate(doc)) return [];
    const texts = validate.errors.map((e) => `${e.instancePath || '(root)'} ${e.message}`);
    return [`${url} ${[...new Set(texts)].slice(0, 6).join(', ')}`];
  };
  const profileErrors = (file, doc, large) => {
    // A Catalog has no schema in the profile.
    const first = large && doc.type !== 'Catalog' ? firstFault(['profile.json', 'schema.json'], doc) : [];
    if (first.length > 0) return first;
    try {
      // The spec makes a link for each year from the start of a Collection to its last update.
      if (yearOf(doc.updated) - yearOf(doc.extent?.temporal?.interval?.[0]?.[0]) > MAX_YEARS) throw new TooLarge(`its extent starts more than ${MAX_YEARS} years before updated`);
      return checks.validateDocument(file, doc, registries).errors;
    } catch (e) {
      if (e instanceof TooLarge) throw e;
      return [`the profile check stopped on this document, ${e.message}`];
    }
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
    stac: (given, large = false) => {
      // profile names another version of the spec, so its schemas are no unknown extension.
      const { doc } = versions.document(given);
      // Each one once, since a document can name the same extension any number of times.
      const named = Array.isArray(doc.stac_extensions) ? [...new Set(doc.stac_extensions)].filter((u) => typeof u === 'string' && !own.has(u)) : [];
      const unknown = named.filter((url) => !Object.hasOwn(pin.schemas, url));
      const errors = [CORE[doc.type], ...named.filter((url) => Object.hasOwn(pin.schemas, url))].flatMap((url) => run(url, doc, large));
      return { errors, unknown };
    },
    // The single document rules of the profile, by the code of stac-opensensor.
    profile: (file, given, large = false) => {
      const { doc, errorsWith } = versions.document(given);
      return errorsWith(profileErrors(file, doc, large));
    },
    // A document of another patch as one of the pinned version, to compare it with one that the code of the spec builds.
    asPinned: (given) => {
      const { doc, isFit } = versions.document(given);
      return isFit ? doc : given;
    },
    // The columns of a Collection are those of its template, so the template check holds for them too.
    columnErrors: (doc) => checks.templateColumnErrors(doc, registries.columnRegistry),
    // bytes is the length of the key as text.
    footer: (given, bytes) => {
      const { doc, errorsWith } = versions.footer(given);
      const first = isLarge(given, bytes) ? firstFault(['footer.json'], doc) : [];
      return errorsWith(first.length > 0 ? first : checks.footerErrors(doc, registries.columnRegistry));
    },
    geoKey: (doc) => checks.geoKeyErrors(doc),
  };
};
