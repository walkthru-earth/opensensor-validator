// Whether a fixed Thing is indoors or outdoors, since v0.2.1. Each file has its own answer, in its footer and its File Item,
// and the Collection has that of the newest file. No field means that nobody knows, and no file of v0.2.0 has one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODES, exitCodeOf, validate } from '../src/index.mjs';
import { MADE } from '../scripts/fixtures.mjs';
import { Copy, DAY, EPAPER, FILE, setVersion } from './store.mjs';
import { BASE, hiding, limits, newRules, server } from './web.mjs';

const COLLECTION = `${EPAPER}/collection.json`;
const FILES = ['data_0300', 'data_0300_02', 'data_0315'].map((name) => `${DAY}/${name}`);
const NOW = '2026-12-24T00:00:00Z';
const PLACEMENT = 'opensensor:placement';
const NEW = '0.2.1';
const put = (doc, key, word) => {
  if (word === undefined) delete doc[key];
  else doc[key] = word;
};
// The version of the File Item and its footer is that of the file. word undefined is no answer.
const setFooter = (store, stem, word) => store.key(stem, 'opensensor', (d) => put(d.thing, 'placement', word));
const setItem = (store, stem, word) => store.json(`${stem}.json`, (d) => put(d.properties, PLACEMENT, word));
const setCollection = (store, word) => store.json(COLLECTION, (d) => put(d, PLACEMENT, word));
// A Thing with one entry for each of its three files, a word, undefined for no answer, or OLD for a file of v0.2.0.
const OLD = 'old';
const thing = (t, words, ...others) => {
  // That of the Collection, which can be given as undefined.
  const last = others.length > 0 ? others[0] : words.at(-1);
  const store = new Copy(t);
  for (const [i, word] of words.entries()) {
    if (word === OLD) continue;
    setVersion(store, NEW, ['json', 'parquet'].map((end) => `${FILES[i]}.${end}`));
    setFooter(store, FILES[i], word);
    setItem(store, FILES[i], word);
  }
  if (last !== OLD) {
    setVersion(store, NEW, [COLLECTION]);
    setCollection(store, last);
  }
  return store;
};
const check = (store, options) => validate(store.at(EPAPER), { now: NOW, ...options });
const one = (report, rule) => report.findings.filter((f) => f.rule === `OST-${rule}`);
const PARTS = [{}, { maxMonths: 1 }];

test('old and new files of one Thing stand side by side, with any answer', async (t) => {
  const cases = [[OLD, OLD, OLD], [OLD, OLD, 'indoor'], [OLD, 'indoor', 'outdoor'], ['outdoor', undefined, 'indoor'], ['indoor', 'indoor', 'indoor'], ['indoor', 'outdoor', OLD]];
  for (const words of cases) {
    const store = thing(t, words);
    for (const mode of MODES) {
      for (const part of PARTS) {
        const report = await check(store, { mode, ...part });
        assert.deepEqual([newRules(report), report.result, exitCodeOf(report)], [[], 'pass', 0], `${words} ${mode}`);
      }
    }
  }
});

test('a fixed Thing with no answer is an info, once for each Thing and never for v0.2.0', async (t) => {
  for (const words of [[OLD, OLD, undefined], [undefined, undefined, undefined], ['indoor', 'outdoor', undefined]]) {
    const store = thing(t, words);
    for (const mode of MODES) {
      for (const part of PARTS) {
        const report = await check(store, { mode, ...part });
        assert.deepEqual([newRules(report), report.result, report.complete], [['COL-012'], 'pass', true], `${words} ${mode}`);
        const [{ severity, path, message }, ...more] = one(report, 'COL-012');
        assert.deepEqual([severity, path, more], ['info', 'collection.json', []]);
        assert.match(message, /neither indoor nor outdoor/);
      }
    }
  }
  // Each Thing of a store by itself. Only the one of the new version has it.
  const report = await validate(thing(t, [OLD, OLD, undefined]).root, { now: NOW });
  assert.deepEqual(one(report, 'COL-012').map(({ path }) => path), [COLLECTION]);
});

test('a Thing that moves, or whose Collection names no usable version, is not asked for an answer', async (t) => {
  const moving = thing(t, [OLD, OLD, undefined]);
  moving.json(COLLECTION, (d) => { d['opensensor:mobility'] = 'moving'; });
  const edit = (change) => {
    const store = thing(t, [OLD, OLD, undefined]);
    store.json(COLLECTION, (d) => { d.stac_extensions = change(d.stac_extensions); });
    return store;
  };
  const isOurs = (url) => url.includes('/stac-opensensor/');
  const none = edit((all) => all.filter((url) => !isOurs(url)));
  const two = edit((all) => [...all, ...all.filter(isOurs).map((url) => url.replace(`v${NEW}`, `v${MADE}`))]);
  // The field came with v0.2.1, and nobody knows what another minor version has.
  const others = ['0.1.0', '0.3.0', '0.1.1'].map((version) => edit((all) => all.map((url) => url.replace(`/stac-opensensor/v${NEW}/`, `/stac-opensensor/v${version}/`))));
  for (const [i, store] of [moving, none, two, ...others].entries()) {
    for (const mode of MODES) assert.deepEqual(one(await check(store, { mode }), 'COL-012'), [], `${i} ${mode}`);
  }
});

test('a word other than the two is an error in each document', async (t) => {
  for (const word of ['unknown', 'Indoor', '', null, 1, true]) {
    const item = thing(t, [OLD, OLD, 'indoor']);
    setItem(item, FILE, word);
    const footer = thing(t, [OLD, OLD, 'indoor']);
    setFooter(footer, FILE, word);
    const collection = thing(t, [OLD, OLD, 'indoor']);
    setCollection(collection, word);
    const errors = async (store, mode) => (await check(store, { mode })).findings.filter(({ severity }) => severity === 'error').map(({ rule }) => rule.slice(4));
    assert.deepEqual(await errors(item, 'json'), ['ITM-001'], String(word));
    assert.deepEqual(await errors(item, 'header'), ['ITM-001', 'ITM-008']);
    assert.deepEqual(await errors(footer, 'header'), ['PQT-008']);
    assert.deepEqual(await errors(collection, 'json'), ['COL-001']);
    // The Collection says something, even if it cannot be used. So nobody is asked for an answer.
    const silent = thing(t, [OLD, OLD, undefined]);
    setCollection(silent, word);
    assert.deepEqual(one(await check(silent), 'COL-012'), [], String(word));
    for (const rule of ['COL-011', 'COL-012']) assert.deepEqual(one(await check(collection), rule), [], `${word} ${rule}`);
  }
});

test('a moving file with an answer is an error, and so is one in a document of v0.2.0', async (t) => {
  const moving = thing(t, [OLD, OLD, 'indoor']);
  moving.key(FILE, 'opensensor', (d) => { d.thing.mobility = 'moving'; });
  moving.json(`${FILE}.json`, (d) => { d.properties['opensensor:mobility'] = 'moving'; });
  moving.json(COLLECTION, (d) => { d['opensensor:mobility'] = 'moving'; });
  const old = new Copy(t);
  setFooter(old, FILE, 'outdoor');
  setItem(old, FILE, 'outdoor');
  setCollection(old, 'outdoor');
  for (const store of [moving, old]) {
    const rules = newRules(await check(store));
    for (const rule of ['COL-001', 'ITM-001', 'PQT-008']) assert.ok(rules.includes(rule), `${rule} in ${rules}`);
  }
});

test('a File Item has the answer of its own footer', async (t) => {
  // The File Item and then the footer. One of the two can have none.
  for (const [item, footer] of [['indoor', 'outdoor'], ['outdoor', 'indoor'], [undefined, 'indoor'], ['indoor', undefined]]) {
    for (const stem of FILES) {
      const store = thing(t, ['indoor', 'indoor', 'indoor']);
      setFooter(store, stem, footer);
      setItem(store, stem, item);
      for (const mode of ['header', 'deep']) {
        const report = await check(store, { mode });
        const found = report.findings.filter(({ severity }) => severity === 'error');
        assert.deepEqual(found.map(({ rule, path }) => [rule, path]), [['OST-ITM-008', `${stem.slice(EPAPER.length + 1)}.json`]], `${item} ${footer} ${mode}`);
        assert.match(found[0].message, /opensensor:placement/);
        // The Collection is compared with the footer, and not with a File Item that says something else.
        assert.equal(one(report, 'COL-011').length, stem === FILE && footer !== 'indoor' ? 1 : 0, `${item} ${footer} ${stem}`);
      }
    }
  }
});

test('a Collection with another answer than its newest file is a warning', async (t) => {
  for (const [words, last] of [[['indoor', 'indoor', 'outdoor'], 'indoor'], [[OLD, OLD, 'indoor'], undefined], [[OLD, OLD, 'indoor'], OLD], [['indoor', 'indoor', undefined], 'indoor'], [['indoor', 'indoor', OLD], 'indoor']]) {
    const store = thing(t, words, last);
    for (const mode of MODES) {
      for (const options of [{}, { maxFiles: 1 }, { maxMonths: 1 }]) {
        const report = await check(store, { mode, ...options });
        assert.deepEqual(newRules(report).filter((rule) => rule !== 'CRL-003'), (words[2] === OLD) === (last === OLD) ? ['COL-011'] : ['COL-011', 'COL-013'], `${words} ${last} ${mode}`);
        const [{ severity, path, message, expected, actual }] = one(report, 'COL-011');
        const plain = (word) => (word === OLD ? null : word ?? null);
        assert.deepEqual([severity, path, expected, actual, report.result], ['warning', 'collection.json', plain(words[2]), plain(last), 'pass']);
        assert.match(message, /data_0315\.parquet$/);
      }
    }
  }
});

test('nothing is said about the Collection while the board can still write it', async (t) => {
  const store = thing(t, ['indoor', 'indoor', 'outdoor'], 'indoor');
  store.json(COLLECTION, (d) => { d.updated = JSON.parse(store.read(`${FILES[1]}.json`)).properties.end_datetime; });
  const rules = async (now) => newRules(await check(store, { now })).filter((rule) => /^COL|^CRL/.test(rule));
  assert.deepEqual(await rules('2026-12-23T03:31:00Z'), ['CRL-008']);
  assert.deepEqual(await rules(NOW), ['COL-003', 'COL-011']);
  // The same for a Collection of a new version that has no answer yet.
  setCollection(store, undefined);
  assert.deepEqual(await rules('2026-12-23T03:31:00Z'), ['CRL-008']);
});

test('a newer file that could not be read says nothing about the answer', async (t) => {
  const store = thing(t, ['indoor', 'indoor', 'outdoor'], 'indoor');
  const { fetcher } = server(store, { pageSize: 1000, special: (url) => (url.pathname.includes('data_0315') ? new Response('', { status: 403 }) : undefined) });
  const report = await validate(BASE, { now: NOW, fetcher, limits });
  assert.ok(!newRules(report).some((rule) => /^COL/.test(rule)), newRules(report).join());
});

test('a Collection that changes during the run is a warning only when no read of it fits', async (t) => {
  const store = thing(t, ['indoor', 'indoor', 'outdoor']);
  const { end_datetime: updated } = JSON.parse(store.read(`${FILES[1]}.json`)).properties;
  const of = (word) => () => new Response(JSON.stringify({ ...JSON.parse(store.read(COLLECTION)), updated, [PLACEMENT]: word }));
  // The listing does not have the newest file yet. before and later are the answers for the Collection, until that file is read and from then on.
  const run = (before, later) => {
    const { fetcher } = hiding(store, /data_0315/);
    let isLate = false;
    return validate(BASE, { now: NOW, limits, fetcher: (href, options) => {
      if (href.endsWith('data_0315.json')) isLate = true;
      return href.endsWith(COLLECTION) ? (isLate ? later() : before()) : fetcher(href, options);
    } });
  };
  for (const [before, later, count] of [['indoor', 'outdoor', 0], ['outdoor', 'indoor', 0], ['indoor', 'indoor', 1]]) {
    assert.equal(one(await run(of(before), of(later)), 'COL-011').length, count, `${before} ${later}`);
  }
  // When the last read fails nobody knows the word there is now.
  const unread = await run(of('indoor'), () => new Response('', { status: 403 }));
  assert.deepEqual([one(unread, 'COL-011'), unread.result], [[], 'incomplete']);
  assert.match(one(unread, 'CRL-008').map(({ message }) => message).join(), /placement.* not judged/);
});

test('a new answer in the same cell is no new stay', async (t) => {
  const stays = async (words) => (await check(thing(t, words))).places;
  assert.deepEqual(await stays(['indoor', undefined, 'outdoor']), await stays([OLD, OLD, OLD]));
});
