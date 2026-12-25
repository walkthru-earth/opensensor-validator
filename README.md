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

It needs Node 24 and nothing else. There is no service, no account and no key.
The tests run on Node 22 and 24 for every pull request. Only Node 24 is supported.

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

Board files are small, about 7 to 14 kB, and more than half of that is the footer. So header mode saves only about a
third of the bytes on such a store. It saves much more on larger files. Use deep mode for a daily check, and header mode with `--max-files` for a quick look, such as in a
pull request.

## Exit code and report

| Code | Result | Meaning |
| --- | --- | --- |
| 0 | `pass` | No rule with severity error found a fault |
| 1 | `fail` | At least one rule with severity error found a fault |
| 2 | `incomplete`, or a message | A wrong option, a target that cannot be read, a failed read or a limit, and no fault found |

A fault wins over a failed read, so a run with both gives 1. `complete` in the report still says that something is missing.

`--json` prints the report and `--output <file>` writes it. Its schema is
[schema/report.schema.json](schema/report.schema.json).

## Change a severity

A caller can give a rule another severity, up or down. No rule can be switched off, so its findings stay in the report.

```bash
node bin/cli.mjs --severity OST-FIL-001=warning path/to/store
```

`severity_changes` in the report names each changed rule with its default, also when it has no finding.
`OST-CRL-001` and `OST-CRL-002` cannot change, since they say that the run is not complete.

## How it finds the files

- In a local folder it reads every file.
- On the web it follows the links, from the root to the Collection, the year Catalog, the month Catalog and the File Item.
- The Collection names its S3 store in `partition:glob` and `storage:schemes`. When that is the place it was read from,
  the tool also asks for an anonymous listing. Only a listing shows a file that no Catalog links. `--no-list` turns it off.
- Without a listing the report has `OST-CRL-004`. `OST-LNK-005` then warns when the month Catalogs look stale.

## Safety

- It reads https only, with no cookies and no credentials.
- It reads the host of the target, and a host that a child link of the root Catalog names. No other link leads to a new
  host. A redirect to another host is refused unless `--allow-host` names it.
- A literal IP address, `localhost` and names under `.local` or `.internal` are refused. The tool does not look at the
  address that a public name resolves to, so do not run it on hostile links inside a network that trusts it.
- Each read and the run have limits on size, time and redirects.
- Text of a store is cleaned of control characters before it is printed.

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

`validate` throws `EntryError` when the target cannot be read at all. `src/core/` imports nothing of Node, so a web page
can use it later. The page must give it the vendored spec files, since those read their JSON with `node:fs`. That page
is not built and the code has not run in a browser.

## Licence

CC-BY-4.0, Walkthru.Earth. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists the parts that are not ours.
