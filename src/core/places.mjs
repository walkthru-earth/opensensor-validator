// Where each fixed Thing was. Its File Items name one cell each, and its Collection only has a box over all of them, so
// the files alone tell the present place and the ones before it. This checks nothing. An Item that cannot be used here is
// left out without a word, since the rules already speak of it.
import { getResolution, isValidCell } from 'h3-js';
import { clean } from './report.mjs';

// A report holds the newest stays of a Thing up to MAX_STAYS and the first MAX_THINGS Things that have one, by path. A
// store can have any number of files with any cell, so without this the report has no limit.
const MAX_STAYS = 100;
const MAX_THINGS = 1000;

const isCell = (code, resolution) => typeof code === 'string' && /^H3-[0-9a-f]{15}$/.test(code)
  && isValidCell(code.slice(3)) && getResolution(code.slice(3)) === resolution;

export class Places {
  #things = new Map();

  #canonical;

  constructor(canonical) { this.#canonical = canonical; }

  // path is that of the Collection in the report, and stem that of the Item in its Thing. Only the cell and the two times of
  // the Item are kept with it.
  add(path, stem, item) {
    const props = item.properties;
    if (typeof props !== 'object' || props === null) return;
    const { 'opensensor:mobility': mobility, 'grid:code': cell, start_datetime: from, end_datetime: to } = props;
    const isMoving = mobility === 'moving';
    if (!isMoving && (mobility !== 'fixed' || !isCell(cell, this.#canonical.RESOLUTION))) return;
    if (typeof from !== 'string' || typeof to !== 'string') return;
    const [start, end] = [from, to].map((text) => this.#canonical.microsOf(text));
    // Only times that a number holds to the microsecond, which reach to the year 2255. A later one can throw or get a year of
    // more digits when it becomes text again. NaN is no time.
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) return;
    if (!this.#things.has(path)) this.#things.set(path, new Map());
    // A Thing that was moving has no cell then. That is no stay, and it ends the one before it. By stem, since a root can
    // link one Thing more than once.
    this.#things.get(path).set(stem, { code: isMoving ? '' : cell, start, end, stem });
  }

  // The reader rule of PROFILE.md, Location. A stay is a row of files with the same cell, in the order of time. So each
  // change of the cell is a movement, and a return to an old cell is a stay of its own.
  finish() {
    const time = this.#canonical.rfc3339;
    const places = [...this.#things].map(([path, files]) => {
      const stays = [];
      let last;
      // Two files of one start and end come in the order of their ids, which is that of their paths. So the order of the
      // reads never changes the result.
      for (const { code, start, end } of [...files.values()].sort((a, b) => a.start - b.start || a.end - b.end || (a.stem < b.stem ? -1 : 1))) {
        if (code === '') last = undefined;
        else if (last?.code === code) Object.assign(last, { end: Math.max(last.end, end), files: last.files + 1 });
        else stays.push(last = { code, start, end, files: 1 });
      }
      return {
        path: clean(path),
        stays: stays.slice(-MAX_STAYS).map(({ code, start, end, files: number }) => ({ grid_code: code, start: time(start), end: time(end), files: number })),
        stays_left_out: Math.max(0, stays.length - MAX_STAYS),
      };
    }).filter(({ stays }) => stays.length > 0).sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)));
    return { places: places.slice(0, MAX_THINGS), places_left_out: Math.max(0, places.length - MAX_THINGS) };
  }
}
