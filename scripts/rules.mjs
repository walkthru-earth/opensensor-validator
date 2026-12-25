#!/usr/bin/env node
// Writes RULES.md from the table in src/core/rules.mjs. A test fails when the file is old.
//   npm run rules
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INCOMPLETE, RULES } from '../src/core/rules.mjs';

const GROUPS = {
  CRL: 'The run itself', DOC: 'Any STAC document', CAT: 'Root, year and month Catalogs', COL: 'Thing Collections', LNK: 'Links',
  FIL: 'Files beside a Catalog or Collection', NAM: 'Names and folders', PAR: 'Pairs of data file and File Item', ITM: 'File Items',
  PQT: 'The Parquet footer', ROW: 'Rows', SER: 'The files of a Thing against each other',
};
export const rulesText = () => {
  const lines = [
    '# Rules', '',
    '`npm run rules` writes this file from `src/core/rules.mjs`. Do not edit it by hand.', '',
    'Mode is the cheapest mode that runs the rule. `json` reads the STAC documents, `header` adds the footer of each',
    'Parquet file and `deep` adds the rows. A rule with a star also needs a listing, so a local folder or a store that',
    'answers an anonymous S3 listing.', '',
    'PROFILE.md is the profile of [stac-opensensor](https://github.com/walkthru-earth/stac-opensensor) at the commit in',
    '`spec.json`. A firmware source is a file of opensensor-space-firmware.', '',
    'The severity is the default. A caller can change it for a run, and the report then says so.', '',
    'An error is a MUST of its source that does not hold. A warning needs a person to look. An info is a fact to know.',
    `${[...INCOMPLETE].slice(0, -1).map((id) => `\`${id}\``).join(', ')} and \`${[...INCOMPLETE].at(-1)}\``,
    'say that the tool could not see everything. On their own they give the result `incomplete`, and their severity cannot change.', '',
  ];
  for (const [group, title] of Object.entries(GROUPS)) {
    const mine = [...RULES.values()].filter((r) => r.id.split('-')[1] === group);
    lines.push(`## ${title}`, '', '| Rule | Severity | Mode | What it says | Source |', '| --- | --- | --- | --- | --- |');
    for (const r of mine) lines.push(`| ${r.id} | ${r.severity} | ${r.mode}${r.listing ? ' \\*' : ''} | ${r.title} | ${r.source} |`);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
};
if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(new URL('../RULES.md', import.meta.url), rulesText());
