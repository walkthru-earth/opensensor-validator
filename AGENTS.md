# Agent map for opensensor-validator

A command and a library that check an OpenSensor store. Read [README.md](README.md) first, then [RULES.md](RULES.md).

| Path | What |
| --- | --- |
| `.github/workflows/test.yml` | The tests on Node 22, 24 and 26, for each pull request and each push to main |
| `spec.json` | The only pin of stac-opensensor and of the STAC schemas, each file with its SHA-256 |
| `vendor/` | Those files, byte for byte. Never edit them. `npm run vendor -- --check` compares them |
| `src/core/rules.mjs` | The rule table. `npm run rules` writes RULES.md from it |
| `src/index.mjs` | The public API, as README.md lists it |
| `src/core/validate.mjs` | The entry points, the options and the root Catalog |
| `src/core/thing.mjs` | One Thing, its Catalogs, its files and the files against each other. `newestMonths` is the walk of `maxMonths` |
| `src/core/file.mjs` | One data file and its File Item, footer first, then rows |
| `src/core/pages.mjs` | The guard before hyparquet, for every size and count a file claims, and the LZ4 decoder |
| `src/core/parquet.mjs` | Footer and rows through hyparquet |
| `src/core/http.mjs`, `src/core/listing.mjs` | Web reads with limits, and the anonymous S3 listing |
| `src/core/coming.mjs` | How long a board can still be about to send a File Item or its Collection, by the upload time or the end of a file |
| `src/core/report.mjs` | Findings, the report, the text output. `thingOf` makes the member `thing` from the findings. It is no check |
| `src/core/places.mjs` | The member `places` of the report, where each fixed Thing was. It is no check |
| `src/node/` | The local folder and the loader of `vendor/` |
| `schema/report.schema.json` | The contract of the JSON report |
| `CHANGELOG.md` | What changed for a caller, by version. The first version there is that of `package.json`, below the part `Unreleased` |
| `test/rules.test.mjs` | One broken store per case, with the exact rules it must give |
| `test/leftover.test.mjs` | Folders of the future that hold only what the host writes |
| `test/http.test.mjs` | The web side, with the store of `test/web.mjs` that stands in for fetch |
| `test/guards.test.mjs` | Hostile documents, listings, files, folders and options |
| `test/package.test.mjs` | The files of the npm package, its `exports`, and a run from the packed files alone |
| `test/future.test.mjs` | The rule `OST-NAM-004` and the option `now`. A test with a date after 2026 gives `now`, so that no test needs the real clock |
| `test/gap.test.mjs` | A File Item that is newer than the Collection, on its way or a fault |
| `test/upload.test.mjs` | The upload times of a listing and of an answer, for a board that sends old files and one that stopped |
| `test/mobility.test.mjs` | A Thing that changes between fixed and moving, and a file whose footer and File Item differ |
| `test/placement.test.mjs` | Whether a fixed Thing is indoors or outdoors, with files of v0.2.0 and v0.2.1 side by side |
| `test/listed.test.mjs` | The field `listed` of a finding, with stores that answer 403 for a missing object |
| `test/places.test.mjs` | The member `places`, on a Thing that moves and comes back and on Items that name no usable cell |
| `test/thing.test.mjs` | The options `thing` and `bucket`, a Thing with no Collection yet, and the member `thing` of the report |
| `test/months.test.mjs`, `test/months.mjs` | The option `maxMonths` and the limit of the findings, on a Thing of many months in memory |
| `test/listing.test.mjs` | The memory of a long listing, and links that are newer than the listing |
| `test/version.test.mjs` | Stores of another version of stac-opensensor than the pinned one, where another patch is no fault, and the bytes of the made fixture |
| `scripts/fixtures.mjs` | `npm run fixtures` makes `test/fixtures/store/` from `store-v0.1.0/`, for the version `MADE` in it, which is v0.2.0 |
| `test/fixtures/` | Four real files of two boards at v0.1.0, the store that is made from them, and the reports of v0.1.0 of this tool. See its README.md |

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
- A new version of hyparquet can read a broken footer in another way and give no error. So before that upgrade compare the
  reports of both versions on changed footers and pages, with other values and with other Thrift types. Start from stores that
  pass, also one with a file that has no File Item, and look for each result that gets weaker.
- Read columns with `readColumn` of hyparquet and never with `parquetReadObjects`. That one can drop a promise, and when
  it fails the process ends without a report. Give it an element with no logical type, so that no parser of hyparquet
  makes objects from the values.
- The time limit of a run cannot stop work that does not wait for a read. So a check whose time grows with the square of
  its input needs a limit on the input.
- A new option is documented in README.md. An unknown one is refused.
- The public API in `src/index.mjs` and the `exports` map are a contract with opensensor-registry. Change them together.
  They hold only what README.md documents, and `test/package.test.mjs` pins both lists.
- A caller can change a severity but never switch a rule off, and the report always names the change.
- The tool never writes to a store.
- The spec moves with `npm run vendor -- --commit <40 hex>`, then `npm run fixtures`. For a new version set `published` in
  `spec.json` between the two. The pinned schemas take each patch of their minor version, so there is never a second set of schemas.
  The fixture stays at v0.2.0 when a later patch is pinned, so the whole suite shows that older files pass.
  `known` in `src/core/spec.mjs` takes the fields out of a document of a later patch that the pinned schemas do not know. It moves with a new
  minor version, through `MADE` in `scripts/fixtures.mjs`. opensensor-registry pins the same commit in its own
  `spec.json`, so move both together. Never use the schemas published on github.io for the profile.
- Dependencies have exact versions and a lock file. Few is better than many.
- Update README.md, RULES.md and this file in the same change.
- No keys, no signed URLs and no email addresses. Plain short English with no long dashes. Say what was not tested.

## Before a commit

```bash
npm test
node bin/cli.mjs --mode deep test/fixtures/store
```

## Ecosystem

This repo is one part of OpenSensor. Read this before a change that crosses a repo boundary.

```mermaid
flowchart LR
  FW["opensensor-space-firmware<br/>boards write Parquet and STAC"] --> STORE[("object store<br/>one prefix per Thing")]
  APP["opensensor-space-mobile<br/>setup, sync, upload target"] --> FW
  SPEC["stac-opensensor<br/>the contract"] -.-> FW
  SPEC -.-> VAL
  SPEC -.-> REG
  STORE --> REG["opensensor-registry<br/>one file per Thing, daily Catalog and page"]
  VAL["opensensor-validator<br/>checks a store"] --> REG
  APP -. "registration form" .-> INTAKE["intake Worker<br/>in opensensor-registry"]
  INTAKE --> REG
  AUTH["sveltia-cms-auth<br/>sign in for the CMS form"] --> REG
  REG --> BROWSE["Portolan browser<br/>outside tool, explores the Catalog"]
  REG --> DASH["opensensor-space<br/>analysis and reports"]
```

| Repo | Role | Depends on |
| --- | --- | --- |
| `opensensor-space-firmware` | Boards write `thing=<uuid>/year=/month=/day=/data_HHMM` Parquet, a STAC File Item per file and one Collection per Thing | `stac-opensensor` |
| `opensensor-space-mobile` | Phone app, and a web app that only shows public readings and settings. The phone app sets up a Thing, syncs files, sets the upload target, opens the registration form | firmware wire contract, intake API |
| `stac-opensensor` | The spec, schemas and column list. Always use a pinned commit, the published schema pages can be older | none |
| `opensensor-registry` | `things/<uuid>.yaml` entries, the entry check, the daily build of the Catalog and page, the Sveltia form under `admin/`, the no-account intake under `intake/` | spec, validator, sign in worker |
| `opensensor-validator` | Checks STAC documents, links and Parquet footers of a store. Rules have the prefix `OST-` | spec |
| `sveltia-cms-auth` | Cloudflare Worker for GitHub sign in from the CMS form | none |
| `opensensor-space` | Public site for analysis, reports and blog posts. The dashboard there today is old and will be replaced | registry output |

Rules that hold in every repo.

- Providers are GitHub, the Cloudflare free tier and the object store. Add no other service.
- One scheduled run a day on GitHub runners.
- The spec is the contract. A change that another repo can observe starts there.
- No backward compatibility yet. Change a contract in all its consumers together.
- Each part has one job. The app is for setup, collecting and quick insights, the registry for the list and the checks, the Portolan browser for exploring, and `opensensor-space` for analysis.
- Text for people is in English and Egyptian Arabic, right to left and in the Cairo font, and more languages can be added. The CoreS3 screen stays in English. Machine output, logs and docs for developers stay in English. The plan is `opensensor-registry` issue 27.
- No secret values, no real email addresses and no detail about a weakness of a live service in any repo, issue or pull request.
- Every change is a branch and a pull request. The owner's open tasks are in `opensensor-space-firmware` issue 333.
- No long dashes, colons or semicolons in prose. Plain words.
