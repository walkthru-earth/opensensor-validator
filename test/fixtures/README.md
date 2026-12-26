# Fixtures

`store/` is a small part of the public store `https://data.source.coop/walkthru-earth/opensensor-space/dev/`, copied on
2026-12-25. The Parquet files, File Items, Collections and Markdown files are byte for byte those of the boards and the
host tool. Three things were changed so that the store has no error.

- The month Catalogs link only the four files that are here.
- The root Catalog has the `updated` of the newest Collection.
- `thumbnail.png` is the example picture of stac-opensensor, since the store had none.

`data_1830` of the CoreS3 has two row groups. `data_0300` and `data_0300_02` share a window after a restart.

`duckdb-padded.parquet` is not of a board. DuckDB 2.0.1 wrote it on 2026-12-25, to test a last run of packed indexes that
is filled up with values nobody needs. This is the command.

```sql
copy (select (range % 9)::int x from range(90)) to 'duckdb-padded.parquet' (format parquet, compression lz4_raw)
```

`pyarrow-crc.parquet` is not of a board either. pyarrow 27.0.0 wrote it on 2026-12-26, to test the checksum of a page, which
the boards and DuckDB do not write. This is the code.

```python
t = pa.table({'x': pa.array([None if i % 7 == 0 else i % 9 for i in range(90)], pa.int32())})
pq.write_table(t, 'pyarrow-crc.parquet', compression='lz4', data_page_version='2.0', write_page_checksum=True)
```

`report-v0.1.0.json` is not of a board either. It holds the reports that the code of v0.1.0 gave on 2026-12-26 for the runs
of `test/before.mjs`, one line for each run. A test compares them with the reports of the code here, so a change that a
caller without a new option would see does not go unnoticed. To write it, run `reportsOf` with the `validate` of the older
code and the helpers of this folder. Write it again only for a change of the report that is meant.
