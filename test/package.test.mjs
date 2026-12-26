// The package that another repository installs from a commit. It has all that a run needs, and nothing of the tests.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as library from '../src/index.mjs';
import { FIXTURE } from './store.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
// npm gives a list, or an object by package name in a later major version.
const [{ files }] = Object.values(JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts', '--offline'], { cwd: root, encoding: 'utf8' })));
const packed = files.map(({ path }) => path).sort();

test('the package has what a run needs and nothing else', () => {
  const tracked = execFileSync('git', ['-C', root, 'ls-files', 'bin', 'schema', 'src', 'vendor'], { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(packed, [...tracked, 'CHANGELOG.md', 'LICENSE', 'README.md', 'RULES.md', 'THIRD_PARTY_NOTICES.md', 'package.json', 'spec.json'].sort());
});

test('every target of exports and bin is in the package', () => {
  for (const target of [...Object.values(pkg.exports), ...Object.values(pkg.bin)]) assert.ok(packed.includes(target.replace(/^\.\//, '')), target);
});

test('an install from a commit runs no script', () => {
  const names = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare', 'prepack', 'postpack', 'build'];
  assert.deepEqual(Object.keys(pkg.scripts).filter((name) => names.includes(name)), []);
});

// opensensor-registry relies on these two lists. A change here is a change there, and in README.md.
test('the public API is exactly the one the README lists', () => {
  assert.deepEqual(Object.keys(pkg.exports).sort(), ['.', './package.json', './report.schema.json', './spec.json']);
  assert.deepEqual(Object.keys(library).sort(), ['EntryError', 'LIMITS', 'MODES', 'RULES', 'TOOL', 'exitCodeOf', 'textOf', 'validate']);
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  for (const name of Object.keys(library)) assert.match(readme, new RegExp(`^\\| \`${name}[\`(]`, 'm'), name);
  assert.ok(library.EntryError.prototype instanceof Error);
  assert.ok(library.RULES.get('OST-CRL-001').title);
  assert.ok(library.LIMITS.totalMs > 0);
});

// Only the packed files and the dependencies are in this project, and the current folder is another one.
test('the packed files alone work as a dependency, by name and as a command', (t) => {
  const project = mkdtempSync(join(tmpdir(), 'opensensor-package-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const home = join(project, 'node_modules', pkg.name);
  for (const path of packed) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    cpSync(join(root, path), join(home, path));
  }
  for (const name of Object.keys(pkg.dependencies)) symlinkSync(join(root, 'node_modules', name), join(project, 'node_modules', name), 'junction');
  const code = `
    import { validate, exitCodeOf } from '${pkg.name}';
    import spec from '${pkg.name}/spec.json' with { type: 'json' };
    import schema from '${pkg.name}/report.schema.json' with { type: 'json' };
    import own from '${pkg.name}/package.json' with { type: 'json' };
    const report = await validate(${JSON.stringify(FIXTURE)}, { mode: 'deep' });
    const missing = schema.required.filter((name) => !Object.hasOwn(report, name));
    console.log(JSON.stringify([report.result, exitCodeOf(report), report.spec.commit === spec.commit, report.tool.version === own.version, missing]));
  `;
  const used = spawnSync(process.execPath, ['--input-type=module', '--eval', code], { cwd: project, encoding: 'utf8' });
  assert.equal(used.status, 0, used.stderr);
  assert.deepEqual(JSON.parse(used.stdout), ['pass', 0, true, true, []]);
  const command = spawnSync(process.execPath, [join(home, pkg.bin[pkg.name]), FIXTURE], { cwd: tmpdir(), encoding: 'utf8' });
  assert.equal(command.status, 0, command.stderr);
  assert.match(command.stdout, /^PASS, /m);
});
