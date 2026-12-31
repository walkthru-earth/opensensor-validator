# Third party notices

Our code is CC-BY-4.0, Walkthru.Earth. These parts keep their own licence.

## Files in `vendor/schemas/`

| Files | From | Licence | Text |
| --- | --- | --- | --- |
| `schemas.stacspec.org/` | [stac-spec](https://github.com/radiantearth/stac-spec) v1.1.0 | Apache-2.0 | `vendor/licenses/stac-spec-LICENSE.txt` |
| `stac-extensions.github.io/` | [stac-extensions](https://github.com/stac-extensions) | Apache-2.0 | `vendor/licenses/apache-2.0-LICENSE.txt` |
| `schemas.portolan-sdi.org/` | [portolan-spec](https://github.com/portolan-sdi/portolan-spec) and its partition extension | Apache-2.0 | `vendor/licenses/apache-2.0-LICENSE.txt` |
| `geojson.org/` | [geojson/schema](https://github.com/geojson/schema) | MIT | `vendor/licenses/geojson-schema-LICENSE.md` |

They are copied without changes. `spec.json` has the URL and the SHA-256 of each one, and of the licence texts. The
extensions and Portolan use the same file, byte for byte. None of these repositories has a NOTICE file.
`vendor/stac-opensensor/` is by Walkthru.Earth, CC-BY-4.0.

## Packages, installed by npm and not copied here

| Package | Version | Licence |
| --- | --- | --- |
| ajv | 8.20.0 | MIT |
| ajv-formats | 3.0.1 | MIT |
| h3-js | 4.5.0 | Apache-2.0 |
| hyparquet | 1.35.3 | MIT |
| hyparquet-writer, tests only | 0.18.12 | MIT |

`package-lock.json` has the packages these need.
