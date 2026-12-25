# Agent map for opensensor-validator

A command and a library that check an OpenSensor store. Read [README.md](README.md) first, then [RULES.md](RULES.md).

| Path | What |
| --- | --- |
| `spec.json` | The only pin of stac-opensensor and of the STAC schemas, each file with its SHA-256 |
| `vendor/` | Those files, byte for byte. Never edit them. `npm run vendor -- --check` compares them |
| `src/core/rules.mjs` | The rule table. `npm run rules` writes RULES.md from it |
| `src/core/validate.mjs` | The entry points, the options and the root Catalog |
| `src/core/thing.mjs` | One Thing, its Catalogs, its files and the files against each other |
| `src/core/file.mjs` | One data file and its File Item, footer first, then rows |
| `src/core/pages.mjs` | The guard before hyparquet, for every size and count a file claims, and the LZ4 decoder |
| `src/core/parquet.mjs` | Footer and rows through hyparquet |
| `src/core/http.mjs`, `src/core/listing.mjs` | Web reads with limits, and the anonymous S3 listing |
| `src/core/report.mjs` | Findings, the report, the text output |
| `src/node/` | The local folder and the loader of `vendor/` |
| `schema/report.schema.json` | The contract of the JSON report |
| `test/rules.test.mjs` | One broken store per case, with the exact rules it must give |
| `test/http.test.mjs` | The web side, with the store of `test/web.mjs` that stands in for fetch |
| `test/guards.test.mjs` | Hostile documents, listings, files, folders and options |
| `test/fixtures/` | Four real files of two boards, see its README.md |

## Rules

- Never write a second version of a check that stac-opensensor has. Call the vendored code. A new rule here joins
  documents with files, or files with each other.
- A severity follows the source. A MUST is an error. A thing the profile allows is a warning or an info. Read the source
  before you add a rule, and name it in the table.
- A rule id keeps its meaning for ever and is never used again. New rules get the next number of their group.
- Every rule needs a test case, and the test fails without one. A case compares the exact set of rules.
- `src/core/` imports nothing of Node.
- Everything in a store is hostile. Text goes through `clean`, links are never followed freely, and reads have a limit.
- Never report a store as bad because a read failed or a limit was met, and never pass something that was not checked.
  Both are rules of `INCOMPLETE` in the rule table, with the result `incomplete`.
- Run every check on a document inside `attempt`, so a throw is a finding on that document and hides nothing else.
- Put a value of a document into a message with `show`, never in a bare template string. It can throw there.
- hyparquet trusts the counts in a file. A new codec or encoding needs its check in `src/core/pages.mjs` first.
- Read columns with `readColumn` of hyparquet and never with `parquetReadObjects`. That one can drop a promise, and when
  it fails the process ends without a report.
- The time limit of a run cannot stop work that does not wait for a read. So a check whose time grows with the square of
  its input needs a limit on the input.
- A new option is documented in README.md. An unknown one is refused.
- A caller can change a severity but never switch a rule off, and the report always names the change.
- The tool never writes to a store.
- The spec moves with `npm run vendor -- --commit <40 hex>`. opensensor-registry pins the same commit in its own
  `spec.json`, so move both together. Never use the schemas published on github.io for the profile.
- Dependencies have exact versions and a lock file. Few is better than many.
- Update README.md, RULES.md and this file in the same change.
- No keys, no signed URLs and no email addresses. Plain short English with no long dashes. Say what was not tested.

## Before a commit

```bash
npm test
node bin/cli.mjs --mode deep test/fixtures/store
```
