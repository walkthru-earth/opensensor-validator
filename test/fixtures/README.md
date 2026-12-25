# Fixtures

`store/` is a small part of the public store `https://data.source.coop/walkthru-earth/opensensor-space/dev/`, copied on
2026-12-25. The Parquet files, File Items, Collections and Markdown files are byte for byte those of the boards and the
host tool. Three things were changed so that the store has no error.

- The month Catalogs link only the four files that are here.
- The root Catalog has the `updated` of the newest Collection.
- `thumbnail.png` is the example picture of stac-opensensor, since the store had none.

`data_1830` of the CoreS3 has two row groups. `data_0300` and `data_0300_02` share a window after a restart.
