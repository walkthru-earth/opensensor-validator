#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { EntryError, RULES, TOOL, exitCodeOf, textOf, validate } from '../src/index.mjs';
import { loadSpec } from '../src/node/spec.mjs';

const usage = `usage: ${TOOL.name} [options] <folder or https URL>

The target is a store, a Thing folder, or its catalog.json or collection.json.

  --mode <mode>        json reads the STAC documents, header adds each Parquet footer,
                       deep adds the rows and the checksum. The default is header
  --json               print the JSON report
  --output <file>      write the JSON report to a file too
  --all                print every finding, not three of each rule
  --max-files <n>      check only the newest n files of each Thing. The report
                       then says that it is partial
  --max-months <n>     check only the newest n months of each Thing, and read
                       nothing of the older ones. The report is then partial too
  --thing              the target is the folder of one Thing, whose Collection can
                       still be missing. The report then says in the member
                       thing how its files are
  --bucket <url>       with --thing, the address of the bucket that holds the
                       folder, to list it while no Collection names the bucket
  --now <time>         the time of the run in UTC, such as 2026-12-26T12:00:00Z. Files
                       that start more than one day after it are reported. The
                       default is the clock
  --severity <r=s>     give a rule another severity, such as OST-FIL-001=warning,
                       can be given again. A rule cannot be switched off
  --no-list            do not ask the store for a listing
  --allow-host <host>  also follow a redirect to this host, can be given again
  --concurrency <n>    reads at the same time, 8 by default
  --timeout <s>        limit of one read in seconds, 20 by default
  --max-seconds <s>    limit of the run in seconds, 900 by default
  --max-bytes <n>      limit of the bytes read, 1 GiB by default
  --rules              print the rules
  --version            print the version and the commit of the profile

The exit code is 0 for a pass, 1 for an error in the store, and 2 for a wrong
option, a store that could not be read in full, or a store with nothing in it.
`;

const main = async () => {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        mode: { type: 'string' }, json: { type: 'boolean' }, output: { type: 'string' }, all: { type: 'boolean' },
        'max-files': { type: 'string' }, 'max-months': { type: 'string' }, now: { type: 'string' }, thing: { type: 'boolean' }, bucket: { type: 'string' }, 'no-list': { type: 'boolean' }, severity: { type: 'string', multiple: true }, 'allow-host': { type: 'string', multiple: true },
        concurrency: { type: 'string' }, timeout: { type: 'string' }, 'max-seconds': { type: 'string' }, 'max-bytes': { type: 'string' },
        rules: { type: 'boolean' }, version: { type: 'boolean' }, help: { type: 'boolean' },
      },
    }));
  } catch (e) {
    throw new EntryError(e.message);
  }
  if (values.help) return [usage, 0];
  if (values.version) return [`${TOOL.name} ${TOOL.version}, stac-opensensor ${loadSpec().pin.commit}\n`, 0];
  if (values.rules) return [`${[...RULES.values()].map((r) => `${r.id} ${r.severity} ${r.mode} ${r.title}`).join('\n')}\n`, 0];
  if (positionals.length !== 1) throw new EntryError('give one folder or one https URL');
  const number = (name, factor = 1) => {
    if (values[name] === undefined) return undefined;
    if (!/^[1-9][0-9]{0,12}$/.test(values[name])) throw new EntryError(`--${name} is a whole number above 0`);
    return Number(values[name]) * factor;
  };
  const severity = {};
  for (const given of values.severity ?? []) {
    const [, id, level] = /^([^=]+)=([^=]+)$/.exec(given) ?? [];
    if (!id) throw new EntryError('--severity takes a rule and a severity, such as OST-FIL-001=warning');
    if (Object.hasOwn(severity, id)) throw new EntryError(`--severity names ${id} twice`);
    severity[id] = level;
  }
  const limits = {
    concurrency: number('concurrency'), requestMs: number('timeout', 1000), totalMs: number('max-seconds', 1000), totalBytes: number('max-bytes'),
  };
  const report = await validate(positionals[0], {
    mode: values.mode,
    severity,
    list: !values['no-list'],
    maxFiles: number('max-files'),
    maxMonths: number('max-months'),
    now: values.now,
    thing: values.thing,
    bucket: values.bucket,
    allowHosts: values['allow-host'],
    limits: Object.fromEntries(Object.entries(limits).filter(([, value]) => value !== undefined)),
  });
  // Only when it is asked for, since the JSON of a large report takes a lot of memory.
  const json = values.json || values.output ? `${JSON.stringify(report, null, 2)}\n` : undefined;
  const shown = values.json ? json : textOf(report, { all: values.all });
  if (values.output) {
    try {
      writeFileSync(values.output, json);
    } catch (e) {
      // The run can have taken minutes, so its result is still printed.
      process.stderr.write(`the report could not be written to ${values.output}, ${e.code ?? e.message}\n`);
      return [shown, 2];
    }
  }
  return [shown, exitCodeOf(report)];
};

try {
  const [text, code] = await main();
  process.stdout.write(text);
  process.exitCode = code;
} catch (e) {
  // Anything else is a fault of the tool, and the store is not known to be good or bad.
  process.stderr.write(e instanceof EntryError ? `${e.message}\nuse --help for the options\n` : `${e.stack}\n`);
  process.exitCode = 2;
}
