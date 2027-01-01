// Collects findings and gives the report. Text of a store is hostile, so control characters never reach the output.
import { INCOMPLETE, PARTIAL, PREFIX, RULES, SEVERITIES } from './rules.mjs';

const MAX_TEXT = 600;
// The findings of one rule and one kind of document that a report holds. The others are counted.
const MAX_FINDINGS = 1000;
// Above that limit the first finding of a Thing is still held, at most so many for each rule and kind. A store can have
// any number of Things, so without this the report has no limit.
const MAX_FIRSTS = 1000;
// What the catalog host writes, by its path in the folder of a Thing or of the store. PROFILE.md has the table.
const HOST = /^(catalog\.json|items\.parquet|year=\d{4}\/(month=\d{2}\/)?(catalog\.json|README\.md|AGENTS\.md))$/;
// The folder of a Thing. A label can have folders before it, for a Thing below the root, or the address of another host. The
// first folder with such a name counts, since what is below it can be any name that the owner of that Thing gave a file.
// A path in a run on one Thing alone does not have it, and neither does a root document. All paths without it count as one.
const THING = /^(?:.*?\/)??thing=[0-9a-f-]{36}\//;
// What tells nothing about the data files and the File Items of a Thing when it was not read, and the Catalogs, which lead to
// them when there is no listing.
const NO_FILES = /^(?:collection\.json|items\.parquet|(?:year=\d{4}\/(?:month=\d{2}\/)?)?(?:README|AGENTS)\.md)$/;
const CATALOG = /^year=\d{4}\/(?:month=\d{2}\/)?catalog\.json$/;
// C0 and C1 controls, line separators and the marks that change the text direction.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g;
export const clean = (value) => {
  const text = String(value).replace(UNSAFE, ' ');
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)} ...` : text;
};
// A value of a document inside a message. Anything can be there, also an object that throws when it becomes text.
export const show = (value, most = 80) => {
  let text;
  try {
    text = typeof value === 'object' && value !== null ? JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? String(v) : v)) : String(value);
  } catch {
    text = 'a value that cannot be shown';
  }
  return clean(text.length > most ? `${text.slice(0, most)}...` : text);
};
// Reads the severity option, { 'OST-FIL-001': 'warning' }. A rule can go up or down, and never off.
// The rules of an incomplete run stay as they are, since a change of them could hide that something was not read.
export const severitiesOf = (option = {}) => {
  if (option === null || typeof option !== 'object' || Array.isArray(option)) throw new Error('severity is an object of rule ids');
  const changes = new Map();
  for (const [id, severity] of Object.entries(option)) {
    const rule = RULES.get(id);
    if (!rule) throw new Error(`${clean(id)} is not a rule`);
    if (!SEVERITIES.includes(severity)) throw new Error(`the severity of ${id} is one of ${SEVERITIES.join(', ')}`);
    if (INCOMPLETE.has(id)) throw new Error(`the severity of ${id} cannot change`);
    if (severity !== rule.severity) changes.set(id, severity);
  }
  return changes;
};

const plain = (value) => {
  if (value === undefined) return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean' || value === null) return value;
  return show(value, MAX_TEXT);
};

export class Report {
  #findings = [];

  // The findings that can get listed false, each with its isUnlisted.
  #unlisted = new Map();

  // The findings whose text is known at the end of the run only, each with the function that gives it.
  #texts = new Map();

  // The paths of each rule, also those of the findings that are left out, so that the count is right.
  #seen = new Map();

  #severities;

  // severities maps a rule id to the severity the caller gave it, checked by severitiesOf.
  constructor(severities = new Map()) { this.#severities = severities; }

  // The labels of the thumbnails, which only their Collections name.
  pictures = new Set();

  // For each rule and kind of document how many findings are held, how many are left out, and the Things that have one.
  #kinds = new Map();

  // The kind of a document, so that very many findings about one kind never hide one about another. host is what the
  // catalog host writes. board is all else, so also a file nobody knows, a finding about a whole Thing and the two guides
  // of the root, whose names are those of a Collection.
  #kindOf(path) {
    if (HOST.test(path.replace(THING, ''))) return 'host';
    return this.pictures.has(path) ? 'thumbnail' : 'board';
  }

  // Whether files that start after the time of the run were left out, since maxFiles or maxMonths asked for the newest ones.
  leftFuture = false;

  counts = { things: 0, catalogs: 0, items: 0, data_files: 0, rows: 0 };

  // One finding per rule and path. The first one stays, so deep mode does not repeat what header mode said.
  // Above MAX_FINDINGS of one rule and kind only the first of a Thing is held, up to MAX_FIRSTS of them, and the others
  // are counted. finish takes every number and the result from the counts.
  // message is the text, or a function that finish asks for it, when a later read can change it.
  // isUnlisted is given for a file that a listing does not have. finish asks it whether that listing was read to the end.
  add(name, path, message, { expected, actual, isUnlisted } = {}) {
    const rule = RULES.get(`${PREFIX}-${name}`);
    if (!rule) throw new Error(`no rule ${name}`);
    if (!this.#seen.has(rule.id)) this.#seen.set(rule.id, new Set());
    const seen = this.#seen.get(rule.id);
    if (seen.has(path)) return;
    seen.add(path);
    if (!this.#kinds.has(rule.id)) this.#kinds.set(rule.id, {});
    const kinds = this.#kinds.get(rule.id);
    const kind = this.#kindOf(path);
    kinds[kind] ??= { held: 0, left: 0, things: new Set() };
    const count = kinds[kind];
    const thing = THING.exec(path)?.[0] ?? '';
    const isFirst = !count.things.has(thing);
    count.things.add(thing);
    if (count.held >= MAX_FINDINGS + (isFirst ? MAX_FIRSTS : 0)) {
      count.left += 1;
      return;
    }
    count.held += 1;
    const finding = {
      rule: rule.id,
      severity: this.#severities.get(rule.id) ?? rule.severity,
      path: clean(path),
      message: typeof message === 'function' ? '' : clean(message),
      ...(expected === undefined ? {} : { expected: plain(expected) }),
      ...(actual === undefined ? {} : { actual: plain(actual) }),
    };
    this.#findings.push(finding);
    if (isUnlisted) this.#unlisted.set(finding, isUnlisted);
    if (typeof message === 'function') this.#texts.set(finding, message);
  }

  // Whether a document has a finding of this rule, also one that is left out.
  has(name, path) { return this.#seen.get(`${PREFIX}-${name}`)?.has(path) ?? false; }

  // The member thing, for a run with the option thing. files has isMissing when the store has no Collection yet, and pairs
  // with each File Item and data file that was checked to the end, or none when the run stopped before that. isListed says
  // whether the whole folder was listed. It goes by the paths of the rules and not by the findings, so a finding that is left
  // out counts too.
  thingOf(store, { isMissing = false, pairs: compared }, isListed) {
    // This finding on the whole Thing says that the comparison of the files stopped.
    const pairs = this.has('CRL-010', store.label('')) ? undefined : compared;
    const bad = new Set();
    const open = new Set();
    for (const [id, paths] of this.#seen) {
      // A link to a file is the word of a Catalog and no fault of the file.
      const into = INCOMPLETE.has(id) ? open : (this.#severities.get(id) ?? RULES.get(id).severity) === 'error' && !id.startsWith(`${PREFIX}-LNK-`) ? bad : undefined;
      if (into) for (const path of paths) into.add(path);
    }
    const isGood = (path) => !bad.has(path) && !open.has(path);
    const facts = (end, read, used) => ({
      read,
      good: (pairs ?? []).filter((pair) => used(pair) && isGood(store.label(`${pair.stem}.${end}`))).length,
      bad: [...bad].filter((path) => path.startsWith(store.label('year=')) && path.endsWith(`.${end}`) && !path.endsWith('/catalog.json')).length,
    });
    const data = facts('parquet', this.counts.data_files, (pair) => pair.facts !== undefined);
    // A File Item speaks of its data file, so it is good only when the two were compared.
    const items = facts('json', this.counts.items, (pair) => pair.isCompared);
    // Whether something that the run was to check was not checked. A pair counts also when no rule names its file, such as a
    // data file whose listed File Item is gone. A dead link of a Catalog is no file.
    const isOpen = (path, isDone) => !bad.has(path) && !(isDone && isGood(path));
    const isLeft = (pair) => !pair.isDeadLink && (isOpen(store.label(`${pair.stem}.parquet`), pair.facts !== undefined) || (pair.hasItem && isOpen(store.label(`${pair.stem}.json`), pair.isCompared)));
    const [limit, nothing] = ['CRL-008', 'CRL-009'].map((name) => `${PREFIX}-${name}`);
    // The limit rule on a Catalog can also say that what belongs to it was not looked for, which a listing does not settle.
    const hidesFiles = (id, path) => !(NO_FILES.test(path) || this.pictures.has(path) || (isListed && id !== limit && CATALOG.test(path)));
    const isUnread = [...this.#seen].some(([id, paths]) => INCOMPLETE.has(id) && id !== nothing && [...paths].some((path) => hidesFiles(id, path)));
    const isGap = pairs === undefined || this.leftFuture || isUnread || pairs.some(isLeft);
    const hasBoth = data.good > 0 && items.good > 0;
    const own = store.label('collection.json');
    return {
      collection: isMissing ? 'missing' : bad.has(own) ? 'fail' : pairs && !open.has(own) ? 'pass' : 'incomplete',
      // With no listing and nothing good nobody knows whether there are files.
      files: data.bad + items.bad > 0 ? 'fault' : isGap || (!isListed && !hasBoth) ? 'gap' : hasBoth ? 'good' : 'none',
      data_files: data,
      items,
    };
  }

  // How many findings are left out, by rule and kind.
  #leftOut(rules) {
    const more = rules.map(({ id }) => [id, Object.entries(this.#kinds.get(id)).filter(([, { left }]) => left > 0).map(([kind, { left }]) => [kind, left])]);
    return Object.fromEntries(more.filter(([, kinds]) => kinds.length > 0).map(([id, kinds]) => [id, Object.fromEntries(kinds)]));
  }

  finish(facts) {
    const order = (f) => SEVERITIES.indexOf(f.severity);
    const text = (a, b) => (a < b ? -1 : Number(a > b));
    const findings = this.#findings.toSorted((a, b) => order(a) - order(b) || text(a.rule, b.rule) || text(a.path, b.path))
      .map((f) => {
        const message = this.#texts.get(f);
        return { ...f, ...(message ? { message: clean(message()) } : {}), ...(this.#unlisted.get(f)?.() ? { listed: false } : {}) };
      });
    const rules = [...this.#seen].map(([id, paths]) => ({ id, severity: this.#severities.get(id) ?? RULES.get(id).severity, total: paths.size }))
      .sort((a, b) => order(a) - order(b) || text(a.id, b.id));
    const count = (severity) => rules.reduce((sum, rule) => sum + (rule.severity === severity ? rule.total : 0), 0);
    const complete = !rules.some(({ id }) => INCOMPLETE.has(id));
    // An unread file is not a fault of the store, so on its own it gives incomplete and not fail.
    const faults = rules.some(({ id, severity }) => severity === 'error' && !INCOMPLETE.has(id));
    return {
      ...facts,
      result: faults ? 'fail' : complete ? 'pass' : 'incomplete',
      complete,
      partial: this.leftFuture || PARTIAL.some((id) => this.#seen.has(id)),
      // Every change of the caller, also of a rule with no finding, so a reader sees what the result rests on.
      severity_changes: Object.fromEntries([...this.#severities].sort(([a], [b]) => text(a, b))
        .map(([id, used]) => [id, { default: RULES.get(id).severity, used }])),
      counts: this.counts,
      summary: { error: count('error'), warning: count('warning'), info: count('info'), by_rule: Object.fromEntries(rules.map(({ id, total }) => [id, total])) },
      findings_left_out: this.#leftOut(rules),
      findings,
    };
  }
}

const MONTHS_ONLY = `${PREFIX}-CRL-012`;
export const exitCodeOf = (report) => ({ pass: 0, fail: 1, incomplete: 2 })[report.result];

const size = (bytes) => (bytes < 1e4 ? `${bytes} bytes` : bytes < 1e6 ? `${(bytes / 1e3).toFixed(1)} kB` : `${(bytes / 1e6).toFixed(2)} MB`);
export const textOf = (report, { all = false, examples = 3 } = {}) => {
  const lines = [];
  for (const [rule, total] of Object.entries(report.summary.by_rule)) {
    const mine = report.findings.filter((f) => f.rule === rule);
    const { title } = RULES.get(rule);
    const change = report.severity_changes[rule];
    lines.push(`${mine[0].severity}${change ? ` (${change.default} by default)` : ''} ${rule} ${title}. ${total} ${total === 1 ? 'finding' : 'findings'}`);
    for (const f of all ? mine : mine.slice(0, examples)) {
      lines.push(`  ${f.path}`);
      lines.push(`    ${f.message}`);
      if (f.expected !== undefined) lines.push(`    expected ${f.expected}`);
      if (f.actual !== undefined) lines.push(`    actual ${f.actual}`);
    }
    if (!all && total > examples) lines.push(`  and ${total - examples} more, use --all`);
    else if (all && total > mine.length) lines.push(`  and ${total - mine.length} more, which the report leaves out`);
  }
  if (lines.length > 0) lines.push('');
  const { counts, summary, transfer } = report;
  lines.push(`${report.target}`);
  lines.push(`mode ${report.mode}, ${counts.things} Things, ${counts.catalogs} Catalogs, ${counts.items} File Items, `
    + `${counts.data_files} data files, ${counts.rows} rows`);
  if (report.thing) {
    const { collection, files, data_files: data, items } = report.thing;
    const of = ({ read, good, bad }) => `${read} read, ${good} good, ${bad} with a fault`;
    lines.push(`Collection ${collection === 'missing' ? 'not there yet' : collection}, files ${files}, data files ${of(data)}, File Items ${of(items)}`);
  }
  lines.push(`${transfer.requests} reads, ${size(transfer.bytes)}, ${(report.duration_ms / 1000).toFixed(1)} s`);
  const changes = Object.entries(report.severity_changes).map(([id, { default: old, used }]) => `${id} from ${old} to ${used}`);
  if (changes.length > 0) lines.push(`severity changed by the caller, ${changes.join(', ')}`);
  const newest = Object.hasOwn(summary.by_rule, MONTHS_ONLY) ? 'months' : 'files';
  const isOld = PARTIAL.some((id) => Object.hasOwn(summary.by_rule, id));
  if (report.partial) lines.push(`PARTIAL, ${isOld ? `only the newest ${newest} were checked` : 'files that start after the time of the run were not checked'}, so the result says nothing about the others`);
  lines.push(`${report.result.toUpperCase()}${report.partial ? ' of a part' : ''}, ${summary.error} errors, ${summary.warning} warnings, ${summary.info} infos`);
  return `${lines.join('\n')}\n`;
};
