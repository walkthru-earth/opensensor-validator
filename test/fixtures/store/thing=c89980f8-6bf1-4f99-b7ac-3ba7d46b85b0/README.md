# Waveshare ESP32-S3-ePaper-3.97 with Sensirion SEN63C

A fixed Thing, Waveshare ESP32-S3-ePaper-3.97 with Sensirion SEN63C. Each Item is one Parquet file of 10 second samples.

## Data

- Thing id `c89980f8-6bf1-4f99-b7ac-3ba7d46b85b0`, a fixed Thing with one row every 10 s.
- Data from 2026-11-21T21:42:05.687546Z on, last updated 2026-12-25T14:14:59.595847Z.
- Parquet files with a native GEOMETRY point column, in Source Cooperative, at
  `s3://walkthru-earth/opensensor-space/dev/thing=c89980f8-6bf1-4f99-b7ac-3ba7d46b85b0/year=*/month=*/day=*/*.parquet`.
- Over https at
  <https://data.source.coop/walkthru-earth/opensensor-space/dev/thing=c89980f8-6bf1-4f99-b7ac-3ba7d46b85b0/>. Each file
  has a STAC Item beside it with the same name and `.json`.
- Folders are `year=YYYY/month=MM/day=DD/`, the UTC date of the file window, zero padded.
- The time column is `event_time_utc_us` and the geometry column is `geometry`.

## Columns

| Column | Type | Unit | Role | Quantity |
| --- | --- | --- | --- | --- |
| `event_time_utc_us` | int64 | `us` | coordinate | Time |
| `boot_id` | int64 | `1` | referenceInformation | Boot identifier |
| `sequence` | int32 | `{count}` | referenceInformation | Sample sequence number |
| `time_source` | uint8 | `{code}` | qualityInformation | Time source |
| `h3_cell_id` | int64 | `{h3_index}` | referenceInformation | H3 cell |
| `location_source` | uint8 | `{code}` | qualityInformation | Location source |
| `geometry` | geometry |  | coordinate | Cell centre point |
| `sensor_status` | uint8 | `{code}` | qualityInformation | Particle sensor status |
| `pm1_ug_m3` | float | `ug/m3` | physicalMeasurement | PM1 mass concentration |
| `pm25_ug_m3` | float | `ug/m3` | physicalMeasurement | PM2.5 mass concentration |
| `pm10_ug_m3` | float | `ug/m3` | physicalMeasurement | PM10 mass concentration |
| `sensor_flags` | int32 | `{bitmask}` | qualityInformation | Particle sensor status flags |
| `pm4_ug_m3` | float | `ug/m3` | physicalMeasurement | PM4 mass concentration |
| `ambient_temperature_c` | float | `Cel` | physicalMeasurement | Air temperature |
| `relative_humidity_percent` | float | `%` | physicalMeasurement | Relative humidity |
| `co2_ppm` | int32 | `[ppm]` | physicalMeasurement | Carbon dioxide |

## Reading

```sql
CREATE SECRET (TYPE s3, ENDPOINT 'data.source.coop', URL_STYLE 'path', REGION 'us-west-2');
SELECT * FROM read_parquet(
  's3://walkthru-earth/opensensor-space/dev/thing=c89980f8-6bf1-4f99-b7ac-3ba7d46b85b0/year=*/month=*/day=*/*.parquet',
  hive_partitioning = true,
  hive_types = {'year': 'INTEGER', 'month': 'INTEGER', 'day': 'INTEGER'},
  union_by_name = true)
ORDER BY event_time_utc_us;
```

Read the year, month and day keys as integers and union the files by column name,
because files from older firmware can have other columns.

## License

License CC-BY-4.0, <https://creativecommons.org/licenses/by/4.0/>.
Credit Walkthru.Earth when you use the data.

## Provenance

- Producer Walkthru.Earth. Host Walkthru.Earth, <https://walkthru.earth>.
- Measured by the board the
  [board template](https://raw.githubusercontent.com/walkthru-earth/opensensor-space-firmware/2c290185a4db613935b36ff46ba6869b48ce45d7/docs/shared/templates/waveshare-esp32-s3-epaper-397/158c62c61074d1d1cd48622792f693b94f24255b8c3ae8d52e5ac0f9ad923c63.json)
  describes.
- Columns from the
  [firmware column dictionary](https://raw.githubusercontent.com/walkthru-earth/opensensor-space-firmware/b7ca67c2cd2f7f5dbec6a555b2b57a4c736af4df/firmware/esp-idf-waveshare-epaper-397/logger/telemetry_fields.inc).
- The board wrote this README, the [Collection](./collection.json) and every File Item.
- Locations are H3 resolution 8 cells, never the device position.
