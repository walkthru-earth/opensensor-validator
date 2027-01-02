# opensensor-validator

Checks an OpenSensor store. It reads the STAC documents of a store and the headers of its Parquet files, and compares
them with each other and with the OpenSensor profile. It reports each problem with a stable rule id.

An OpenSensor store holds one folder for each Thing, a sensor device. The folder has a STAC Collection, one Parquet
file for each 15 minutes and one STAC File Item beside each file. The rules come from
[stac-opensensor](https://github.com/walkthru-earth/stac-opensensor), at the commit in [spec.json](spec.json).

It checks one minor version of stac-opensensor, that of `published` in spec.json. For v0.2.1 these are all files of v0.2.x. See
[A store of another version](#a-store-of-another-version).

The idea and the shape follow [rashid](https://github.com/portolan-sdi/rashid), the validator for Portolan catalogs.
This tool does not check all that rashid checks. Run rashid too when you want the full Portolan rules.

The name is a working name. It is in `package.json`, and in the titles of the documents. A caller
imports it by this name, so a new name is a change for each caller too.

## Run it

It needs Node 22 or newer and nothing else. There is no service, no account and no key.
The tests run on Node 22, 24 and 26 for every pull request and every push to main.

```bash
npm ci --ignore-scripts
node bin/cli.mjs path/to/store
node bin/cli.mjs https://data.source.coop/walkthru-earth/opensensor-space/dev/
```

The target is a store, one Thing folder, or its `catalog.json` or `collection.json`. The tool only reads. For a new Thing that
has no Collection yet see [A Thing with no Collection yet](#a-thing-with-no-collection-yet).

| Mode | Reads | Finds |
| --- | --- | --- |
| `--mode json` | The STAC documents, README.md and AGENTS.md | Broken documents, missing links, missing files, wrong names |
| `--mode header`, the default | Also the footer of each Parquet file, by an HTTP range request | Wrong columns, field ids, types, keys, row counts, times, statistics, and files that do not fit their File Item |
| `--mode deep` | Also every row | A changed byte, a page that does not fit its CRC, a column whose pages do not hold the number of values that the footer says, wrong rows, wrong means, and any difference from the File Item the profile builds |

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
- `OST-CRL-008` on `collection.json` also says that the board can still be about to write it, see
  [A board that is still sending](#a-board-that-is-still-sending).
- `OST-CRL-013`, a data file has no File Item yet, and the board can still be about to send it.
- `OST-CRL-009`, there was nothing to check, no Thing or a Thing with no data file.
- `OST-CRL-010`, a check stopped on a value it did not expect.
- `OST-CRL-011`, a local folder holds a symbolic link or a special file.

A fault wins, so a run with a fault and a failed read gives 1. `complete` in the report still says that something is missing.

`--max-files` checks only the newest files of each Thing. The report then has `partial: true`, the finding `OST-CRL-003`
and, as text, `PASS of a part`. Look at `partial` before you call a store good.

`--max-months` checks only the newest months of each Thing, so a run costs the same for a Thing of one year and one of five.
`partial` is then true when older months were left out, and the info `OST-CRL-012` names the months that were checked and
counts the others. The months of a year that was not looked into are not counted, only the year is. Nothing else is said
about what was left out. That alone does not make a run `incomplete`.

A board with a clock that runs ahead can write files that start in the future. `OST-NAM-004` names what starts more than one
day after the time of the run. It is a warning, since PROFILE.md has no MUST on it.

- The start is that of the path, so of the 15 minute window in the name. The times in the File Item and in the footer are
  compared with that window by other rules.
- A start of exactly one day after the time of the run is no finding.
- A finding names the largest folder that starts after the margin, so a year, a month or a day, or else the data file.
- The time of the run is the clock at its start, or what `--now` gives. The report has it as `now`, so the same check can be
  made again.
- Without `--max-files` and `--max-months` these files are checked like all others.
- With one of the two they are not read and take no place of a present file, month or year. `partial` is then true and
  each of them, or its folder, has a finding, also when nothing older was left out. That alone does not make a run
  `incomplete`. A Thing that has only such files gives `OST-CRL-009`, so it is never a pass.
- A folder of the future that holds no data file and no File Item does not count when a listing shows that. An example is the
  Catalog that is left after an owner removed the files with a wrong date. It has no `OST-NAM-004` and does not make
  `partial` true. Its Catalogs and names are checked like those of a run without the two options, and it takes no place of a
  present month.
- With `--max-months` the listing gives only the names of folders. So at most 10 folders of the future are listed for each
  Thing, with one page each. A folder keeps `OST-NAM-004` when it is not among these, when its listing fails and when it has
  more than one page.
- On the web at most 20 Catalogs of such folders are checked for each Thing, with either option. A folder whose Catalogs
  would go over that keeps `OST-NAM-004`. So the finding on a folder is no proof that it holds a data file. A local folder has
  neither of the two limits.
- The Catalog of such a folder can still link the removed File Items. When the store answers 403 for a missing object, or when
  that read fails, the folder keeps `OST-NAM-004` and `partial` stays true, next to `OST-CRL-001` for the File Item.
- Without a listing only a link can name them, and the text of the finding says so. The tool then asks whether the linked
  documents are there and checks nothing in them. A dead one is `OST-LNK-001`. It asks after all present files, the oldest
  link first, for at most 20 of each Thing together with the late reads below. A dead link beyond these has only
  `OST-NAM-004`, whose text then says how many linked documents were not asked for.
- When only a link names a file or a folder and the read of a linked File Item failed, nobody knows whether the file is there.
  `OST-CRL-001` names that File Item, and the text of `OST-NAM-004` says that it could not be read. The same holds for the
  Catalog of a folder that is known from a link only.
- The text also says when such a File Item, its data file or such a Catalog is gone, and when the read of the data file failed.
  The number of files of a folder leaves out those that are gone. `OST-LNK-001`, `OST-PAR-001` or `OST-CRL-001` stands next to
  it, or `OST-CRL-008` when the File Item came after the listing and is not usable. The tool does not ask for these data files
  with `--max-files` or `--max-months`, and in `json` mode without a listing.
- When they were left out, `OST-SER-004` is not reported, since one of them can have the missing counter. `OST-LNK-005` is not
  reported when `updated` is more than one day after the time of the run. A template link that does not fit the newest file
  that was checked gives `OST-CRL-008` and not `OST-COL-008`.

### A board that is still sending

A board sends a data file, then its File Item, the oldest file first. It sends the Collection only when no file waits, and it tries
a failed upload again. A run in between sees a data file with no File Item, or a File Item that the Collection does not know yet.
Neither is a fault while the board can still send the rest, and the run says that it is not decided.

| Not decided | The run gives | Where | When the time is over |
| --- | --- | --- | --- |
| A data file has no File Item yet | `OST-CRL-013` | the data file | `OST-PAR-002` |
| The Collection does not know a File Item yet | `OST-CRL-008` | `collection.json` | `OST-COL-003`, and `OST-COL-005`, `OST-COL-008` or `OST-COL-009` when they fit |

Both are warnings and make the run `incomplete`, so look again later.

- **The time of the upload counts, and not when the file was made.** It is `LastModified` of the listing. For a file that no listing
  has it is `Last-Modified` of the answer. So old files of a board that was offline are no fault while it sends them.
- **A File Item has 75 minutes from the upload of its data file.** A board tries again after 30 seconds, and each wait is twice the
  one before, up to one hour. Its first seven tries again begin within 63.5 minutes.
- **The Collection has up to 8 hours while the board sends files that waited.** A file that went up more than 30 minutes after the end
  of its 15 minute window had to wait. The files of one month take about 7 hours, as an estimate from 91 files in 771 seconds.
- **The Collection has 75 minutes from the first File Item that did not have to wait.** Nothing older is left to send then. So a
  board that sends new files and no longer its Collection is found after 75 minutes, when its clock is right.
- The oldest upload that the Collection lacks decides, so new files never give it more time. With `--max-files` this is also a
  File Item that the run did not read, when there is a listing. With `--max-months` it is one of the months that were checked.
- **Without an upload time the end of the file counts, and it has 30 minutes.** That is so in a local folder, since a copy makes each
  file new, and on a host that does not say the time. There a board that sends old files can still give `OST-PAR-002` or `OST-COL-003`.
- All these times are in both directions from the time of the run. So a time that is far ahead hides nothing.
- A `Last-Modified` that is not before the `Date` of its answer is no upload time, since some hosts make it anew for each answer.
- `OST-COL-004` still looks at the start of each File Item. When the Collection has the end of a File Item, it was written after it
  and has to fit at once.
- A board that loses its network between two uploads can need longer. Such a run gives the fault until the board is back.
- **A missing or stopped Collection can take 8 to 9.2 hours to find.** A clock that is more than 30 minutes behind makes each file
  look like one that waited, and that took about 8 hours. A board that was a week behind and sent one old file each hour took 9.2
  hours. Both were measured with simulated stores, from the moment the fault began.
- **A file that is put again gets a new upload time, and its time begins again.** This can happen only in a store where a name can be
  written more than once. A data file that is put again each hour never gives `OST-PAR-002`. So take an `OST-CRL-013` on the same
  file for more than a day as a fault.
- A copy of a store on the web makes all files new. So for these times after the copy a fault is not decided.

The report holds at most 1000 findings of one rule for each kind of document, so a host with many broken Catalogs never
hides a fault of a board. Above that limit the first finding of each Thing is still held, so a Thing with very many
findings does not hide the others. There are at most 1000 of these for each rule and kind, so a report has a limit for any
number of Things. The kinds are `host` for a Catalog, its two guides and `items.parquet`, `thumbnail` for the
picture that a Collection names, and `board` for everything else, also the two guides of the root Catalog. `findings_left_out` says how many more there are, by
rule and kind, such as `{ "OST-DOC-001": { "host": 12 } }`. In v0.1.0 it was one number for each rule, and the limit was
for the rule alone. The counts in `summary` and the result take in all of them, so use those and not the length of
`findings`.

A finding can have `listed`, which is only ever `false`. The anonymous listing of the Thing was then read in full and does
not have the file that the finding is about. So a caller can tell a stale link or a lost File Item from a listed file that
gives no answer, also when a store says 403 for a missing object.

The field is no proof that the file is missing. A file can have come after the listing. A month Catalog that is in the
listing can also be written again after it with a link to such a file, and the tool cannot see that. So do not take a File
Item with the field as checked, since it can be the newest one.

These findings can have it.

- `OST-CRL-001` on a File Item that a month Catalog links, and on the data file of such an Item. Neither has it when the
  listing does not have that month Catalog, since the link is then newer than the listing.
- `OST-CRL-001` on the File Item of a listed data file.
- `OST-CRL-001` on the Collection, with the option `thing` only.
- `OST-CRL-001` on a year or month Catalog that its parent links. It has no field when the link is known to be newer than
  the listing. That is a year that the Collection links only since then, and a month of a year Catalog that is not in the
  listing itself. A Catalog that no document links has no field either.
- The `OST-CRL-008` that names the first of the linked documents that were not read. It can be such a Catalog too.
- The `OST-CRL-008` that says that nothing below a Catalog was checked, when that Catalog has `OST-CRL-001` with the field.
  It has no field when the Catalog was read, since it is there then.

A finding without it says nothing about the listing. There is none without a listing, when a part of the listing of the
Thing failed or met a limit, or when the run stopped before all of it was read. With `--max-months` a full listing is that
of the months that were checked. It is still full when older years or folders after the time of the run were not looked at,
since the month of the file was listed. A folder that is no year and no month does not count when only a part of it was
looked at, since no File Item belongs there. A local folder never gives the field. It changes neither the severity nor the
result.

`--json` prints the report and `--output <file>` writes it. Its schema is
[schema/report.schema.json](schema/report.schema.json).

## A Thing with no Collection yet

A board sends its Collection only when no other file waits. So a new Thing has data files and File Items for a while and no
`collection.json`, and without more a run on it ends with a message and no report. `--thing` names the folder of one Thing and
checks it anyway.

```bash
node bin/cli.mjs --thing --bucket https://data.example.org/bucket --max-files 200 'https://data.example.org/bucket/net/thing=<uuid>/'
```

- The target is a folder whose name is `thing=` and a UUID in lower case, or the `collection.json` in it, also when that is
  missing. Another target is a wrong call.
- **On the web it needs `--bucket`, the address of the bucket that holds the folder.** Only a Collection names its bucket, so
  without one the tool does not know whom to ask for the listing, and it does not guess. The bucket has to be the first part of the
  target, so it leads to no other host. Without it, or when the store refuses a listing, no file is found and the run is
  `incomplete`. A usable Collection still names the bucket itself, and then `--bucket` is not used. A local folder takes no
  `--bucket`.
- **A missing Collection is the info `OST-COL-010`.** It is no error, and the run can pass. All rules that need no Collection
  hold as usual. Those that compare with it have nothing to compare, such as the template and its set of columns.
- The host makes the year and month Catalogs. When the year has none yet either, that is part of the same info and not
  `OST-LNK-003`. Catalogs that are there are checked.
- **When the Collection is there, all its rules count as in a run without the option.** That is also so when it comes before
  the listing is read.
- When the read of the Collection fails, the run is `incomplete` with `OST-CRL-001`, and the files are still checked. Some stores
  say 403 for a missing object, and then the finding has `listed` false.
- The limits on time, bytes and names are the same.

The report then has the member `thing`, which no other run has.

```json
{
  "collection": "missing",
  "files": "fault",
  "data_files": { "read": 200, "good": 199, "bad": 1 },
  "items": { "read": 200, "good": 200, "bad": 0 }
}
```

- `collection` is `missing`, `pass`, `fail` or `incomplete`. The last one means that it was not read or not checked in full.
- **`files` is one word on the data files and File Items that the run was to check.** It is the first one that fits.

  | `files` | Meaning |
  | --- | --- |
  | `fault` | At least one data file or File Item is bad |
  | `gap` | None is known to be bad, and something was not checked in full, so nobody knows |
  | `good` | All of them were checked with no error, and there is at least one data file and one File Item |
  | `none` | Nothing was left unchecked, and there is not one good data file and one good File Item. The folder is empty, or no row has a position yet |

- **A Thing whose files are in order has `files` `good` and `collection` `missing` or `pass`.** No other member is needed for that.
- A `gap` is a failed read or a limit on a file or on the listing, a Catalog that came during the run or is beyond a limit, a
  listed File Item that the store does not give, a run that stopped, and files of the future that `--max-files` or
  `--max-months` left out. `json` mode reads no data file, so it gives a `gap` too. So does a web folder in which nothing good
  was found with no listing. Older files that the two options left out are no `gap`, and `partial` says that there are some.
- `files` says nothing about the Catalogs and guides of the host, which are in `result`. Without a listing it says nothing about a file
  that no Catalog links. A link of a Catalog to a File Item that is gone is no `gap` and no `fault`, when no listing has that File
  Item either.
- `read` is the number of files that were read and could be used, as in `counts`.
- `good` is the number of these that were checked to the end with no error. A File Item also has to be compared with its data
  file, so beside a data file that cannot be used it is neither good nor bad. Nothing that was not read is good, and `json`
  mode, which reads no data file, finds nothing good. When the run stops before all files are compared with each other, nothing
  is good.
- `bad` is the number of files with an error, also of those that could not be used or have a wrong name. So it can be larger
  than `read`. A failed read and a link of a Catalog do not count.
- A file in a day folder that is no `.parquet` and no `.json`, such as `note.txt`, is not counted. It is still the error `OST-NAM-001`
  in `result`.
- A board writes the File Item after its data file. A run between the two gives `OST-CRL-013` for the data file, which is then a
  `gap` and not bad. See [A board that is still sending](#a-board-that-is-still-sending).

## Where a Thing is and was

The owner of a fixed Thing can move it. It stays fixed, its Collection keeps one box over all cells it was ever in, and only its
File Items say when it was in which cell. `places` in the report puts them together.

```json
{
  "path": "thing=<uuid>/collection.json",
  "stays": [
    { "grid_code": "H3-883e62b129fffff", "start": "2026-12-23T03:08:52.580126Z", "end": "2026-12-28T14:33:12.736277Z", "files": 530 },
    { "grid_code": "H3-883e62b167fffff", "start": "2026-12-28T14:33:22.736276Z", "end": "2026-12-30T09:44:54.382337Z", "files": 177 }
  ],
  "stays_left_out": 0
}
```

- It is for a Thing whose Collection says `fixed`. The File Items are sorted by their start and then by their end, as instants,
  and then by their id. Files that follow each other with the same cell are one stay.
- **The last stay is where the Thing is now, when the newest files were read.** With `complete` false they can be missing, such
  as when a limit was met or a month gave no answer, and the last stay can then be an old place. With `complete` true it can be
  old too, when the newest file has no File Item or one that names no usable cell, which a finding then says.
- Its `end` is at or after the `updated` of the Collection when no newer file is known, compared as instants. An earlier `end`
  is no proof that it is old. After a failed read this can still be wrong for the short time before the board writes its
  Collection. Do not take the middle of the Collection extent for the present place.
- Each change of the cell is a movement, also one back to an old cell. A wrong cell that the owner corrected looks the same.
- **The list is the whole history only when `complete` is true and `partial` is false.** With `--max-files` or `--max-months`
  only the files that were read count, so the first stay can have begun earlier.
- A gap between two files with the same cell is no movement. A time when the Thing was set to moving is no stay, and it ends
  the one before it.
- A Thing whose Collection says `moving` is not in the list. Neither is a Thing with no File Item that names a resolution 8 cell and its times.
- When the clock of a board was set back, the last stay can be the old place until the times have caught up.
- It holds the newest 100 stays of a Thing, and `stays_left_out` counts the older ones. It holds at most 1000
  Things, and `places_left_out` counts the others.
- It is no check and changes neither the findings nor the result. The text output does not show it.

## A Thing that is fixed or moving

A Thing can change from fixed to moving and back. The board starts a new file then, and a finished file never changes. So each
file has the mobility of its own time.

- The mobility of a File Item has to be the one in the footer of its own file. If not, `OST-ITM-008` is an error. The `json`
  mode reads no footer, so it cannot see this.
- An older file that differs from the Collection is no fault.
- The Collection names the mobility of the newest file that has a File Item. If not, `OST-COL-009` is a warning, since a board writes the file first
  and the Collection after it. It alone never fails a store.
- Nothing is said about the Collection when a newer File Item is on its way or could not be read, or when files of the future
  were left out.
- A file with no position has no File Item, so it never counts here. A Thing that was fixed and now moves with no fix yet has
  a Collection that says fixed until its first file with a position. One that says moving gives the warning.

To find only the data of a time when the Thing was fixed, look at each File Item and not at the Collection.

## A Thing that is indoors or outdoors

Since v0.2.1 a fixed Thing can say whether it is indoors or outdoors. The field is `thing.placement` in the footer and
`opensensor:placement` in the File Item and the Collection, with the word `indoor` or `outdoor`. No field means that nobody knows. The
owner says it, and no sensor can, so this tool never knows whether the word is true. What counts as outdoors is in
[PROFILE.md](https://github.com/walkthru-earth/stac-opensensor/blob/main/PROFILE.md#placement) of stac-opensensor.

- Any other word is an error, and so is any word in a document that says `moving` or that is of v0.2.0. The rules are `OST-COL-001`,
  `OST-ITM-001` and `OST-PQT-008`.
- A File Item says the same as the footer of its own file. If not, `OST-ITM-008` is an error, also when only one of the two says
  something. The `json` mode reads no footer, so it cannot see this.
- The Collection says the same as the newest file that has a File Item. If not, `OST-COL-011` is a warning, as for the mobility above
  and with the same exceptions. An older file that differs is no fault.
- A fixed Thing with no answer gives the info `OST-COL-012`, once for each Thing. It comes only when the Collection is of v0.2.1 or
  a later v0.2.x. When the newest file has an answer that the Collection lacks, only the warning comes.
- A new answer in the same cell is no move, so it starts no new stay in `places`.

To use only outdoor data, look at each File Item and not at the Collection. A file without the field is not known to be outdoors.

## A store of another version

A board never changes a file that is finished, so a store can hold files of more than one version of stac-opensensor. This tool
has the rules of one version only, the pinned one, and there is no option for another.

**Another patch of the same minor version is no fault.** With v0.2.1 pinned, files of v0.2.0 and v0.2.12 are checked too, beside
each other in the same Thing. The schemas and the code of the pinned commit take each v0.2.x.

- **A later patch than the pinned one is an info.** `OST-DOC-004` comes once for each Thing and names the versions. A field that the pinned
  version does not know is no error in such a document, and it is not checked. All other fields are checked as before.
  In the `deep` mode this is also so for a new statistic, asset, link or extension of a File Item.
- In a document of the pinned version or an older patch a field that is not known is still an error.
- A document above 256 KiB or 10,000 values that has very many new fields is not judged. That gives `incomplete`.
- A Collection or a File Item has to name `schema.json` and `profile.json` of one version. If not, that is an error.
- A File Item names the version in the footer of its own file. If not, `OST-ITM-008` is an error.
- The Collection names the version of the newest file that has a File Item. If not, `OST-COL-013` is a warning, since a board with new
  firmware sends a file first and the Collection after it. It has the same exceptions as the one for the mobility above.
- The report does not say which patch each file has.

**A document of another minor version is an error.**

- Each Collection, File Item and `opensensor` key of such a version gives one finding, `OST-COL-001`, `OST-ITM-001` or
  `OST-PQT-008`. All three are errors, so the result is `fail`. The text names the version and says that this alone does not
  mean that the document is broken.
- The rest of the document is checked as if it was of the pinned version, and other faults stand behind that sentence.
- A file with such a key is not compared with its File Item in full, nor with the template of the Collection or the counters of
  the other files, like any file whose key is not valid. A missing File Item is then only the info `OST-PAR-003`.
- With `--max-files` or `--max-months` older files that are left out give no finding. So a board with new firmware passes as soon
  as its Collection and its newest files are of the pinned minor version.
- To check a store of v0.1.0 use the release v0.3.1 of this tool.

## Change a severity

A caller can give a rule another severity, up or down. No rule can be switched off, so its findings stay in the report.

```bash
node bin/cli.mjs --severity OST-FIL-001=warning path/to/store
```

`severity_changes` in the report names each changed rule with its default, also when it has no finding.
`OST-CRL-001`, `OST-CRL-002`, `OST-CRL-008`, `OST-CRL-009`, `OST-CRL-010`, `OST-CRL-011` and `OST-CRL-013` cannot change,
since they say that the run is not complete.

## How it finds the files

- In a local folder it reads every file.
- On the web it follows the links, from the root to the Collection, the year Catalog, the month Catalog and the File Item.
- The Collection names its S3 store in `partition:glob` and `storage:schemes`. When that is the place it was read from,
  the tool also asks for an anonymous listing. Only a listing shows a file that no Catalog links. `--no-list` turns it off.
  The glob holds the S3 key as it is and an address has escapes, so the glob `x#y` fits the address `x%23y` and the glob
  `x%23y` does not. An address with `%2F` inside the key gets no listing.
- A store may refuse a listing. HTTP 401, 403, 404, 405, 410 or 501 on the first page of a listing counts as a refusal
  and not as a failed read, although 401, 403, 405 and 501 for any other object is one. The report then has the info
  `OST-CRL-004`, and the run can still pass on what the documents link. A file that no Catalog links stays unseen. So
  look for that info when a pass has to cover every file.
- Without a listing, `OST-LNK-005` warns when the month Catalogs look stale.
- A listing that fails in another way, is refused after its first page or is cut is a failed read, `OST-CRL-001`.
- A host can write a document after the listing. So a linked document that is not in the listing is read once before it is
  reported as `OST-LNK-001`, for the newest 20 of each Thing and after the data files. When all of these are gone, the
  others are reported without a read. If not, the others give one `OST-CRL-008`, and the run is not complete.
- A File Item that is found this way is checked with its data file like any other. With `--max-files` it is checked when it
  is one of that many newest files, so a run can check up to 20 more files for each Thing. For a year or month Catalog that is
  found this way nothing below it is looked for, so it gives `OST-CRL-008`, and the run is not complete.
- When such a File Item cannot be used and its data file is not there, that gives `OST-CRL-008` too. Nobody knows then
  whether the file is missing.
- A data file that must have a File Item and has none in the listing gives `OST-PAR-002` or `OST-CRL-013` only after the Item was asked for.
  An Item that is there by then is checked like a listed one, with its link.
- When an Item came late, the Collection is read again for the extent and the template. A year that only this one links gives `OST-CRL-008`.
- When the last read of the Collection fails, a fault of its extent or its template that this read could explain is not
  reported as one. `OST-CRL-008` says that it was not judged, and the run is not complete. When that Collection is over a
  limit of the tool, the finding names the limit and not the extent or the template.
- The root is listed through the first listed Thing that is directly in its folder. That shows a Thing that the root does not
  link, `OST-LNK-004`. A root that links a Thing in another folder and has no such listed Thing gives `OST-CRL-004` with an
  empty path.
- `listing` in the report is true only when every Thing that was checked was listed. It says nothing about the root, so it
  can be true together with that `OST-CRL-004`. Look at both when a pass has to cover every Thing.

With `--max-months` the tool goes from the newest month back.

- It lists the folder of the Thing, then a year and then a month, and never the whole folder. The first two are one level
  each. So it finds a month that no Catalog links yet. Without a listing the links of the Collection and of the year
  Catalogs lead to the months.
- It reads the data files of a month before it looks at the next one. With a listing all Catalogs of years and months come
  after the data files, and their guides always do. So a slow document of an older month never takes the time of the
  newest files.
- With a listing, a linked month that is not in it does not count as one of the months. Without one it does.
- It goes past at most 10 years with no month, since each one costs a read. Older years then give `OST-CRL-008`, so the run is
  `incomplete`.
- A folder that is not a year or a month can hold a data file too. After the data files it looks into 10 of these, at one
  page of the listing each. What is beyond that gives `OST-CRL-008`.
- With a listing it reads the Collection again when a second month was listed before the files are compared with it, since
  a board can upload in between. That costs one request. Only the extent, the template, the mobility, the placement and the version are
  compared with that newer Collection. `OST-COL-008`, `OST-COL-009`, `OST-COL-011` and `OST-COL-013` come only when neither of the two fits the newest file.
- In a local folder it still looks at every name, but reads and reports only what belongs to these months.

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
- A `description` and the texts of `opensensor:description_i18n` can be longer than 10,000 characters. Only the limit of
  2 MB for the whole document holds for them.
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

- That a value is true. The tool does not know the air, only the file. It does not know whether a Thing is indoors either.
- That the data comes from the named Thing. Nothing in a store is signed.
- That no file is missing. A gap in the file counter gives an info, and a file that was never uploaded leaves no trace
  after the last one.
- That the links to the dictionary and the board template work. Both are on another host and are not fetched. The digest
  of the template in the newest file is compared with the Collection.
- In header mode, anything about the rows. One changed byte in a data page passes there.
- That the thumbnail shows the right map. Only its presence is checked.

## Use from another repo

There is no npm release. Install it from GitHub by the full commit. [CHANGELOG.md](CHANGELOG.md) says what changed for a
caller. This prints the commit of a release, and nothing when there is no such tag.

```bash
git ls-remote https://github.com/walkthru-earth/opensensor-validator refs/tags/v0.8.0 'refs/tags/v0.8.0^{}'
```

With two lines the commit is the one that ends in `^{}`. Put it in the place of `<40 hex>`. A tag can move and a commit cannot, so do not install by the tag.

```json
"dependencies": {
  "opensensor-validator": "github:walkthru-earth/opensensor-validator#<40 hex>"
}
```

npm 12 refuses packages from git by default and stops with `EALLOWGIT`. So put a file `.npmrc` with the line `allow-git=root`
in the root of your project, next to the lock file. With npm workspaces a `.npmrc` in the folder of one workspace does nothing. The
line allows the git packages that your project names itself, and none that another package asks for. npm 10 and 11 install with
and without it.

Commit the lock file and install with `npm ci --ignore-scripts`. In a real install from GitHub, npm 11 wrote `resolved`
with the full commit and an `integrity` value for this package. With a local git address it wrote no `integrity`, and then
the commit alone fixes the content. The package has no install script. It holds the code, the command and the vendored
schemas, and no test or fixture.

### The library

```js
import { EntryError, validate } from 'opensensor-validator';

try {
  const report = await validate('https://example.org/store/thing=<uuid>/collection.json', {
    mode: 'header', maxMonths: 3, maxFiles: 96, limits: { totalMs: 60_000, totalBytes: 64 * 1024 * 1024 },
  });
  const passed = report.result === 'pass' && report.complete;
  console.log(passed, report.partial, report.summary.by_rule);
} catch (e) {
  if (!(e instanceof EntryError)) throw e;
  console.log(`there is no report, ${e.message}`);
}
```

The address in this example holds no store, so put your own there. The target can also be a local folder,
`validate('path/to/store')`.

| Name | What |
| --- | --- |
| `validate(target, options)` | Checks a store, and gives a promise of the report |
| `exitCodeOf(report)` | The exit code of the command for a report, 0, 1 or 2 |
| `textOf(report, { all })` | The report as the text that the command prints |
| `EntryError` | What `validate` throws when a wrong call or a target that cannot be read leaves no report |
| `RULES` | A `Map` from a rule id to its `title`, `severity`, `mode` and `source` |
| `LIMITS` | The limits and their defaults |
| `MODES` | The names of the modes, from the one that reads least to the one that reads most |
| `TOOL` | The `name` and `version` of this tool, as in the report |
| `opensensor-validator/report.schema.json` | The schema of the report |
| `opensensor-validator/spec.json` | The pins of stac-opensensor and of the STAC schemas |
| `opensensor-validator/package.json` | The version |

This table is the whole contract. No other file of the package can be imported by the package name.

| Option | Default | Meaning |
| --- | --- | --- |
| `mode` | `'header'` | `'json'`, `'header'` or `'deep'` |
| `list` | `true` | Ask a web store for a listing |
| `maxFiles` | all | Only the newest files of each Thing. `partial` is true when that leaves a file out. Files that start more than one day after `now` are never among them |
| `maxMonths` | all | Only the newest months of each Thing. `partial` is true when that leaves a month out. `maxFiles` then picks from these months |
| `thing` | `false` | The target is the folder of one Thing, whose Collection can be missing. The report then has the member `thing`. See [A Thing with no Collection yet](#a-thing-with-no-collection-yet) |
| `bucket` | none | With `thing`, the https address of the bucket that holds the folder, to list it while no Collection names the bucket |
| `now` | the clock | The time of the run for `OST-NAM-004` and for what a board can still send, as UTC text such as `'2026-12-26T12:00:00Z'` |
| `severity` | `{}` | Another severity by rule id |
| `allowHosts` | `[]` | Hosts that a redirect may lead to |
| `limits` | `LIMITS` | Any of the limits that `LIMITS` names, such as `totalMs`, `requestMs`, `totalBytes` and `concurrency` |
| `signal` | none | An `AbortSignal`. When it fires, `validate` rejects with its reason |
| `fetcher` | `fetch` | A function that is called as `fetcher(url, { redirect, credentials, signal, headers })` and gives a `Response` |

Use `fetcher` for a proxy, a cache or a test. It gets only addresses that passed the rules on hosts. It must not follow a
redirect itself, since the tool would then not see the new host.

A wrong target or option, or an option with an unknown name, throws `EntryError`. The limits on time and
`signal` cannot stop work that does not wait for a read. So a caller with many stores should run each check in a process
of its own that it can stop.

### The command in a workflow

```yaml
- run: npm ci --ignore-scripts
- name: Check the store
  timeout-minutes: 10
  env:
    STORE: https://example.org/store/
  run: npx --no -- opensensor-validator --mode deep --output report.json "${STORE}"
```

`--no` stops npx from fetching a package that is not installed. The step fails with exit code 1 for a `fail`, and with 2 for
an `incomplete`, a wrong call or a target that cannot be read. See [Exit code and report](#exit-code-and-report).

Exit code 1 alone does not prove a `fail`, since npx also gives 1 when the package is not installed. So read `result` from
`report.json`. When that file is missing or cannot be read there is no result, which is neither a pass nor a fail of the store.

### Read a report

Look at `result`, `complete` and `partial` together.

| `result` | `complete` | `partial` | What this tool knows |
| --- | --- | --- | --- |
| `pass` | `true` | `false` | No rule with severity error found a fault in what the mode reads |
| `pass` | `true` | `true` | The same for the newest files or months. The data of the older ones, or of files that start after the time of the run, was not checked |
| `fail` | `true` or `false` | either | At least one rule with severity error found a fault. With `complete` false there can be more |
| `incomplete` | `false` | either | Something was not checked. No fault with severity error was found in the rest, and `summary.error` can still be above 0 |

**`incomplete` is never a pass and must never be read as fine.** The owner of a store can turn a `fail` into an
`incomplete` with one text or list that is over a limit, since the tool then leaves that document out.

Do not judge by `summary.error` or by the severity of the findings. Both also count the rules that say the run is not
complete. A data file that could not be read gives `OST-CRL-001` with severity error, which proves no fault of the store.
A limit gives `OST-CRL-008` with severity warning, so an `incomplete` run can also have no error at all.

A `pass` or a `fail` rests on the severities of the run. A caller who lowers a rule can get a `pass` for a store that
fails by default. `severity_changes` lists each change, and it is empty for a run with the default severities.

When a store gives no listing, a file that no Catalog links stays unseen, also with a `pass`. The info
`OST-CRL-004` says so.

Another run can help after `OST-CRL-001` or `OST-CRL-002`. The other reasons for `incomplete` mostly stay until the store
changes.

This tool does not know what a registry asks of a store. The caller decides what to list, hold or refuse. Only a `pass`
is a reason to list a Thing, and with `partial` it speaks of the newest files only. A `fail` names a broken rule. An
`incomplete` proves nothing in either direction.

### The same spec on both sides

The commit of stac-opensensor in our `spec.json` must be the one the caller pins. If not, the two check against different
rules. A caller can compare them in a test.

```js
import spec from 'opensensor-validator/spec.json' with { type: 'json' };

if (spec.commit !== ownPin.commit) throw new Error('the validator has another stac-opensensor commit');
```

`report.spec.commit` has the same commit.

### In a browser

`src/core/` imports nothing of Node, so a web page can use it later. `exports` does not offer it yet. The
page must give it the vendored spec files, since those read their JSON with `node:fs`. That page is not built and the
code has not run in a browser.

## Licence

CC-BY-4.0, Walkthru.Earth. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists the parts that are not ours.
