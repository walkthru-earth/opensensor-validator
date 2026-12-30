// Runs that need no new option, on the fixture store as it is and with some faults. The fixture report-v0.1.0.json holds
// what v0.1.0 of this tool said to them, on the older fixture store. See test/fixtures/README.md for how it was made.
import { Copy, DAY, EPAPER, FILE, MONTH } from './store.mjs';
import { BASE, limits, server } from './web.mjs';

// One fault of each kind that the walk, the listing or the files of a month can show.
const damage = (store) => {
  store.remove(`${EPAPER}/year=2026/README.md`);
  store.remove(`${FILE}.json`);
  store.remove(`${DAY}/data_0300.parquet`);
  store.write(`${EPAPER}/notes.txt`, 'x');
  store.write(`${DAY}/other.parquet`, 'x');
  store.json(`${MONTH}/catalog.json`, (d) => { d.links = d.links.filter((l) => !l.href?.includes('data_0300_02')); });
  store.json(`${EPAPER}/year=2026/catalog.json`, (d) => {
    d.links = d.links.filter((l) => l.rel !== 'child');
    d.links.push({ rel: 'child', href: './month=11/catalog.json', type: 'application/json', title: 'November 2026' });
  });
};
const OPTIONS = [{ mode: 'json' }, { mode: 'header' }, { mode: 'deep' }, { maxFiles: 1 }];
// The time and the address of a run, the tool and its pin are not what the store gives. v0.1.0 had no places, which
// test/places.test.mjs checks.
const stable = ({ tool, spec, target, now, started, duration_ms, places, places_left_out, ...rest }) => rest;

export const reportsOf = async (t, validate) => {
  const reports = {};
  for (const [name, edit] of [['good', () => {}], ['damaged', damage]]) {
    const store = new Copy(t);
    edit(store);
    for (const options of OPTIONS) {
      // One read at a time, so that the count of the reads is always the same.
      const given = { ...options, limits: { ...limits, concurrency: 1 } };
      const key = `${name} ${JSON.stringify(options)}`;
      reports[`${key} folder`] = stable(await validate(store.root, given));
      for (const list of [true, false]) reports[`${key} web ${list}`] = stable(await validate(BASE, { ...given, fetcher: server(store, { list }).fetcher }));
    }
  }
  return reports;
};
