// Every rule of the tool. RULES.md is written from this table, and a test compares the two.
// An id never changes its meaning and is never used again.
// mode is the cheapest mode that runs the rule. json reads the STAC documents, header adds the footer of each Parquet
// file, deep adds the rows. A rule with listing needs a local folder or a store that answers an anonymous listing.
export const PREFIX = 'OST';
export const MODES = ['json', 'header', 'deep'];
export const SEVERITIES = ['error', 'warning', 'info'];

const P = 'PROFILE.md';
const PIPELINE = 'firmware docs/shared/telemetry-pipeline.md';
const TOOL = 'this tool';

// id, severity, mode, what it says, source, and listing
const table = [
  ['CRL-001', 'error', 'json', 'A document or a file could not be read, so the run is not complete', TOOL],
  ['CRL-002', 'warning', 'json', 'A limit stopped the run before the end, so the run is not complete', TOOL],
  ['CRL-003', 'info', 'json', 'Only the newest files were checked, as --max-files asked', TOOL],
  ['CRL-004', 'info', 'json', 'The store gave no listing of a Thing or of the root, so files or Things that no Catalog links stay unseen', `${P}, Find a file from the time`],
  ['CRL-005', 'warning', 'header', 'The host ignores HTTP range requests, so each footer costs a whole file', TOOL],
  ['CRL-006', 'error', 'json', 'A child link of the root is http, and the tool reads only https', TOOL],
  ['CRL-007', 'info', 'json', 'The root links a dataset that is not an OpenSensor Thing, which is not checked', `${P}, Catalog host documents`],
  ['CRL-008', 'warning', 'json', 'A document or a file is beyond a limit of the tool, so it was not checked in full', TOOL],
  ['CRL-009', 'error', 'json', 'There is no Thing, or a Thing has no data file that the tool can find, so there was nothing to check', TOOL],
  ['CRL-010', 'error', 'json', 'A check stopped on a value it did not expect, so the document was not checked in full', TOOL],
  ['CRL-011', 'error', 'json', 'A local folder holds a symbolic link or a special file, which the tool does not read', TOOL],
  ['CRL-012', 'info', 'json', 'Only the newest months were checked, as --max-months asked', TOOL],
  ['CRL-013', 'warning', 'header', 'A data file has no File Item yet, and the board can still be about to send it', TOOL, true],

  ['DOC-001', 'error', 'json', 'A document is not JSON or is not the expected STAC type', `${P}, Catalog layout`],
  ['DOC-002', 'error', 'json', 'A document breaks the STAC 1.1.0 schema or the schema of an extension it names', 'STAC 1.1.0, schemas pinned in spec.json'],
  ['DOC-003', 'warning', 'json', 'A document names an extension that spec.json does not pin, so it is not checked', TOOL],
  ['DOC-004', 'info', 'json', 'A Thing has documents of a later patch of stac-opensensor than the pinned one. A field in them that the pinned one does not know is not checked', `${P}, Versioning`],

  ['CAT-001', 'error', 'json', 'A Catalog breaks the rules of the profile', `${P}, Portolan`],
  ['CAT-002', 'error', 'json', 'The id of a year or month Catalog is not that of its folder', `${P}, Catalog host documents`],
  ['CAT-003', 'warning', 'json', 'The root Catalog is older than the newest Collection it links', `${P}, Catalog host documents`],

  ['COL-001', 'error', 'json', 'A Collection breaks the rules of the profile', `${P}, Thing Collection`],
  ['COL-002', 'error', 'json', 'The Collection id is not the UUID of its thing= folder', `${P}, Catalog layout`],
  ['COL-003', 'error', 'json', 'The Collection updated is before the end of a File Item', `${P}, Canonical form`],
  ['COL-004', 'error', 'json', 'The Collection extent starts after the start of a File Item', `${P}, Thing Collection`],
  ['COL-005', 'error', 'json', 'The Collection extent does not cover the bbox of a File Item', `${P}, Thing Collection`],
  ['COL-006', 'warning', 'json', 'The Collection extent is wider than the File Items in the store', `${P}, Writers`, true],
  ['COL-007', 'error', 'json', 'The partition glob of the Collection names another Thing', `${P}, Partitions`],
  ['COL-008', 'error', 'header', 'The template link of the Collection is not the template of the newest file', `${P}, Writers`],
  ['COL-009', 'warning', 'json', 'The mobility of the Collection is not that of the newest file with a File Item. A board writes the file first and the Collection after it', `${P}, Writers`],
  ['COL-010', 'info', 'json', 'The Thing has no Collection yet. A board sends it after all other files. Only a run with --thing says this', `${P}, Writers`],
  ['COL-011', 'warning', 'json', 'The Collection does not say indoor or outdoor as its newest file with a File Item does. A board writes the file first and the Collection after it', `${P}, Placement`],
  ['COL-012', 'info', 'json', 'A fixed Thing does not say whether it is indoors or outdoors', `${P}, Placement`],
  ['COL-013', 'warning', 'json', 'The Collection names another version of stac-opensensor than its newest file with a File Item. A board writes the file first and the Collection after it', `${P}, Versioning`],

  ['LNK-001', 'error', 'json', 'A link names a document that is not in the store', `${P}, Portolan`],
  ['LNK-002', 'error', 'json', 'A File Item is not linked by its month Catalog', `${P}, Portolan`, true],
  ['LNK-003', 'error', 'json', 'A year or month folder with File Items has no Catalog, or its parent does not link it', `${P}, Catalog host documents`, true],
  ['LNK-004', 'error', 'json', 'The root Catalog does not link a Thing of the store that has a Collection', `${P}, Catalog layout`, true],
  ['LNK-005', 'warning', 'json', 'Without a listing, the newest linked File Item ends before the Collection updated, so the month Catalogs look stale', `${P}, Find a file from the time`],

  ['FIL-001', 'error', 'json', 'The thumbnail that the Collection names is not in the store', `${P}, Portolan and Catalog host documents`],
  ['FIL-002', 'error', 'json', 'A README.md or AGENTS.md is missing', `${P}, Portolan`],
  ['FIL-003', 'error', 'json', 'A README.md or AGENTS.md lacks a required section or fact', `${P}, README.md and AGENTS.md`],

  ['NAM-001', 'error', 'json', 'An object in a day folder does not have a name of the profile', `${P}, File names`, true],
  ['NAM-002', 'error', 'json', 'A partition folder is not a zero padded UTC date', `${P}, Partitions`, true],
  ['NAM-003', 'info', 'json', 'An object of the Thing folder is not part of the layout', `${P}, Catalog layout`, true],
  ['NAM-004', 'warning', 'json', 'A data file, or a whole day, month or year folder, starts more than one day after the time of the run', `${P}, Find a file from the time. It says that a board clock can be ahead and has no MUST on it`],

  ['PAR-001', 'error', 'json', 'A File Item has no data file', `${P}, File Item`],
  ['PAR-002', 'error', 'header', 'A data file that must have a File Item has none', `${P}, Canonical form`, true],
  ['PAR-003', 'info', 'json', 'A data file has no File Item. The profile allows it for a file with no located row, or the mode cannot tell', `${P}, File Item`, true],

  ['ITM-001', 'error', 'json', 'A File Item breaks the rules of the profile', `${P}, File Item`],
  ['ITM-002', 'error', 'json', 'The id or collection of a File Item does not fit its folder', `${P}, File Item`],
  ['ITM-003', 'error', 'header', 'file:size is not the size of the data file', `${P}, File Item`],
  ['ITM-004', 'error', 'deep', 'file:checksum is not the SHA-256 of the data file', `${P}, File Item`],
  ['ITM-005', 'error', 'header', 'table:row_count is not the row count of the data file', `${P}, File Item`],
  ['ITM-006', 'error', 'header', 'start_datetime or end_datetime is not the first or last time of the data file', `${P}, File Item`],
  ['ITM-007', 'error', 'header', 'opensensor:sequence_range is not that of the data file', `${P}, Boot, rows and counter`],
  ['ITM-008', 'error', 'header', 'The version, boot id, counter, interval, mobility or placement is not that of the file footer', `${P}, Canonical form`],
  ['ITM-009', 'error', 'header', 'The cell or the geometry is not that of the data file', `${P}, File Item`],
  ['ITM-010', 'error', 'header', 'The column statistics are not those of the data file. The mean needs deep mode', `${P}, Canonical form`],
  ['ITM-011', 'error', 'deep', 'The File Item differs in another way from the one the profile builds from the file', `${P}, Canonical form`],

  ['PQT-001', 'error', 'header', 'A data file is not Parquet that can be read', `${P}, Parquet footer`],
  ['PQT-002', 'error', 'header', 'The columns are not those of the Collection or the column registry', `${P}, Shared columns`],
  ['PQT-003', 'error', 'header', 'A column does not have its field_id of registry/columns.json', `${P}, Shared columns, and firmware decision 0008`],
  ['PQT-004', 'error', 'header', 'A column does not have its type of registry/columns.json', `${P}, Shared columns`],
  ['PQT-005', 'error', 'header', 'event_time_utc_us is not TIMESTAMP(MICROS, UTC)', `${P}, Shared columns`],
  ['PQT-006', 'error', 'header', 'geometry is not a Parquet GEOMETRY with no crs', `${P}, Location`],
  ['PQT-007', 'warning', 'header', 'The columns are in another order than in the Collection. The order carries no meaning, but a board keeps it', `${P}, Shared columns`],
  ['PQT-008', 'error', 'header', 'The opensensor footer key is missing, not valid or of another Thing', `${P}, Parquet footer`],
  ['PQT-009', 'error', 'header', 'The geo footer key is missing or not valid', `${P}, Location`],
  ['PQT-010', 'error', 'header', 'The row groups or the codec are not those the opensensor key states', `${P}, Parquet footer`],
  ['PQT-011', 'info', 'header', 'The file has more than one row group', `${PIPELINE}, one row group per 90 row batch, normally one`],
  ['PQT-012', 'warning', 'header', 'A column has no statistics, so a header check of it is not possible', `${PIPELINE}, column chunk statistics`],
  ['PQT-013', 'warning', 'header', 'The footer has a key that is not opensensor or geo', 'firmware docs/shared/table-and-observation-model.md, no other key is written'],
  ['PQT-014', 'error', 'header', 'The file is a benchmark copy, which is never published', `${P}, Parquet footer`],
  ['PQT-015', 'info', 'header', 'The file names another board template than the Collection, so its set of columns is not compared with the Collection', `${P}, Writers`],

  ['ROW-001', 'error', 'header', 'A row is outside the 15 minute window of the file name', `${P}, Catalog layout, and firmware decision 0007`],
  ['ROW-002', 'error', 'header', 'A row has no time, boot id or sequence, or only a part of its location, or the file has no rows', `${P}, Shared columns and Location`],
  ['ROW-003', 'error', 'header', 'boot_id is not the first 64 bits of the boot id in the footer', `${P}, Shared columns`],
  ['ROW-004', 'error', 'header', 'A cell is not a resolution 8 H3 cell, or the file of a fixed Thing has more than one', `${P}, Location`],
  ['ROW-005', 'error', 'header', 'geometry is not the centre of h3_cell_id, or its box in the footer is not that of the cells', `${P}, Location`],
  ['ROW-006', 'error', 'deep', 'sequence repeats, or is not ascending as the footer says', `${P}, Catalog layout, and ${PIPELINE}, sorting_columns`],
  ['ROW-007', 'warning', 'deep', 'The time does not rise from one row to the next', `${P}, Catalog layout. The profile allows it after a clock correction`],
  ['ROW-008', 'error', 'deep', 'The column statistics in the footer are not those of the rows', `${PIPELINE}, column chunk statistics`],
  ['ROW-009', 'error', 'deep', 'A PM, count or CO2 value is set while the status of its sensor is not valid', `${P}, Shared columns`],

  ['SER-001', 'warning', 'header', 'Two files of a Thing overlap in time. The profile allows it after the clock was set back', `${P}, File names`],
  ['SER-002', 'error', 'header', 'Two files of one boot hold the same sequence numbers', `${P}, Catalog layout`],
  ['SER-003', 'error', 'header', 'Two files of one boot have the same file counter', `${P}, Boot, rows and counter`],
  ['SER-004', 'info', 'header', 'A file counter is missing within one boot, so a file is lost, late or has no Item', `${P}, Boot, rows and counter`],
];

export const RULES = new Map(table.map(([name, severity, mode, title, source, listing = false]) => {
  const id = `${PREFIX}-${name}`;
  return [id, { id, severity, mode, title, source, listing }];
}));
// These say that the tool does not know, which is not a fault of the store. Their severity cannot change.
export const INCOMPLETE = new Set(['001', '002', '008', '009', '010', '011', '013'].map((n) => `${PREFIX}-CRL-${n}`));
// These say that a caller asked for the newest part only.
export const PARTIAL = ['003', '012'].map((n) => `${PREFIX}-CRL-${n}`);
