# Changes

What a caller sees. The pinned commit of stac-opensensor is in `spec.json`.

## v0.8.0

**Files of each v0.2.x of stac-opensensor are checked now, and not only those of v0.2.0.** A patch of the spec only adds to it, so old
and new files can stand side by side in one Thing. The pinned version is v0.2.1, in which a fixed Thing can say whether it is indoors or
outdoors. This version has four new rules, `OST-COL-011`, `OST-COL-012`, `OST-COL-013` and `OST-DOC-004`. The other
rules with their ids and severities, the shape of the report, the exports, the options and the needed Node version are those of v0.7.0.

### What a caller must change

- **The pinned commit in `spec.json` is a new one**, and `published` names v0.2.1. A caller with its own copy moves it together with
  this version.
- **A table of the rules needs a line for each of the four new rules** when it names each rule. `OST-COL-011` and `OST-COL-013` are
  warnings, `OST-COL-012` and `OST-DOC-004` are infos, so none of them changes the result.
- **A caller with its own check of `stac_extensions` has to take each v0.2.x there too.** One that compares with the exact address
  of `published` refuses each Collection of v0.2.0 as soon as its pin moves.
- `OST-ITM-008` has a new title and can come for the version and the placement too.
- **The same store can get another result.** A Collection or a File Item of another v0.2.x gave `OST-COL-001` or `OST-ITM-001`. Now it
  is checked like one of v0.2.0. Nothing else changes for a store that has only v0.2.0.
- The sentence for a document of another minor version now says that this tool checks only v0.2.x, and not v0.2.0.

### Every patch of the minor version

- The `opensensor` key of a data file was already taken with any patch. Now a Collection and a File Item are too, in each mode.
- A document that names `schema.json` and `profile.json` of two different v0.2.x is still an error, and the text says so.
- A document of a later patch than the pinned one gives the info `OST-DOC-004`, once for each Thing and version. A field in it that the
  pinned version does not know is no error and is not checked. In a document of the pinned version or an older patch it is still an error.
- A Collection that names another version than its newest file is the warning `OST-COL-013`.
- A File Item that names another version than the footer of its own file is now `OST-ITM-008`. In one Thing the files can differ.

### Indoors and outdoors

- The field is `thing.placement` in the footer and `opensensor:placement` in the File Item and the Collection, with `indoor` or `outdoor`.
- Another word, or any word for a Thing that moves or in a document of v0.2.0, is an error under the rules for the schemas.
- A File Item that differs from its footer is the error `OST-ITM-008`.
- A Collection that differs from its newest file is the warning `OST-COL-011`.
- A fixed Thing of v0.2.1 or later with no answer is the info `OST-COL-012`, once for each Thing.

## v0.7.0

**A board that sends old files after a time offline is no longer called a fault.** It sends its Collection last, and a failed upload
is tried again later. Until now only the end of a file counted, and that is long over for a file that waited. Now the time of its
upload counts. This version has one new rule, `OST-CRL-013`, and checks stac-opensensor v0.2.0 at the same commit as v0.6.0. The
other rules with their ids and severities, the shape of the report, the exports, the options and the needed Node version are
those of v0.6.0.

### What a caller must change

- **The same store can get another result.** A data file with no File Item, or a Collection that is behind, gave `fail` and exit
  code 1. While the board can still send the rest it now gives `incomplete` and exit code 2, when there is no other fault. So a
  caller that takes only `fail` as bad sees such a fault later. In a local folder this is so for a data file with no File Item, for
  30 minutes from its end.
- **It can also go from `incomplete` to `fail`.** With a small `--max-files` all files that were read could be new, and a Collection that
  stopped was not found. Now the upload times of the listing show it.
- **A caller that looks again at a lone `OST-PAR-002` now looks for `OST-CRL-013` too.** It names the same data file. An `OST-PAR-002`
  now says that the board had its time.
- **A table of the rules needs a line for `OST-CRL-013`** when it names each rule. So does a list of the rules that make a run
  `incomplete`.
- A copy of `report.schema.json` or of the pins in `spec.json` stays as it is.

### A board that is still sending

- **The new rule `OST-CRL-013` says that a data file has no File Item yet and that the board can still be about to send it.** It is a
  warning, makes the run `incomplete` and its severity cannot change. It comes for 75 minutes after the upload of the data file, and
  then `OST-PAR-002` as before. With the option `thing` such a file is a `gap` and no `fault`.
- **A Collection that is behind gives `OST-CRL-008` on `collection.json` for up to 8 hours while the board sends files that
  waited.** It is the finding of v0.5.0. Before, such a run gave `OST-COL-003`. The oldest upload that the Collection lacks decides.
- **From the first File Item that did not have to wait the Collection has 75 minutes.** Before, it had 30 minutes from the end of
  each file. So a board that sends new files and never its Collection is found about one hour later than before, and as
  `OST-COL-003` alone, with no `OST-CRL-008` beside it for the newest file.
- The upload time is `LastModified` of the listing, or `Last-Modified` of the answer for a file that no listing has. In a local folder
  and on a host that does not say it the Collection is judged as before. A data file with no File Item then has 30 minutes from
  its end, as the Collection has, where it gave `OST-PAR-002` at once.

## v0.6.0

A new option checks the folder of one Thing that has no Collection yet. **Without the option no report changes.** This version
checks stac-opensensor v0.2.0 at the same commit as v0.5.0. The other rules with their ids and severities, the exports, the other
options and the needed Node version are those of v0.5.0.

### What a caller must change

- **Only the pin of this tool, when it does not use the option.**
- **A table of the rules needs a line for `OST-COL-010`** when it names each rule. It is an info and comes only with the option.
- **A copy of `report.schema.json` needs an update for a run with the option.** The report then has the new member `thing`, and the
  old schema does not allow it.

### A Thing with no Collection yet

- **The option `thing`, or `--thing`, takes the folder of one Thing, also when its `collection.json` is missing.** A board sends its
  Collection only when no other file waits, so a new Thing has none for a while. Before, such a target gave a message and no
  report. Now its data files and File Items are checked with the same rules, limits and options. The target can also be the path
  of the missing `collection.json`.
- **The option `bucket`, or `--bucket`, is the address of the bucket that holds the folder.** On the web the files of such a
  Thing are found only by a listing, and only a Collection names the bucket. It has to be the first part of the target. Without
  it the run finds no file and is `incomplete`. A local folder takes no `bucket`.
- **The new rule `OST-COL-010` is an info.** It says that the Collection is not there yet. When the host has no Catalog of the year
  yet either, that is part of it and no `OST-LNK-003`. When the Collection is there, all its rules count as before.
- **The new member `thing` of the report says in one word how the files are.** `files` is `good`, `fault`, `gap` or `none`. One
  bad file gives `fault`. Else a file that was not read or not checked in full gives `gap`, and never `good`. `json` mode reads no
  data file, so it finds nothing good.
- The member also has `collection`, which is `missing`, `pass`, `fail` or `incomplete`, and it counts how many data files and File
  Items were read, are good and are bad. The files of a Thing are in order when `files` is `good` and `collection` is `missing` or
  `pass`. The text output has one line more with the same words.
- When the read of the Collection fails, the files are still checked and `complete` is false. `OST-CRL-001` on the Collection
  can then have the field `listed`.
- The mode decides how much `good` says. Only `deep` mode reads the rows. See [README.md](README.md#a-thing-with-no-collection-yet).

## v0.5.0

A Thing can now change between fixed and moving without a fault. This version also refuses some broken Parquet footers and one
broken document that could pass before. It has one new rule, `OST-COL-009`, which is a warning. It checks stac-opensensor v0.2.0
at the same commit as v0.4.0. The other rules with their ids and severities, the shape of the report, the exports, the options
and the needed Node version are those of v0.4.0.

### What a caller must change

- **Only the pin of this tool.** A copy of `report.schema.json` or of the pins in `spec.json` stays as it is.
- **A table of the rules needs a line for `OST-COL-009`** when it names each rule. A warning never fails a store.
- **The same store can get another result.** A Thing that changed between fixed and moving can go from `fail` to `pass`. A broken
  store can go from `pass` to `fail`, in the cases below.
- **npm 12 needs one line more to install this tool**, `allow-git=root` in the `.npmrc` of your repo. This comes from npm and holds
  for the older versions of this tool too. See [Use from another repo](README.md#use-from-another-repo).

### A Thing that changes between fixed and moving

- **The mobility of a file is compared with that of the same file only.** Before, each older File Item gave `OST-ITM-002` and each
  older data file `OST-PQT-008` after such a change, although nobody did anything wrong. Neither rule looks at the mobility now.
- A File Item that names another mobility than the footer of its file is still the error `OST-ITM-008`, in `header` and `deep`
  mode. The `json` mode reads no footer, so it cannot compare the two.
- **The new rule `OST-COL-009` is a warning.** It says that the Collection does not name the mobility of the newest file that has a
  File Item. A board writes the file first and the Collection after it, and firmware v0.1.0 writes the new setting before the
  first file of it. A file with no position has no File Item and does not count.
- **In this one point the tool is ahead of the commit of stac-opensensor that it pins.** The pinned text still says that a File
  Item has the mobility of the Collection. The new text is at commit `09ce47f9a49774e864fa040602e413642d253dd7`, as
  OD-2027-01-01-2.
- See [A Thing that is fixed or moving](README.md#a-thing-that-is-fixed-or-moving).

### What is new in the packages

- hyparquet is 1.35.3 and was 1.32.0. ajv is 8.21.0 and was 8.20.0. No package was added.
- The smallest and largest values of each column in a footer are checked before and after hyparquet decodes them.

### Broken files that give another result

No board writes such a file or document.

- A footer whose smallest or largest value of a number or a time has no bytes, or not as many as its type has, gives
  `OST-PQT-001`. Before, only a time with too few did, and the others could pass. A column of nulls that leaves the value out is
  fine, as the boards write it.
- A byte order mark in front of a footer key, its value or a column name is seen now. Such a key gives `OST-PQT-008` or
  `OST-PQT-009`, and such a column gives `OST-PQT-002`. Before, the mark was dropped without a word.
- The footer statistics of a DECIMAL or DATE column that has only a logical type are read as such. The wrong type was an
  error before too, and more findings can stand beside it now.
- A document that names `__proto__` twice in `stac_extensions` gives `OST-DOC-002`, like any other extension that is there
  twice. Before, it passed that check.

## v0.4.0

This version checks stac-opensensor v0.2.0 and no longer v0.1.0, and its report says where each fixed Thing was. The rules with
their ids and severities, the reads of a store, the exports, the options and the needed Node version are those of v0.3.1.

### What a caller must change

- **A store of v0.1.0 fails now.** Each Collection and File Item gives `OST-COL-001` or `OST-ITM-001`, and each data file gives
  `OST-PQT-008`. One sentence names both versions and says that this alone does not mean that the document is broken. Use
  v0.3.1 for such a store.
- **A store with files of both versions fails too**, as long as the run reads an older file. With `maxFiles` or `maxMonths` it
  passes when the Collection and the files that are read are of v0.2.0.
- **A copy of the pins has to move.** The commit and `published` in `spec.json` are new.
- **A copy of `report.schema.json` needs an update.** The report has the new members `places` and `places_left_out`, and the old
  schema does not allow them.

### Where a Thing is and was

- **The report has the new members `places` and `places_left_out`.** For each fixed Thing it lists the stays, each with its
  cell, its start, its end and its number of files, in the order of time. The last one is where the Thing is now, when its newest
  files were read. Each change of the cell is a movement.
- It comes from the File Items that the run reads anyway, so there are no more reads. It is no check, so no finding and no
  result changes. See [Where a Thing is and was](README.md#where-a-thing-is-and-was).

### Results that can differ for the same store

- `OST-COL-001` also comes for a `storage:schemes` entry of the type `custom-s3` whose `platform` is not `http` or `https` with a
  host, an optional port and nothing after it. stac-opensensor has that check since its pull request 44.
- `OST-COL-001` also comes for a `storage:schemes` entry whose `region` is not 1 to 32 lower case letters, digits and hyphens.
  An entry with no `region` is fine. stac-opensensor has that check since its pull request 48.
- For a file whose `opensensor` key is of another version, the rules that need a valid key say nothing, as before for any key
  that is not valid. These are `OST-ITM-008`, `OST-PQT-007`, `OST-PQT-010`, `OST-PQT-014`, `OST-PQT-015`, `OST-ROW-003`,
  `OST-SER-002`, `OST-SER-003` and `OST-SER-004`, and `OST-COL-008` when such a file is the newest one. In deep mode
  `OST-ITM-011` and the mean of `OST-ITM-010` are not compared. When its File Item is missing, `OST-PAR-003` stands in the place
  of `OST-PAR-002`.
- A document of another version gives no `OST-DOC-003` for the schemas of that version, since the sentence above names it.

### A Collection that is on its way

**The same store can get another result.** A board writes a File Item some seconds before its Collection, and a run between the
two said `fail`. Now a File Item that ends within 30 minutes before or after the time of the run, and after the `updated` of the
Collection, gives none of the three findings below.

- Such a run gives `OST-CRL-008` on `collection.json` and `incomplete`, where it gave `OST-COL-003`, `OST-COL-005` or
  `OST-COL-008` and `fail`. It is never a `pass`.
- All other File Items are compared as before, so a Collection that stays behind is still `OST-COL-003`. The finding then names
  the newest File Item that is not on its way.
- The option `now` moves this too.

### The text of `OST-NAM-004`

Only its text changes, and only where a linked document or its data file is gone or could not be read. Paths, counts and results
are as before.

- The finding on one file now says that the linked File Item could not be read, when the listing does not have the file. Before
  it said that the file starts too late and, with `maxFiles` or `maxMonths`, that it was not looked into.
- Without a listing the text now says the same, for one file and for a folder. For a folder it gives the number of linked
  File Items that could not be read, and no longer a number of files. When the Catalog of a folder that is known from a link
  only could not be read, the text says that.
- The text also says when such a File Item, its data file or such a Catalog is gone, and when the read of the data file failed.
  Before it said that the file or the folder is there. The number of files of a folder leaves out those that are gone.

## v0.3.1

The shape of the report, the exports, the needed Node version and the commit of stac-opensensor are those of v0.3.0. Only two
descriptions in `report.schema.json` have new text.

### The limit of the findings

- **A Thing with very many findings no longer hides the others.** The report still holds the first 1000 findings of one rule
  for each kind of document. Above that it now also holds the first finding of each Thing, at most 1000 more for each rule and
  kind. So one rule can have up to 2000 findings of one kind.
- `findings_left_out` is the number of findings that are not in the list. It is no longer the total less 1000. The shape of
  the report, the counts in `summary` and the result are as before.
- This holds for a Thing in any folder below the root too, such as `boards/thing=<uuid>/`. The Catalogs, their guides and
  `items.parquet` of such a Thing now have the kind `host` in `findings_left_out`. It was `board` before.

### Results that can differ for the same store

- With a listing and `maxFiles` or `maxMonths`, a year or month folder of the future that holds no data file and no File Item
  no longer gives `OST-NAM-004`, and it no longer makes `partial` true. An example is the Catalog that is left after an owner
  removed the files with a wrong date. Its Catalogs and names are now checked as without the two options, so a fault in them
  is seen. Without a listing nothing changes.
- Such a folder keeps `OST-NAM-004` and `partial` when its Catalog still links a removed File Item and the read of that one
  fails, also with the 403 that some stores answer for a missing object. `OST-CRL-001` then names the File Item,
  so a store that gave `pass` in v0.3.0 can give `incomplete`. The text of `OST-NAM-004` then says how many linked File Items
  could not be read, and no longer that the folder has files.
- `OST-SER-004` and `OST-COL-008` are judged as usual when such folders are all that is after the time of the run.
- The check of such folders costs more reads. With `maxMonths` at most 10 folders of the future are listed for each Thing on
  the web, and a listing that fails is tried again like any other read. With either option their Catalogs and guides are
  read too, for each Thing on the web at most 20 Catalogs and the two guides of each one. A folder that is over a limit,
  whose listing fails or that has more than one page of files keeps `OST-NAM-004`.

## v0.3.0

The commit of stac-opensensor, the exports and the needed Node version are those of v0.2.0.

### What a caller must change

- **A copy of `report.schema.json` needs an update.** The report has the new member `now` and a finding can have the new
  member `listed`. The old schema allows neither of them.
- **`partial` can be true with no `OST-CRL-003` and no `OST-CRL-012`.** With `maxFiles` or `maxMonths` it is also true when
  files that start more than one day after the time of the run were left out. `OST-NAM-004` names them.
- **The same store can get another result.** The lists below say where. Read `incomplete` as no pass.

### New

- The rule `OST-NAM-004`, a warning. It names each data file, or the day, month or year folder, that starts more than one day
  after the time of the run.
- The option `now`, and `--now` for the command, gives the time of the run. The default is the clock. The report has it as
  `now`, so the same check can be made again.
- A finding can have `listed`, which is only ever `false`. A full listing of the Thing then does not have the file that the
  finding is about. The field is no proof that the file is missing. It changes neither a severity nor a count nor the
  result.
  - `OST-CRL-001` has it for a File Item that a month Catalog links, for the data file of such an Item, for the File Item of
    a listed data file and for a year or month Catalog that its parent links.
  - `OST-CRL-008` has it when it names the first of the linked documents that were not read, also when that is a Catalog. It
    has it too when it says that nothing below a Catalog was checked, if that Catalog has `OST-CRL-001` with the field.
  - A Catalog or a File Item whose link is known to be newer than the listing does not have it. That is so for a File Item
    that only a month Catalog newer than the listing links, and for its data file.

### Files that start after the time of the run

These hold with `maxFiles` or `maxMonths` only. Without the two such files are checked as before.

- They are no longer read and take no place of a present file, month or year. A fault in one of them is not seen.
- A Thing that has only such files gives `OST-CRL-009` and `incomplete`.
- When such files were left out, `OST-SER-004` is not reported, and `OST-LNK-005` is not when `updated` is after the margin of
  one day.
- When such files were left out, an `OST-COL-008` becomes an `OST-CRL-008`. The result is then `incomplete`, unless another
  fault makes it `fail`.
- Without a listing the links to such files and folders are asked for, at most 20 for each Thing with the other late reads. A
  dead one is `OST-LNK-001` as before. When there are more, the text of `OST-NAM-004` says how many were not asked for.

### Listings

- A listing is used only when `partition:glob` names the S3 key of the folder that the address reads. Before, a glob with
  `x%23y` fitted the address `x%23y`, which reads the folder `x#y`, so the listing of another folder was used. Such a Thing
  now gives `OST-CRL-004`. The glob `x#y` fits that address now, and `thing=` fits `thing%3D`, so these get a listing that
  they did not get before. An address with `%2F` inside the key gets none.
- The root is listed through the first listed Thing that is directly in its folder. Before, only the first listed Thing of
  all was looked at. When that one was in another folder, a Thing that the root does not link stayed unseen, and one below
  the root could give a false `OST-NAM-003`. Now the unlinked Thing gives `OST-LNK-004` and is checked. That holds for a root
  in a folder such as `x#y` too.
- A root that links a Thing in another folder and has no listed Thing in its own gives `OST-CRL-004` with an empty path.
  `listing` still speaks of the Things that were checked and not of the root.
- A root that links a Thing of its own folder by an absolute address no longer gives a false `OST-LNK-004`, and that Thing is
  checked once and not twice.

### A last read of the Collection that fails

- `OST-COL-003`, `OST-COL-004`, `OST-COL-005` and `OST-COL-008` are no longer decided by the read before it. A fault that the
  failed read could explain gives `OST-CRL-008` at the Collection, which says that the extent or the template was not
  judged. The run is not complete. When the last Collection is over a limit of the tool, the finding names the limit and
  not the extent or the template.
- A Collection that is gone when it is read after the listing gives `OST-CRL-001` without `maxMonths` too.

## v0.2.0

The commit of stac-opensensor, the exports and the needed Node version are those of v0.1.0.

### What a caller must change

- **`findings_left_out` has a new shape.** It was one number for each rule. Now it is an object of numbers by kind of
  document, such as `{ "OST-DOC-001": { "host": 12 } }`. The kinds are `host`, `board` and `thumbnail`. The report holds
  1000 findings of one rule for each kind, so up to 3000 of one rule. A copy of `report.schema.json` needs an update.
- **`listing` is true only when every Thing that was checked was listed.** Before, one listed Thing was enough. So it can be
  false now where it was true.
- **`partial` can also come from `maxMonths`.** Do not read it as a sign of `maxFiles` alone. `OST-CRL-003` stands for files
  and `OST-CRL-012` for months.
- **The same store can get another result.** The list below says where. Read `incomplete` as no pass.
- **`maxFiles` is no exact limit.** A run can check up to 20 more files for each Thing, when they came after the listing.

### New

- The option `maxMonths`, and `--max-months` for the command. It checks only the newest months of each Thing and reads
  nothing of the older ones. The default is all months, as before.
- The rule `OST-CRL-012`, an info. It names the months that were checked when older ones were left out.

### Results that can differ for the same store

- A linked document that is not in the listing is read before it is `OST-LNK-001`, for the newest 20 of each Thing. A
  document that is there by then is no fault any more. A File Item is checked with its data file. A Catalog gives
  `OST-CRL-008` and an incomplete run, since what belongs to it is not looked for.
- A File Item that is found this way, cannot be used and has no data file gives `OST-CRL-008` for that file, and `complete`
  is false. The result is still `fail` when the Item is broken.
- A data file with no File Item in the listing gives `OST-PAR-002` only after the Item was asked for.
- When a file came during the run, the Collection is read again. The extent has to fit the newer one, and `OST-COL-008`
  comes only when neither of the two names the template of the newest file.
- These reads cost requests only when something is not in the listing. The first kind is at most 20
  documents for each Thing. Each File Item among them also costs the read of its data file, in json mode too, and then the
  Collection is read once more. So 20 late Items cost about 41 requests more, and a large footer can need a second read.
  The second kind is one request for each such data file. When the Item is there, the Collection is read once more, and
  its month Catalog can be too.
- A dead link on a store that answers 403 for a missing object gives `OST-CRL-001` and `incomplete`. With a listing it was
  `OST-LNK-001` and `fail`.
- Deep mode compares the CRC of a page, when the page has one, and the number of values that the footer gives for a column
  chunk. A difference is `OST-PQT-001`.
- A `description` and the texts of `opensensor:description_i18n` can be longer than 10,000 characters. Before, that gave
  `OST-CRL-008`. The limit of 2 MB for a document still holds.
- In a local store every symbolic link at the root gives `OST-CRL-011` and so `incomplete`. Before, only a link with a name
  that starts with `thing=` did.
- In a local store a day folder that is a symbolic link gives no false `OST-LNK-001` for the Items behind it. `OST-CRL-011`
  is still there, so the run is `incomplete`.
- A web address with a percent escape that is not UTF-8 is refused only when it is in the last folder.

### Also

- The wait before a new try of a read ends at once on an abort, and at the end of the time of the run.
- A long listing needs less memory for names of a normal length.

## v0.1.0

The first release.
