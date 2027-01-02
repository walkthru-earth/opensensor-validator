# Rules

`npm run rules` writes this file from `src/core/rules.mjs`. Do not edit it by hand.

Mode is the cheapest mode that runs the rule. `json` reads the STAC documents, `header` adds the footer of each
Parquet file and `deep` adds the rows. A rule with a star also needs a listing, so a local folder or a store that
answers an anonymous S3 listing.

PROFILE.md is the profile of [stac-opensensor](https://github.com/walkthru-earth/stac-opensensor) at the commit in
`spec.json`. A firmware source is a file of opensensor-space-firmware.

The severity is the default. A caller can change it for a run, and the report then says so.

An error is a MUST of its source that does not hold. A warning needs a person to look. An info is a fact to know.
`OST-CRL-001`, `OST-CRL-002`, `OST-CRL-008`, `OST-CRL-009`, `OST-CRL-010`, `OST-CRL-011` and `OST-CRL-013`
say that the tool could not see everything. On their own they give the result `incomplete`, and their severity cannot change.

## The run itself

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-CRL-001 | error | json | A document or a file could not be read, so the run is not complete | this tool |
| OST-CRL-002 | warning | json | A limit stopped the run before the end, so the run is not complete | this tool |
| OST-CRL-003 | info | json | Only the newest files were checked, as --max-files asked | this tool |
| OST-CRL-004 | info | json | The store gave no listing of a Thing or of the root, so files or Things that no Catalog links stay unseen | PROFILE.md, Find a file from the time |
| OST-CRL-005 | warning | header | The host ignores HTTP range requests, so each footer costs a whole file | this tool |
| OST-CRL-006 | error | json | A child link of the root is http, and the tool reads only https | this tool |
| OST-CRL-007 | info | json | The root links a dataset that is not an OpenSensor Thing, which is not checked | PROFILE.md, Catalog host documents |
| OST-CRL-008 | warning | json | A document or a file is beyond a limit of the tool, so it was not checked in full | this tool |
| OST-CRL-009 | error | json | There is no Thing, or a Thing has no data file that the tool can find, so there was nothing to check | this tool |
| OST-CRL-010 | error | json | A check stopped on a value it did not expect, so the document was not checked in full | this tool |
| OST-CRL-011 | error | json | A local folder holds a symbolic link or a special file, which the tool does not read | this tool |
| OST-CRL-012 | info | json | Only the newest months were checked, as --max-months asked | this tool |
| OST-CRL-013 | warning | header \* | A data file has no File Item yet, and the board can still be about to send it | this tool |

## Any STAC document

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-DOC-001 | error | json | A document is not JSON or is not the expected STAC type | PROFILE.md, Catalog layout |
| OST-DOC-002 | error | json | A document breaks the STAC 1.1.0 schema or the schema of an extension it names | STAC 1.1.0, schemas pinned in spec.json |
| OST-DOC-003 | warning | json | A document names an extension that spec.json does not pin, so it is not checked | this tool |
| OST-DOC-004 | info | json | A Thing has documents of a later patch of stac-opensensor than the pinned one. A field in them that the pinned one does not know is not checked | PROFILE.md, Versioning |

## Root, year and month Catalogs

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-CAT-001 | error | json | A Catalog breaks the rules of the profile | PROFILE.md, Portolan |
| OST-CAT-002 | error | json | The id of a year or month Catalog is not that of its folder | PROFILE.md, Catalog host documents |
| OST-CAT-003 | warning | json | The root Catalog is older than the newest Collection it links | PROFILE.md, Catalog host documents |

## Thing Collections

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-COL-001 | error | json | A Collection breaks the rules of the profile | PROFILE.md, Thing Collection |
| OST-COL-002 | error | json | The Collection id is not the UUID of its thing= folder | PROFILE.md, Catalog layout |
| OST-COL-003 | error | json | The Collection updated is before the end of a File Item | PROFILE.md, Canonical form |
| OST-COL-004 | error | json | The Collection extent starts after the start of a File Item | PROFILE.md, Thing Collection |
| OST-COL-005 | error | json | The Collection extent does not cover the bbox of a File Item | PROFILE.md, Thing Collection |
| OST-COL-006 | warning | json \* | The Collection extent is wider than the File Items in the store | PROFILE.md, Writers |
| OST-COL-007 | error | json | The partition glob of the Collection names another Thing | PROFILE.md, Partitions |
| OST-COL-008 | error | header | The template link of the Collection is not the template of the newest file | PROFILE.md, Writers |
| OST-COL-009 | warning | json | The mobility of the Collection is not that of the newest file with a File Item. A board writes the file first and the Collection after it | PROFILE.md, Writers |
| OST-COL-010 | info | json | The Thing has no Collection yet. A board sends it after all other files. Only a run with --thing says this | PROFILE.md, Writers |
| OST-COL-011 | warning | json | The Collection does not say indoor or outdoor as its newest file with a File Item does. A board writes the file first and the Collection after it | PROFILE.md, Placement |
| OST-COL-012 | info | json | A fixed Thing does not say whether it is indoors or outdoors | PROFILE.md, Placement |
| OST-COL-013 | warning | json | The Collection names another version of stac-opensensor than its newest file with a File Item. A board writes the file first and the Collection after it | PROFILE.md, Versioning |

## Links

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-LNK-001 | error | json | A link names a document that is not in the store | PROFILE.md, Portolan |
| OST-LNK-002 | error | json \* | A File Item is not linked by its month Catalog | PROFILE.md, Portolan |
| OST-LNK-003 | error | json \* | A year or month folder with File Items has no Catalog, or its parent does not link it | PROFILE.md, Catalog host documents |
| OST-LNK-004 | error | json \* | The root Catalog does not link a Thing of the store that has a Collection | PROFILE.md, Catalog layout |
| OST-LNK-005 | warning | json | Without a listing, the newest linked File Item ends before the Collection updated, so the month Catalogs look stale | PROFILE.md, Find a file from the time |

## Files beside a Catalog or Collection

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-FIL-001 | error | json | The thumbnail that the Collection names is not in the store | PROFILE.md, Portolan and Catalog host documents |
| OST-FIL-002 | error | json | A README.md or AGENTS.md is missing | PROFILE.md, Portolan |
| OST-FIL-003 | error | json | A README.md or AGENTS.md lacks a required section or fact | PROFILE.md, README.md and AGENTS.md |

## Names and folders

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-NAM-001 | error | json \* | An object in a day folder does not have a name of the profile | PROFILE.md, File names |
| OST-NAM-002 | error | json \* | A partition folder is not a zero padded UTC date | PROFILE.md, Partitions |
| OST-NAM-003 | info | json \* | An object of the Thing folder is not part of the layout | PROFILE.md, Catalog layout |
| OST-NAM-004 | warning | json | A data file, or a whole day, month or year folder, starts more than one day after the time of the run | PROFILE.md, Find a file from the time. It says that a board clock can be ahead and has no MUST on it |

## Pairs of data file and File Item

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-PAR-001 | error | json | A File Item has no data file | PROFILE.md, File Item |
| OST-PAR-002 | error | header \* | A data file that must have a File Item has none | PROFILE.md, Canonical form |
| OST-PAR-003 | info | json \* | A data file has no File Item. The profile allows it for a file with no located row, or the mode cannot tell | PROFILE.md, File Item |

## File Items

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-ITM-001 | error | json | A File Item breaks the rules of the profile | PROFILE.md, File Item |
| OST-ITM-002 | error | json | The id or collection of a File Item does not fit its folder | PROFILE.md, File Item |
| OST-ITM-003 | error | header | file:size is not the size of the data file | PROFILE.md, File Item |
| OST-ITM-004 | error | deep | file:checksum is not the SHA-256 of the data file | PROFILE.md, File Item |
| OST-ITM-005 | error | header | table:row_count is not the row count of the data file | PROFILE.md, File Item |
| OST-ITM-006 | error | header | start_datetime or end_datetime is not the first or last time of the data file | PROFILE.md, File Item |
| OST-ITM-007 | error | header | opensensor:sequence_range is not that of the data file | PROFILE.md, Boot, rows and counter |
| OST-ITM-008 | error | header | The version, boot id, counter, interval, mobility or placement is not that of the file footer | PROFILE.md, Canonical form |
| OST-ITM-009 | error | header | The cell or the geometry is not that of the data file | PROFILE.md, File Item |
| OST-ITM-010 | error | header | The column statistics are not those of the data file. The mean needs deep mode | PROFILE.md, Canonical form |
| OST-ITM-011 | error | deep | The File Item differs in another way from the one the profile builds from the file | PROFILE.md, Canonical form |

## The Parquet footer

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-PQT-001 | error | header | A data file is not Parquet that can be read | PROFILE.md, Parquet footer |
| OST-PQT-002 | error | header | The columns are not those of the Collection or the column registry | PROFILE.md, Shared columns |
| OST-PQT-003 | error | header | A column does not have its field_id of registry/columns.json | PROFILE.md, Shared columns, and firmware decision 0008 |
| OST-PQT-004 | error | header | A column does not have its type of registry/columns.json | PROFILE.md, Shared columns |
| OST-PQT-005 | error | header | event_time_utc_us is not TIMESTAMP(MICROS, UTC) | PROFILE.md, Shared columns |
| OST-PQT-006 | error | header | geometry is not a Parquet GEOMETRY with no crs | PROFILE.md, Location |
| OST-PQT-007 | warning | header | The columns are in another order than in the Collection. The order carries no meaning, but a board keeps it | PROFILE.md, Shared columns |
| OST-PQT-008 | error | header | The opensensor footer key is missing, not valid or of another Thing | PROFILE.md, Parquet footer |
| OST-PQT-009 | error | header | The geo footer key is missing or not valid | PROFILE.md, Location |
| OST-PQT-010 | error | header | The row groups or the codec are not those the opensensor key states | PROFILE.md, Parquet footer |
| OST-PQT-011 | info | header | The file has more than one row group | firmware docs/shared/telemetry-pipeline.md, one row group per 90 row batch, normally one |
| OST-PQT-012 | warning | header | A column has no statistics, so a header check of it is not possible | firmware docs/shared/telemetry-pipeline.md, column chunk statistics |
| OST-PQT-013 | warning | header | The footer has a key that is not opensensor or geo | firmware docs/shared/table-and-observation-model.md, no other key is written |
| OST-PQT-014 | error | header | The file is a benchmark copy, which is never published | PROFILE.md, Parquet footer |
| OST-PQT-015 | info | header | The file names another board template than the Collection, so its set of columns is not compared with the Collection | PROFILE.md, Writers |

## Rows

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-ROW-001 | error | header | A row is outside the 15 minute window of the file name | PROFILE.md, Catalog layout, and firmware decision 0007 |
| OST-ROW-002 | error | header | A row has no time, boot id or sequence, or only a part of its location, or the file has no rows | PROFILE.md, Shared columns and Location |
| OST-ROW-003 | error | header | boot_id is not the first 64 bits of the boot id in the footer | PROFILE.md, Shared columns |
| OST-ROW-004 | error | header | A cell is not a resolution 8 H3 cell, or the file of a fixed Thing has more than one | PROFILE.md, Location |
| OST-ROW-005 | error | header | geometry is not the centre of h3_cell_id, or its box in the footer is not that of the cells | PROFILE.md, Location |
| OST-ROW-006 | error | deep | sequence repeats, or is not ascending as the footer says | PROFILE.md, Catalog layout, and firmware docs/shared/telemetry-pipeline.md, sorting_columns |
| OST-ROW-007 | warning | deep | The time does not rise from one row to the next | PROFILE.md, Catalog layout. The profile allows it after a clock correction |
| OST-ROW-008 | error | deep | The column statistics in the footer are not those of the rows | firmware docs/shared/telemetry-pipeline.md, column chunk statistics |
| OST-ROW-009 | error | deep | A PM, count or CO2 value is set while the status of its sensor is not valid | PROFILE.md, Shared columns |

## The files of a Thing against each other

| Rule | Severity | Mode | What it says | Source |
| --- | --- | --- | --- | --- |
| OST-SER-001 | warning | header | Two files of a Thing overlap in time. The profile allows it after the clock was set back | PROFILE.md, File names |
| OST-SER-002 | error | header | Two files of one boot hold the same sequence numbers | PROFILE.md, Catalog layout |
| OST-SER-003 | error | header | Two files of one boot have the same file counter | PROFILE.md, Boot, rows and counter |
| OST-SER-004 | info | header | A file counter is missing within one boot, so a file is lost, late or has no Item | PROFILE.md, Boot, rows and counter |
