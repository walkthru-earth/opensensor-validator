# opensensor-validator

Checks an OpenSensor store. It reads the STAC documents of a store and the headers of its Parquet files, and compares
them with each other and with the OpenSensor profile. It reports each problem with a stable rule id.

An OpenSensor store holds one folder for each Thing, a sensor device. The folder has a STAC Collection, one Parquet
file for each 15 minutes and one STAC File Item beside each file. The rules come from
[stac-opensensor](https://github.com/walkthru-earth/stac-opensensor), at the commit in [spec.json](spec.json).

The idea and the shape follow [rashid](https://github.com/portolan-sdi/rashid), the validator for Portolan catalogs.
This tool does not check all that rashid checks. Run rashid too when you want the full Portolan rules.

The name is a working name. It is in `package.json`, and in the titles of the documents.

## Run it

It needs Node 22 or newer and nothing else. There is no service, no account and no key.
The tests run on Node 22 and 24 for every pull request.

```bash
npm ci --ignore-scripts
node bin/cli.mjs path/to/store
node bin/cli.mjs https://data.source.coop/walkthru-earth/opensensor-space/dev/
```

The target is a store, one Thing folder, or its `catalog.json` or `collection.json`. The tool only reads.

| Mode | Reads | Finds |
| --- | --- | --- |
| `--mode json` | The STAC documents, README.md and AGENTS.md | Broken documents, missing links, missing files, wrong names |
| `--mode header`, the default | Also the footer of each Parquet file, by an HTTP range request | Wrong columns, field ids, types, keys, row counts, times, statistics, and files that do not fit their File Item |
| `--mode deep` | Also every row | A changed byte, wrong rows, wrong means, and any difference from the File Item the profile builds |

[RULES.md](RULES.md) has every rule, its mode and its source. `--help` has every option.

### What header mode cannot see

Header mode never reads a data page and never builds the File Item again. A store with one of these still passes.

- A changed byte in a data page, or rows that are not those the footer describes.
- A wrong `file:checksum`.
- `table:columns` that is removed, empty or lacks a column, and a wrong mean between the smallest and the largest value.
- A file that does not start with `PAR1`, or whose schema counts its columns wrong at the root.
- An extra asset, link or property in a File Item that the profile and the schemas allow.
- Rows out of order, a repeated sequence number, a row out of its window that the footer statistics hide, or a value that
  is set while its sensor is not valid.

Use deep mode when you need to know these. A file with another board template than the Collection gives the info
`OST-PQT-015`. Its columns are compared with the column registry only, in both modes.

Board files are small, about 7 to 14 kB, and more than half of that is the footer. So header mode saves only about a
third of the bytes on such a store. It saves much more on larger files. Use deep mode for a daily check, and header mode
with `--max-files` for a quick look, such as in a pull request.

## Exit code and report

| Code | Result | Meaning |
| --- | --- | --- |
| 0 | `pass` | No rule with severity error found a fault |
| 1 | `fail` | At least one rule with severity error found a fault |
| 2 | `incomplete`, or a message | No fault was found, but the tool could not see everything. Or the call itself was wrong |

These give `incomplete`. None of them can be lowered with `--severity`.

- `OST-CRL-001`, a read failed. HTTP 403 and 429 count as failed reads, except for a listing that is refused. Amazon S3
  also answers 403 for a missing object when a reader may not list the bucket, so a missing file on such a store gives
  `incomplete` and not `fail`.
- `OST-CRL-002` and `OST-CRL-008`, a limit of the tool was met. That says nothing bad about the store.
- `OST-CRL-009`, there was nothing to check, no Thing or a Thing with no data file.
- `OST-CRL-010`, a check stopped on a value it did not expect.
- `OST-CRL-011`, a local folder holds a symbolic link or a special file.

A fault wins, so a run with a fault and a failed read gives 1. `complete` in the report still says that something is missing.

`--max-files` checks only the newest files of each Thing. The report then has `partial: true`, the finding `OST-CRL-003`
and, as text, `PASS of a part`. Look at `partial` before you call a store good.

The report holds at most 1000 findings of one rule. `findings_left_out` says how many more there are of which rule. The
counts in `summary` and the result take in all of them, so use those and not the length of `findings`.

`--json` prints the report and `--output <file>` writes it. Its schema is
[schema/report.schema.json](schema/report.schema.json).

## Change a severity

A caller can give a rule another severity, up or down. No rule can be switched off, so its findings stay in the report.

```bash
node bin/cli.mjs --severity OST-FIL-001=warning path/to/store
```

`severity_changes` in the report names each changed rule with its default, also when it has no finding.
`OST-CRL-001`, `OST-CRL-002`, `OST-CRL-008`, `OST-CRL-009`, `OST-CRL-010` and `OST-CRL-011` cannot change, since they
say that the run is not complete.

## How it finds the files

- In a local folder it reads every file.
- On the web it follows the links, from the root to the Collection, the year Catalog, the month Catalog and the File Item.
- The Collection names its S3 store in `partition:glob` and `storage:schemes`. When that is the place it was read from,
  the tool also asks for an anonymous listing. Only a listing shows a file that no Catalog links. `--no-list` turns it off.
- A store may refuse a listing. HTTP 401, 403, 404, 405, 410 or 501 on the first page of a listing counts as a refusal
  and not as a failed read, although 401, 403, 405 and 501 for any other object is one. The report then has the info
  `OST-CRL-004`, and the run can still pass on what the documents link. A file that no Catalog links stays unseen. So
  look for that info when a pass has to cover every file.
- Without a listing, `OST-LNK-005` warns when the month Catalogs look stale.
- A listing that fails in another way, is refused after its first page or is cut is a failed read, `OST-CRL-001`.

## Safety

- It reads https only, with no cookies and no credentials.
- It reads the host of the target, and a host that a child link of the root Catalog names. No other link leads to a new
  host. A redirect to another host is refused unless `--allow-host` names it.
- Every literal IP address, `localhost`, a name of one part, and names under `.local`, `.lan`, `.internal`, `.home.arpa`
  and the like are refused. **The tool does not look at the address that a public name resolves to.** A public name can
  still lead to a private address, so do not run it on hostile links inside a network that trusts it.
- In a local folder a symbolic link is never followed and only regular files are opened. The folder you name can be a link.
- Each read and the run have limits on size, time and redirects. The sizes inside a Parquet file are compared with its
  bytes and with a limit before anything is allocated. A file of more than 1,000,000 cells, its rows times its columns,
  is not read in deep mode, and neither is one with a page of more than 8 MB. A column statistic of more than 1 kB in the
  footer is refused in header mode too.
- A listing of more than 500,000 names is not used, and the run is `incomplete`.
- A README.md or AGENTS.md of more than 256 kB is not checked. Neither is a document or an `opensensor` key with a list
  or an object of more than 10,000 entries or a text of more than 10,000 characters, one with more than 1000 columns, or a
  Collection whose extent starts more than 9999 years before `updated`. Like every limit of one file they give
  `OST-CRL-008`.
- A very large document is reported with the first fault of each schema and not with every one.
- A document that is not JSON is reported with a position and never with its text.
- Text of a store is cleaned of control characters before it is printed.

## What the tool does not read

The boards write LZ4_RAW pages with PLAIN values. Deep mode reads LZ4_RAW and uncompressed pages, with PLAIN or
dictionary values. Another codec or encoding, a dictionary of BOOLEAN, a DECIMAL and a nested column give `OST-CRL-008`
and so `incomplete`, not a fault. Two columns of one name are a fault, `OST-PQT-001`, since the rows cannot be told apart.

Files of other writers can be good Parquet that deep mode does not read. That alone gives `incomplete` and never
`fail`.

- Pages in SNAPPY, which is the default of DuckDB and pyarrow, and pages in ZSTD or GZIP.
- A BOOLEAN column that pyarrow writes with data pages of version 2, since its values are runs.
- The DELTA and BYTE_STREAM_SPLIT encodings, which DuckDB uses for its Parquet version 2.

To have such a file read, write it with LZ4_RAW or no compression, and with data pages of version 1.

## What a pass proves

- The documents follow the pinned schemas and the profile.
- The files that were read fit their File Items, their Collection and the column registry.
- In deep mode, the bytes have the checksum of the File Item, and the File Item is the one the profile builds from the rows.

## What a pass does not prove

- That a value is true. The tool does not know the air, only the file.
- That the data comes from the named Thing. Nothing in a store is signed.
- That no file is missing. A gap in the file counter gives an info, and a file that was never uploaded leaves no trace
  after the last one.
- That the links to the dictionary and the board template work. Both are on another host and are not fetched. The digest
  of the template in the newest file is compared with the Collection.
- In header mode, anything about the rows. One changed byte in a data page passes there.
- That the thumbnail shows the right map. Only its presence is checked.

## Use it from code

```js
import { exitCodeOf, validate } from 'opensensor-validator';

const report = await validate('https://example.org/store/thing=<uuid>/collection.json', {
  mode: 'header', maxFiles: 96, severity: { 'OST-FIL-001': 'warning' },
});
const faults = report.findings.filter((f) => f.severity === 'error');
```

| Option | Default | Meaning |
| --- | --- | --- |
| `mode` | `'header'` | `'json'`, `'header'` or `'deep'` |
| `list` | `true` | Ask a web store for a listing |
| `maxFiles` | all | Only the newest files of each Thing, and then `partial` is true |
| `severity` | `{}` | Another severity by rule id |
| `allowHosts` | `[]` | Hosts that a redirect may lead to |
| `limits` | `LIMITS` | Any of the limits that `LIMITS` names |
| `signal` | none | An `AbortSignal`. When it fires, `validate` rejects with its reason |
| `fetcher` | `fetch` | A function that is called as `fetcher(url, { redirect, credentials, signal, headers })` and gives a `Response` |

Use `fetcher` for a proxy, a cache or a test. It gets only addresses that passed the rules on hosts. It must not follow a
redirect itself, since the tool would then not see the new host.

`validate` throws `EntryError` when the target cannot be read at all. An option with an unknown name throws it too. `src/core/` imports nothing of Node, so a web page
can use it later. The page must give it the vendored spec files, since those read their JSON with `node:fs`. That page
is not built and the code has not run in a browser.

## Licence

CC-BY-4.0, Walkthru.Earth. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists the parts that are not ours.
